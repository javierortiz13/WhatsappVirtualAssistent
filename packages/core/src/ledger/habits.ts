import {
  and,
  desc,
  eq,
  isNotNull,
  isNull,
  type Queryable,
  rows,
  schema,
  sql,
  type Tx,
} from "@caja/db";
import { addDays, businessDateOf, type IsoDate, weekday } from "../domain/dates";

/**
 * Hábito diario (PRD hábitos, fase 1): la racha cuenta los días seguidos que el negocio anotó algo
 * o dijo "hoy no gasté nada". Un día con registro es el día de Caracas en que se CREÓ un movimiento,
 * una transferencia o un cambio (no su fecha de negocio), y vale si al menos uno no se borró ese
 * mismo día. Igual que la consulta `rec` del plan de medición (N-1).
 */

// ---------------------------------------------------------------- interruptores (`habits`)

/**
 * Cada parte del hábito se enciende por separado desde /admin, después de su aprobación. Todo
 * apagado por defecto: sin fila, nada cambia para nadie.
 */
export const HABIT_FLAGS = [
  "streakLine",
  "noSpend",
  /** P2/P3: apagar y encender avisos (US-204, US-211). Se enciende primero y no se apaga. */
  "prefs",
  /** P3: recordatorios de plata (US-301…US-309). */
  "reminders",
  /** P2: el aviso de las 8 pm (US-207). Solo si la lectura del 13/11 lo justifica. */
  "nudge",
  /** P3 camino d: la plantilla de Meta (US-310). Espera la aprobación de Meta. */
  "reminderTemplate",
  /**
   * Decisión del fundador (05/11): el mensaje de las 8 pm sale a todos los dueños sin pedirlo
   * (se apaga con «No me recuerdes»): el cierre del día si anotó algo, el aviso si no. Con `nudge`.
   */
  "dailyClose",
  /** P4 (v4.2.1): puntos y niveles (US-413). Interruptor de todo: apagado, nada suma ni se ve. */
  "xp",
  /** P4: los regalos de cada nivel (US-416). Requiere `xp`. */
  "rewards",
  /** P4-B: invitaciones (US-418…US-423). Requiere `xp`; en P4-A no se puede encender. */
  "referrals",
  /**
   * Retención E3 y E3-r (agencia 19/11, A-0051; textos v3 en A-0055): la pregunta del recordatorio en
   * la tarjeta guardada y, a quien dijo «Sí», su recordatorio a su hora habitual dentro de la
   * ventana. Requiere `prefs` y `nudge`.
   */
  "reengageAsk",
  /** Retención E2 (A-0051): el arranque del mensaje de la noche rota entre N1 y N6. */
  "nightRotation",
  /**
   * Retención E1 (A-0051): la plantilla de marketing `rocco_recordatorio_anotar` a quien dijo «Sí»
   * a E3 y tiene la ventana cerrada, con tope mensual. Requiere `reengageAsk`, `nudge` y `prefs`.
   */
  "reengageTemplate",
  /**
   * Ritmo diario v2 (agencia 04/12, A-0055): hasta 3 mensajes al día dentro de la ventana (M, A,
   * N) según el nivel del teléfono, y la plantilla E1 d1/d2/d3 fuera de ella. Requiere
   * `reengageAsk`, `nudge` y `prefs`. Con él, el mensaje de las 8 pm de siempre no sale: N lo
   * reemplaza.
   */
  "cadence",
  /**
   * Invitación a instalar Rocco (A-0059): una vez, en los días 1–2 después del registro y dentro de
   * la ventana; la tarjeta de /inicio y los +20 puntos de `app_installed`. Requiere `xp`.
   */
  "installInvite",
  /**
   * La casita de Rocco v1 (A-0060, pendiente): el panel nuevo del dueño. En el preview de la rama
   * `casita` se ve con CASITA_PREVIEW=1 aunque esté apagado aquí.
   */
  "casita",
] as const;
export type HabitFlag = (typeof HABIT_FLAGS)[number];
export type HabitSettings = Record<HabitFlag, boolean>;

export const HABIT_DEFAULTS: HabitSettings = {
  streakLine: false,
  noSpend: false,
  prefs: false,
  reminders: false,
  nudge: false,
  reminderTemplate: false,
  dailyClose: false,
  xp: false,
  rewards: false,
  referrals: false,
  reengageAsk: false,
  nightRotation: false,
  reengageTemplate: false,
  cadence: false,
  installInvite: false,
  casita: false,
};

/** ¿Corre el recordatorio a su hora (E3)? Con `reengageAsk`, `nudge` y `prefs`. */
export const reengageOn = (f: HabitSettings): boolean => f.reengageAsk && f.nudge && f.prefs;
/** ¿Corre el ritmo diario v2 (A-0055)? Con `cadence`, `reengageAsk`, `nudge` y `prefs`. */
export const cadenceOn = (f: HabitSettings): boolean => reengageOn(f) && f.cadence;
/** ¿Sale la plantilla E1 (d1/d2/d3)? Además, `reengageTemplate` (y el ritmo diario v2). */
export const reengageTemplateOn = (f: HabitSettings): boolean => cadenceOn(f) && f.reengageTemplate;

/** ¿El mensaje de las 8 pm sale sin que el dueño lo pida (cierre del día)? */
export const nudgeByDefault = (f: HabitSettings): boolean => f.nudge && f.prefs && f.dailyClose;
const KEY = "habits";

export async function habitSettings(db: Queryable): Promise<HabitSettings> {
  const [r] = await db
    .select({ value: schema.appSetting.value })
    .from(schema.appSetting)
    .where(eq(schema.appSetting.key, KEY));
  const v = (r?.value ?? {}) as Record<string, unknown>;
  return Object.fromEntries(HABIT_FLAGS.map((f) => [f, v[f] === true])) as HabitSettings;
}

export async function saveHabitSettings(
  db: Queryable,
  next: Partial<HabitSettings>,
  actor: string,
  now: Date,
  /** El código de la aprobación de la agencia con que se encendió (rediseño de /admin, 08/11). */
  meta: { approval?: string | null } = {},
): Promise<void> {
  // Se guardan junto a lo que ya hubiera (las fases siguientes agregan sus interruptores).
  const [r] = await db
    .select({ value: schema.appSetting.value })
    .from(schema.appSetting)
    .where(eq(schema.appSetting.key, KEY));
  const prev = (r?.value ?? {}) as Record<string, unknown>;
  const value = { ...prev, ...next };
  await db
    .insert(schema.appSetting)
    .values({ key: KEY, value, updatedAt: now, updatedBy: actor })
    .onConflictDoUpdate({
      target: schema.appSetting.key,
      set: { value, updatedAt: now, updatedBy: actor },
    });
  // G1-4: la historia de cada cambio de interruptor (cuándo, cuál, de qué a qué y quién).
  const changed = (Object.keys(next) as HabitFlag[]).filter(
    (f) => next[f] !== undefined && (prev[f] === true) !== next[f],
  );
  if (!changed.length) return;
  const [h] = await db
    .select({ value: schema.appSetting.value })
    .from(schema.appSetting)
    .where(eq(schema.appSetting.key, HISTORY_KEY));
  const history = [
    ...((h?.value ?? []) as HabitHistoryEntry[]).slice(-(HISTORY_MAX - 1)),
    {
      at: now.toISOString(),
      by: actor,
      changed: Object.fromEntries(changed.map((f) => [f, [prev[f] === true, next[f] === true]])),
      ...(meta.approval ? { approval: meta.approval } : {}),
    },
  ];
  await db
    .insert(schema.appSetting)
    .values({ key: HISTORY_KEY, value: history, updatedAt: now, updatedBy: actor })
    .onConflictDoUpdate({
      target: schema.appSetting.key,
      set: { value: history, updatedAt: now, updatedBy: actor },
    });
}

const HISTORY_KEY = "habits_history";
/** Cambios que se guardan (los más viejos se descartan). */
const HISTORY_MAX = 200;

export type HabitHistoryEntry = {
  at: string;
  by: string;
  /** Cada interruptor que cambió: [antes, después]. */
  changed: Partial<Record<HabitFlag, [boolean, boolean]>>;
  /** Código de la aprobación con que se encendió (A-0033, A-0039-T1…). */
  approval?: string;
};

/** Los últimos `n` cambios de interruptores, el más reciente primero (G1-4, para /admin). */
export async function habitHistory(db: Queryable, n = 10): Promise<HabitHistoryEntry[]> {
  const [h] = await db
    .select({ value: schema.appSetting.value })
    .from(schema.appSetting)
    .where(eq(schema.appSetting.key, HISTORY_KEY));
  return ((h?.value ?? []) as HabitHistoryEntry[]).slice(-n).reverse();
}

// ---------------------------------------------------------------- racha

/**
 * `protected`: un día sin nada que un protector de racha (casita v4) cubrió. Cuenta para la racha,
 * pero no como día con registro (no da +5 ni cuenta para «la mitad de los días» de los bonos).
 */
export type StreakDayState = "recorded" | "no_spend" | "protected" | "none";

export type Streak = {
  /** Días seguidos que terminan hoy o ayer (hoy, si todavía no cuenta, no corta la racha). */
  current: number;
  /** La racha más larga de todas, incluida la de hoy. */
  best: number;
  /** La más larga antes de la racha actual (para "¡Nuevo récord!", H3). */
  bestBefore: number;
  /** La racha justo anterior a la actual (para "arrancamos una racha nueva", H4). */
  previous: number;
  recordedToday: boolean;
  noSpendToday: boolean;
  keptToday: boolean;
  /** Alguna vez anotó algo o marcó un día sin gastos. */
  everKept: boolean;
  /** Los últimos 7 días, del más viejo a hoy. */
  last7: { date: IsoDate; state: StreakDayState }[];
};

/** Días con registro o sin gastos del negocio, de Caracas. */
export async function keptDays(tx: Tx, tenantId: string): Promise<Map<string, StreakDayState>> {
  const found = rows<{ d: string; recorded: boolean }>(
    await tx.execute(sql`
      with rec as (
        select created_at, deleted_at from app.movement where tenant_id = ${tenantId}
        union all
        select created_at, deleted_at from app.account_transfer where tenant_id = ${tenantId}
        union all
        select created_at, deleted_at from app.exchange_lot
        where tenant_id = ${tenantId} and source = 'exchange'
      )
      select d, bool_or(recorded) as recorded from (
        select (created_at at time zone 'America/Caracas')::date::text as d, true as recorded
        from rec
        where deleted_at is null
           or (deleted_at at time zone 'America/Caracas')::date
              <> (created_at at time zone 'America/Caracas')::date
        union all
        select day::text as d, false as recorded from app.no_spend_day where tenant_id = ${tenantId}
      ) x
      group by d
    `),
  );
  return new Map(found.map((r) => [r.d, r.recorded ? "recorded" : "no_spend"] as const));
}

// ---------------------------------------------------------------- protector de racha (casita v4)

/** Serializa lo del closet de un negocio (compras y protectores) dentro de la transacción. */
export async function lockCloset(tx: Tx, tenantId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`closet:${tenantId}`}))`);
}

/**
 * Usa los protectores de racha (casita v4): cada día ya cerrado (antes de hoy, Caracas) que quedó
 * sin nada anotado y sin «Hoy no gasté», justo después de un día que contó, gasta uno y la racha
 * sigue. Solo sirve un protector que ya tenía ese día; sin uno, la racha se corta ahí. Da lo mismo
 * cuándo corra (es como si se usara a medianoche). Idempotente: devuelve cuántos usó.
 */
export async function applyStreakShields(tx: Tx, tenantId: string, now: Date): Promise<number> {
  const shields = await tx
    .select()
    .from(schema.streakShield)
    .where(eq(schema.streakShield.tenantId, tenantId));
  if (!shields.some((s) => !s.usedOn)) return 0;
  await lockCloset(tx, tenantId);
  const fresh = await tx
    .select()
    .from(schema.streakShield)
    .where(eq(schema.streakShield.tenantId, tenantId));
  const unused = fresh
    .filter((s) => !s.usedOn)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  if (!unused.length) return 0;
  const kept = await keptDays(tx, tenantId);
  const covered = new Set<string>([
    ...kept.keys(),
    ...fresh.flatMap((s) => (s.usedOn ? [s.usedOn] : [])),
  ]);
  const yesterday = addDays(businessDateOf(now), -1);
  // Desde el día en que compró el primero sin usar: cada día cerrado sin nada, justo después de un
  // día que contó, gasta uno que ya tuviera ese día. Igual que si se hubiera usado a medianoche.
  const first = businessDateOf(unused[0]?.createdAt ?? now);
  let used = 0;
  for (let d = first; d <= yesterday && unused.length; d = addDays(d, 1)) {
    if (covered.has(d) || !covered.has(addDays(d, -1))) continue;
    const i = unused.findIndex((s) => businessDateOf(s.createdAt) <= d);
    if (i < 0) continue;
    const [s] = unused.splice(i, 1);
    if (!s) break;
    await tx
      .update(schema.streakShield)
      .set({ usedOn: d })
      .where(and(eq(schema.streakShield.id, s.id), isNull(schema.streakShield.usedOn)));
    covered.add(d);
    used += 1;
  }
  return used;
}

/**
 * Los días que cuentan para la racha y sus bonos: los de `keptDays` más los que cubrió un
 * protector (`protected`). `keptDays` sigue siendo solo lo que hizo el negocio.
 */
export async function streakDays(tx: Tx, tenantId: string): Promise<Map<string, StreakDayState>> {
  const kept = await keptDays(tx, tenantId);
  const used = await tx
    .select({ day: schema.streakShield.usedOn })
    .from(schema.streakShield)
    .where(and(eq(schema.streakShield.tenantId, tenantId), isNotNull(schema.streakShield.usedOn)));
  for (const u of used) if (u.day && !kept.has(u.day)) kept.set(u.day, "protected");
  return kept;
}

/** La racha del negocio a hoy (US-101). Todo lo demás (tarjeta, Inicio, métricas) sale de aquí. */
export async function streakFor(tx: Tx, tenantId: string, now: Date): Promise<Streak> {
  await applyStreakShields(tx, tenantId, now);
  const kept = await streakDays(tx, tenantId);
  const today = businessDateOf(now);
  const yesterday = addDays(today, -1);
  const isKept = (d: IsoDate) => kept.has(d);
  /** Largo de la racha que termina en `d` (0 si ese día no cuenta). */
  const runEnding = (d: IsoDate) => {
    let n = 0;
    let cur = d;
    while (isKept(cur)) {
      n += 1;
      cur = addDays(cur, -1);
    }
    return n;
  };
  const end = isKept(today) ? today : yesterday;
  const current = runEnding(end);
  // La más larga: recorre los días en orden y cuenta corridas.
  const days = [...kept.keys()].sort();
  let best = 0;
  let bestBefore = 0;
  let previous = 0;
  let run = 0;
  let prev: string | null = null;
  const currentStart = current ? addDays(end, -(current - 1)) : null;
  for (const d of days) {
    run = prev && addDays(prev as IsoDate, 1) === d ? run + 1 : 1;
    best = Math.max(best, run);
    // Las corridas que terminaron antes de que empezara la actual.
    if (!currentStart || d < currentStart) {
      bestBefore = Math.max(bestBefore, run);
      previous = run;
    }
    prev = d;
  }
  const state = (d: IsoDate): StreakDayState => kept.get(d) ?? "none";
  return {
    current,
    best,
    bestBefore,
    previous,
    recordedToday: kept.get(today) === "recorded",
    noSpendToday: kept.get(today) === "no_spend",
    keptToday: isKept(today),
    everKept: kept.size > 0,
    last7: Array.from({ length: 7 }, (_, i) => {
      const date = addDays(today, i - 6);
      return { date, state: state(date) };
    }),
  };
}

// ---------------------------------------------------------------- "hoy no gasté nada"

/** Frases exactas (normalizadas) de un día sin gastos (US-106). Todo el mensaje, nada más. */
const NO_SPEND_PHRASES = new Set([
  "hoy no gaste nada",
  "hoy no gaste",
  "no gaste nada hoy",
  "hoy no hubo gastos",
  "hoy sin gastos",
  "sin gastos hoy",
  "hoy no hubo movimiento",
  "hoy no hubo movimientos",
  "hoy no hubo nada que anotar",
  "hoy no hubo ventas ni gastos",
  "hoy no abrimos",
  "hoy no abri",
  // 07/11: la respuesta natural a «¿Hubo ventas o gastos hoy?» de las 8 pm, sin «hoy».
  "no hubo gastos",
  "no hubo gastos hoy",
  "no hubo gasto",
  "hoy no hubo gasto",
  "no gaste nada",
  "no gaste",
  "no tuve gastos",
  "hoy no tuve gastos",
  "no tuve gastos hoy",
  "no hubo nada",
  "hoy no hubo nada",
  "no hubo nada hoy",
  "no hubo nada que anotar",
  "no hubo ventas ni gastos",
  "no hubo movimiento",
  "no hubo movimientos",
  "sin gastos",
  "sin movimientos",
  "hoy sin movimientos",
  "cero gastos",
  "hoy cero gastos",
  "nada hoy",
  "hoy nada",
]);

/** Sin acentos, mayúsculas ni signos, con un solo espacio. */
const normalizePhrase = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .trim()
    .replace(/\s+/g, " ");

/** ¿El mensaje entero dice que hoy no hubo gastos? Con otra cosa más, va al flujo normal. */
export function isNoSpendPhrase(text: string): boolean {
  return NO_SPEND_PHRASES.has(normalizePhrase(text));
}

/**
 * Respuestas cortas a «¿Hubo ventas o gastos hoy?» (10/11: «Hola no» se fue a la IA). Solas no
 * dicen nada: solo valen si lo último que Rocco le mandó a ese teléfono hoy fue esa pregunta.
 */
const EVENING_NO = new Set([
  "no",
  "nop",
  "nope",
  "nel",
  "negativo",
  "nada",
  "no nada",
  "nada nada",
  "nada de nada",
  "no hoy no",
  "hoy no",
  "no hoy",
  "no hubo",
  "no hoy no hubo",
  "tampoco",
  "ninguno",
  "ninguna",
  "cero",
  "nada que anotar",
  "nada que registrar",
  "no hay nada",
  "no hay",
]);
const GREETING =
  /^(hola|holi|buenas noches|buenas tardes|buenas|epa|ey|hey|saludos|ok|okey|bueno)\s+/;
const TAIL = /\s+(pana|mi pana|rocco|gracias|amigo|amiga|chamo|hermano|bro)$/;

/** ¿Es un «no» a la pregunta de las 8 pm? (Con saludo o «pana» alrededor, también.) */
export function isEveningNoAnswer(text: string): boolean {
  let t = normalizePhrase(text);
  for (let i = 0; i < 2; i++) t = t.replace(GREETING, "").replace(TAIL, "");
  return EVENING_NO.has(t) || NO_SPEND_PHRASES.has(t);
}

/**
 * ¿Lo último que Rocco le mandó a este teléfono, hoy (Caracas) y entregado o quizá entregado
 * (DC-9), fue la pregunta de la noche? «ask» si fue la PRIMERA pregunta (1B, `args.ask`), donde un
 * «no» es decir que no al mensaje de la noche (HN-1); «plain» si fue el aviso o el cierre de
 * siempre, donde un «no» es «hoy no hubo nada». Si después hubo otra conversación, null.
 */
export async function eveningAskIsLast(
  tx: Tx,
  phoneId: string,
  now: Date,
): Promise<"ask" | "plain" | null> {
  const m = schema.message;
  const [last] = await tx
    .select({ at: m.createdAt, toolCalls: m.toolCalls, status: m.status })
    .from(m)
    .where(and(eq(m.phoneId, phoneId), eq(m.direction, "out")))
    .orderBy(desc(m.createdAt))
    .limit(1);
  if (!last || (last.status !== "ok" && last.status !== "unknown")) return null;
  if (businessDateOf(last.at) !== businessDateOf(now)) return null;
  const calls = (last.toolCalls ?? []) as { name?: string; args?: { ask?: boolean } }[];
  const evening = calls.filter((c) => c.name === "habit_nudge" || c.name === "habit_close");
  if (!evening.length) return null;
  return evening.some((c) => c.args?.ask) ? "ask" : "plain";
}

export type NoSpendResult =
  /** Se anotó el día; `n` es la racha después de anotarlo. */
  | { kind: "marked"; streak: Streak }
  /** Hoy ya hay registros: el día ya cuenta, no se anota nada. */
  | { kind: "already_recorded" }
  /** Ya estaba anotado hoy. */
  | { kind: "already_marked"; streak: Streak };

/** Anota hoy como día sin gastos, si hace falta (US-106). Una vez al día, sin XP. */
export async function markNoSpend(
  tx: Tx,
  input: { tenantId: string; phoneId: string; now: Date },
): Promise<NoSpendResult> {
  const before = await streakFor(tx, input.tenantId, input.now);
  if (before.recordedToday) return { kind: "already_recorded" };
  if (before.noSpendToday) return { kind: "already_marked", streak: before };
  await tx
    .insert(schema.noSpendDay)
    .values({
      tenantId: input.tenantId,
      phoneId: input.phoneId,
      day: businessDateOf(input.now),
    })
    .onConflictDoNothing();
  return { kind: "marked", streak: await streakFor(tx, input.tenantId, input.now) };
}

/** ¿Este teléfono ya vio hoy la línea de racha (en una tarjeta o en la respuesta sin gastos)? */
export async function streakShownToday(tx: Tx, phoneId: string, now: Date): Promise<boolean> {
  const start = sql`((${businessDateOf(now)}::date)::timestamp at time zone 'America/Caracas')`;
  const [hit] = await tx
    .select({ id: schema.message.id })
    .from(schema.message)
    .where(
      and(
        eq(schema.message.phoneId, phoneId),
        eq(schema.message.direction, "out"),
        sql`${schema.message.createdAt} >= ${start}`,
        sql`(${schema.message.toolCalls} @> '[{"name": "habit_streak_line"}]'::jsonb
             or ${schema.message.toolCalls} @> '[{"name": "habit_no_spend"}]'::jsonb)`,
      ),
    )
    .limit(1);
  return !!hit;
}

/** ¿Alguna vez este negocio vio la línea de racha? (H1a la primera vez.) */
export async function streakLineEverShown(tx: Tx, tenantId: string): Promise<boolean> {
  const [hit] = await tx
    .select({ id: schema.message.id })
    .from(schema.message)
    .where(
      and(
        eq(schema.message.tenantId, tenantId),
        eq(schema.message.direction, "out"),
        sql`${schema.message.toolCalls} @> '[{"name": "habit_streak_line"}]'::jsonb`,
      ),
    )
    .limit(1);
  return !!hit;
}

// ---------------------------------------------------------------- números del hábito (US-104, US-107)

/** Lo que `habitStats` necesita del negocio. */
export type HabitTenant = {
  id: string;
  createdAt: Date;
  /** En la papelera desde (0017). */
  deletedAt?: Date | null;
  /** Suspensión actual (solo la última; el plan lo acepta a esta escala). */
  suspendedAt?: Date | null;
  status?: string;
};

/**
 * Números de un negocio para /admin "Hábito" y `pnpm metrics` (plan de medición §1.2 M1–M3 y §5
 * filas 1–4, alineado en ER-4). Solo conteos: ni nombres ni textos. Los dos lados suman con
 * `summarizeHabits`, así que dicen lo mismo, y lo mismo que la SQL del plan.
 */
export type HabitStats = {
  current: number;
  /** Escribió en los últimos 7 días (M1). */
  active7: boolean;
  /** Escribió en la ventana de 28 días que termina ayer (M2). */
  active28: boolean;
  /**
   * M2: días con registro (no cuenta "sin gastos") y días posibles en los 28 que terminan ayer:
   * desde el registro, antes de la papelera y antes de la suspensión. Ambos 0 si no escribió en la
   * ventana.
   */
  recordDays28: number;
  eligibleDays28: number;
  /** Días sin gastos marcados en los últimos 7. */
  noSpendDays7: number;
  /** B4, últimos 7 días cumplidos, por teléfono dueño: con la ventana de 24 h abierta a las 8 pm, y de esos sin ningún registro todavía. */
  windowOpen7: number;
  windowOpenNoRecord7: number;
  ownerDays7: number;
  /** M3: lunes de la semana (Caracas) en que se registró. */
  cohortWeek: IsoDate;
  /** Registró (o escribió) en los días 7–13 y 28–34; null si esa semana no ha terminado. */
  d7: boolean | null;
  d7Wrote: boolean | null;
  d30: boolean | null;
  d30Wrote: boolean | null;
  /** En la papelera: fuera de M1 y de la ventana de las 8 pm; sigue en su cohorte (M3). */
  trashed: boolean;
  /** `status = 'active'` (pagó), para partir D30. */
  paid: boolean;
};

export async function habitStats(tx: Tx, tenant: HabitTenant, now: Date): Promise<HabitStats> {
  const today = businessDateOf(now);
  const signup = businessDateOf(tenant.createdAt);
  const trashDay = tenant.deletedAt ? businessDateOf(tenant.deletedAt) : null;
  const suspendDay = tenant.suspendedAt ? businessDateOf(tenant.suspendedAt) : null;
  const kept = await keptDays(tx, tenant.id);
  const streak = await streakFor(tx, tenant.id, now);
  const recorded = (d: IsoDate) => kept.get(d) === "recorded";

  const [w] = rows<{
    open: number;
    open_no_record: number;
    days: number;
    active7: boolean;
    active28: boolean;
    wrote: string[] | null;
  }>(
    await tx.execute(sql`
      with owner as (
        select id from app.phone_number
        where tenant_id = ${tenant.id} and role = 'owner' and status = 'active'
      ),
      days as (
        select d::date as d,
               ((d::date)::timestamp + interval '20 hours') at time zone 'America/Caracas' as at8
        from generate_series(${today}::date - 7, ${today}::date - 1, interval '1 day') d
      ),
      rec as (
        select created_at from (
          select created_at, deleted_at from app.movement where tenant_id = ${tenant.id}
          union all
          select created_at, deleted_at from app.account_transfer where tenant_id = ${tenant.id}
          union all
          select created_at, deleted_at from app.exchange_lot
          where tenant_id = ${tenant.id} and source = 'exchange'
        ) r
        where deleted_at is null
           or (deleted_at at time zone 'America/Caracas')::date
              > (created_at at time zone 'America/Caracas')::date
      ),
      slots as (
        select
          exists (
            select 1 from app.message m
            where m.phone_id = o.id and m.direction = 'in'
              and m.created_at > days.at8 - interval '23 hours 30 minutes'
              and m.created_at <= days.at8
          ) as open,
          exists (
            select 1 from rec x
            where (x.created_at at time zone 'America/Caracas')::date = days.d
              and x.created_at <= days.at8
          ) as before20
        from days cross join owner o
      )
      select
        (select count(*) filter (where open) from slots)::int as open,
        (select count(*) filter (where open and not before20) from slots)::int as open_no_record,
        (select count(*) from slots)::int as days,
        exists (
          select 1 from app.message
          where tenant_id = ${tenant.id} and direction = 'in'
            and created_at >= ${now.toISOString()}::timestamptz - interval '7 days'
        ) as active7,
        exists (
          select 1 from app.message
          where tenant_id = ${tenant.id} and direction = 'in'
            and (created_at at time zone 'America/Caracas')::date
                between ${today}::date - 28 and ${today}::date - 1
        ) as active28,
        (
          select array_agg(distinct (created_at at time zone 'America/Caracas')::date::text)
          from app.message
          where tenant_id = ${tenant.id} and direction = 'in' and kind <> 'reaction'
            and (created_at at time zone 'America/Caracas')::date
                between ${signup}::date + 7 and ${signup}::date + 34
        ) as wrote
    `),
  );

  // M2: los 28 días que terminan ayer, desde el registro, antes de la papelera y de la suspensión.
  let recordDays28 = 0;
  let eligibleDays28 = 0;
  if (w?.active28)
    for (let i = 1; i <= 28; i++) {
      const d = addDays(today, -i);
      if (d < signup) break;
      if ((trashDay && d >= trashDay) || (suspendDay && d >= suspendDay)) continue;
      eligibleDays28 += 1;
      if (recorded(d)) recordDays28 += 1;
    }
  let noSpendDays7 = 0;
  for (let i = 0; i < 7; i++) if (kept.get(addDays(today, -i)) === "no_spend") noSpendDays7 += 1;

  // M3: la semana cuenta cuando ya terminó (su último día es antes de hoy).
  const wrote = new Set(w?.wrote ?? []);
  const week = (from: number, to: number, hit: (d: IsoDate) => boolean) => {
    if (!(addDays(signup, to) < today)) return null;
    for (let i = from; i <= to; i++) if (hit(addDays(signup, i))) return true;
    return false;
  };
  const wroteOn = (d: IsoDate) => wrote.has(d);
  return {
    current: streak.current,
    active7: !!w?.active7,
    active28: !!w?.active28,
    recordDays28,
    eligibleDays28,
    noSpendDays7,
    windowOpen7: w?.open ?? 0,
    windowOpenNoRecord7: w?.open_no_record ?? 0,
    ownerDays7: w?.days ?? 0,
    cohortWeek: addDays(signup, -((weekday(signup) + 6) % 7)),
    d7: week(7, 13, recorded),
    d7Wrote: week(7, 13, wroteOn),
    d30: week(28, 34, recorded),
    d30Wrote: week(28, 34, wroteOn),
    trashed: !!tenant.deletedAt,
    paid: tenant.status === "active",
  };
}

export type HabitCohort = {
  week: IsoDate;
  signedUp: number;
  d7Mature: number;
  d7Recorded: number;
  d7Wrote: number;
  d30Mature: number;
  d30Recorded: number;
  d30RecordedPaid: number;
  d30Wrote: number;
};

/** Tarjeta "Hábito" de /admin y `pnpm metrics`, filas 1–4 del plan (§5). */
export type HabitSummary = {
  /** M1: activos 7 d (sin papelera) y sus rachas. */
  active: number;
  streak7: number;
  streak2to6: number;
  streak30: number;
  /** M2: agrupado y mediana por usuario (percentil 50 interpolado, como la SQL del plan). */
  users: number;
  recordDays: number;
  eligibleDays: number;
  medianPct: number | null;
  noSpendDays7: number;
  /** Fila 3 (B4, 7 d), sin papelera. */
  windowOpen: number;
  windowOpenNoRecord: number;
  ownerDays: number;
  /** M3 por semana de registro, de la más nueva a la más vieja (papelera incluida). */
  cohorts: HabitCohort[];
};

export function summarizeHabits(stats: HabitStats[]): HabitSummary {
  const live = stats.filter((s) => !s.trashed);
  const active = live.filter((s) => s.active7);
  const m2 = stats.filter((s) => s.eligibleDays28 > 0);
  const shares = m2.map((s) => s.recordDays28 / s.eligibleDays28).sort((a, b) => a - b);
  const median = (() => {
    if (!shares.length) return null;
    const pos = (shares.length - 1) / 2;
    const lo = shares[Math.floor(pos)] ?? 0;
    const hi = shares[Math.ceil(pos)] ?? lo;
    return lo + (hi - lo) * (pos - Math.floor(pos));
  })();
  const sum = (list: HabitStats[], f: (s: HabitStats) => number) =>
    list.reduce((n, s) => n + f(s), 0);
  const weeks = new Map<IsoDate, HabitCohort>();
  for (const s of stats) {
    const c = weeks.get(s.cohortWeek) ?? {
      week: s.cohortWeek,
      signedUp: 0,
      d7Mature: 0,
      d7Recorded: 0,
      d7Wrote: 0,
      d30Mature: 0,
      d30Recorded: 0,
      d30RecordedPaid: 0,
      d30Wrote: 0,
    };
    c.signedUp += 1;
    if (s.d7 !== null) c.d7Mature += 1;
    if (s.d7) c.d7Recorded += 1;
    if (s.d7Wrote) c.d7Wrote += 1;
    if (s.d30 !== null) c.d30Mature += 1;
    if (s.d30) c.d30Recorded += 1;
    if (s.d30 && s.paid) c.d30RecordedPaid += 1;
    if (s.d30Wrote) c.d30Wrote += 1;
    weeks.set(s.cohortWeek, c);
  }
  return {
    active: active.length,
    streak7: active.filter((s) => s.current >= 7).length,
    streak2to6: active.filter((s) => s.current >= 2 && s.current <= 6).length,
    streak30: active.filter((s) => s.current >= 30).length,
    users: m2.length,
    recordDays: sum(m2, (s) => s.recordDays28),
    eligibleDays: sum(m2, (s) => s.eligibleDays28),
    medianPct: median === null ? null : Math.round(median * 1000) / 10,
    noSpendDays7: sum(live, (s) => s.noSpendDays7),
    windowOpen: sum(live, (s) => s.windowOpen7),
    windowOpenNoRecord: sum(live, (s) => s.windowOpenNoRecord7),
    ownerDays: sum(live, (s) => s.ownerDays7),
    cohorts: [...weeks.values()].sort((a, b) => (a.week < b.week ? 1 : -1)),
  };
}
