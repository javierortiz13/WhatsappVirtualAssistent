import { and, type Db, eq, everyTenantId, gte, rows, schema, sql, withTenant } from "@caja/db";
import { businessDateOf, caracasInstant } from "../domain/dates";
import { formatMoney } from "../domain/money";
import { serviceWindow } from "../inbox/window";
import type { MetaClient } from "../whatsapp/client";
import type { AdminMailer } from "./admin-email";
import { planById } from "./plans";

/**
 * Aviso al administrador cuando un cliente reporta un pago (decisión del fundador, 06/11): hoy el
 * pago solo queda «por verificar» en /admin y nadie se entera. Cada minuto el worker mira los
 * pagos pendientes nuevos y le escribe al número del administrador desde el número de Rocco.
 *
 * - Ventana de 24 h abierta (el administrador le escribió a Rocco hace menos de 23,5 h): texto.
 * - Cerrada: la plantilla de utilidad, si está configurada y aprobada por Meta.
 * - Sin ninguna de las dos: no sale nada y se devuelve `no_window` (el worker lo manda a Sentry,
 *   solo la cuenta).
 *
 * El aviso no lleva el nombre del negocio, ni números de teléfono, ni la referencia: plan, meses,
 * método y monto, y el enlace a /admin, donde se ve todo. El número del administrador vive solo
 * en la variable del worker y nunca se imprime. El aviso no se guarda en la conversación del
 * administrador (no es una respuesta de Rocco y no debe verla el asistente).
 *
 * Correo de respaldo (pedido de la agencia, 04/12): si la ventana del administrador está cerrada,
 * si el WhatsApp falla o si no hay número configurado, sale un correo con Resend al correo del
 * administrador, con el mismo texto y el enlace a /admin/pagos. Antes, con la ventana cerrada y sin
 * plantilla, el aviso no salía (`no_window`) ni se reintentaba, y el pago se quedaba sin revisar.
 * Usa el mismo estado de «ya avisado» (un pago no se avisa dos veces) y los pagos de la misma
 * vuelta van en un solo correo. Tope: 20 correos por día de Caracas (el plan gratis de Resend da
 * 100 al día y los comparte con los enlaces de acceso al panel); un intento fallido también cuenta.
 *
 * Resumen de las 9:00 (Caracas): una vez al día, si hay pagos con más de 12 h sin revisar, «Hay N
 * pagos por verificar», por WhatsApp si la ventana está abierta y, si no (o si falla), por correo.
 */

export const ADMIN_ALERT_KEY = "admin_payment_alert";
/** Pagos ya avisados que se recuerdan: un reporte que tarda en confirmarse no se pierde ni se repite. */
const SEEN_MS = 30 * 60_000;
/** Como mucho estas líneas en un aviso; el resto va como «y N más». */
const MAX_LINES = 5;
/** Correos al administrador por día de Caracas (Resend gratis: 100 al día, compartidos). */
export const ADMIN_EMAIL_DAILY_CAP = 20;
export const ADMIN_EMAIL_SUBJECT = "Rocco: pago por verificar";

const METHOD_LABEL: Record<string, string> = {
  pago_movil: "Pago móvil",
  zelle: "Zelle",
  binance: "Binance",
};

type AlertState = {
  seen: { id: string; at: string }[];
  startedAt: string;
  /** Correos enviados (o intentados) el día de Caracas `day`. */
  email?: { day: string; count: number };
  /** Día de Caracas en que ya corrió el resumen de las 9:00. */
  digestDay?: string;
};

/** Hora de Caracas del resumen de pagos viejos. */
export const ADMIN_DIGEST_HOUR = 9;
/** Un pago «viejo» para el resumen: más de 12 h por verificar. */
export const ADMIN_DIGEST_AGE_MS = 12 * 3_600_000;

/** Resultado del correo: «skipped» cuando no hizo falta (el WhatsApp salió con la ventana abierta). */
export type EmailOutcome = "sent" | "failed" | "capped" | "off" | "skipped";

export type AlertPayment = {
  id: string;
  createdAt: Date;
  kind: string;
  plan: string;
  months: number;
  method: string;
  amount: string;
  currency: string;
  extraMessages: number | null;
};

export type PaymentAlertResult =
  | { status: "off" }
  | { status: "none" }
  | {
      /** WhatsApp: «off» si no está configurado. */
      status: "sent" | "no_window" | "failed" | "off";
      via: "text" | "template" | null;
      /** Correo: «capped» si ya salieron los 20 del día; «skipped» si no hizo falta. */
      email: EmailOutcome;
      newPayments: number;
      pending: number;
    };

/** Una línea por pago: «Plan Negocio · 1 mes · Pago móvil · Bs 1.234,56». */
export function paymentAlertLine(p: AlertPayment): string {
  const what =
    p.kind === "recharge"
      ? `Recarga de ${p.extraMessages ?? 100} mensajes`
      : `Plan ${planById(p.plan).name} · ${p.months} ${p.months === 1 ? "mes" : "meses"}`;
  // Binance llega en USDT: se muestra como dólares con la moneda al lado.
  const money =
    p.currency === "VES" || p.currency === "USD"
      ? formatMoney(p.amount, p.currency)
      : `${formatMoney(p.amount, "USD")} ${p.currency}`;
  return `${what} · ${METHOD_LABEL[p.method] ?? p.method} · ${money}`;
}

/** El texto del aviso (ventana abierta). */
export function paymentAlertText(
  fresh: AlertPayment[],
  pending: number,
  adminUrl: string,
  firstRun: boolean,
): string {
  const head = firstRun
    ? `Hay ${pending} ${pending === 1 ? "pago" : "pagos"} por verificar.`
    : fresh.length === 1
      ? "Nuevo pago por verificar:"
      : `${fresh.length} pagos nuevos por verificar:`;
  const lines = fresh.slice(0, MAX_LINES).map((p) => `• ${paymentAlertLine(p)}`);
  if (fresh.length > MAX_LINES) lines.push(`• y ${fresh.length - MAX_LINES} más`);
  const total = !firstRun && pending > fresh.length ? [`Por verificar en total: ${pending}.`] : [];
  return [head, ...lines, ...total, `Revísalos en ${adminUrl}`].join("\n");
}

/** El parámetro de la plantilla: una sola línea (Meta no acepta saltos de línea). */
export function paymentAlertParam(fresh: AlertPayment[]): string {
  const first = fresh[0];
  if (!first) return "";
  const more = fresh.length > 1 ? ` (y ${fresh.length - 1} más)` : "";
  return `${paymentAlertLine(first)}${more}`;
}

async function readState(db: Db): Promise<AlertState | null> {
  const [r] = await db
    .select({ value: schema.appSetting.value })
    .from(schema.appSetting)
    .where(eq(schema.appSetting.key, ADMIN_ALERT_KEY));
  return (r?.value as AlertState | undefined) ?? null;
}

async function saveState(db: Db, value: AlertState, now: Date): Promise<void> {
  await db
    .insert(schema.appSetting)
    .values({ key: ADMIN_ALERT_KEY, value, updatedAt: now, updatedBy: "aviso de pagos" })
    .onConflictDoUpdate({
      target: schema.appSetting.key,
      set: { value, updatedAt: now, updatedBy: "aviso de pagos" },
    });
}

/** Los pagos pendientes de todos los negocios (bajo RLS, uno a uno, como /admin). */
async function pendingPayments(db: Db, since: Date | null): Promise<AlertPayment[]> {
  const out: AlertPayment[] = [];
  const p = schema.payment;
  for (const id of await everyTenantId(db)) {
    const found = await withTenant(db, id, (tx) =>
      tx
        .select({
          id: p.id,
          createdAt: p.createdAt,
          kind: p.kind,
          plan: p.plan,
          months: p.months,
          method: p.method,
          amount: p.amount,
          currency: p.currency,
          extraMessages: p.extraMessages,
        })
        .from(p)
        .where(
          and(
            eq(p.tenantId, id),
            eq(p.status, "pending"),
            ...(since ? [gte(p.createdAt, since)] : []),
          ),
        ),
    );
    out.push(...found.map((r) => ({ ...r, amount: String(r.amount) })));
  }
  return out.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

async function pendingCount(db: Db): Promise<number> {
  return (await pendingPayments(db, null)).length;
}

/** ¿El administrador le escribió a Rocco hace menos de 23,5 h? */
async function adminWindowOpen(db: Db, e164: string, now: Date): Promise<boolean> {
  const [r] = rows<{ phone_id: string; tenant_id: string }>(
    await db.execute(sql`select phone_id, tenant_id from app.resolve_phone(${e164}, null)`),
  );
  if (!r) return false;
  const w = await withTenant(db, r.tenant_id, (tx) => serviceWindow(tx, r.phone_id, now));
  return w.open;
}

/** Toma un cupo de correo del día (lo anota en el estado). `false`: ya salieron los 20. */
function takeEmailSlot(state: AlertState, now: Date): boolean {
  const day = businessDateOf(now);
  const sentToday = state.email?.day === day ? state.email.count : 0;
  if (sentToday >= ADMIN_EMAIL_DAILY_CAP) return false;
  state.email = { day, count: sentToday + 1 };
  return true;
}

type WhatsAppOutcome = {
  status: "sent" | "no_window" | "failed" | "off";
  via: "text" | "template" | null;
};

/**
 * El correo de respaldo: solo si el WhatsApp no salió como texto en la ventana abierta. Se guarda
 * el cupo antes de enviar: un error de Resend no repite el correo cada minuto (va a Sentry).
 */
async function emailFallback(
  db: Db,
  state: AlertState,
  wa: WhatsAppOutcome,
  mailer: AdminMailer | null,
  text: string,
  now: Date,
): Promise<EmailOutcome> {
  if (wa.status === "sent" && wa.via === "text") return "skipped";
  if (!mailer) return "off";
  if (!takeEmailSlot(state, now)) return "capped";
  await saveState(db, state, now);
  return mailer.send({ subject: ADMIN_EMAIL_SUBJECT, text }).then(
    () => "sent" as const,
    () => "failed" as const,
  );
}

/**
 * Una vuelta (cada minuto). La primera vez que corre con un camino configurado avisa cuántos
 * pagos hay por verificar (si hay alguno); después, solo los nuevos.
 */
export async function runPaymentAlerts(
  db: Db,
  meta: MetaClient | null,
  opts: {
    /** Número del administrador (E.164, solo dígitos). Sin él, no hay aviso por WhatsApp. */
    adminE164: string | null;
    /** Plantilla de utilidad aprobada, para cuando la ventana está cerrada. */
    template: { name: string; language: string } | null;
    /** Correo al administrador (Resend), de respaldo. Sin él, no hay correo. */
    mailer?: AdminMailer | null;
    dashboardUrl: string;
    now: Date;
  },
): Promise<PaymentAlertResult> {
  const to = (meta && opts.adminE164?.replace(/\D/g, "")) || null;
  const mailer = opts.mailer ?? null;
  if (!to && !mailer) return { status: "off" };
  const now = opts.now;
  const state = await readState(db);
  const firstRun = state === null;
  const seenFrom = new Date(now.getTime() - SEEN_MS);
  const seen = new Set((state?.seen ?? []).map((s) => s.id));
  const recent = await pendingPayments(db, firstRun ? null : seenFrom);
  const fresh = recent.filter((p) => !seen.has(p.id));
  const keep = (list: AlertPayment[]) =>
    list
      .filter((p) => p.createdAt.getTime() >= seenFrom.getTime())
      .map((p) => ({ id: p.id, at: p.createdAt.toISOString() }));
  // Se recuerdan los avisados de los últimos 30 min (los de antes ya no entran en la consulta).
  const nextState: AlertState = {
    ...(state ?? {}),
    seen: [
      ...(state?.seen ?? []).filter((s) => new Date(s.at).getTime() >= seenFrom.getTime()),
      ...keep(fresh),
    ],
    startedAt: state?.startedAt ?? now.toISOString(),
  };
  if (!fresh.length) {
    if (firstRun) await saveState(db, nextState, now);
    return { status: "none" };
  }
  const pending = firstRun ? fresh.length : await pendingCount(db);
  const base = opts.dashboardUrl.replace(/\/$/, "");
  // Se guarda antes de enviar: un error de Meta no repite el aviso cada minuto (va a Sentry).
  await saveState(db, nextState, now);
  let wa: WhatsAppOutcome = { status: "off", via: null };
  if (to && meta) {
    try {
      if (await adminWindowOpen(db, to, now)) {
        await meta.sendText(to, paymentAlertText(fresh, pending, `${base}/admin`, firstRun));
        wa = { status: "sent", via: "text" };
      } else if (opts.template) {
        await meta.sendTemplate(to, opts.template.name, opts.template.language, [
          paymentAlertParam(fresh),
        ]);
        wa = { status: "sent", via: "template" };
      } else {
        wa = { status: "no_window", via: null };
      }
    } catch {
      wa = { status: "failed", via: null };
    }
  }
  const email = await emailFallback(
    db,
    nextState,
    wa,
    mailer,
    paymentAlertText(fresh, pending, `${base}/admin/pagos`, firstRun),
    now,
  );
  return { ...wa, email, newPayments: fresh.length, pending };
}

export type PaymentDigestResult =
  | { status: "off" | "early" | "done" | "none" }
  | {
      /** WhatsApp: «off» si no está configurado. */
      status: "sent" | "no_window" | "failed" | "off";
      via: "text" | null;
      email: EmailOutcome;
      /** Pagos con más de 12 h por verificar. */
      stale: number;
    };

/** El texto del resumen de las 9:00. */
export function paymentDigestText(stale: number, url: string): string {
  const n = stale === 1 ? "Hay 1 pago por verificar" : `Hay ${stale} pagos por verificar`;
  return [`${n} desde hace más de 12 h.`, `Revísalos en ${url}`].join("\n");
}

/**
 * Resumen diario (cada minuto se mira; corre una vez al día desde las 9:00 de Caracas): si hay
 * pagos con más de 12 h por verificar, un mensaje con cuántos. WhatsApp si la ventana está abierta;
 * si no, o si falla, correo (con el mismo tope del día). Sin plantilla: es un recordatorio, y el
 * aviso de cada pago ya la usa. Corre después de `runPaymentAlerts`, que deja el estado creado.
 */
export async function runPaymentDigest(
  db: Db,
  meta: MetaClient | null,
  opts: {
    adminE164: string | null;
    mailer?: AdminMailer | null;
    dashboardUrl: string;
    now: Date;
  },
): Promise<PaymentDigestResult> {
  const to = (meta && opts.adminE164?.replace(/\D/g, "")) || null;
  const mailer = opts.mailer ?? null;
  if (!to && !mailer) return { status: "off" };
  const now = opts.now;
  const today = businessDateOf(now);
  if (now.getTime() < caracasInstant(today, ADMIN_DIGEST_HOUR).getTime())
    return { status: "early" };
  const state = await readState(db);
  if (!state) return { status: "early" }; // la primera vuelta del aviso todavía no corrió
  if (state.digestDay === today) return { status: "done" };
  const cutoff = now.getTime() - ADMIN_DIGEST_AGE_MS;
  const stale = (await pendingPayments(db, null)).filter(
    (p) => p.createdAt.getTime() < cutoff,
  ).length;
  // Una vez al día, haya o no pagos viejos: se guarda antes de enviar.
  const next: AlertState = { ...state, digestDay: today };
  await saveState(db, next, now);
  if (!stale) return { status: "none" };
  const base = opts.dashboardUrl.replace(/\/$/, "");
  let wa: WhatsAppOutcome = { status: "off", via: null };
  if (to && meta) {
    try {
      if (await adminWindowOpen(db, to, now)) {
        await meta.sendText(to, paymentDigestText(stale, `${base}/admin/pagos`));
        wa = { status: "sent", via: "text" };
      } else wa = { status: "no_window", via: null };
    } catch {
      wa = { status: "failed", via: null };
    }
  }
  const email = await emailFallback(
    db,
    next,
    wa,
    mailer,
    paymentDigestText(stale, `${base}/admin/pagos`),
    now,
  );
  return { status: wa.status, via: wa.via === "text" ? "text" : null, email, stale };
}
