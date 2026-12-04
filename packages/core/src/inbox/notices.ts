import { type Db, eq, everyTenantId, inArray, schema, withTenant } from "@caja/db";
import { takePaymentNotices } from "../billing/renew";
import { paymentNoticeOutbound } from "../billing/renew-chat";
import type { RetentionNotice } from "../billing/retention";
import { businessDateOf } from "../domain/dates";
import { type Logger, maskPhone, silentLogger } from "../log";
import { es } from "../render/index";
import { LIMITS, type MetaClient } from "../whatsapp/client";

import { sendOutbound } from "./process";
import { windowOpenAt } from "./window";

/**
 * Avisos de "pago verificado" o "no verificado" por WhatsApp (03/10). Corre en el housekeeping:
 * si el dueño le habló al bot en las últimas 24 horas, toma los pagos revisados sin aviso, los
 * marca y le escribe. Con la ventana cerrada (Meta exige plantilla) quedan pendientes (04/12) y
 * salen arriba de la respuesta a su próximo mensaje; mientras, el estado se ve en "Mi plan".
 */
export async function sendPaymentNotices(
  db: Db,
  meta: MetaClient | null,
  opts: {
    now: Date;
    supportHint: string | null;
    privacyContact?: string | undefined;
    log?: Logger;
  },
): Promise<{ sent: number; skipped: number }> {
  const log = opts.log ?? silentLogger;
  let sent = 0;
  let skipped = 0;
  // Sin cliente de Meta no se toma nada: quedan para la respuesta al próximo mensaje.
  if (!meta) return { sent, skipped };
  for (const tenantId of await everyTenantId(db)) {
    try {
      // 1) Se marcan y se confirma en la base; 2) se envía fuera de la transacción. Así un fallo
      // al confirmar no repite el aviso cada 5 minutos (antes se enviaba dentro de la transacción).
      const notices = await withTenant(db, tenantId, (tx) =>
        takePaymentNotices(tx, tenantId, opts.now),
      );
      for (const n of notices) {
        if (!n.to) {
          skipped += 1;
          continue;
        }
        const base = paymentNoticeOutbound(n, opts.supportHint);
        // P4 (RW8a): los regalos de este pago van en el mismo aviso, si caben; si no, en la
        // próxima respuesta.
        const lines = n.points
          .map((p) => ({ id: p.id, line: es.noticeLine(p, opts.privacyContact ?? "") }))
          .filter((p): p is { id: string; line: string } => Boolean(p.line));
        const joined = lines.length
          ? `${base.body}\n\n${lines.map((l) => l.line).join("\n")}`
          : base.body;
        const withPoints =
          lines.length > 0 && joined.length <= LIMITS.textBody && base.type === "text";
        const out = withPoints ? { ...base, body: joined } : base;
        try {
          const r = await sendOutbound(meta, n.to.e164, out);
          const to = n.to;
          await withTenant(db, tenantId, (tx) =>
            tx.insert(schema.message).values({
              tenantId,
              phoneId: to.phoneId,
              direction: "out",
              kind: out.type,
              body: out.body,
              status: "ok",
              waMessageId: r.waMessageId,
              // Gasta el cupo del día (hábitos US-203, E-4); su envío no cambia.
              toolCalls: [{ name: "notice_payment", args: {} }],
            }),
          );
          if (withPoints)
            await withTenant(db, tenantId, (tx) =>
              tx
                .update(schema.pointsNotice)
                .set({ shownAt: opts.now })
                .where(
                  inArray(
                    schema.pointsNotice.id,
                    lines.map((l) => l.id),
                  ),
                ),
            );
          sent += 1;
        } catch (err) {
          // 04/12: el aviso llega siempre. Se desmarca: sale en la próxima vuelta o arriba de la
          // respuesta a su próximo mensaje; mientras, el dueño lo ve en "Mi plan".
          await withTenant(db, tenantId, (tx) =>
            tx
              .update(schema.payment)
              .set({ notifiedAt: null })
              .where(eq(schema.payment.id, n.paymentId)),
          );
          skipped += 1;
          log.warn(
            { err: err instanceof Error ? err.message : String(err), to: maskPhone(n.to.e164) },
            "aviso de pago no enviado",
          );
        }
      }
    } catch (err) {
      // Un negocio con error no frena los avisos de los demás.
      log.error({ err: err instanceof Error ? err.message : String(err) }, "avisos de pago");
    }
  }
  return { sent, skipped };
}

/**
 * Avisos de borrado por impago (0017, a los 60 y 83 días suspendido). Dentro de las 24 h desde el
 * último mensaje del dueño va texto libre; fuera, la plantilla de `template` si está configurada
 * ({{1}} negocio, {{2}} fecha); si no, se omite y el aviso queda en "Mi plan" del panel.
 */
export async function sendRetentionNotices(
  db: Db,
  meta: MetaClient | null,
  notices: RetentionNotice[],
  opts: {
    now: Date;
    dashboardUrl: string;
    template?: { name: string; language: string } | null;
    log?: Logger;
  },
): Promise<{ sent: number; skipped: number }> {
  const log = opts.log ?? silentLogger;
  let sent = 0;
  let skipped = 0;
  for (const n of notices) {
    const owner = n.owner;
    const inWindow = windowOpenAt(n.lastInboundAt, opts.now);
    if (!meta || !owner || (!inWindow && !opts.template)) {
      skipped += 1;
      continue;
    }
    try {
      const out = es.retentionNotice(n.tenantName, n.trashOn, opts.dashboardUrl);
      const r = inWindow
        ? await sendOutbound(meta, owner.e164, out)
        : await meta.sendTemplate(
            owner.e164,
            opts.template?.name ?? "",
            opts.template?.language ?? "es",
            [n.tenantName, businessDateOf(n.trashOn).split("-").reverse().join("/")],
          );
      await withTenant(db, n.tenantId, (tx) =>
        tx.insert(schema.message).values({
          tenantId: n.tenantId,
          phoneId: owner.phoneId,
          direction: "out",
          kind: inWindow ? out.type : "template",
          body: inWindow ? out.body : `plantilla ${opts.template?.name}`,
          status: "ok",
          waMessageId: r.waMessageId,
          toolCalls: [{ name: "notice_retention", args: {} }],
        }),
      );
      sent += 1;
    } catch (err) {
      skipped += 1;
      log.warn(
        { err: err instanceof Error ? err.message : String(err), to: maskPhone(owner.e164) },
        "aviso de borrado sin enviar",
      );
    }
  }
  return { sent, skipped };
}
