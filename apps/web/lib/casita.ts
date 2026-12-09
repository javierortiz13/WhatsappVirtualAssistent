import { type Decimal, formatMoney } from "@caja/core/domain";

/**
 * La casita de Rocco v1 (A-0060, `casita-strings-es-VE.md`): lo que se decide sin base de datos,
 * para probarlo sin navegador. Los textos van con su id (C1…, M1…, K1, A1).
 */

// ---------------------------------------------------------------- cuándo se ve

/**
 * ¿Este usuario ve la casita? Solo el dueño. Con el interruptor `casita` encendido (A-0060), o en
 * el preview de la rama con `CASITA_PREVIEW=1` (nunca en producción, aunque alguien la ponga ahí).
 */
export function casitaEnabled(v: {
  flag: boolean;
  preview: boolean;
  vercelEnv: string | undefined;
  role: string;
}): boolean {
  if (v.role !== "owner") return false;
  if (v.flag) return true;
  return v.preview && v.vercelEnv !== "production";
}

// ---------------------------------------------------------------- la escena

export type Fondo = "manana" | "tarde" | "noche";
export type Plato = "plato-0" | "plato-1" | "plato-2" | "plato-lleno";

/** Hora y minutos en Caracas (UTC−4 todo el año). */
export function caracasClock(now: Date): { h: number; m: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Caracas",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(now);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { h: n("hour") % 24, m: n("minute") };
}

/** El fondo según la hora de Caracas: mañana antes de las 12:00, tarde hasta las 18:00, noche. */
export function fondoFor(now: Date): Fondo {
  const { h } = caracasClock(now);
  if (h < 12) return "manana";
  if (h < 18) return "tarde";
  return "noche";
}

/** El plato según los registros de hoy: 0, 1, 2 o lleno (3 o más). */
export function platoFor(records: number): Plato {
  if (records <= 0) return "plato-0";
  if (records === 1) return "plato-1";
  if (records === 2) return "plato-2";
  return "plato-lleno";
}

/** El bebedero: lleno si hoy se marcó «Hoy no gasté». */
export const bebederoFor = (noSpendToday: boolean) =>
  noSpendToday ? "bebedero-lleno" : "bebedero-vacio";

// ---------------------------------------------------------------- textos

/** C1: `{n} días` (1 → `1 día`). */
export const streakText = (n: number) => (n === 1 ? "1 día" : `${n} días`);

/** dd/mm de una fecha ISO. */
export const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/** La tasa sin «Bs »: 936,96. */
export const rateText = (value: Decimal) => formatMoney(value, "VES").replace(/^Bs\s*/, "");

/** El primer nombre, si lo hay. */
export function firstName(name: string | null | undefined): string | null {
  const n = (name ?? "").trim().split(/\s+/)[0];
  return n ? n : null;
}

export type Today = {
  expenses: { n: number; total: Decimal };
  incomes: { n: number; total: Decimal };
};

/** Contento después de «Hoy no gasté» (agencia 09/12, sin texto de puntos en v1). */
export const NO_SPEND_BUBBLE = "¡Gracias por el agüita! Día tranquilo, anotado. La racha sigue 🔥";

/**
 * La burbuja de Rocco. En v1: Contento (`Fino, hoy van {n}: {total}`: los gastos de hoy; si solo
 * entró plata, lo que entró), Contento después de «Hoy no gasté» (el agradecimiento) o Esperando
 * (nada anotado hoy: por la mañana antes de las 12:00, si no, el de la tarde). `{nombre}` se omite
 * con su coma si no se sabe.
 */
export function bubbleFor(v: {
  now: Date;
  name: string | null;
  today: Today;
  noSpendToday?: boolean;
}): {
  state: "esperando" | "contento";
  text: string;
} {
  const { expenses, incomes } = v.today;
  if (expenses.n + incomes.n > 0) {
    const pick = expenses.n > 0 ? expenses : incomes;
    const total = formatMoney(pick.total, "USD");
    return {
      state: "contento",
      text: pick.n === 1 ? `Fino, hoy va 1: ${total}` : `Fino, hoy van ${pick.n}: ${total}`,
    };
  }
  if (v.noSpendToday) return { state: "contento", text: NO_SPEND_BUBBLE };
  const { h } = caracasClock(v.now);
  if (h < 12)
    return {
      state: "esperando",
      text: v.name
        ? `¡Buenos días, ${v.name}! ¿Qué anotamos hoy?`
        : "¡Buenos días! ¿Qué anotamos hoy?",
    };
  return {
    state: "esperando",
    text: v.name ? `¿Qué anotamos hoy, ${v.name}?` : "¿Qué anotamos hoy?",
  };
}

/**
 * C10, el `aria-label` de la escena: `Rocco {estado}. Hoy salieron {total} y entraron {total}.
 * Racha de {n} días. Tasa BCV del {fecha}: {tasa} Bs por dólar.` Sin tasa, sin esa frase.
 */
export function sceneLabel(v: {
  state: string;
  today: Today;
  streak: number;
  rate: { date: string; value: Decimal } | null;
}): string {
  const out = formatMoney(v.today.expenses.total, "USD");
  const inn = formatMoney(v.today.incomes.total, "USD");
  const days = v.streak === 1 ? "Racha de 1 día." : `Racha de ${v.streak} días.`;
  const rate = v.rate
    ? ` Tasa BCV del ${ddmm(v.rate.date)}: ${rateText(v.rate.value)} Bs por dólar.`
    : "";
  return `Rocco ${v.state}. Hoy salieron ${out} y entraron ${inn}. ${days}${rate}`;
}

// ---------------------------------------------------------------- enlaces

/** El texto con que se abre WhatsApp: C5 «Anotar: », C6 «Cobré: ». */
export type WaPrefix = "Anotar: " | "Cobré: ";

/** `https://wa.me/<bot>?text=Anotar:%20` (los dos puntos sin codificar; la tilde, sí). */
export function waPrefixLink(number: string | null | undefined, prefix: WaPrefix): string | null {
  if (!number) return null;
  const text = encodeURIComponent(prefix).replace(/%3A/gi, ":");
  return `https://wa.me/${number}?text=${text}`;
}

// ---------------------------------------------------------------- pestañas y regreso

export type CasitaTab = "casita" | "plata" | "closet" | "ajustes";

/** Las pantallas que cuelgan de Mi plata (M6: `‹ Mi plata`). */
const PLATA_PATHS = [
  "/mi-plata",
  "/movimientos",
  "/cierres",
  "/recordatorios",
  "/ajustes/cuentas",
  "/ajustes/categorias",
  "/ajustes/cambios",
  "/ajustes/exportar",
];
const under = (path: string, p: string) => path === p || path.startsWith(`${p}/`);

/** La pestaña activa de cada ruta. */
export function tabFor(path: string): CasitaTab {
  if (under(path, "/inicio")) return "casita";
  if (PLATA_PATHS.some((p) => under(path, p))) return "plata";
  if (under(path, "/closet") || under(path, "/logros")) return "closet";
  return "ajustes";
}

/** El enlace de regreso de una sub-pantalla (M6 y sus pares); null en las cuatro pestañas. */
export function backFor(path: string): { href: string; label: string } | null {
  if (["/inicio", "/mi-plata", "/closet", "/ajustes"].includes(path)) return null;
  const tab = tabFor(path);
  if (tab === "plata") return { href: "/mi-plata", label: "Mi plata" };
  if (tab === "closet") return { href: "/closet", label: "Su closet" };
  if (tab === "ajustes") return { href: "/ajustes", label: "Ajustes" };
  return null;
}

// ---------------------------------------------------------------- Mi plata (M1–M3)

export type Periodo = "hoy" | "semana" | "mes";

const iso = (d: Date) => d.toISOString().slice(0, 10);
const plus = (date: string, days: number) =>
  iso(new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000));

/** M1: el rango de Hoy (el día), Semana (de lunes a hoy) o Mes (del 1 a fin de mes). */
export function periodBounds(today: string, p: Periodo): { from: string; to: string } {
  if (p === "hoy") return { from: today, to: today };
  if (p === "semana") {
    const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
    return { from: plus(today, -((dow + 6) % 7)), to: today };
  }
  const [y, m] = today.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    from: `${today.slice(0, 7)}-01`,
    to: `${today.slice(0, 7)}-${String(last).padStart(2, "0")}`,
  };
}

export const parsePeriodo = (v: string | undefined): Periodo =>
  v === "hoy" || v === "semana" ? v : "mes";

const MESES = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];

/** Del 1 del mes anterior al mismo día (o a su último día, si es más corto). */
export function previousMonthToDate(today: string): { from: string; to: string; name: string } {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  const mm = String(pm).padStart(2, "0");
  return {
    from: `${py}-${mm}-01`,
    to: `${py}-${mm}-${String(Math.min(d, last)).padStart(2, "0")}`,
    name: MESES[pm - 1] ?? "",
  };
}

/**
 * M3: `Gastos ↓ {monto} frente a {mes_anterior} a esta fecha` (o ↑). null sin datos del mes
 * anterior (se oculta).
 */
export function comparisonLine(v: {
  now: Decimal;
  before: Decimal;
  beforeCount: number;
  monthName: string;
}): string | null {
  if (v.beforeCount === 0) return null;
  const diff = v.now.minus(v.before);
  const arrow = diff.isNegative() ? "↓" : "↑";
  return `Gastos ${arrow} ${formatMoney(diff.abs(), "USD")} frente a ${v.monthName} a esta fecha`;
}
