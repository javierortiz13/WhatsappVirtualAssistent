import {
  and,
  type Db,
  desc,
  eq,
  gt,
  gte,
  inArray,
  rows,
  schema,
  sql,
  type Tx,
  withTenant,
} from "@caja/db";
import { asIsoDate, businessDateOf, type IsoDate } from "../domain/dates";
import { Decimal } from "../domain/money";
import { type HabitSettings, reengageTemplateOn, streakFor } from "../ledger/habits";
import { errorText, type Logger, maskPhone } from "../log";
import { qualityStop, readQuality } from "../onboarding/signup-batch";
import { tenantBlocked } from "../reminders/deliver";
import type { CadenceMoveLine, ReengageDay } from "../render/es-VE";
import { es, IDS, type Outbound } from "../render/index";
import { MetaApiError, type MetaClient } from "../whatsapp/client";
import {
  caracasDayStart,
  failedSendSet,
  type GateDeny,
  SLOT_MARKS,
  takeUnsolicitedSlot,
} from "./gate";
import { INSTALL_INVITE_MARK, installInviteDue, withInstallInvite } from "./install-invite";
import { lifecycleDueToday } from "./lifecycle";
import {
  CLOSE_MARK,
  ignoredInARow,
  NUDGE_IGNORED_TO_PAUSE,
  NUDGE_PAUSE_DAYS,
  NUDGE_WINDOW_SAFE_MS,
  REENGAGE_T_MARK,
} from "./nudge";
import {
  CADENCE_MARK,
  CADENCE_NOTICE_MARK,
  type CadenceLevel,
  effectiveLevel,
  FRANJAS,
  type Franja,
} from "./prefs";
import { sendOutbound } from "./process";
import { caracasMinute } from "./usual-hour";
import { serviceWindow } from "./window";

/**
 * Ritmo diario v2 (agencia 04/12, A-0055). Va por la cola `reengage` (cada 5 min de 08:00 a
 * 20:55 de Caracas) cuando `habits.cadence` está encendido, en lugar del recordatorio a su hora
 * de c7c4a39; el mensaje de las 8 pm (`habit-nudges`) no sale: N lo reemplaza.
 *
 * Franjas (hora de Caracas):
 * - M 08:00–08:30: solo completo; ventana de 24 h abierta con margen de 10 min o más.
 * - A 12:30–13:30: solo completo; salta si hubo un movimiento o «sin gastos» desde M (o desde
 *   el inicio del día si no salió M).
 * - N 20:00–20:25: completo, ligero y solo_noche. Si ya cumplió el día y `dailyClose` está
 *   encendido, sale el cierre del día en lugar de N (nunca los dos).
 * - E1 d1/d2/d3: completo y ligero, con el «Sí» de E3, la ventana CERRADA, de su hora habitual a
 *   una hora después (y nunca después de las 20:25), por la puerta `reengage_t`, con el tope
 *   mensual y la calidad de c7c4a39.
 *
 * Reglas: de 08:00 a 20:25; 3 h o más entre dos toques; salta si escribió en los últimos 90 min;
 * máximo 3 al día; un aviso de la prueba o del ciclo ocupa el lugar de M; dos toques seguidos sin
 * respuesta → solo N hasta su próximo mensaje; 3 días seguidos con toque y sin día cumplido → 14
 * días en pausa (como siempre); solo el dueño, sin «interna», negocio no bloqueado; una tarjeta de
 * apagado sin contestar frena todo (la puerta).
 *
 * Guardia: por franja, («no me recuerdes» + «menos mensajes») × 100 > 3 × envíos de los últimos 7
 * días → la franja se pausa sola (y /admin lo muestra). Calidad del número ≠ GREEN → solo N;
 * YELLOW o RED (o sin poder leerla) → no sale E1.
 *
 * Cada toque lleva la marca `cadence` con `{ f, level }` (y `habit_close` el cierre, `reengage_t`
 * la plantilla). El aviso único va al final del primer toque que lo admita (marca
 * `cadence_notice`), una sola vez por teléfono. La marca va antes de enviar (marca, confirma,
 * envía). Nunca van al log nombres, números sin enmascarar ni textos.
 */

/** Minutos de Caracas de cada franja dentro de la ventana (inclusive). */
export const FRANJA_MINUTES: Record<Exclude<Franja, "E1">, readonly [number, number]> = {
  M: [8 * 60, 8 * 60 + 30],
  A: [12 * 60 + 30, 13 * 60 + 30],
  N: [20 * 60, 20 * 60 + 25],
};
/** Nada antes de las 08:00 ni después de las 20:25. */
export const CADENCE_FIRST_MIN = 8 * 60;
export const CADENCE_LAST_MIN = 20 * 60 + 25;
export const CADENCE_GAP_MS = 3 * 3_600_000;
export const CADENCE_RECENT_INBOUND_MS = 90 * 60_000;
export const CADENCE_MAX_PER_DAY = 3;
/** Toques seguidos sin respuesta a partir de los cuales solo sale N. */
export const CADENCE_UNANSWERED_TO_NIGHT = 2;
/** E1: de su hora habitual a una hora después. */
export const CADENCE_E1_LATE_MIN = 60;
/** E1: plantillas seguidas sin un mensaje suyo; a la 4.ª no sale. */
export const CADENCE_E1_RUN_MAX = 3;
/** Guardia: más de 3 quejas por cada 100 envíos en 7 días pausa la franja. */
export const CADENCE_GUARD_PER_100 = 3;
export const CADENCE_GUARD_DAYS = 7;
/** Para /admin: respuesta y día cumplido dentro de 2 h. */
export const CADENCE_FOLLOW_MS = 2 * 3_600_000;
/** Límite de marketing por usuario de Meta: se cuenta y no se reintenta. */
const MARKETING_PER_USER_CODE = 131049;
const LIMITED_STATUS = "limited";

/** La franja de M, A o N para esta hora, o null. */
export function franjaAt(now: Date): Exclude<Franja, "E1"> | null {
  const m = caracasMinute(now);
  for (const f of ["M", "A", "N"] as const) {
    const [from, to] = FRANJA_MINUTES[f];
    if (m >= from && m <= to) return f;
  }
  return null;
}

/** ¿Le toca E1 a esta hora, con su hora habitual? */
export function e1Due(now: Date, usual: number): boolean {
  const m = caracasMinute(now);
  return m >= usual && m <= Math.min(usual + CADENCE_E1_LATE_MIN, CADENCE_LAST_MIN);
}

/** ¿Qué franjas deja salir este nivel? */
export function levelAllows(level: CadenceLevel, f: Franja): boolean {
  if (level === "apagado") return false;
  if (f === "N") return true;
  if (f === "E1") return level === "completo" || level === "ligero";
  return level === "completo";
}

/** El nombre de pila (la primera palabra, si es un nombre), o null: entonces se omite. */
export function firstName(displayName: string | null): string | null {
  const w = displayName?.trim().split(/\s+/)[0] ?? "";
  if (!/^\p{L}[\p{L}'-]{0,19}$/u.test(w)) return null;
  return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
}

/** Los payloads de los botones de E1 por día (MARKETING, en el orden de la plantilla). */
export function cadencePayloads(day: ReengageDay, today: string): string[] {
  const off = IDS.pref("yes:all_off");
  if (day === "d1") return [IDS.menuExpense, IDS.habitNoSpend(today), off];
  if (day === "d2") return [IDS.menuExpense, IDS.cadence("later"), off];
  return [IDS.menuExpense, off];
}

export type CadenceSkip =
  | GateDeny
  | "level"
  | "guard"
  | "daily_max"
  | "gap"
  | "recent_inbound"
  | "lifecycle"
  | "unanswered"
  | "quality"
  | "kept_today"
  | "kept_since_m"
  | "run_done"
  | "cap_reached"
  | "no_cap"
  | "held_today"
  | "template_off"
  /** A quien no vio el aviso único, un toque donde no cabe no sale (nunca sin el aviso). */
  | "notice_no_fit";

export type CadenceRun = {
  outside: boolean;
  sent: Record<Franja, number>;
  closes: number;
  notices: number;
  held: number;
  failed: number;
  failedByCode: Record<string, number>;
  paused: number;
  /** Franjas en pausa por la guardia en esta vuelta. */
  guardPaused: Franja[];
  skipped: Partial<Record<CadenceSkip, number>>;
};

export function emptyCadenceRun(): CadenceRun {
  return {
    outside: false,
    sent: { M: 0, A: 0, N: 0, E1: 0 },
    closes: 0,
    notices: 0,
    held: 0,
    failed: 0,
    failedByCode: {},
    paused: 0,
    guardPaused: [],
    skipped: {},
  };
}

const marked = (name: string) =>
  sql`${schema.message.toolCalls} @> ${JSON.stringify([{ name }])}::jsonb`;

type Touch = { at: Date; f: Franja | null; status: string };

function franjaOfCalls(toolCalls: unknown): Franja | null {
  const f = ((toolCalls ?? []) as { name?: string; args?: { f?: string } }[]).find(
    (c) => c.name === CADENCE_MARK,
  )?.args?.f;
  return FRANJAS.includes(f as Franja) ? (f as Franja) : null;
}

/** Los toques del ritmo diario de este teléfono desde `since` (enviados o quizá enviados). */
async function touchesSince(tx: Tx, phoneId: string, since: Date): Promise<Touch[]> {
  const m = schema.message;
  const found = await tx
    .select({ at: m.createdAt, toolCalls: m.toolCalls, status: m.status })
    .from(m)
    .where(
      and(
        eq(m.phoneId, phoneId),
        eq(m.direction, "out"),
        inArray(m.status, ["ok", "unknown", "sending", LIMITED_STATUS]),
        gte(m.createdAt, since),
        marked(CADENCE_MARK),
      ),
    )
    .orderBy(desc(m.createdAt));
  return found.map((r) => ({ at: r.at, f: franjaOfCalls(r.toolCalls), status: r.status }));
}

/** El último mensaje por cuenta propia (cualquier marca del cupo) desde `since`. */
async function lastUnsolicitedSince(tx: Tx, phoneId: string, since: Date): Promise<Date | null> {
  const m = schema.message;
  const any = sql.join(
    SLOT_MARKS.map((n) => marked(n)),
    sql` or `,
  );
  const [r] = await tx
    .select({ at: m.createdAt })
    .from(m)
    .where(
      and(
        eq(m.phoneId, phoneId),
        eq(m.direction, "out"),
        inArray(m.status, ["ok", "unknown", "sending"]),
        gt(m.createdAt, since),
        sql`(${any})`,
      ),
    )
    .orderBy(desc(m.createdAt))
    .limit(1);
  return r?.at ?? null;
}

/**
 * ¿Ya vio el aviso único? Solo cuenta un toque con el aviso que salió OK (si falló, o no se sabe,
 * lo lleva el siguiente) o el mensaje final del registro, que se audita después de salir OK.
 */
export async function noticeShown(tx: Tx, phoneId: string): Promise<boolean> {
  const m = schema.message;
  const [msg] = await tx
    .select({ id: m.id })
    .from(m)
    .where(
      and(
        eq(m.phoneId, phoneId),
        eq(m.direction, "out"),
        eq(m.status, "ok"),
        marked(CADENCE_NOTICE_MARK),
      ),
    )
    .limit(1);
  if (msg) return true;
  const a = schema.auditLog;
  const [audit] = await tx
    .select({ id: a.id })
    .from(a)
    .where(and(eq(a.entityId, phoneId), eq(a.action, "cadence_notice")))
    .limit(1);
  return Boolean(audit);
}

/** Movimientos (sin borrar) o «sin gastos» de hoy desde `since`. */
async function keptSince(tx: Tx, tenantId: string, since: Date, today: string): Promise<boolean> {
  const [r] = rows<{ n: number | string }>(
    await tx.execute(sql`
      select (
        (select count(*) from app.movement
          where tenant_id = ${tenantId} and deleted_at is null and created_at >= ${since})
        + (select count(*) from app.no_spend_day
          where tenant_id = ${tenantId} and day = ${today}::date and created_at >= ${since})
      ) as n
    `),
  );
  return Number(r?.n ?? 0) > 0;
}

/** Los movimientos de hoy para N: descripción (o la categoría), monto y moneda. */
async function movesToday(tx: Tx, tenantId: string, today: string): Promise<CadenceMoveLine[]> {
  const found = rows<{ d: string | null; amount: string; currency: string; type: string }>(
    await tx.execute(sql`
      select coalesce(nullif(trim(m.description), ''), c.name) as d, m.amount::text as amount,
             m.currency, m.type
      from app.movement m left join app.category c on c.id = m.category_id
      where m.tenant_id = ${tenantId} and m.deleted_at is null
        and (m.created_at at time zone 'America/Caracas')::date = ${today}::date
      order by m.created_at
    `),
  );
  return found.map((r) => ({
    description: r.d ?? (r.type === "income" ? "Ingreso" : "Gasto"),
    amount: r.amount,
    currency: r.currency === "VES" ? "VES" : "USD",
  }));
}

/** Lo anotado hoy para el cierre del día (como el de las 8 pm). */
async function closeTotals(
  tx: Tx,
  tenantId: string,
  today: string,
): Promise<{ count: number; expensesUsd: Decimal; salesUsd: Decimal }> {
  const [r] = rows<{ n: number | string; exp: string | null; sales: string | null }>(
    await tx.execute(sql`
      select count(*) as n,
             coalesce(sum(amount_usd) filter (where type = 'expense'), 0)::text as exp,
             coalesce(sum(amount_usd) filter (where type = 'income'), 0)::text as sales
      from app.movement
      where tenant_id = ${tenantId} and deleted_at is null
        and (created_at at time zone 'America/Caracas')::date = ${today}::date
    `),
  );
  return {
    count: Number(r?.n ?? 0),
    expensesUsd: new Decimal(r?.exp ?? 0),
    salesUsd: new Decimal(r?.sales ?? 0),
  };
}

/** E1 que salieron (o quizá salieron) desde su último mensaje: la corrida. */
export async function e1InRun(
  tx: Tx,
  phoneId: string,
  lastInboundAt: Date | null,
): Promise<number> {
  const m = schema.message;
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(m)
    .where(
      and(
        eq(m.phoneId, phoneId),
        eq(m.direction, "out"),
        inArray(m.status, ["ok", "unknown", "sending", LIMITED_STATUS]),
        gt(m.createdAt, lastInboundAt ?? new Date(0)),
        marked(REENGAGE_T_MARK),
      ),
    );
  return r?.n ?? 0;
}

// ---------------------------------------------------------------- números (guardia y /admin)

export type FranjaStats = {
  sent: number;
  replied2h: number;
  kept2h: number;
  less: number;
  nudgesOff: number;
  allOff: number;
};
export type CadenceStats = {
  byFranja: Record<Franja, FranjaStats>;
  levels: Record<CadenceLevel, number>;
};

const zeroFranja = (): FranjaStats => ({
  sent: 0,
  replied2h: 0,
  kept2h: 0,
  less: 0,
  nudgesOff: 0,
  allOff: 0,
});

export function emptyCadenceStats(): CadenceStats {
  return {
    byFranja: { M: zeroFranja(), A: zeroFranja(), N: zeroFranja(), E1: zeroFranja() },
    levels: { completo: 0, ligero: 0, solo_noche: 0, apagado: 0 },
  };
}

/**
 * Conteos del ritmo diario de un negocio desde `since` (solo números): por franja, los envíos, los
 * que tuvieron respuesta o día cumplido dentro de 2 h, y «menos mensajes», «no me recuerdes» y
 * «no me escribas» con esa franja en la auditoría; y el nivel del dueño.
 */
export async function cadenceStats(tx: Tx, tenantId: string, since: Date): Promise<CadenceStats> {
  const out = emptyCadenceStats();
  const sent = rows<{ f: string | null; replied: boolean; kept: boolean }>(
    await tx.execute(sql`
      select x.f,
        exists (select 1 from app.message i where i.phone_id = x.phone_id and i.direction = 'in'
                and i.created_at > x.created_at
                and i.created_at <= x.created_at + ${`${CADENCE_FOLLOW_MS / 1000} seconds`}::interval)
          as replied,
        (exists (select 1 from app.movement v where v.tenant_id = x.tenant_id
                 and v.deleted_at is null and v.created_at > x.created_at
                 and v.created_at <= x.created_at + ${`${CADENCE_FOLLOW_MS / 1000} seconds`}::interval)
         or exists (select 1 from app.no_spend_day d where d.tenant_id = x.tenant_id
                 and d.created_at > x.created_at
                 and d.created_at <= x.created_at + ${`${CADENCE_FOLLOW_MS / 1000} seconds`}::interval))
          as kept
      from (
        select m.phone_id, m.tenant_id, m.created_at,
               (select c->'args'->>'f' from jsonb_array_elements(m.tool_calls) c
                where c->>'name' = ${CADENCE_MARK} limit 1) as f
        from app.message m
        where m.tenant_id = ${tenantId} and m.direction = 'out' and m.status = 'ok'
          and m.created_at >= ${since}
          and m.tool_calls @> ${JSON.stringify([{ name: CADENCE_MARK }])}::jsonb
      ) x
    `),
  );
  for (const r of sent) {
    if (!FRANJAS.includes(r.f as Franja)) continue;
    const s = out.byFranja[r.f as Franja];
    s.sent += 1;
    if (r.replied) s.replied2h += 1;
    if (r.kept) s.kept2h += 1;
  }
  const a = schema.auditLog;
  const complaints = await tx
    .select({ action: a.action, f: sql<string | null>`${a.after}->>'franja'` })
    .from(a)
    .where(
      and(
        eq(a.tenantId, tenantId),
        inArray(a.action, ["cadence_less", "nudge_off", "all_off"]),
        gte(a.createdAt, since),
        sql`${a.after} ? 'franja'`,
      ),
    );
  for (const c of complaints) {
    if (!FRANJAS.includes(c.f as Franja)) continue;
    const s = out.byFranja[c.f as Franja];
    if (c.action === "cadence_less") s.less += 1;
    else if (c.action === "nudge_off") s.nudgesOff += 1;
    else s.allOff += 1;
  }
  const p = schema.phoneNumber;
  const owners = await tx
    .select({ off: p.nudgeOffAt, level: p.cadenceLevel })
    .from(p)
    .where(and(eq(p.tenantId, tenantId), eq(p.role, "owner"), eq(p.status, "active")));
  for (const o of owners) {
    const lvl = effectiveLevel({
      nudgeOffAt: o.off,
      cadenceLevel:
        (["completo", "ligero", "solo_noche", "apagado"] as const).find((l) => l === o.level) ??
        null,
    });
    out.levels[lvl] += 1;
  }
  return out;
}

export function sumCadenceStats(list: CadenceStats[]): CadenceStats {
  const out = emptyCadenceStats();
  for (const s of list) {
    for (const f of FRANJAS)
      for (const k of Object.keys(out.byFranja[f]) as (keyof FranjaStats)[])
        out.byFranja[f][k] += s.byFranja[f][k];
    for (const l of Object.keys(out.levels) as CadenceLevel[]) out.levels[l] += s.levels[l];
  }
  return out;
}

/** ¿La guardia pausa esta franja? Más de 3 quejas por cada 100 envíos (7 días). */
export function guardPaused(s: FranjaStats): boolean {
  return s.less + s.nudgesOff > 0 && (s.less + s.nudgesOff) * 100 > CADENCE_GUARD_PER_100 * s.sent;
}

// ---------------------------------------------------------------- la vuelta

type Owner = {
  id: string;
  e164: string;
  displayName: string | null;
  optIn: Date | null;
  off: Date | null;
  pausedUntil: Date | null;
  reengageAt: Date | null;
  minute: number | null;
  level: string | null;
};

type Pending = {
  phoneId: string;
  e164: string;
  messageId: string;
  f: Franja;
  out: Outbound | null;
  day: ReengageDay | null;
  calls: { name: string; args?: Record<string, unknown> }[];
};

type Look =
  | { kind: "skip"; why: CadenceSkip }
  | { kind: "paused" }
  | { kind: "go"; pending: Pending }
  | { kind: "template"; day: ReengageDay };

type LookCtx = {
  now: Date;
  today: IsoDate;
  flags: HabitSettings;
  guard: Set<Franja>;
  /** La calidad del número (una vez por vuelta, cuando hace falta). */
  green: () => Promise<boolean>;
};

async function ownerOf(tx: Tx, tenantId: string): Promise<Owner | null> {
  const p = schema.phoneNumber;
  const [o] = await tx
    .select({
      id: p.id,
      e164: p.e164,
      displayName: p.displayName,
      optIn: p.nudgeOptInAt,
      off: p.nudgeOffAt,
      pausedUntil: p.nudgePausedUntil,
      reengageAt: p.reengageOptInAt,
      minute: p.reengageMinute,
      level: p.cadenceLevel,
    })
    .from(p)
    .where(and(eq(p.tenantId, tenantId), eq(p.role, "owner"), eq(p.status, "active")))
    .limit(1);
  return o?.e164 ? (o as Owner) : null;
}

async function look(tx: Tx, tenantId: string, c: LookCtx): Promise<Look | null> {
  const o = await ownerOf(tx, tenantId);
  if (!o) return null;
  const now = c.now;
  const level = effectiveLevel({
    nudgeOffAt: o.off,
    cadenceLevel:
      (["completo", "ligero", "solo_noche", "apagado"] as const).find((l) => l === o.level) ?? null,
  });
  if (level === "apagado") return null;
  const win = await serviceWindow(tx, o.id, now);
  const open =
    win.lastInboundAt !== null &&
    now.getTime() - win.lastInboundAt.getTime() < NUDGE_WINDOW_SAFE_MS;
  const f: Franja | null = open
    ? franjaAt(now)
    : o.reengageAt && e1Due(now, o.minute ?? 19 * 60)
      ? "E1"
      : null;
  if (!f) return null;
  const skip = (why: CadenceSkip): Look => ({ kind: "skip", why });
  const todayTouches = await touchesSince(tx, o.id, caracasDayStart(now));
  // Una vez por franja al día (sin contarlo: es la vuelta siguiente).
  if (todayTouches.some((t) => t.f === f)) return null;
  if (!levelAllows(level, f)) return skip("level");
  if (c.guard.has(f)) return skip("guard");
  if (todayTouches.length >= CADENCE_MAX_PER_DAY) return skip("daily_max");
  if (await lastUnsolicitedSince(tx, o.id, new Date(now.getTime() - CADENCE_GAP_MS)))
    return skip("gap");
  if (win.lastInboundAt && now.getTime() - win.lastInboundAt.getTime() < CADENCE_RECENT_INBOUND_MS)
    return skip("recent_inbound");
  if (o.pausedUntil && o.pausedUntil.getTime() > now.getTime()) return skip("paused");
  // US-208: 3 días seguidos con toque y sin día cumplido → 14 días en pausa.
  const since = new Date(Math.max(o.optIn?.getTime() ?? 0, o.pausedUntil?.getTime() ?? 0));
  const ignored = await ignoredInARow(tx, tenantId, o.id, since, now, CADENCE_MAX_PER_DAY * 6);
  if (ignored >= NUDGE_IGNORED_TO_PAUSE) {
    const until = new Date(now.getTime() + NUDGE_PAUSE_DAYS * 86_400_000);
    await tx
      .update(schema.phoneNumber)
      .set({ nudgePausedUntil: until })
      .where(eq(schema.phoneNumber.id, o.id));
    await tx.insert(schema.auditLog).values({
      tenantId,
      actorType: "system",
      actorId: null,
      action: "nudge_auto_pause",
      entity: "phone_number",
      entityId: o.id,
      after: { paused_until: until.toISOString(), ignored: NUDGE_IGNORED_TO_PAUSE },
      channel: "whatsapp",
    });
    return { kind: "paused" };
  }
  const lifecycle =
    (await lifecycleDueToday(tx, tenantId, now)) ||
    (await lastUnsolicitedLifecycleToday(tx, o.id, now));
  if (f === "M" && lifecycle) return skip("lifecycle");
  if (f !== "N" && f !== "E1") {
    const sinceInbound = await touchesSince(tx, o.id, win.lastInboundAt ?? new Date(0));
    const unanswered = sinceInbound.filter((t) => t.f !== "E1").length;
    if (unanswered >= CADENCE_UNANSWERED_TO_NIGHT) return skip("unanswered");
    if (!(await c.green())) return skip("quality");
  }
  const streak = await streakFor(tx, tenantId, now);
  if (f === "E1") {
    if (streak.keptToday) return skip("kept_today");
    const n = await e1InRun(tx, o.id, win.lastInboundAt);
    if (n >= CADENCE_E1_RUN_MAX) return skip("run_done");
    return { kind: "template", day: (["d1", "d2", "d3"] as const)[n] as ReengageDay };
  }
  const name = firstName(o.displayName);
  const lessButton = level === "completo" && todayTouches.length === 0;
  let out: Outbound;
  let close = false;
  if (f === "M") out = es.cadenceMorning({ name, date: c.today, lessButton });
  else if (f === "A") {
    const m = todayTouches.find((t) => t.f === "M");
    if (await keptSince(tx, tenantId, m?.at ?? caracasDayStart(now), c.today))
      return skip("kept_since_m");
    out = es.cadenceLunch({ name, lessButton });
  } else {
    const moves = await movesToday(tx, tenantId, c.today);
    if (streak.keptToday && c.flags.dailyClose) {
      const totals = await closeTotals(tx, tenantId, c.today);
      if (totals.count === 0) return skip("kept_today");
      const [t] = await tx
        .select({ businessType: schema.tenant.businessType })
        .from(schema.tenant)
        .where(eq(schema.tenant.id, tenantId));
      out = es.eveningClose({
        personal: t?.businessType === "personal",
        streak: streak.current,
        date: c.today,
        ...totals,
      });
      close = true;
    } else if (moves.length) out = es.cadenceNightMoves({ moves, lessButton });
    else if (streak.keptToday) return skip("kept_today");
    else out = es.cadenceNightEmpty({ name, date: c.today, lessButton });
  }
  const gate = await takeUnsolicitedSlot(tx, {
    tenantId,
    phoneId: o.id,
    kind: "cadence",
    now,
    tenantBlocked: await tenantBlocked(tx, tenantId, now),
    windowSafeMs: NUDGE_WINDOW_SAFE_MS,
  });
  if (!gate.allow) return skip(gate.reason);
  // El aviso único va en el primer toque libre (M, A o N; nunca en E1) hasta que uno salga OK.
  let withNotice: Outbound | null = null;
  if (!(await noticeShown(tx, o.id))) {
    withNotice = es.withCadenceNotice(out);
    if (!withNotice) return skip("notice_no_fit");
    out = withNotice;
  }
  // Invitación a instalar (A-0059): en los días 1–2, después del mensaje de la mañana, si cabe.
  let invited = false;
  if (f === "M" && (await installInviteDue(tx, { tenantId, phoneId: o.id, role: "owner" }, now))) {
    const withInvite = withInstallInvite(out);
    if (withInvite) {
      out = withInvite;
      invited = true;
    }
  }
  const calls: Pending["calls"] = [
    { name: CADENCE_MARK, args: { f, level, ...(close ? { close: true } : {}) } },
    ...(close ? [{ name: CLOSE_MARK, args: { n: streak.current } }] : []),
    ...(withNotice ? [{ name: CADENCE_NOTICE_MARK }] : []),
    ...(invited ? [{ name: INSTALL_INVITE_MARK, args: { via: "M" } }] : []),
  ];
  const [row] = await tx
    .insert(schema.message)
    .values({
      tenantId,
      phoneId: o.id,
      direction: "out",
      kind: out.type,
      body: out.type === "reaction" ? null : out.body,
      status: "sending",
      createdAt: now,
      toolCalls: calls,
    })
    .returning({ id: schema.message.id });
  if (!row) return null;
  return {
    kind: "go",
    pending: { phoneId: o.id, e164: o.e164, messageId: row.id, f, out, day: null, calls },
  };
}

/** ¿Salió hoy un aviso del ciclo de la prueba? Ocupa el lugar de M. */
async function lastUnsolicitedLifecycleToday(tx: Tx, phoneId: string, now: Date): Promise<boolean> {
  const m = schema.message;
  const [r] = await tx
    .select({ id: m.id })
    .from(m)
    .where(
      and(
        eq(m.phoneId, phoneId),
        eq(m.direction, "out"),
        gte(m.createdAt, caracasDayStart(now)),
        sql`(${marked("lifecycle_survey")} or ${marked("lifecycle_value")}
             or ${marked("lifecycle_trial_end")})`,
      ),
    )
    .limit(1);
  return Boolean(r);
}

/** Segunda mirada de E1 (ya con calidad y tope): la puerta `reengage_t` y la marca. */
async function takeE1(
  tx: Tx,
  tenantId: string,
  now: Date,
  day: ReengageDay,
  template: string,
): Promise<{ kind: "skip"; why: CadenceSkip } | { kind: "go"; pending: Pending } | null> {
  const o = await ownerOf(tx, tenantId);
  if (!o) return null;
  const gate = await takeUnsolicitedSlot(tx, {
    tenantId,
    phoneId: o.id,
    kind: "reengage_t",
    now,
    tenantBlocked: await tenantBlocked(tx, tenantId, now),
    lifecycleDueToday: await lifecycleDueToday(tx, tenantId, now),
  });
  if (!gate.allow) return { kind: "skip", why: gate.reason };
  const level = effectiveLevel({
    nudgeOffAt: o.off,
    cadenceLevel:
      (["completo", "ligero", "solo_noche", "apagado"] as const).find((l) => l === o.level) ?? null,
  });
  const calls: Pending["calls"] = [
    { name: REENGAGE_T_MARK, args: { template, d: day } },
    { name: CADENCE_MARK, args: { f: "E1", level, d: day } },
  ];
  const [row] = await tx
    .insert(schema.message)
    .values({
      tenantId,
      phoneId: o.id,
      direction: "out",
      kind: "template",
      body: null,
      status: "sending",
      createdAt: now,
      toolCalls: calls,
    })
    .returning({ id: schema.message.id });
  if (!row) return null;
  return {
    kind: "go",
    pending: { phoneId: o.id, e164: o.e164, messageId: row.id, f: "E1", out: null, day, calls },
  };
}

export type CadenceTemplates = {
  d1: string;
  d2: string;
  d3: string;
  language: string;
  wabaId: string | null;
};

export type CadenceOpts = {
  now: Date;
  log: Logger;
  tenants: string[];
  flags: HabitSettings;
  /** Las plantillas E1 d1/d2/d3 (`META_REENGAGE_TEMPLATE_D1…D3`). Sin ellas, no sale E1. */
  templates?: CadenceTemplates | null;
  capUsd?: number | null;
  rateUsd?: number;
  /** Plantillas E1 del mes (todas las cuentas) y si ya se avisó o se retuvo hoy (estado común). */
  monthCount: () => Promise<number>;
  heldToday: boolean;
  onCapReached?: (r: { monthTemplates: number; capUsd: number }) => void;
  onHeld?: () => void;
};

/** Una vuelta del ritmo diario v2. Quien llama ya revisó `habits.cadence`. */
export async function runCadence(db: Db, meta: MetaClient, opts: CadenceOpts): Promise<CadenceRun> {
  const run = emptyCadenceRun();
  const now = opts.now;
  const log = opts.log;
  const m = caracasMinute(now);
  if (m < CADENCE_FIRST_MIN || m > CADENCE_LAST_MIN) return { ...run, outside: true };
  const today = asIsoDate(businessDateOf(now));
  const skip = (why: CadenceSkip) => {
    run.skipped[why] = (run.skipped[why] ?? 0) + 1;
  };

  // La guardia: 7 días, todas las cuentas.
  const guardSince = new Date(now.getTime() - CADENCE_GUARD_DAYS * 86_400_000);
  const parts: CadenceStats[] = [];
  for (const tenantId of opts.tenants) {
    try {
      parts.push(await withTenant(db, tenantId, (tx) => cadenceStats(tx, tenantId, guardSince)));
    } catch (err) {
      log.error({ err: errorText(err) }, "ritmo diario: guardia");
    }
  }
  const total = sumCadenceStats(parts);
  const guard = new Set(FRANJAS.filter((f) => guardPaused(total.byFranja[f])));
  run.guardPaused = [...guard];

  let green: boolean | null = null;
  const isGreen = async () => {
    if (green === null) {
      try {
        const p = await meta.phoneNumberFields("quality_rating");
        green = typeof p.quality_rating === "string" && p.quality_rating.toUpperCase() === "GREEN";
      } catch {
        green = false;
      }
    }
    return green;
  };

  // E1: la plantilla de cada día, su calidad (una vez por día de plantilla y vuelta) y el tope.
  const tpl = opts.templates ?? null;
  const rate = opts.rateUsd ?? 0.074;
  let monthCount: number | null = null;
  let heldToday = opts.heldToday;
  const ready = new Map<ReengageDay, CadenceSkip | true>();
  const prepare = async (day: ReengageDay): Promise<CadenceSkip | true> => {
    const known = ready.get(day);
    if (known) return known;
    let r: CadenceSkip | true;
    if (!reengageTemplateOn(opts.flags) || !tpl) r = "template_off";
    else if (opts.capUsd === null || opts.capUsd === undefined || !(opts.capUsd > 0)) r = "no_cap";
    else if (heldToday) r = "held_today";
    else {
      const q = await readQuality(meta, { name: tpl[day], wabaId: tpl.wabaId });
      r =
        q.phoneQuality === null || q.templateStatus === null || q.templateCategory === null
          ? "quality"
          : qualityStop(q)
            ? "quality"
            : true;
      if (r === true && monthCount === null) monthCount = await opts.monthCount();
    }
    ready.set(day, r);
    return r;
  };

  const ctx: LookCtx = { now, today, flags: opts.flags, guard, green: isGreen };
  for (const tenantId of opts.tenants) {
    try {
      const step = await withTenant(db, tenantId, (tx) => look(tx, tenantId, ctx));
      if (!step) continue;
      if (step.kind === "skip") {
        skip(step.why);
        continue;
      }
      if (step.kind === "paused") {
        run.paused += 1;
        continue;
      }
      let p: Pending;
      if (step.kind === "go") p = step.pending;
      else {
        const r = await prepare(step.day);
        if (r !== true) {
          skip(r);
          continue;
        }
        const cap = opts.capUsd as number;
        if (((monthCount ?? 0) + 1) * rate > cap + 1e-9) {
          skip("cap_reached");
          opts.onCapReached?.({ monthTemplates: monthCount ?? 0, capUsd: cap });
          continue;
        }
        const name = (tpl as CadenceTemplates)[step.day];
        const t = await withTenant(db, tenantId, (tx) => takeE1(tx, tenantId, now, step.day, name));
        if (!t) continue;
        if (t.kind === "skip") {
          skip(t.why);
          continue;
        }
        p = t.pending;
        monthCount = (monthCount ?? 0) + 1;
      }
      const setStatus = (set: Record<string, unknown>) =>
        withTenant(db, tenantId, (tx) =>
          tx.update(schema.message).set(set).where(eq(schema.message.id, p.messageId)),
        );
      const withArgs = (extra: Record<string, unknown>) =>
        p.calls.map((c) =>
          c.name === REENGAGE_T_MARK ? { ...c, args: { ...c.args, ...extra } } : c,
        );
      try {
        if (p.out) {
          const r = await sendOutbound(meta, p.e164, p.out);
          await setStatus({
            status: "ok",
            ...(r.waMessageId ? { waMessageId: r.waMessageId } : {}),
          });
          run.sent[p.f] += 1;
          if (p.calls.some((c) => c.name === CLOSE_MARK)) run.closes += 1;
          if (p.calls.some((c) => c.name === CADENCE_NOTICE_MARK)) run.notices += 1;
        } else {
          const t = tpl as CadenceTemplates;
          const r = await meta.sendTemplate(p.e164, t[p.day as ReengageDay], t.language, [], {
            quickReplyPayloads: cadencePayloads(p.day as ReengageDay, today),
          });
          const held = r.messageStatus === "held_for_quality_assessment";
          await setStatus({
            status: "ok",
            ...(r.waMessageId ? { waMessageId: r.waMessageId } : {}),
            ...(held ? { toolCalls: withArgs({ held: true }) } : {}),
          });
          if (held) {
            run.held += 1;
            heldToday = true;
            for (const d of ["d1", "d2", "d3"] as const) ready.set(d, "held_today");
            opts.onHeld?.();
          } else run.sent.E1 += 1;
        }
      } catch (err) {
        const code = err instanceof MetaApiError ? err.code : null;
        run.failed += 1;
        if (!p.out) {
          monthCount = (monthCount ?? 1) - 1;
          const k = code === null ? "otro" : String(code);
          run.failedByCode[k] = (run.failedByCode[k] ?? 0) + 1;
        }
        if (!(err instanceof MetaApiError)) await setStatus({ status: "unknown" });
        else if (!p.out && code === MARKETING_PER_USER_CODE)
          await setStatus({ status: LIMITED_STATUS, toolCalls: withArgs({ code }) });
        else
          await setStatus({
            ...failedSendSet(err),
            ...(p.out ? {} : { toolCalls: withArgs({ code }) }),
          });
        log.warn({ to: maskPhone(p.e164), code, franja: p.f }, "ritmo diario: no enviado");
      }
    } catch (err) {
      log.error({ err: errorText(err) }, "ritmo diario");
    }
  }
  return run;
}
