import {
  type AdminMailer,
  type AuthAdmin,
  bcvSource,
  bumpSignupCounts,
  cleanupErased,
  deliverReminders,
  dolarApiSource,
  type EmailOutcome,
  enforceBilling,
  errorText,
  expirePendingActions,
  type Logger,
  markWebhookEvent,
  type ObjectStore,
  type OverCap,
  type ProcessDeps,
  processInbound,
  purgeAbandonedSignups,
  purgeOldSenderHits,
  purgeOldTenantData,
  purgeOldWebhookPayloads,
  refreshRates,
  releaseStalePending,
  retentionSweep,
  runHabitNudges,
  runPaymentAlerts,
  runPaymentDigest,
  runPointsHousekeeping,
  runReengage,
  runScheduledReaskBatch,
  runScheduledSignupBatch,
  runSignupRescue,
  sendLifecycleNotices,
  sendPaymentNotices,
  sendRetentionNotices,
  sweepOrphanAttachments,
  type TrialCapped,
} from "@caja/core";
import { allTenantIds, type Db, withTenant } from "@caja/db";
import {
  cancelFailedFifoJobs,
  type PgBoss,
  PROCESS_MESSAGE_RETRY_LIMIT,
  type ProcessMessageJob,
  QUEUES,
} from "@caja/db/queue";

/**
 * Registro de handlers y cron del worker. Separado de `index.ts` para poder probarlo.
 * Cron en hora de Caracas: el BCV publica entre 15:00 y 18:00 en días hábiles; se consulta cada
 * 30 minutos entre 15:00 y 20:00, y una vez a las 08:00 por si algo falló.
 */
/** Cola del autoguardado de 0022, ya retirada: se da de baja su cron al arrancar. */
const RETIRED_AUTO_SAVE_QUEUE = "auto-save-drafts";

export const CRON = {
  ratesAfternoon: "*/30 15-20 * * 1-5",
  ratesMorning: "0 8 * * *",
  housekeeping: "*/5 * * * *",
  reminders: "* * * * *",
  signupReminders: "*/5 * * * *",
  habitNudges: "0 20 * * *",
  /** El de las 8 pm adelantado para quien su ventana de 24 h cierra antes (opción A, 07/11). */
  habitNudgesEarly: "*/5 18-19 * * *",
  signupBatch: "*/5 10 * * 2-4",
  adminAlerts: "* * * * *",
  /** Retención E1–E3: el recordatorio a su hora (Caracas, como `habitNudges`). */
  reengage: "*/5 8-20 * * *",
} as const;

export async function registerJobs(opts: {
  boss: PgBoss;
  db: Db;
  deps: ProcessDeps;
  store?: ObjectStore | null;
  log: Logger;
  concurrency: number;
  /** Número de la plataforma desde el que salen los avisos de pago verificado. */
  platformPhoneNumberId?: string;
  /** Se llama con cada error de un handler antes de relanzarlo (Sentry en producción). */
  /** `final`: el último intento de un mensaje entrante (se queda sin respuesta). */
  onError?: (err: unknown, queue: string, final?: boolean) => void;
  /** Negocios que pasaron el límite de mensajes del plan este mes (una vez por mes cada uno). */
  onOverCap?: (items: OverCap[]) => void;
  onTrialCapped?: (items: TrialCapped[]) => void;
  /** Borra de Supabase Auth a los usuarios del panel de un negocio borrado (0017). */
  authAdmin?: AuthAdmin | null;
  /** Plantilla para los avisos de borrado por impago fuera de las 24 h. */
  retentionTemplate?: { name: string; language: string } | null;
  /** Plantilla del registro sin terminar, para el recordatorio (A) como plantilla. */
  signupTemplate?: { name: string; language: string } | null;
  /** El lote programado desde /admin: la plantilla con su cuenta (para S6) y la tarifa. */
  signupBatch?: {
    template: { name: string; language: string; wabaId: string | null };
    rateUsd: number;
  } | null;
  /**
   * Aviso al administrador de cada pago reportado: su número (solo en la variable del worker,
   * nunca en el log) y la plantilla de utilidad para cuando su ventana de 24 h está cerrada.
   */
  adminAlert?: {
    e164: string | null;
    template: { name: string; language: string } | null;
    /** Correo al administrador con Resend (19/11). Sin él, solo WhatsApp. */
    mailer: AdminMailer | null;
    dashboardUrl: string;
  } | null;
  /** Aviso a Sentry (solo la cuenta) cuando un pago no se pudo avisar por ningún camino. */
  onPaymentAlertMissed?: (r: { status: string; newPayments: number }) => void;
  /** Aviso a Sentry (solo la cuenta) cuando el correo del pago falló o llegó al tope del día. */
  onPaymentEmailMissed?: (r: { email: "failed" | "capped"; newPayments: number }) => void;
  /**
   * Retención E1 (A-0051): la plantilla con su cuenta (para leer la calidad), el tope del mes
   * (sin él no sale ninguna) y la tarifa.
   */
  reengage?: {
    template: { name: string; language: string; wabaId: string | null } | null;
    capUsd: number | null;
    rateUsd: number;
    cadenceTemplates?: {
      d1: string;
      d2: string;
      d3: string;
      language: string;
      wabaId: string | null;
    } | null;
  } | null;
  /** E3-t (A-0053): la plantilla que pregunta. Sin ella, el lote programado no corre. */
  reaskTemplate?: { name: string; language: string; wabaId: string | null } | null;
  /** Avisos a Sentry de E1 (sin datos): el tope del mes o una plantilla retenida por calidad. */
  onReengageAlert?: (r: {
    kind: "cap_reached" | "held";
    monthTemplates?: number;
    capUsd?: number;
  }) => void;
}) {
  const { boss, db, deps, log } = opts;
  const guarded =
    <T>(queue: string, fn: (jobs: T[]) => Promise<void>) =>
    async (jobs: T[]) => {
      try {
        await fn(jobs);
      } catch (err) {
        log.error({ queue, err: err instanceof Error ? err.message : String(err) }, "job falló");
        opts.onError?.(err, queue);
        throw err;
      }
    };

  await boss.work<ProcessMessageJob>(
    QUEUES.processMessage,
    { batchSize: 1, pollingIntervalSeconds: 1, localConcurrency: opts.concurrency },
    guarded(QUEUES.processMessage, async (jobs) => {
      for (const job of jobs) {
        const started = Date.now();
        try {
          const outcome = await processInbound(deps, job.data);
          log.info(
            { jobId: job.id, outcome, ms: Date.now() - started, retry: job.retryCount },
            "job procesado",
          );
        } catch (err) {
          if (job.retryCount < PROCESS_MESSAGE_RETRY_LIMIT) throw err;
          // Último intento: en `failed` bloquearía para siempre la cola FIFO de este teléfono.
          // Se cierra el job, se marca el evento y se avisa; el mensaje no se responde.
          const message = errorText(err);
          log.error(
            { jobId: job.id, retry: job.retryCount, err: message },
            "job agotó los reintentos; se cierra para no bloquear el teléfono",
          );
          opts.onError?.(err, QUEUES.processMessage, true);
          await markWebhookEvent(db, job.data.webhookEventId, "failed", message.slice(0, 500));
        }
      }
    }),
  );

  await boss.work(
    QUEUES.fetchBcvRate,
    { batchSize: 1, pollingIntervalSeconds: 5 },
    guarded(QUEUES.fetchBcvRate, async () => {
      const result = await refreshRates({ db, sources: [bcvSource(), dolarApiSource()], log });
      if (!result.source) throw new Error(`tasa BCV: ${result.errors.join(" | ")}`);
    }),
  );

  await boss.work(
    QUEUES.housekeeping,
    { batchSize: 1, pollingIntervalSeconds: 5 },
    guarded(QUEUES.housekeeping, async () => {
      // Las tablas de negocio tienen RLS: el mantenimiento recorre los tenants uno a uno.
      const now = new Date();
      let expired = 0;
      let swept = 0;
      const purged = {
        texts: 0,
        drafts: 0,
        photos: 0,
        reminders: 0,
        events: 0,
        signupsDeleted: 0,
        signupsKept: 0,
        senderHits: 0,
      };
      let tenants: string[] = [];
      try {
        tenants = await allTenantIds(db);
      } catch (err) {
        log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "housekeeping: ¿falta la migración 0004?",
        );
      }
      for (const tenantId of tenants) {
        await withTenant(db, tenantId, async (tx) => {
          expired += await expirePendingActions(tx, now);
          swept += await sweepOrphanAttachments(
            tx,
            opts.store ?? null,
            tenantId,
            now,
            undefined,
            log,
          );
        });
        // Conservación (/privacidad): texto de los mensajes a los 90 días, fotos a los 12 meses.
        // Aparte, para que un fallo aquí no deshaga lo anterior.
        try {
          const p = await withTenant(db, tenantId, (tx) =>
            purgeOldTenantData(tx, opts.store ?? null, tenantId, now, log),
          );
          purged.texts += p.texts;
          purged.drafts += p.drafts;
          purged.photos += p.photos;
          purged.reminders += p.reminders;
        } catch (err) {
          log.error(
            { tenantId, err: err instanceof Error ? err.message : String(err) },
            "conservación: no se pudo purgar",
          );
        }
      }
      if (expired > 0) log.info({ expired }, "borradores vencidos");
      if (swept > 0) log.info({ swept }, "fotos provisionales borradas");
      try {
        purged.events = await purgeOldWebhookPayloads(db, now);
      } catch (err) {
        log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "conservación: eventos del webhook",
        );
      }
      // Registros sin terminar a los 90 días (US-AD-05, 3A): con marca queda solo el número.
      try {
        const sg = await purgeAbandonedSignups(db, now);
        purged.signupsDeleted = sg.deleted;
        purged.signupsKept = sg.kept;
        await bumpSignupCounts(db, now, { purge_deleted: sg.deleted, purge_kept: sg.kept });
      } catch (err) {
        log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "conservación: registros sin terminar",
        );
      }
      // F-8: contadores de mensajes por número de más de un día.
      try {
        purged.senderHits = await purgeOldSenderHits(db, now);
      } catch (err) {
        log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "conservación: contadores de desconocidos",
        );
      }
      // Solo conteos: nunca un número ni un id.
      if (Object.values(purged).some((n) => n > 0))
        log.info(purged, "conservación: datos viejos borrados");
      // Jobs vencidos por tiempo que quedaron en `failed`: desbloquear el teléfono.
      const stuck = await cancelFailedFifoJobs(db);
      for (const s of stuck) {
        if (s.webhookEventId)
          await markWebhookEvent(
            db,
            s.webhookEventId,
            "failed",
            "job vencido o fallido; cancelado",
          );
      }
      if (stuck.length > 0) log.warn({ jobs: stuck.map((s) => s.jobId) }, "jobs FIFO cancelados");
      // Cobros: suspender vencidos (prueba o pago + 3 días de gracia) y avisar límites pasados.
      try {
        const billing = await enforceBilling(db, now);
        if (billing.suspended.length)
          log.warn({ tenants: billing.suspended }, "negocios suspendidos por plan vencido");
        if (billing.errors.length)
          log.error({ errors: billing.errors }, "cobros: negocios con error");
        if (billing.overCap.length) {
          log.warn({ overCap: billing.overCap }, "negocios sobre el límite de mensajes del plan");
          opts.onOverCap?.(billing.overCap);
        }
        if (billing.trialCapped.length) {
          log.warn({ trialCapped: billing.trialCapped }, "pruebas que llegaron a su tope de gasto");
          opts.onTrialCapped?.(billing.trialCapped);
        }
      } catch (err) {
        log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "cobros: ¿falta la migración 0007?",
        );
      }
      // Retención (0017): avisos de impago, papelera a los 90 días, borrado al vencer la papelera.
      try {
        const sweep = await retentionSweep(db, now, {
          store: opts.store ?? null,
          auth: opts.authAdmin ?? null,
          log,
        });
        if (sweep.purged.length || sweep.trashed.length)
          log.warn({ purged: sweep.purged, trashed: sweep.trashed }, "retención de datos");
        if (sweep.errors.length)
          log.error({ errors: sweep.errors }, "retención: negocios con error");
        if (sweep.notices.length) {
          const meta = opts.platformPhoneNumberId ? deps.metaFor(opts.platformPhoneNumberId) : null;
          const r = await sendRetentionNotices(db, meta, sweep.notices, {
            now,
            dashboardUrl: deps.config.dashboardUrl,
            template: opts.retentionTemplate ?? null,
            log,
          });
          log.info(r, "avisos de borrado por impago");
        }
      } catch (err) {
        log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "retención: ¿falta la migración 0017?",
        );
      }
      // Números del panel sin verificar en 48 h: se liberan con su negocio vacío (seguridad F2).
      try {
        const released = await releaseStalePending(db);
        for (const r of released)
          await cleanupErased(r, { store: opts.store ?? null, auth: opts.authAdmin ?? null, log });
        if (released.length)
          log.warn({ tenants: released.map((r) => r.tenantId) }, "números pendientes liberados");
      } catch (err) {
        log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "números pendientes: ¿falta la migración 0027?",
        );
      }
      // Puntos (P4, solo con `habits.xp`): la entrega del día 1 y la sincronización diaria.
      try {
        const p = await runPointsHousekeeping(db, now, log);
        if (p.released || p.synced) log.info(p, "puntos");
      } catch (err) {
        log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "puntos: ¿falta la migración 0035?",
        );
      }
      // Pagos revisados en la consola: avisar al dueño por WhatsApp (si escribió en 24 h).
      try {
        const meta = opts.platformPhoneNumberId ? deps.metaFor(opts.platformPhoneNumberId) : null;
        const notices = await sendPaymentNotices(db, meta, {
          now,
          supportHint: deps.config.supportHint,
          privacyContact: deps.config.privacyContact,
          log,
        });
        if (notices.sent || notices.skipped) log.info(notices, "avisos de pago");
      } catch (err) {
        log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "avisos de pago: ¿falta la migración 0011?",
        );
      }
      // Prueba gratis (0019): encuesta de precio, resumen de valor y aviso de fin con precios.
      try {
        const meta = opts.platformPhoneNumberId ? deps.metaFor(opts.platformPhoneNumberId) : null;
        const life = await sendLifecycleNotices(db, meta, {
          now,
          log,
          dest: deps.config.paymentDest ?? {},
          supportHint: deps.config.supportHint,
        });
        if (life.survey || life.value || life.trialEnd || life.failed)
          log.info(life, "avisos de la prueba");
      } catch (err) {
        log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "avisos de la prueba: ¿falta la migración 0019?",
        );
      }
    }),
  );

  // Recordatorios (hábitos P3): cada minuto. Sin el interruptor `habits.reminders`, no hace nada.
  await boss.work(
    QUEUES.reminders,
    { batchSize: 1, pollingIntervalSeconds: 5 },
    guarded(QUEUES.reminders, async () => {
      const meta = opts.platformPhoneNumberId ? deps.metaFor(opts.platformPhoneNumberId) : null;
      const r = await deliverReminders(db, meta, { now: new Date(), log });
      // Solo cuentas: el texto de un recordatorio nunca va al log (F3-4 (5)).
      if (r.a || r.b || r.expired || r.failed) log.info(r, "recordatorios");
    }),
  );

  // Recordatorio del registro (A): cada 5 min. Sin `signup_rescue.inWindow`, no hace nada.
  await boss.work(
    QUEUES.signupReminders,
    { batchSize: 1, pollingIntervalSeconds: 10 },
    guarded(QUEUES.signupReminders, async () => {
      const meta = opts.platformPhoneNumberId ? deps.metaFor(opts.platformPhoneNumberId) : null;
      const r = await runSignupRescue(db, meta, {
        now: new Date(),
        log,
        template: opts.signupTemplate ?? null,
      });
      // Solo cuentas: ni nombres ni números.
      if (r.sent || r.holdout || r.failed) log.info(r, "registro: recordatorios");
    }),
  );

  // Lote de la plantilla del registro programado desde /admin (A-0031): sin uno programado, no
  // hace nada. La corrida entera va dentro de este job.
  await boss.work(
    QUEUES.signupBatch,
    { batchSize: 1, pollingIntervalSeconds: 10 },
    guarded(QUEUES.signupBatch, async () => {
      const meta = opts.platformPhoneNumberId ? deps.metaFor(opts.platformPhoneNumberId) : null;
      if (!meta) return;
      if (opts.signupBatch) {
        const r = await runScheduledSignupBatch(db, meta, {
          template: opts.signupBatch.template,
          rateUsd: opts.signupBatch.rateUsd,
          now: () => new Date(),
          sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)),
          // Solo cuentas y códigos: ni números ni nombres.
          log: (line) => log.info({}, `registro: lote · ${line}`),
        });
        if (r.ran || r.why === "missed" || r.why === "cut")
          log.info(r, "registro: lote programado");
      }
      // E3-t (A-0053): el lote de la pregunta por plantilla, en la misma franja; nunca el mismo
      // día que el del registro. Sin uno programado, no hace nada.
      const q = await runScheduledReaskBatch(db, meta, {
        template: opts.reaskTemplate ?? null,
        rateUsd: opts.reengage?.rateUsd ?? 0.074,
        now: () => new Date(),
        sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)),
        log: (line) => log.info({}, `E3-t: lote · ${line}`),
      });
      if (q.ran || q.why === "missed" || q.why === "cut" || q.why === "no_template")
        log.info(q, "E3-t: lote programado");
    }),
  );

  // Aviso al administrador de los pagos reportados (06/11), con correo de respaldo (04/12) y el
  // resumen de las 9:00 de los pagos con más de 12 h. Sin número ni correo, no hace nada.
  await boss.work(
    QUEUES.adminAlerts,
    { batchSize: 1, pollingIntervalSeconds: 10 },
    guarded(QUEUES.adminAlerts, async () => {
      const meta = opts.platformPhoneNumberId ? deps.metaFor(opts.platformPhoneNumberId) : null;
      if (!opts.adminAlert) return;
      const a = opts.adminAlert;
      const now = new Date();
      // Solo cuentas: ni el número ni el correo del administrador, ni datos del pago.
      const report = (
        what: string,
        r: { status: string; email: EmailOutcome },
        count: number,
      ): void => {
        const delivered = r.status === "sent" || r.email === "sent";
        if (delivered) log.info({ ...r, count }, `${what} al administrador`);
        if (r.email === "failed" || r.email === "capped") {
          log.warn({ ...r, count }, `${what} al administrador: el correo no salió`);
          opts.onPaymentEmailMissed?.({ email: r.email, newPayments: count });
        } else if (!delivered) {
          log.warn({ ...r, count }, `${what} al administrador: no salió`);
          opts.onPaymentAlertMissed?.({ status: r.status, newPayments: count });
        }
      };
      const r = await runPaymentAlerts(db, meta, {
        adminE164: a.e164,
        template: a.template,
        mailer: a.mailer,
        dashboardUrl: a.dashboardUrl,
        now,
      });
      if ("email" in r) report("aviso de pago", r, r.newPayments);
      const d = await runPaymentDigest(db, meta, {
        adminE164: a.e164,
        mailer: a.mailer,
        dashboardUrl: a.dashboardUrl,
        now,
      });
      if ("email" in d) report("resumen de pagos", d, d.stale);
    }),
  );

  // Aviso de racha (hábitos US-207): a las 8 pm. Sin `habits.nudge`, no hace nada.
  await boss.work(
    QUEUES.habitNudges,
    { batchSize: 1, pollingIntervalSeconds: 10 },
    guarded(QUEUES.habitNudges, async () => {
      const meta = opts.platformPhoneNumberId ? deps.metaFor(opts.platformPhoneNumberId) : null;
      const r = await runHabitNudges(db, meta, { now: new Date(), log });
      // Solo cuentas: ni números ni textos.
      if (r.sent || r.failed || r.paused || r.outside) log.info(r, "aviso de racha");
    }),
  );

  // Retención E1–E3 (A-0051): el recordatorio a su hora. Sin `habits.reengageAsk`, no hace nada.
  await boss.work(
    QUEUES.reengage,
    { batchSize: 1, pollingIntervalSeconds: 10 },
    guarded(QUEUES.reengage, async () => {
      const meta = opts.platformPhoneNumberId ? deps.metaFor(opts.platformPhoneNumberId) : null;
      const r = await runReengage(db, meta, {
        now: new Date(),
        log,
        template: opts.reengage?.template ?? null,
        capUsd: opts.reengage?.capUsd ?? null,
        rateUsd: opts.reengage?.rateUsd ?? 0.074,
        cadenceTemplates: opts.reengage?.cadenceTemplates ?? null,
        onCapReached: (c) => opts.onReengageAlert?.({ kind: "cap_reached", ...c }),
        onHeld: () => opts.onReengageAlert?.({ kind: "held" }),
      });
      // Solo cuentas y códigos: ni números ni textos.
      if (r.text || r.templates || r.held || r.failed || r.paused || r.minutesUpdated)
        log.info(r, "recordatorio a su hora");
      const c = r.cadence;
      if (c && (Object.values(c.sent).some(Boolean) || c.held || c.failed || c.paused))
        log.info(c, "ritmo diario");
    }),
  );

  await boss.schedule(QUEUES.fetchBcvRate, CRON.ratesAfternoon, null, {
    tz: "America/Caracas",
    key: "afternoon",
  });
  await boss.schedule(QUEUES.fetchBcvRate, CRON.ratesMorning, null, {
    tz: "America/Caracas",
    key: "morning",
  });
  await boss.schedule(QUEUES.housekeeping, CRON.housekeeping, null, {
    tz: "America/Caracas",
    key: "every-5-min",
  });
  await boss.schedule(QUEUES.reminders, CRON.reminders, null, {
    tz: "America/Caracas",
    key: "every-minute",
  });
  await boss.schedule(QUEUES.signupReminders, CRON.signupReminders, null, {
    tz: "America/Caracas",
    key: "every-5-min",
  });
  await boss.schedule(QUEUES.signupBatch, CRON.signupBatch, null, {
    tz: "America/Caracas",
    key: "tue-thu-10",
  });
  await boss.schedule(QUEUES.adminAlerts, CRON.adminAlerts, null, {
    tz: "America/Caracas",
    key: "every-minute",
  });
  await boss.schedule(QUEUES.habitNudges, CRON.habitNudges, null, {
    tz: "America/Caracas",
    key: "daily-8pm",
  });
  await boss.schedule(QUEUES.habitNudges, CRON.habitNudgesEarly, null, {
    tz: "America/Caracas",
    key: "early-6-to-8pm",
  });
  await boss.schedule(QUEUES.reengage, CRON.reengage, null, {
    tz: "America/Caracas",
    key: "every-5-min-8-to-8pm",
  });
  // El autoguardado de cada minuto (0022) se reemplazó por el guardado al instante (0023).
  await boss.unschedule(RETIRED_AUTO_SAVE_QUEUE, "every-minute").catch(() => {});
}
