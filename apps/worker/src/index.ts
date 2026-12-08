import { readFile } from "node:fs/promises";
import {
  AnthropicLlmClient,
  createAgent,
  createBillReader,
  createReceiptReader,
  DeepgramClient,
  PIN_VIDEO_FILES,
  type ProcessDeps,
  ResendMailer,
  SupabaseAuthAdmin,
  SupabaseStorage,
  stubAgent,
  whatsapp,
} from "@caja/core";
import { createDb, rows, sql } from "@caja/db";
import { appRole } from "@caja/db/health";
import { createBoss, ensureQueues } from "@caja/db/queue";
import { loadEnv } from "./env";
import { registerJobs } from "./jobs";
import { createLogger } from "./logger";
import { captureError, initSentry, jobErrorContext, Sentry } from "./sentry";

/**
 * Proceso worker: pg-boss toma los jobs de `process-message` (uno a la vez por teléfono, en
 * orden) y los entrega en lotes al handler. Cada job se procesa de forma idempotente.
 */
async function main() {
  const env = loadEnv();
  const log = createLogger(env.LOG_LEVEL, env.NODE_ENV === "development");
  if (initSentry(env.SENTRY_DSN, env.NODE_ENV)) log.info({}, "sentry activo");
  const { db, close } = createDb(env.DATABASE_URL, { max: 3 });
  const [row] = rows<{ ok: number }>(await db.execute(sql`select 1 as ok`));
  if (row?.ok !== 1) throw new Error("la base no respondió");
  // Seguridad F6: con otro rol (o uno que se salta RLS) el aislamiento por negocio no corre.
  const role = await appRole(db);
  if (!role.ok) {
    log.error(
      { superuser: role.superuser, bypassRls: role.bypassRls, appRole: false },
      "la base no está con caja_app",
    );
    if (env.NODE_ENV === "production")
      throw new Error("rol de la base inseguro: el worker no arranca");
  }

  // Clave de Meta vencida o revocada (30/11): Rocco no puede responder a nadie. Aviso `fatal` con la
  // etiqueta de la alerta de Sentry que ya existe (`alert: inbound_failed`), uno cada 10 minutos
  // como mucho por proceso. Solo el código de Meta.
  let lastMetaAuthAlert = 0;
  const metaAuthAlert = (e: { status: number; code: number | null }) => {
    const now = Date.now();
    if (now - lastMetaAuthAlert < 10 * 60_000) return;
    lastMetaAuthAlert = now;
    log.error({ status: e.status, code: e.code }, "Meta rechazó la clave de acceso");
    Sentry.captureMessage(
      `Meta rechazó la clave de acceso (${e.code ?? e.status}): Rocco no puede responder`,
      { level: "fatal", tags: { alert: "inbound_failed", reason: "meta_auth" } },
    );
  };

  // Un cliente de Meta por número de la plataforma. Hoy uno (del entorno); ADR-001 revisado prevé N.
  const clients = new Map<string, whatsapp.MetaClient>([
    [
      env.META_PHONE_NUMBER_ID,
      new whatsapp.MetaClient({
        accessToken: env.META_ACCESS_TOKEN,
        phoneNumberId: env.META_PHONE_NUMBER_ID,
        graphVersion: env.META_GRAPH_VERSION,
        onAuthError: metaAuthAlert,
      }),
    ],
  ]);

  // Agente: Claude Sonnet 5.5 si hay clave; si no, el stub (todo fuera de alcance) para no romper.
  const [provider, model] = env.LLM_PRIMARY.split(":");
  const llm =
    env.ANTHROPIC_API_KEY && provider === "anthropic"
      ? new AnthropicLlmClient({
          apiKey: env.ANTHROPIC_API_KEY,
          cacheTtl: env.LLM_CACHE_TTL,
          ...(model ? { model } : {}),
        })
      : null;
  const agent = llm ? createAgent({ llm, log }) : stubAgent;
  // Fotos de facturas: el mismo modelo lee la imagen (ADR-007); el bucket guarda el respaldo.
  const vision = llm ? createReceiptReader(llm) : null;
  const bills = llm ? createBillReader(llm) : null;
  const store =
    env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
      ? new SupabaseStorage({
          url: env.SUPABASE_URL,
          serviceKey: env.SUPABASE_SERVICE_ROLE_KEY,
          bucket: env.STORAGE_BUCKET,
        })
      : null;
  if (!store) log.warn({}, "sin SUPABASE_SERVICE_ROLE_KEY: las fotos no se guardan como respaldo");
  if (agent === stubAgent)
    log.warn({ provider }, "sin LLM configurado: el agente responde fuera de alcance");

  // Voz a texto: Deepgram si hay clave; si no, las notas de voz responden "llegan pronto".
  const speech = env.DEEPGRAM_API_KEY
    ? new DeepgramClient({ apiKey: env.DEEPGRAM_API_KEY, language: env.DEEPGRAM_LANGUAGE })
    : null;
  if (!speech) log.warn({}, "sin DEEPGRAM_API_KEY: notas de voz desactivadas");

  const deps: ProcessDeps = {
    db,
    metaFor: (id) => clients.get(id) ?? null,
    agent,
    speech,
    vision,
    bills,
    store,
    log,
    // F01 «Fíjame» (A-0057): el video y la imagen viven en el repo (sha256 en assets/README).
    pinVideo: {
      load: async (kind) =>
        new Uint8Array(
          await readFile(new URL(`../assets/${PIN_VIDEO_FILES[kind].name}`, import.meta.url)),
        ),
    },
    config: {
      assistantName: env.ASSISTANT_NAME,
      dashboardUrl: env.DASHBOARD_URL,
      supportHint: env.SUPPORT_HINT ?? null,
      privacyContact: env.PRIVACY_CONTACT,
      privacyNoticeP4: env.PRIVACY_NOTICE_P4 === "1",
      privacyNoticeP4b: env.PRIVACY_NOTICE_P4B === "1",
      signupFastNumbers: (env.SIGNUP_FAST_NUMBERS ?? "")
        .split(",")
        .map((n) => n.replace(/\D/g, ""))
        .filter(Boolean),
      unknownReplyMax: 5,
      unknownReplyWindowMs: 60 * 60 * 1000,
      maxEventAgeMs: 12 * 60 * 60 * 1000,
      maxTextLength: 500,
      paymentDest: {
        pago_movil: env.PAYMENT_PAGO_MOVIL ?? null,
        zelle: env.PAYMENT_ZELLE ?? null,
        binance: env.PAYMENT_BINANCE ?? null,
      },
    },
  };

  const boss = createBoss(env.DATABASE_URL, "worker");
  boss.on("error", (err) => {
    log.error({ err: err.message }, "pg-boss");
    captureError(err, { source: "pg-boss" });
  });
  await boss.start();
  await ensureQueues(boss);

  // Correo de respaldo de pagos por verificar (04/12): solo con las dos variables.
  const adminMailer =
    env.ADMIN_ALERT_EMAIL && env.RESEND_API_KEY
      ? new ResendMailer({
          apiKey: env.RESEND_API_KEY,
          from: env.ADMIN_ALERT_EMAIL_FROM,
          to: env.ADMIN_ALERT_EMAIL,
        })
      : null;

  await registerJobs({
    boss,
    db,
    deps,
    store,
    log,
    concurrency: env.WORKER_CONCURRENCY,
    platformPhoneNumberId: env.META_PHONE_NUMBER_ID,
    // Borrado definitivo (0017): usuarios del panel que quedan sin negocio.
    authAdmin:
      env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
        ? new SupabaseAuthAdmin({
            url: env.SUPABASE_URL,
            serviceKey: env.SUPABASE_SERVICE_ROLE_KEY,
          })
        : null,
    retentionTemplate: env.META_RETENTION_TEMPLATE
      ? { name: env.META_RETENTION_TEMPLATE, language: env.META_TEMPLATE_LANGUAGE }
      : null,
    signupTemplate: env.META_SIGNUP_TEMPLATE
      ? { name: env.META_SIGNUP_TEMPLATE, language: env.META_TEMPLATE_LANGUAGE }
      : null,
    signupBatch: env.META_SIGNUP_TEMPLATE
      ? {
          template: {
            name: env.META_SIGNUP_TEMPLATE,
            language: env.META_TEMPLATE_LANGUAGE,
            wabaId: env.META_WABA_ID ?? null,
          },
          rateUsd: env.META_MARKETING_RATE_USD,
        }
      : null,
    // Retención E1 (A-0051): sin META_REENGAGE_MONTHLY_CAP_USD no sale ninguna plantilla.
    reengage: {
      template: {
        name: env.META_REENGAGE_TEMPLATE,
        language: env.META_TEMPLATE_LANGUAGE,
        wabaId: env.META_WABA_ID ?? null,
      },
      capUsd: env.META_REENGAGE_MONTHLY_CAP_USD ?? null,
      rateUsd: env.META_MARKETING_RATE_USD,
      // Ritmo diario v2 (A-0055): E1 d1/d2/d3.
      cadenceTemplates: {
        d1: env.META_REENGAGE_TEMPLATE_D1,
        d2: env.META_REENGAGE_TEMPLATE_D2,
        d3: env.META_REENGAGE_TEMPLATE_D3,
        language: env.META_TEMPLATE_LANGUAGE,
        wabaId: env.META_WABA_ID ?? null,
      },
    },
    reaskTemplate: env.META_REASK_TEMPLATE
      ? {
          name: env.META_REASK_TEMPLATE,
          language: env.META_TEMPLATE_LANGUAGE,
          wabaId: env.META_WABA_ID ?? null,
        }
      : null,
    // Sin números ni textos: solo cuántas y el tope.
    onReengageAlert: (r) =>
      Sentry.captureMessage(
        r.kind === "cap_reached"
          ? `Recordatorio E1: tope del mes alcanzado (${r.monthTemplates ?? 0} plantillas, tope $${r.capUsd ?? 0})`
          : "Recordatorio E1: Meta retuvo una plantilla por calidad; no salen más hoy",
        { level: "warning" },
      ),
    adminAlert:
      env.ADMIN_ALERT_WA || adminMailer
        ? {
            e164: env.ADMIN_ALERT_WA ?? null,
            template: env.META_ADMIN_ALERT_TEMPLATE
              ? { name: env.META_ADMIN_ALERT_TEMPLATE, language: env.META_TEMPLATE_LANGUAGE }
              : null,
            mailer: adminMailer,
            dashboardUrl: env.DASHBOARD_URL,
          }
        : null,
    // Sin el número ni datos del pago: solo cuántos y por qué no salió.
    onPaymentAlertMissed: (r) =>
      Sentry.captureMessage(
        r.status === "no_window"
          ? `Pago por verificar sin aviso: ventana de WhatsApp cerrada y sin correo (${r.newPayments})`
          : `Pago por verificar sin aviso: falló el WhatsApp y no hay correo (${r.newPayments})`,
        { level: "warning" },
      ),
    // Solo la cuenta: ni el correo ni el monto.
    onPaymentEmailMissed: (r) =>
      Sentry.captureMessage(
        r.email === "capped"
          ? `Pago por verificar sin correo: tope del día (${r.newPayments})`
          : `Pago por verificar sin correo: falló el envío (${r.newPayments})`,
        { level: "warning" },
      ),
    onError: (err, queue, final) => {
      const c = jobErrorContext(queue, final);
      captureError(err, c.tags, c.level);
    },
    // Aviso al administrador por Sentry (sin números ni mensajes): el bot sigue funcionando.
    onOverCap: (items) => {
      for (const i of items)
        Sentry.captureMessage(`Negocio sobre el límite del plan ${i.plan}: ${i.used}/${i.cap}`, {
          level: "warning",
          tags: { tenant: i.tenantId, plan: i.plan },
        });
    },
    // Prueba que llegó a su tope de gasto: el bot ya no registra; en /admin se le puede dar más.
    onTrialCapped: (items) => {
      for (const i of items)
        Sentry.captureMessage(
          `Prueba en el tope de gasto (${i.plan}): ${i.spentUsd}/${i.budgetUsd} USD`,
          { level: "warning", tags: { tenant: i.tenantId, plan: i.plan } },
        );
    },
  });

  log.info(
    {
      assistant: env.ASSISTANT_NAME,
      phoneNumberId: env.META_PHONE_NUMBER_ID,
      concurrency: env.WORKER_CONCURRENCY,
      // Railway expone el commit desplegado: permite ver de un vistazo qué versión corre.
      commit: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? "local",
      agent: agent === stubAgent ? "stub" : env.LLM_PRIMARY,
      speech: speech ? `${speech.provider}:${env.DEEPGRAM_LANGUAGE}` : "off",
      vision: vision ? vision.provider : "off",
      store: store ? `${store.provider}:${env.STORAGE_BUCKET}` : "off",
      // Solo si está encendido: nunca el correo.
      paymentEmail: adminMailer ? "on" : "off",
    },
    "worker listo",
  );

  const shutdown = async (signal: string) => {
    log.info({ signal }, "apagando");
    await boss.stop({ graceful: true, timeout: 20_000, close: true });
    await close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error(err);
  captureError(err, { source: "main" });
  process.exit(1);
});
