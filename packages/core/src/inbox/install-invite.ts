import { and, eq, gte, inArray, schema, sql, type Tx } from "@caja/db";
import { addDays, businessDateOf } from "../domain/dates";
import { habitSettings } from "../ledger/habits";
import { INSTALL_URL, installInviteLine } from "../render/es-VE";
import type { Outbound } from "../render/index";
import { LIMITS } from "../whatsapp/client";

/**
 * Invitación a instalar Rocco (A-0059, pendiente). Una sola vez por negocio, la primera vez que
 * Rocco le escribe al dueño en el día 1 o 2 después del registro (día de Caracas), dentro de la
 * ventana de 24 h: al final del mensaje de la mañana (M) o de la respuesta a un mensaje suyo.
 * Nunca encima de E3, de un pago ni de un error: espera el siguiente toque, siempre en los días
 * 1–2. Sin ventana en esos días no sale (nunca plantilla ni mensaje pagado). Con
 * `habits.installInvite` (y `xp`, por los +20 puntos). La marca `install_invite` dice que salió.
 *
 * «instalar», «app» o «descargar» (el mensaje entero) responden con el enlace; eso no cuenta como
 * la invitación.
 */
export const INSTALL_INVITE_MARK = "install_invite";
export { INSTALL_URL };

/** El mensaje entero, sin tildes ni signos: «instalar», «app», «descargar». */
export function isInstallAsk(text: string): boolean {
  const t = text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .trim()
    .replace(/\s+/g, " ");
  return ["instalar", "app", "descargar"].includes(t);
}

/** ¿Le toca la invitación ahora? Solo el día 1 o 2 desde el registro, una vez, al dueño. */
export async function installInviteDue(
  tx: Tx,
  c: { tenantId: string; phoneId: string; role: "owner" | "employee" },
  now: Date,
): Promise<boolean> {
  if (c.role !== "owner") return false;
  const flags = await habitSettings(tx);
  if (!flags.installInvite || !flags.xp) return false;
  const [t] = await tx
    .select({ createdAt: schema.tenant.createdAt, installed: schema.tenant.appInstalledAt })
    .from(schema.tenant)
    .where(eq(schema.tenant.id, c.tenantId));
  if (!t || t.installed) return false;
  const day0 = businessDateOf(t.createdAt);
  const today = businessDateOf(now);
  if (today !== addDays(day0, 1) && today !== addDays(day0, 2)) return false;
  const m = schema.message;
  const [sent] = await tx
    .select({ id: m.id })
    .from(m)
    .where(
      and(
        eq(m.tenantId, c.tenantId),
        eq(m.direction, "out"),
        inArray(m.status, ["ok", "unknown", "sending"]),
        sql`${m.toolCalls} @> ${JSON.stringify([{ name: INSTALL_INVITE_MARK }])}::jsonb`,
      ),
    )
    .limit(1);
  return !sent;
}

/** ¿Este turno tocó un pago (la intención de pagar el plan o un pago reportado)? */
export async function paymentTouched(
  tx: Tx,
  c: { tenantId: string; phoneId: string },
  since: Date,
): Promise<boolean> {
  const [intent] = await tx
    .select({ id: schema.pendingAction.id })
    .from(schema.pendingAction)
    .where(
      and(
        eq(schema.pendingAction.phoneId, c.phoneId),
        eq(schema.pendingAction.kind, "renew_plan"),
        gte(schema.pendingAction.createdAt, since),
      ),
    )
    .limit(1);
  if (intent) return true;
  const [paid] = await tx
    .select({ id: schema.payment.id })
    .from(schema.payment)
    .where(and(eq(schema.payment.tenantId, c.tenantId), gte(schema.payment.createdAt, since)))
    .limit(1);
  return Boolean(paid);
}

/** El mensaje con la invitación al final, si cabe (1.024 con botones, 4.096 en texto). */
export function withInstallInvite(out: Outbound): Outbound | null {
  if (out.type !== "text" && out.type !== "buttons" && out.type !== "list") return null;
  const body = `${out.body}\n\n${installInviteLine()}`;
  const max = out.type === "text" ? LIMITS.textBody : LIMITS.interactiveBody;
  return body.length <= max ? ({ ...out, body } as Outbound) : null;
}
