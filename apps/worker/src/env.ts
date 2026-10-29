import { loadNearestEnvFile } from "@caja/db";
import { z } from "zod";

/** Variables de entorno del worker, validadas al arrancar. Falla rápido si falta algo. */
const Env = z.object({
  DATABASE_URL: z.string().min(1),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error"]).default("info"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  ASSISTANT_NAME: z.string().default("Rocco"),
  DASHBOARD_URL: z.string().url().default("http://localhost:3000"),
  SUPPORT_HINT: z.string().optional(),
  /** Correo de privacidad (D11, US-211): el de /privacidad, para H13d-tag. Mismo valor que en Vercel. */
  PRIVACY_CONTACT: z.string().email().default("privacidad@caja.jpsoftwaredev.com"),
  /** PR-R4 de P4-A (US-428): «1» enciende la línea de la política nueva por los puntos. */
  PRIVACY_NOTICE_P4: z.enum(["0", "1"]).default("0"),
  /** PR-R4 completo de P4-B: «1» lo enciende (reemplaza al de P4-A). */
  PRIVACY_NOTICE_P4B: z.enum(["0", "1"]).default("0"),
  /** Datos de cobro que el bot manda al renovar el plan (mismos valores que en Vercel). */
  PAYMENT_PAGO_MOVIL: z.string().optional(),
  PAYMENT_ZELLE: z.string().optional(),
  PAYMENT_BINANCE: z.string().optional(),
  META_ACCESS_TOKEN: z.string().min(1),
  META_PHONE_NUMBER_ID: z.string().min(1),
  META_GRAPH_VERSION: z.string().default("v24.0"),
  /** Plantilla de WhatsApp para avisar de borrado por impago fuera de las 24 h (0017). */
  META_RETENTION_TEMPLATE: z.string().optional(),
  META_TEMPLATE_LANGUAGE: z.string().default("es"),
  /** Números de prueba (separados por coma) que ven el registro rápido con el interruptor apagado. */
  SIGNUP_FAST_NUMBERS: z.string().optional(),
  /** Plantilla aprobada del registro sin terminar (signup-reminders, A-0030): `rocco_registro_pendiente`. */
  META_SIGNUP_TEMPLATE: z.string().optional(),
  /** Cuenta de WhatsApp Business: solo para leer el estado y la calidad de esa plantilla (CLI). */
  META_WABA_ID: z.string().optional(),
  /** Número del administrador para el aviso de pagos reportados (E.164). Sin él, no hay aviso. */
  ADMIN_ALERT_WA: z
    .string()
    .regex(/^\+?\d{10,15}$/)
    .optional(),
  /** Plantilla de utilidad aprobada para ese aviso cuando la ventana de 24 h está cerrada. */
  META_ADMIN_ALERT_TEMPLATE: z.string().optional(),
  /**
   * Correo del administrador, respaldo del aviso de pagos por verificar cuando el WhatsApp no llega
   * (04/12). Solo en Railway: nunca en el repo ni en los logs. Sin él o sin RESEND_API_KEY, no sale
   * ningún correo.
   */
  ADMIN_ALERT_EMAIL: z.string().email().optional(),
  /** La misma cuenta de Resend de los correos de acceso al panel. */
  RESEND_API_KEY: z.string().optional(),
  /** Remitente del correo: tiene que ser del dominio verificado en Resend. */
  ADMIN_ALERT_EMAIL_FROM: z.string().default("Rocco <avisos@holarocco.com>"),
  /** Tarifa de marketing para el costo estimado del lote (Resto de Latinoamérica, oct 2026). */
  META_MARKETING_RATE_USD: z.coerce.number().positive().default(0.074),
  /** Retención E1 (A-0051): la plantilla de marketing del recordatorio a su hora. */
  META_REENGAGE_TEMPLATE: z.string().min(1).default("rocco_recordatorio_anotar"),
  /**
   * Tope duro del mes (USD) de la plantilla E1. Sin valor por defecto: sin ella no sale ninguna
   * plantilla E1 (el texto dentro de la ventana sí).
   */
  META_REENGAGE_MONTHLY_CAP_USD: z.coerce.number().positive().optional(),
  /**
   * Ritmo diario v2 (A-0055): las plantillas E1 de los días 1, 2 y 3 (MARKETING, sin variables).
   * Sin el interruptor `habits.cadence` no se usan.
   */
  META_REENGAGE_TEMPLATE_D1: z.string().min(1).default("rocco_recordatorio_d1"),
  META_REENGAGE_TEMPLATE_D2: z.string().min(1).default("rocco_recordatorio_d2"),
  META_REENGAGE_TEMPLATE_D3: z.string().min(1).default("rocco_recordatorio_d3"),
  /** E3-t (A-0053): la plantilla que pregunta (`rocco_pregunta_recordatorio`). Sin ella, no corre. */
  META_REASK_TEMPLATE: z.string().min(1).optional(),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(4),
  ANTHROPIC_API_KEY: z.string().optional(),
  LLM_PRIMARY: z.string().default("anthropic:claude-sonnet-5-5"),
  /** TTL del caché del prompt de Anthropic. "5m" vuelve al caché corto sin cambiar código. */
  LLM_CACHE_TTL: z.enum(["5m", "1h"]).default("1h"),
  SENTRY_DSN: z.string().optional(),
  DEEPGRAM_API_KEY: z.string().optional(),
  /** Bucket privado de fotos (US-B6). Sin estas dos, las fotos se leen pero no se guardan. */
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
  STORAGE_BUCKET: z.string().default("receipts"),
  DEEPGRAM_LANGUAGE: z.string().default("es"),
});

export type Env = z.infer<typeof Env>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  if (source === process.env) loadNearestEnvFile();
  const parsed = Env.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`variables de entorno inválidas: ${issues}`);
  }
  return parsed.data;
}
