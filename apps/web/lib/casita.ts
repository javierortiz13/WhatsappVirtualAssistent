import { Decimal, formatMoney } from "@caja/core/domain";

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
  return `Rocco ${v.state}. ${sceneLabelRest(v)}`;
}

/** C10 sin `Rocco {estado}.`: lo demás no cambia con los toques. */
export function sceneLabelRest(v: {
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
  return `Hoy salieron ${out} y entraron ${inn}. ${days}${rate}`;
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

// ---------------------------------------------------------------- v3: sub-pantallas (S1–S5)

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

/** «lunes 8» de una fecha ISO. */
export function dayName(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return `${DIAS[d.getUTCDay()]} ${d.getUTCDate()}`;
}

/**
 * S1: el encabezado de cada día, `Hoy · {día} · {neto}` (y `Ayer · …`; los demás, el día con
 * mayúscula). El neto con signo: −$18,50 o +$45,50.
 */
export function dayHeader(date: string, today: string, net: Decimal): string {
  const signed = `${net.isNegative() ? "" : "+"}${formatMoney(net, "USD")}`;
  const yesterday = plus(today, -1);
  const name = dayName(date);
  const label =
    date === today
      ? `Hoy · ${name}`
      : date === yesterday
        ? `Ayer · ${name}`
        : `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
  return `${label} · ${signed}`;
}

/** Los colores de las donas (S2, S3), en orden; lo que no cabe va en «Otros». */
export const DONUT_COLORS = ["#3fe0b0", "#f5b04c", "#7aa7ff", "#e3c79b", "#ff8fb1", "#8a94a3"];

export type DonutSlice = { key: string; name: string; usd: Decimal; pct: number; color: string };

/**
 * Las porciones de una dona: de mayor a menor, máximo 6 (la sexta junta el resto como «Otros»),
 * con su porcentaje redondeado. Sin total, ninguna.
 */
export function donutSlices(
  items: { key: string; name: string; usd: Decimal }[],
  othersName = "Otros",
): DonutSlice[] {
  const list = items.filter((i) => i.usd.gt(0)).sort((a, b) => b.usd.comparedTo(a.usd));
  const total = list.reduce((s, i) => s.plus(i.usd), new Decimal(0));
  if (total.isZero()) return [];
  const top =
    list.length > 6
      ? [
          ...list.slice(0, 5),
          {
            key: "otros",
            name: othersName,
            usd: list.slice(5).reduce((s, i) => s.plus(i.usd), new Decimal(0)),
          },
        ]
      : list;
  return top.map((i, n) => ({
    ...i,
    pct: Math.round(i.usd.div(total).mul(100).toNumber()),
    color: DONUT_COLORS[n] ?? "#8a94a3",
  }));
}

/** El `conic-gradient` de una dona. */
export function donutGradient(slices: DonutSlice[]): string {
  const total = slices.reduce((s, x) => s + x.usd.toNumber(), 0);
  let at = 0;
  const parts = slices.map((s) => {
    const from = at;
    at += total ? (s.usd.toNumber() / total) * 100 : 0;
    return `${s.color} ${from.toFixed(1)}% ${at.toFixed(1)}%`;
  });
  return `conic-gradient(${parts.join(", ")})`;
}

/** S3: `de {tope} al mes` (quincenal: `de {tope} a la quincena`) o `sin tope`. */
export function budgetLine(b: { amountUsd: Decimal; period: string } | null): string {
  if (!b) return "sin tope";
  return `de ${formatMoney(b.amountUsd, "USD")} ${b.period === "biweekly" ? "a la quincena" : "al mes"}`;
}

// ---------------------------------------------------------------- S1 Movimientos

/** Los movimientos de S1, por día y con su neto (de lo que se ve: con un filtro, de eso). */
export function groupByDay<T extends { businessDate: string; type: string; amountUsd: string }>(
  rows: T[],
): { date: string; net: Decimal; rows: T[] }[] {
  const days: { date: string; net: Decimal; rows: T[] }[] = [];
  for (const r of rows) {
    let day = days[days.length - 1];
    if (!day || day.date !== r.businessDate) {
      day = { date: r.businessDate, net: new Decimal(0), rows: [] };
      days.push(day);
    }
    day.rows.push(r);
    day.net = r.type === "expense" ? day.net.minus(r.amountUsd) : day.net.plus(r.amountUsd);
  }
  return days;
}

/** Las etiquetas de una fila de S1: `por audio` y `lo anotó {empleado}`. */
export function rowTags(m: {
  sourceChannel: string;
  authorRole: string | null;
  authorName: string | null;
}): string[] {
  const tags: string[] = [];
  if (m.sourceChannel === "voice") tags.push("por audio");
  if (m.authorRole === "employee")
    tags.push(`lo anotó ${firstName(m.authorName) ?? "alguien del equipo"}`);
  return tags;
}

/** S3: `Ojo: vas en {pct} %` desde el aviso (80 %), si no `Te quedan {monto}`. */
export function budgetNote(
  b: { remainingUsd: Decimal; pct: number },
  warnPct: number,
): { text: string; warn: boolean } {
  if (b.pct >= warnPct || b.remainingUsd.lte(0))
    return { text: `Ojo: vas en ${b.pct} %`, warn: true };
  return { text: `Te quedan ${formatMoney(b.remainingUsd, "USD")}`, warn: false };
}

// ---------------------------------------------------------------- textos vacíos (Contenido, 09/12)

/** S1 sin resultados: «este mes» en el mes actual; si no, «en {mes}». */
export function emptyMovements(v: {
  q: string;
  ym: string;
  today: string;
  monthName: string;
}): string {
  const current = v.ym === v.today.slice(0, 7);
  if (v.q) return current ? `Nada con «${v.q}» este mes.` : `Nada con «${v.q}» en ${v.monthName}.`;
  return current ? "Nada anotado este mes." : `Nada anotado en ${v.monthName}.`;
}

/** S2 sin ingresos: personal «ingresos»; negocio «ingresos ni ventas». */
export function emptyIncome(monthName: string, personal: boolean): string {
  return personal
    ? `En ${monthName} no hay ingresos anotados.`
    : `En ${monthName} no hay ingresos ni ventas anotados.`;
}
