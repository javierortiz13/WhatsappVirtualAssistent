import { and, desc, eq, gte, inArray, isNull, lt, schema, type Tx } from "@caja/db";
import { z } from "zod";
import { businessDateOf } from "../domain/dates";
import { Decimal } from "../domain/money";
import { serviceWindow } from "../inbox/window";
import { reportPayment, TooManyPendingError } from "./payments";
import {
  FOUNDER,
  PLANS,
  type Plan,
  type PlanId,
  planById,
  RECHARGES,
  type RechargePack,
  rechargeById,
} from "./plans";
import { type BillingMethod, latestRates, type Quote, quote, quoteUsd } from "./pricing";
import { leyendaPct } from "./rewards";
import { type SubscriptionState, subscriptionState } from "./subscription";

/**
 * Renovar el plan por WhatsApp (ADR-015 fase 2, 03/10/2026). El dueño pide renovar, elige el
 * método con un botón y recibe los datos y el monto exacto; el bot guarda esa intención
 * (`renew_plan`, 48 horas) y, cuando llega la referencia, reporta el pago como pendiente para que
 * el administrador lo verifique en la consola. Nada de esto pasa por el LLM salvo la entrada en
 * lenguaje natural de un plan activo.
 */
export type PaymentDest = Partial<Record<BillingMethod, string | null>>;

export const BILLING_METHODS: BillingMethod[] = ["pago_movil", "zelle", "binance"];
export const RENEW_TTL_MS = 48 * 60 * 60 * 1000;
export const MAX_MONTHS = 12;
const RECHARGE_BY_MESSAGES = new Map(RECHARGES.map((r) => [r.messages, r]));

export const RenewIntent = z.object({
  plan: z.enum(["personal", "negocio", "negocio_plus"]),
  months: z.number().int().min(1).max(MAX_MONTHS),
  method: z.enum(["pago_movil", "zelle", "binance"]),
  amount: z.string(),
  currency: z.enum(["VES", "USD", "USDT"]),
  amountUsd: z.string(),
  rateKind: z.enum(["bcv_usd", "bcv_eur"]).nullable(),
  rateValue: z.string().nullable(),
  /** Plan (extiende la vigencia) o recarga de mensajes del mes (0019). */
  kind: z.enum(["plan", "recharge"]).default("plan"),
  /** Recarga: cuántos mensajes compra (+20 o +100). */
  messages: z.number().int().positive().optional(),
  /**
   * 04/12: la captura del comprobante que mandó (adjunto del pago) y la referencia leída en ella,
   * esperando «Sí, es mi pago» o la referencia escrita.
   */
  proof: z
    .object({ attachmentId: z.string().nullable(), reference: z.string().nullable() })
    .optional(),
});
export type RenewIntent = z.infer<typeof RenewIntent>;

/** Un monto «coincide» con el esperado si está a ±2 % (comprobante, o el monto de ayer en /admin). */
export const AMOUNT_TOLERANCE = 0.02;

export function amountMatches(expected: Decimal | string, got: Decimal | string): boolean {
  const e = new Decimal(expected);
  const g = new Decimal(got);
  if (!e.isFinite() || !g.isFinite() || e.lte(0) || g.lte(0)) return false;
  return g.minus(e).abs().lte(e.times(AMOUNT_TOLERANCE));
}

/** Descuento fundador vigente (0019): el porcentaje si `founder_until` no ha pasado. */
export function founderDiscount(t: { founderUntil: string | null }, now: Date): number {
  return t.founderUntil && businessDateOf(now) <= t.founderUntil ? FOUNDER.discountPct : 0;
}

export type RenewalOffer = {
  plan: Plan;
  /** Plan actual del negocio (puede diferir de `plan` si pidió cambiarse). */
  currentPlanId: PlanId;
  months: number;
  state: SubscriptionState;
  quotes: Quote[];
  /** Precio fundador aplicado (0019): porcentaje y hasta cuándo. */
  founder: { pct: number; until: string } | null;
  /** Nivel Leyenda (P4, US-417): el porcentaje, si ya va descontado. */
  leyendaPct: number;
};

const clampMonths = (n: number | null | undefined) =>
  Math.min(MAX_MONTHS, Math.max(1, Number.isInteger(n) ? (n as number) : 1));

async function tenantRow(tx: Tx, tenantId: string) {
  const [t] = await tx.select().from(schema.tenant).where(eq(schema.tenant.id, tenantId));
  if (!t) throw new Error("negocio no encontrado");
  return t;
}

/**
 * Qué cuesta renovar: el plan actual (o el que pidió) por `months`, con el monto por cada
 * método que tenga datos de cobro configurados.
 */
export async function renewalOffer(
  tx: Tx,
  tenantId: string,
  now: Date,
  dest: PaymentDest,
  opts: { plan?: PlanId | null; months?: number | null } = {},
): Promise<RenewalOffer> {
  const t = await tenantRow(tx, tenantId);
  const current = planById(t.plan).id;
  const plan = planById(opts.plan ?? current);
  const months = clampMonths(opts.months);
  const rates = await latestRates(tx);
  const pct = founderDiscount(t, now);
  const ley = await leyendaPct(tx, t, now);
  const quotes = BILLING_METHODS.filter((m) => dest[m])
    .map((m) => quote(plan, m, months, rates, "bcv_eur", pct, ley))
    .filter((q): q is Quote => q !== null);
  return {
    plan,
    currentPlanId: current,
    months,
    state: subscriptionState(t, now),
    quotes,
    founder: pct && t.founderUntil ? { pct, until: t.founderUntil } : null,
    leyendaPct: ley,
  };
}

/** Lo que cuesta una recarga de mensajes por cada método configurado. */
export async function rechargeQuotes(
  tx: Tx,
  dest: PaymentDest,
  pack: RechargePack,
): Promise<Quote[]> {
  const rates = await latestRates(tx);
  return BILLING_METHODS.filter((m) => dest[m])
    .map((m) => quoteUsd(new Decimal(pack.priceUsd), m, rates))
    .filter((q): q is Quote => q !== null);
}

/** El monto de hoy para un plan o una recarga por un método (con los descuentos del negocio). */
async function quoteToday(
  tx: Tx,
  t: Awaited<ReturnType<typeof tenantRow>>,
  input: { method: BillingMethod; plan: Plan; months: number; recharge: RechargePack | null },
  now: Date,
): Promise<Quote | null> {
  const rates = await latestRates(tx);
  return input.recharge
    ? quoteUsd(new Decimal(input.recharge.priceUsd), input.method, rates)
    : quote(
        input.plan,
        input.method,
        input.months,
        rates,
        "bcv_eur",
        founderDiscount(t, now),
        await leyendaPct(tx, t, now),
      );
}

/** El dueño eligió método: guarda la intención (reemplaza la anterior) y devuelve el monto. */
export async function startRenewal(
  tx: Tx,
  ref: { tenantId: string; phoneId: string },
  input: {
    method: BillingMethod;
    plan: PlanId;
    months: number;
    kind?: "plan" | "recharge";
    /** Recarga: "s" (+20) o "m" (+100). */
    rechargeId?: string;
  },
  now: Date,
): Promise<{ intent: RenewIntent; plan: Plan } | null> {
  const t = await tenantRow(tx, ref.tenantId);
  const recharge = input.kind === "recharge";
  const pack = rechargeById(input.rechargeId);
  // La recarga queda a nombre del plan actual; no cambia el plan ni la vigencia.
  const plan = planById(recharge ? t.plan : input.plan);
  const months = recharge ? 1 : clampMonths(input.months);
  const q = await quoteToday(
    tx,
    t,
    { method: input.method, plan, months, recharge: recharge ? pack : null },
    now,
  );
  if (!q) return null;
  const intent: RenewIntent = {
    plan: plan.id,
    months,
    method: input.method,
    amount: q.amount.toFixed(2),
    currency: q.currency,
    amountUsd: q.amountUsd.toFixed(2),
    rateKind: q.rateKind,
    rateValue: q.rateValue ? q.rateValue.toString() : null,
    kind: recharge ? "recharge" : "plan",
    ...(recharge ? { messages: pack.messages } : {}),
  };
  await tx
    .update(schema.pendingAction)
    .set({ status: "cancelled", resolvedAt: now })
    .where(
      and(
        eq(schema.pendingAction.phoneId, ref.phoneId),
        eq(schema.pendingAction.kind, "renew_plan"),
        eq(schema.pendingAction.status, "pending"),
      ),
    );
  await tx.insert(schema.pendingAction).values({
    tenantId: ref.tenantId,
    phoneId: ref.phoneId,
    kind: "renew_plan",
    payload: intent,
    expiresAt: new Date(now.getTime() + RENEW_TTL_MS),
  });
  return { intent, plan };
}

export type OpenRenewIntent = { id: string; intent: RenewIntent; createdAt: Date };

/**
 * 04/12: el pago móvil (Bs) de una intención pedida un día anterior (Caracas) se vuelve a
 * calcular con la tasa de hoy. null si es del mismo día, no es en Bs o no hay tasa.
 */
export async function requoteIntent(
  tx: Tx,
  tenantId: string,
  open: OpenRenewIntent,
  now: Date,
): Promise<{
  amount: Decimal;
  rateKind: RenewIntent["rateKind"];
  rateValue: string | null;
} | null> {
  const i = open.intent;
  if (i.currency !== "VES") return null;
  if (businessDateOf(open.createdAt) === businessDateOf(now)) return null;
  const t = await tenantRow(tx, tenantId);
  const recharge = i.kind === "recharge";
  const pack = recharge ? (RECHARGE_BY_MESSAGES.get(i.messages ?? -1) ?? rechargeById(null)) : null;
  const q = await quoteToday(
    tx,
    t,
    { method: i.method, plan: planById(i.plan), months: i.months, recharge: pack },
    now,
  );
  if (q?.currency !== "VES") return null;
  return {
    amount: new Decimal(q.amount.toFixed(2)),
    rateKind: q.rateKind,
    rateValue: q.rateValue ? q.rateValue.toString() : null,
  };
}

/** Los montos que valen para esta intención hoy: el que se le dio y, si es de ayer, el de hoy. */
export async function intentAmounts(
  tx: Tx,
  tenantId: string,
  open: OpenRenewIntent,
  now: Date,
): Promise<Decimal[]> {
  const today = await requoteIntent(tx, tenantId, open, now);
  return [new Decimal(open.intent.amount), ...(today ? [today.amount] : [])];
}

/** Guarda en la intención abierta la captura del comprobante (y la referencia leída). */
export async function saveRenewProof(
  tx: Tx,
  open: OpenRenewIntent,
  proof: NonNullable<RenewIntent["proof"]>,
): Promise<void> {
  await tx
    .update(schema.pendingAction)
    .set({ payload: { ...open.intent, proof } })
    .where(eq(schema.pendingAction.id, open.id));
}

/** La intención de pago vigente del teléfono, si la hay. */
export async function currentRenewIntent(
  tx: Tx,
  phoneId: string,
  now: Date,
): Promise<OpenRenewIntent | null> {
  const [row] = await tx
    .select()
    .from(schema.pendingAction)
    .where(
      and(
        eq(schema.pendingAction.phoneId, phoneId),
        eq(schema.pendingAction.kind, "renew_plan"),
        eq(schema.pendingAction.status, "pending"),
        gte(schema.pendingAction.expiresAt, now),
      ),
    )
    .orderBy(desc(schema.pendingAction.createdAt))
    .limit(1);
  if (!row) return null;
  const parsed = RenewIntent.safeParse(row.payload);
  return parsed.success ? { id: row.id, intent: parsed.data, createdAt: row.createdAt } : null;
}

const REF_KEYWORD =
  /(?:ref(?:erencia)?|n[uú]mero de (?:operaci[oó]n|confirmaci[oó]n|referencia)|confirmaci[oó]n|operaci[oó]n|comprobante|order id|id de orden)\s*[.:#nº°-]*\s*([a-z0-9-]{4,30})/i;
const PAID = /\b(pagu[eé]|ya pag|transfer[ií]|hice el pago|realic[eé] el pago)/i;
const MONEY = /(\$|\bbs\b|bol[ií]var|d[oó]lar|usd|usdt|euro)/i;

/**
 * La referencia de un pago en un mensaje: "ref 123456", "referencia: 0001234", "número de
 * confirmación JPM99ABC12". Con una intención de pago abierta también valen "ya pagué, 12345678"
 * (6 dígitos o más, sin moneda) y un mensaje que es solo el número. "Pagué 1500 bs de luz" es un
 * gasto, no una referencia.
 */
export function extractReference(text: string, hasIntent: boolean): string | null {
  const t = text.trim();
  const kw = REF_KEYWORD.exec(t);
  if (kw?.[1] && /\d/.test(kw[1])) return kw[1].toUpperCase();
  if (!hasIntent) return null;
  if (PAID.test(t) && !MONEY.test(t)) {
    const digits = /\b(\d{6,20})\b/.exec(t);
    if (digits?.[1]) return digits[1];
  }
  if (/^[#nº°.\s]*\d{4,20}\s*$/i.test(t)) return t.replace(/\D/g, "");
  return null;
}

export type RenewReport =
  | { kind: "reported"; intent: RenewIntent; plan: Plan; reference: string; paymentId: string }
  | { kind: "too_many" }
  | { kind: "no_intent" };

/**
 * Reporta el pago con la referencia. Usa la intención abierta; sin ella, con `method` arma una
 * con el plan actual por un mes. Sin intención ni método devuelve `no_intent` (pedir el método).
 */
export async function reportRenewal(
  tx: Tx,
  ref: { tenantId: string; phoneId: string },
  reference: string,
  now: Date,
  method: BillingMethod | null = null,
): Promise<RenewReport> {
  let open = await currentRenewIntent(tx, ref.phoneId, now);
  if (!open && method) {
    const t = await tenantRow(tx, ref.tenantId);
    await startRenewal(tx, ref, { method, plan: planById(t.plan).id, months: 1 }, now);
    open = await currentRenewIntent(tx, ref.phoneId, now);
  }
  if (!open) return { kind: "no_intent" };
  // 04/12: reportado al día siguiente de pedir los datos, el pago móvil va con el monto de hoy y
  // el de ayer queda como alternativo (en /admin vale cualquiera de los dos, ±2 %).
  const today = await requoteIntent(tx, ref.tenantId, open, now);
  const asked = new Decimal(open.intent.amount);
  const i: RenewIntent = today
    ? {
        ...open.intent,
        amount: today.amount.toFixed(2),
        rateKind: today.rateKind,
        rateValue: today.rateValue,
      }
    : open.intent;
  const altAmount = today && !today.amount.eq(asked) ? asked : null;
  let paymentId: string;
  try {
    ({ paymentId } = await reportPayment(
      tx,
      {
        tenantId: ref.tenantId,
        plan: i.plan,
        months: i.months,
        method: i.method,
        amount: new Decimal(i.amount),
        currency: i.currency,
        rateKind: i.rateKind,
        rateValue: i.rateValue ? new Decimal(i.rateValue) : null,
        amountUsd: new Decimal(i.amountUsd),
        reference: reference.slice(0, 60),
        notes: i.kind === "recharge" ? "Recarga reportada por WhatsApp" : "Reportado por WhatsApp",
        kind: i.kind,
        extraMessages: i.kind === "recharge" ? (i.messages ?? rechargeById(null).messages) : null,
        receiptAttachmentId: open.intent.proof?.attachmentId ?? null,
        altAmount,
      },
      { phoneId: ref.phoneId },
      now,
    ));
  } catch (err) {
    if (err instanceof TooManyPendingError) return { kind: "too_many" };
    throw err;
  }
  await tx
    .update(schema.pendingAction)
    .set({ status: "confirmed", resolvedAt: now })
    .where(eq(schema.pendingAction.id, open.id));
  return { kind: "reported", intent: i, plan: planById(i.plan), reference, paymentId };
}

/** Plan pedido por nombre ("pásame a negocio plus"); null si no se nombró uno válido. */
export function planFromName(name: string | null | undefined): PlanId | null {
  if (!name) return null;
  return PLANS.find((p) => p.id === name)?.id ?? null;
}

export type PaymentNotice = {
  paymentId: string;
  status: "approved" | "rejected";
  kind: "plan" | "recharge";
  /** Recarga: mensajes que suma. */
  extraMessages: number | null;
  plan: Plan;
  amount: string;
  currency: "VES" | "USD" | "USDT";
  reference: string | null;
  reason: string | null;
  paidUntil: Date | null;
  /** Teléfono del dueño, solo si escribió en las últimas 24 horas (ventana de servicio de Meta). */
  to: { phoneId: string; e164: string } | null;
  /** P4 (RW8a): líneas de regalos de este pago, para el mismo aviso; se marcan vistas al enviarse. */
  points: { id: string; kind: string; args: Record<string, unknown> }[];
};

/**
 * Pagos revisados que todavía no se avisaron (04/12). Solo se toman (se marcan avisados) si se
 * pueden avisar ya: con la ventana de 24 h del dueño abierta, para el aviso del housekeeping.
 * Con la ventana cerrada quedan pendientes y salen con la respuesta a su próximo mensaje, en el
 * mismo mensaje (ADR-014, `takeNoticesForReply`). Antes se marcaban igual y el aviso se perdía.
 */
export async function takePaymentNotices(
  tx: Tx,
  tenantId: string,
  now: Date,
): Promise<PaymentNotice[]> {
  const [owner] = await tx
    .select({ id: schema.phoneNumber.id, e164: schema.phoneNumber.e164 })
    .from(schema.phoneNumber)
    .where(
      and(
        eq(schema.phoneNumber.tenantId, tenantId),
        eq(schema.phoneNumber.role, "owner"),
        eq(schema.phoneNumber.status, "active"),
      ),
    )
    .limit(1);
  if (!owner?.e164) return [];
  // Ventana de servicio de Meta (US-202), con el mismo margen de 30 min que todo lo demás.
  if (!(await serviceWindow(tx, owner.id, now)).open) return [];
  return claimNotices(tx, tenantId, now, { phoneId: owner.id, e164: owner.e164 });
}

/**
 * Marca los avisos (solo los que nadie marcó antes) y los devuelve armados. También lo usa la
 * respuesta a un mensaje del dueño (04/12): un aviso que quedó pendiente con la ventana cerrada va
 * arriba de esa respuesta (dentro de un savepoint: si no entra, no se marca).
 */
export async function claimNotices(
  tx: Tx,
  tenantId: string,
  now: Date,
  to: PaymentNotice["to"],
  /** Solo los revisados antes de esto (la respuesta deja los recientes al housekeeping). */
  reviewedBefore: Date | null = null,
): Promise<PaymentNotice[]> {
  // Condicional: si el housekeeping y una respuesta los toman a la vez, solo uno los avisa.
  const claimed = await tx
    .update(schema.payment)
    .set({ notifiedAt: now })
    .where(
      and(
        eq(schema.payment.tenantId, tenantId),
        inArray(schema.payment.status, ["approved", "rejected"]),
        isNull(schema.payment.notifiedAt),
        ...(reviewedBefore ? [lt(schema.payment.reviewedAt, reviewedBefore)] : []),
      ),
    )
    .returning();
  if (claimed.length === 0) return [];
  const pays = claimed.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const t = await tenantRow(tx, tenantId);
  const points = await tx
    .select()
    .from(schema.pointsNotice)
    .where(
      and(
        eq(schema.pointsNotice.tenantId, tenantId),
        isNull(schema.pointsNotice.shownAt),
        inArray(schema.pointsNotice.kind, ["gift_paid", "leyenda_paid", "ref_month_paid"]),
      ),
    );
  return pays.map((p) => ({
    points:
      p.status === "approved"
        ? points
            .filter((n) => (n.args as { paymentId?: string }).paymentId === p.id)
            .map((n) => ({ id: n.id, kind: n.kind, args: n.args as Record<string, unknown> }))
        : [],
    paymentId: p.id,
    status: p.status as "approved" | "rejected",
    kind: p.kind === "recharge" ? "recharge" : "plan",
    extraMessages: p.extraMessages,
    plan: planById(p.plan),
    amount: p.amount,
    currency: p.currency as PaymentNotice["currency"],
    reference: p.reference,
    reason: p.status === "rejected" ? p.notes : null,
    paidUntil: p.status === "approved" ? t.paidUntil : null,
    to,
  }));
}
