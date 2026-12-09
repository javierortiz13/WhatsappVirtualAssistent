import { businessDateOf, type Decimal, formatMoney } from "@caja/core/domain";
import { caracasClock, ddmm, rateText, type Today } from "./casita";

/**
 * Casita v2 (agencia 09/12): los estados de Rocco, su imagen y su burbuja
 * (`casita-strings-es-VE.md` §2). Puro: los datos llegan de `casita-data` y aquí solo se decide.
 * Prioridad de Producto: Celebrando > Preocupado (solo ese día) > Racha en peligro > Echado >
 * Sediento > Dormido > Contento > Esperando. Cada celebración y cada aviso de Preocupado sale una
 * sola vez: su `moment` se guarda como visto al mostrarlo.
 */

export type RoccoState =
  | "esperando"
  | "contento"
  | "sediento"
  | "preocupado"
  | "celebrando"
  | "con_lupa"
  | "dormido"
  | "echado"
  | "racha_en_peligro";

/** La imagen de cada estado (`public/casita/rocco`) con su ancho y alto. */
export const ROCCO_IMAGES: Record<RoccoState, { file: string; w: number; h: number }> = {
  esperando: { file: "1-esperando", w: 480, h: 607 },
  contento: { file: "2-contento", w: 527, h: 640 },
  sediento: { file: "3-sediento", w: 547, h: 640 },
  preocupado: { file: "4-preocupado", w: 640, h: 535 },
  celebrando: { file: "5-celebrando", w: 640, h: 635 },
  con_lupa: { file: "6-con-lupa", w: 640, h: 590 },
  dormido: { file: "7-dormido", w: 640, h: 494 },
  echado: { file: "8-echado", w: 640, h: 383 },
  racha_en_peligro: { file: "9-racha-en-peligro", w: 640, h: 576 },
};

/** Cómo se nombra el estado en el `aria-label` de la escena (C10: `Rocco {estado}.`). */
export const STATE_LABEL: Record<RoccoState, string> = {
  esperando: "esperando",
  contento: "contento",
  sediento: "con sed",
  preocupado: "preocupado",
  celebrando: "celebrando",
  con_lupa: "con su lupa",
  dormido: "dormido",
  echado: "echado",
  racha_en_peligro: "cuidando tu racha",
};

/** Lo que Rocco sabe de hoy (Caracas). */
export type RoccoSignals = {
  now: Date;
  name: string | null;
  today: Today;
  /** El tipo del último registro de hoy (el más nuevo). */
  lastRecord: "expense" | "income" | null;
  noSpendToday: boolean;
  /** Hoy ya cuenta para la racha (un registro o «Hoy no gasté»). */
  keptToday: boolean;
  /** La racha: termina hoy, o ayer si hoy todavía no cuenta. */
  streak: number;
  /** Días desde el último día que contó (null: nunca contó ninguno). */
  daysSinceKept: number | null;
  /** Días desde el registro del negocio. */
  accountDays: number;
  /** Con `xp`: los +2 de «Hoy no gasté» y la subida de nivel. */
  xp: boolean;
  /** Los puntos de «Hoy no gasté» (`POINT_RULES.no_spend_day`), para la burbuja con `xp`. */
  noSpendPoints: number;
  /** El nivel al que subió hoy (su nombre), con `xp`. */
  levelUpToday: string | null;
  /** La primera anotación del negocio fue hoy. */
  firstRecordToday: boolean;
  /** Un presupuesto que hoy pasó del 80 % o que hoy se pasó (solo ese día). */
  budget: {
    over: { key: string; amount: Decimal } | null;
    warn: { key: string; pct: number } | null;
  };
  /** «Día movido»: el total de gastos de hoy, si es ≥ 2× el promedio de 30 días (≥ 7 días). */
  busyDay: Decimal | null;
  /** Cerró el día con «Eso es todo». */
  dayClosed: boolean;
  /** Los momentos ya vistos (celebraciones y avisos). */
  seen: ReadonlySet<string>;
};

export type Rocco = {
  state: RoccoState;
  text: string;
  /** El momento que se muestra por primera vez: se guarda como visto. */
  moment: string | null;
};

/** Contento después de «Hoy no gasté» (agencia 09/12). */
export const NO_SPEND_BUBBLE = "¡Gracias por el agüita! Día tranquilo, anotado. La racha sigue 🔥";
/**
 * Con `xp` (casita v2): los puntos de `no_spend_day` (texto final de Contenido). Los puntos llegan
 * como señal: este archivo también va al cliente y no importa `@caja/core`.
 */
export const noSpendBubbleXp = (p: number) =>
  `¡Gracias por el agüita! Día tranquilo: +${p} pts. La racha sigue 🔥`;

/** Los hitos de racha que celebra Rocco. */
const STREAK_MILESTONES = [7, 15, 30];
/** Los bonos de racha (7, 15 y 30, y cada 30 días: 37, 45, 60…). */
function nextBonus(n: number): number {
  const cycle = Math.floor(n / 30) * 30;
  for (const m of [7, 15, 30]) if (cycle + m > n) return cycle + m;
  return cycle + 37;
}

const withName = (name: string | null) => (name ? `, ${name}` : "");

/** Contento o Esperando: lo de todos los días. */
function everyday(v: RoccoSignals): Rocco {
  const { expenses, incomes } = v.today;
  if (expenses.n + incomes.n > 0) {
    if (v.lastRecord === "income")
      return {
        state: "contento",
        text: `¡Eso! Entraron ${formatMoney(incomes.total, "USD")}. Anotado 💵`,
        moment: null,
      };
    const pick = expenses.n > 0 ? expenses : incomes;
    const total = formatMoney(pick.total, "USD");
    return {
      state: "contento",
      text: pick.n === 1 ? `Fino, hoy va 1: ${total}` : `Fino, hoy van ${pick.n}: ${total}`,
      moment: null,
    };
  }
  if (v.noSpendToday)
    return {
      state: "contento",
      text: v.xp ? noSpendBubbleXp(v.noSpendPoints) : NO_SPEND_BUBBLE,
      moment: null,
    };
  const { h } = caracasClock(v.now);
  return h < 12
    ? {
        state: "esperando",
        text: `¡Buenos días${withName(v.name)}! ¿Qué anotamos hoy?`,
        moment: null,
      }
    : { state: "esperando", text: `¿Qué anotamos hoy${withName(v.name)}?`, moment: null };
}

/** El estado de Rocco ahora, con la prioridad de Producto. */
export function roccoFor(v: RoccoSignals): Rocco {
  const date = businessDateOf(v.now);
  const fresh = (key: string) => !v.seen.has(key);

  // Celebrando: subir de nivel, la racha de 7, 15 o 30, la primera anotación. Una vez cada uno.
  if (v.xp && v.levelUpToday) {
    const key = `cel:level:${v.levelUpToday}`;
    if (fresh(key))
      return {
        state: "celebrando",
        text: `¡Subiste a nivel ${v.levelUpToday}! 🐾`,
        moment: key,
      };
  }
  if (v.keptToday && STREAK_MILESTONES.includes(v.streak)) {
    const key = `cel:streak:${v.streak}:${date}`;
    if (fresh(key))
      return {
        state: "celebrando",
        text:
          v.streak === 7
            ? `¡Una semana entera${withName(v.name)}! 🔥`
            : `¡${v.streak} días seguidos! 🔥`,
        moment: key,
      };
  }
  if (v.firstRecordToday && fresh("cel:first"))
    return {
      state: "celebrando",
      text: "¡Tu primera anotación! Así de fácil 🐾",
      moment: "cel:first",
    };

  // Preocupado: solo el día que pasa, una vez cada aviso.
  if (v.budget.over && fresh(v.budget.over.key))
    return {
      state: "preocupado",
      text: `Te pasaste por ${formatMoney(v.budget.over.amount, "USD")}. Lo dejo anotado.`,
      moment: v.budget.over.key,
    };
  if (v.budget.warn && fresh(v.budget.warn.key))
    return {
      state: "preocupado",
      text: `Ojo: vas en ${v.budget.warn.pct} % de tu presupuesto del mes.`,
      moment: v.budget.warn.key,
    };
  if (v.busyDay && fresh(`pre:busy:${date}`))
    return {
      state: "preocupado",
      text: `Hoy fue un día movido: ${formatMoney(v.busyDay, "USD")} en gastos. Lo dejo anotado.`,
      moment: `pre:busy:${date}`,
    };

  const { h } = caracasClock(v.now);
  // Racha en peligro: desde las 18:00, con racha de 2 o más y nada hoy.
  if (h >= 18 && !v.keptToday && v.streak >= 2) {
    const meta = nextBonus(v.streak);
    const d = meta - v.streak;
    const bonus = d <= 2 ? ` Te faltan ${d} días para el bono de los ${meta}.` : "";
    return {
      state: "racha_en_peligro",
      text: `¡Tu racha de ${v.streak} días se apaga a medianoche! Anota algo o toca «Hoy no gasté» y la salvamos.${bonus}`,
      moment: null,
    };
  }
  // Echado: 3 días o más sin nada.
  if (!v.keptToday && (v.daysSinceKept === null ? v.accountDays >= 3 : v.daysSinceKept >= 3))
    return { state: "echado", text: "Aquí estoy cuando quieras.", moment: null };
  // Sediento: de 18:00 a 23:59, nada hoy (ni registro ni «Hoy no gasté»).
  if (h >= 18 && !v.keptToday)
    return {
      state: "sediento",
      text: "¿Me das agüita? Si hoy no gastaste, toca «Hoy no gasté».",
      moment: null,
    };
  // Dormido: el día cerrado, o desde las 21:00 con algo hoy.
  if (v.dayClosed || (h >= 21 && v.keptToday))
    return { state: "dormido", text: "Ya me voy a dormir. Mañana seguimos 🐾", moment: null };
  return everyday(v);
}

// ---------------------------------------------------------------- toques

/** Dormido, tocado: se despierta un momento. */
export const WAKE_TEXT = "¿Mmm? Aquí estoy. Mañana seguimos.";

/** Con lupa, al tocar la pizarra. */
export const lupaText = (rate: { date: string; value: Decimal }) =>
  `Tasa BCV de hoy (${ddmm(rate.date)}): ${rateText(rate.value)} Bs por dólar.`;

/** Doble toque (cualquier estado menos Dormido): al azar, y solo si es verdad. */
export function doubleTapLines(recordsToday: number): string[] {
  return [
    "En cortico: un audio y listo.",
    "Yo me encargo de las cuentas.",
    ...(recordsToday > 0 ? ["Tu libreta está al día."] : []),
  ];
}
