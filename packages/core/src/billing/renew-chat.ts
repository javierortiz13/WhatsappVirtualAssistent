import { eq, schema, type Tx } from "@caja/db";
import { businessDateOf } from "../domain/dates";
import { es, type Outbound } from "../render/index";
import { betaTrialStatus } from "./launch";
import { planCapStatus } from "./limits";
import { type PlanId, planById, RECHARGE, RECHARGES, rechargeById } from "./plans";
import type { BillingMethod, Quote } from "./pricing";
import {
  amountMatches,
  BILLING_METHODS,
  currentRenewIntent,
  extractReference,
  intentAmounts,
  type OpenRenewIntent,
  type PaymentDest,
  type PaymentNotice,
  type RenewIntent,
  rechargeQuotes,
  renewalOffer,
  reportRenewal,
  saveRenewProof,
  startRenewal,
} from "./renew";
import { trialSpend } from "./trial";

/**
 * Las respuestas del bot para renovar el plan (03/10). Las usan el router determinista (botones,
 * referencia, negocio suspendido) y la herramienta `renew_plan` del agente.
 */
export type RenewChatCtx = {
  tenantId: string;
  phoneId: string;
  now: Date;
  dest: PaymentDest;
  supportHint: string | null;
};

const view = (q: Quote | RenewIntent) => ({
  method: q.method,
  currency: q.currency,
  amount: q.amount,
  rateKind: q.rateKind,
  rateValue: q.rateValue,
});

/** Plan, vencimiento y montos con un botón por método. */
export async function renewOfferReply(
  tx: Tx,
  c: RenewChatCtx,
  opts: { plan?: PlanId | null; months?: number | null } = {},
): Promise<Outbound> {
  // Beta (0021): mientras dura la prueba, sin precios; solo lo que le queda.
  const beta = await betaTrialStatus(tx, c.tenantId, c.now);
  if (beta) return betaReply(beta);
  const o = await renewalOffer(tx, c.tenantId, c.now, c.dest, opts);
  return es.renewOffer({
    usage: await usageOf(tx, c.tenantId, c.now),
    planName: o.plan.name,
    planId: o.plan.id,
    fromPlanName: o.plan.id === o.currentPlanId ? null : planById(o.currentPlanId).name,
    stateKind: o.state.kind,
    endsAt: o.state.endsAt ? businessDateOf(o.state.endsAt) : null,
    daysLeft: o.state.daysLeft,
    months: o.months,
    quotes: o.quotes.map(view),
    supportHint: c.supportHint,
    founder: o.founder,
    leyendaPct: o.leyendaPct,
  });
}

function betaReply(b: NonNullable<Awaited<ReturnType<typeof betaTrialStatus>>>): Outbound {
  return es.betaTrial({
    endsAt: b.endsAt ? businessDateOf(b.endsAt) : null,
    daysLeft: b.daysLeft,
    used: b.messages,
    cap: b.messageCap,
  });
}

/** Mensajes usados y el tope: los de la prueba o los del mes del plan (con recargas). */
async function usageOf(
  tx: Tx,
  tenantId: string,
  now: Date,
): Promise<{ used: number; cap: number; trial: boolean } | null> {
  const [t] = await tx.select().from(schema.tenant).where(eq(schema.tenant.id, tenantId));
  if (!t) return null;
  if (t.status === "trial") {
    const s = await trialSpend(tx, t);
    return { used: Math.min(s.messages, s.messageCap), cap: s.messageCap, trial: true };
  }
  const cap = await planCapStatus(tx, t, now);
  return cap ? { used: Math.min(cap.used, cap.cap), cap: cap.cap, trial: false } : null;
}

/** "recargar" (0019, 07/10): las dos recargas con un botón cada una. */
export function rechargeOfferReply(c: RenewChatCtx): Outbound {
  return es.rechargeOffer({
    recharges: RECHARGES,
    supportHint: c.supportHint,
    hasMethods: BILLING_METHODS.some((m) => c.dest[m]),
  });
}

/** Eligió la recarga: monto por cada método y un botón por método. */
export async function rechargeMethodsReply(
  tx: Tx,
  c: RenewChatCtx,
  rechargeId: string,
): Promise<Outbound> {
  const beta = await betaTrialStatus(tx, c.tenantId, c.now);
  if (beta) return betaReply(beta);
  const pack = rechargeById(rechargeId);
  const quotes = await rechargeQuotes(tx, c.dest, pack);
  if (!quotes.length) return rechargeOfferReply(c);
  return es.rechargeMethods({ recharge: pack, quotes: quotes.map(view) });
}

/** Eligió método para la recarga: datos y monto; queda la intención esperando la referencia. */
export async function rechargePayToReply(
  tx: Tx,
  c: RenewChatCtx,
  method: BillingMethod,
  rechargeId: string | null = null,
): Promise<Outbound> {
  const beta = await betaTrialStatus(tx, c.tenantId, c.now);
  if (beta) return betaReply(beta);
  const dest = c.dest[method];
  if (!dest) return rechargeOfferReply(c);
  const pack = rechargeById(rechargeId);
  const r = await startRenewal(
    tx,
    c,
    { method, plan: "personal", months: 1, kind: "recharge", rechargeId: pack.id },
    c.now,
  );
  if (!r) return es.renewUnavailable(c.supportHint);
  return es.rechargePayTo({
    quote: view(r.intent),
    dest,
    messages: pack.messages,
    today: businessDateOf(c.now),
  });
}

/** Eligió método: datos de pago y monto exacto; queda la intención esperando la referencia. */
export async function renewPayToReply(
  tx: Tx,
  c: RenewChatCtx,
  input: { method: BillingMethod; plan: PlanId; months: number },
): Promise<Outbound> {
  const beta = await betaTrialStatus(tx, c.tenantId, c.now);
  if (beta) return betaReply(beta);
  const dest = c.dest[input.method];
  if (!dest) return renewOfferReply(tx, c, { plan: input.plan, months: input.months });
  const r = await startRenewal(tx, c, input, c.now);
  if (!r) return es.renewUnavailable(c.supportHint);
  return es.renewPayTo({
    quote: view(r.intent),
    dest,
    planName: r.plan.name,
    months: r.intent.months,
    today: businessDateOf(c.now),
  });
}

/** Llegó la referencia: reporta el pago o, sin método conocido, pregunta por dónde pagó. */
export async function renewReferenceReply(
  tx: Tx,
  c: RenewChatCtx,
  reference: string,
  method: BillingMethod | null = null,
): Promise<Outbound> {
  const r = await reportRenewal(tx, c, reference, c.now, method);
  if (r.kind === "too_many") return es.renewTooMany(c.supportHint);
  if (r.kind === "no_intent") {
    const methods = BILLING_METHODS.filter((m) => c.dest[m]);
    if (methods.length === 0) return renewOfferReply(tx, c);
    return es.renewWhichMethod(reference, methods);
  }
  if (r.intent.kind === "recharge")
    return es.rechargeReported({
      quote: view(r.intent),
      messages: r.intent.messages ?? rechargeById(null).messages,
      reference: r.reference,
    });
  return es.renewReported({
    quote: view(r.intent),
    planName: r.plan.name,
    months: r.intent.months,
    reference: r.reference,
  });
}

/** Si el mensaje trae la referencia de un pago (con intención abierta o "ref …"), la reporta. */
export async function maybeRenewReference(
  tx: Tx,
  c: RenewChatCtx,
  text: string,
): Promise<Outbound | null> {
  const open = await currentRenewIntent(tx, c.phoneId, c.now);
  const reference = extractReference(text, open !== null);
  if (!reference || !open) return null;
  return renewReferenceReply(tx, c, reference);
}

/**
 * 04/12: ¿la foto es el comprobante del pago abierto? Con una intención abierta, un comprobante
 * cuyo monto coincide (±2 %) con el que se le dio (o con el de hoy, si la pidió ayer) es el pago
 * del plan, no un gasto. Devuelve la intención si coincide.
 */
export async function matchRenewProof(
  tx: Tx,
  c: RenewChatCtx,
  read: { total: string; currency: "USD" | "VES" | "unknown" },
): Promise<OpenRenewIntent | null> {
  const open = await currentRenewIntent(tx, c.phoneId, c.now);
  if (!open || !/^\d+(\.\d+)?$/.test(read.total.trim())) return null;
  const want = open.intent.currency === "VES" ? "VES" : "USD";
  if (read.currency !== "unknown" && read.currency !== want) return null;
  const amounts = await intentAmounts(tx, c.tenantId, open, c.now);
  return amounts.some((a) => amountMatches(a, read.total.trim())) ? open : null;
}

/** Una referencia leída de la foto que se puede reportar tal cual («ref Y»); null si no. */
export function cleanProofReference(raw: string | null | undefined): string | null {
  const r = (raw ?? "").replace(/\s+/g, "").toUpperCase();
  return /^[A-Z0-9-]{4,30}$/.test(r) && /\d/.test(r) ? r : null;
}

/**
 * Guarda la captura (adjunto) y la referencia leída en la intención y responde: con referencia,
 * «¿Es el pago de tu plan?» con el botón; sin ella, que la escriba («ref 123456»), y al llegar se
 * reporta con la captura.
 */
export async function renewProofReply(
  tx: Tx,
  open: OpenRenewIntent,
  read: { total: string; reference: string | null | undefined; attachmentId: string | null },
): Promise<Outbound> {
  const reference = cleanProofReference(read.reference);
  await saveRenewProof(tx, open, { attachmentId: read.attachmentId, reference });
  if (!reference) return es.renewProofNoReference();
  return es.renewProofRead({ currency: open.intent.currency, total: read.total.trim(), reference });
}

/** Tocó «Sí, es mi pago»: se reporta igual que «ref Y», con la captura como adjunto del pago. */
export async function renewProofConfirmReply(tx: Tx, c: RenewChatCtx): Promise<Outbound> {
  const open = await currentRenewIntent(tx, c.phoneId, c.now);
  if (!open) return renewOfferReply(tx, c);
  const reference = open.intent.proof?.reference;
  if (!reference) return es.renewProofNoReference();
  return renewReferenceReply(tx, c, reference);
}

/** El aviso de pago verificado o no verificado (housekeeping, o arriba de la respuesta, 04/12). */
export function paymentNoticeOutbound(n: PaymentNotice, supportHint: string | null): Outbound {
  if (n.status === "approved")
    return n.kind === "recharge"
      ? es.rechargeVerified(n.extraMessages ?? RECHARGE.messages)
      : es.paymentVerified(n.plan.name, n.paidUntil ? businessDateOf(n.paidUntil) : null);
  return es.paymentRejected({ reference: n.reference, reason: n.reason, supportHint });
}

/** Palabras con las que un negocio suspendido pide renovar (sin LLM). */
export const RENEW_WORDS =
  /(renov|\bpag(ar|o|ue|ué)\b|\bplan\b|suscrip|precio|cu[aá]nto cuesta|activar|reactivar)/i;

/** "recargar", "quiero una recarga", "más mensajes" (sin LLM). */
export const RECHARGE_WORDS = /(\brecarg|m[aá]s mensajes|comprar mensajes)/i;
