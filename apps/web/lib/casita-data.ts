import "server-only";
import {
  budgetStatuses,
  getRateInfo,
  habitSettings,
  keptDays,
  LEVEL_NAMES,
  type Level,
  POINT_RULES,
  pointsBalance,
  pointsView,
  streakFor,
  syncPoints,
  tenantPhones,
} from "@caja/core";
import { addDays, Decimal, type IsoDate } from "@caja/core/domain";
import { and, eq, rows, schema, sql, type Tx, withTenant } from "@caja/db";
import type { Today } from "./casita";
import { db } from "./db";
import { todayInCaracas } from "./queries";
import { type Rocco, type RoccoSignals, roccoFor } from "./rocco";

export type CasitaData = {
  name: string | null;
  today: Today;
  /** Registros de hoy (gastos e ingresos): el plato. */
  records: number;
  streak: number;
  noSpendToday: boolean;
  /** «Hoy no gasté» (C7): con `noSpend` encendido y nada anotado hoy (ni gastos ni ingresos). */
  canNoSpend: boolean;
  /**
   * Con `xp`. `total` = los puntos ganados (de por vida: el nivel); `huesitos` = ganados −
   * canjeados (lo que se gasta en el closet, casita v4).
   */
  points: { total: number; huesitos: number; level: Level; levelName: string } | null;
  rate: { date: string; value: Decimal } | null;
  /** Casita v2: el estado de Rocco, su imagen y su burbuja. */
  rocco: Rocco;
};

/** La acción de `audit_log` con los momentos ya vistos (celebraciones y avisos de Preocupado). */
export const MOMENT_ACTION = "casita_moment";

/** Un presupuesto que hoy pasó del 80 % o que hoy se pasó, el de más porcentaje. */
async function budgetToday(
  tx: Tx,
  tenantId: string,
  today: IsoDate,
): Promise<RoccoSignals["budget"]> {
  const statuses = await budgetStatuses(tx, tenantId, today);
  if (!statuses.length) return { over: null, warn: null };
  const todayByCat = rows<{ category_id: string; total: string }>(
    await tx.execute(sql`
      select category_id, coalesce(sum(amount_usd), 0)::text as total
      from ${schema.movement}
      where tenant_id = ${tenantId} and type = 'expense' and deleted_at is null
        and business_date = ${today}::date and category_id is not null
      group by category_id
    `),
  );
  let over: RoccoSignals["budget"]["over"] = null;
  let warn: RoccoSignals["budget"]["warn"] = null;
  for (const s of [...statuses].sort((a, b) => b.pct - a.pct)) {
    const todayCat = new Decimal(
      todayByCat.find((r) => r.category_id === s.categoryId)?.total ?? 0,
    );
    if (todayCat.isZero() || s.amountUsd.isZero()) continue;
    const before = s.spentUsd.minus(todayCat);
    if (!over && s.spentUsd.gt(s.amountUsd) && before.lte(s.amountUsd))
      over = { key: `pre:over:${s.categoryId}:${s.from}`, amount: s.spentUsd.minus(s.amountUsd) };
    else if (!warn && s.pct >= 80 && before.mul(100).div(s.amountUsd).lt(80))
      warn = { key: `pre:80:${s.categoryId}:${s.from}`, pct: s.pct };
  }
  return { over, warn };
}

/** Lo que muestra la casita del dueño, hoy (día de Caracas). */
export async function casitaData(
  tenantId: string,
  userId: string,
  now: Date = new Date(),
  /**
   * El preview de la casita (CASITA_PREVIEW, fuera de producción): los +2 de «Hoy no gasté» de hoy
   * se pueden probar antes del deploy, sin pagar días pasados.
   */
  preview = false,
): Promise<CasitaData> {
  const today = todayInCaracas();
  const [rate, flags, [account]] = await Promise.all([
    getRateInfo(db(), today),
    habitSettings(db()),
    db()
      .select({ name: schema.userAccount.name })
      .from(schema.userAccount)
      .where(eq(schema.userAccount.id, userId)),
  ]);
  return withTenant(db(), tenantId, async (tx) => {
    const streak = await streakFor(tx, tenantId, now);
    const byType = rows<{ type: string; n: number; total: string }>(
      await tx.execute(sql`
        select type, count(*)::int as n, coalesce(sum(amount_usd), 0)::text as total
        from ${schema.movement}
        where tenant_id = ${tenantId} and business_date = ${today}::date and deleted_at is null
        group by type
      `),
    );
    const of = (type: string) => {
      const r = byType.find((x) => x.type === type);
      return { n: r?.n ?? 0, total: new Decimal(r?.total ?? 0) };
    };
    const todayTotals: Today = { expenses: of("expense"), incomes: of("income") };
    const records = todayTotals.expenses.n + todayTotals.incomes.n;

    // Los puntos primero: una subida de nivel de esta sincronización ya cuenta para Rocco.
    let points: CasitaData["points"] = null;
    if (flags.xp) {
      await syncPoints(tx, tenantId, now, { flags, ...(preview ? { noSpendSince: today } : {}) });
      const v = await pointsView(tx, tenantId, now);
      const bal = await pointsBalance(tx, tenantId, now);
      points = {
        total: bal.earned,
        huesitos: bal.available,
        level: v.level,
        levelName: LEVEL_NAMES[v.level],
      };
    }

    // Lo que necesita Rocco: el último registro de hoy, la primera anotación, el «día movido»,
    // el día cerrado, la subida de nivel y los momentos ya vistos.
    const from30 = addDays(today, -30);
    const [sig] = rows<{
      last_type: string | null;
      first_day: string | null;
      prev_total: string;
      prev_days: number;
      closed: boolean;
      level_day: string | null;
      level: number;
      created_day: string;
    }>(
      await tx.execute(sql`
        select
          (select type from ${schema.movement}
            where tenant_id = ${tenantId} and deleted_at is null
              and (created_at at time zone 'America/Caracas')::date = ${today}::date
            order by created_at desc limit 1) as last_type,
          (select min((created_at at time zone 'America/Caracas')::date)::text
            from ${schema.movement} where tenant_id = ${tenantId} and deleted_at is null)
            as first_day,
          (select coalesce(sum(amount_usd), 0)::text from ${schema.movement}
            where tenant_id = ${tenantId} and type = 'expense' and deleted_at is null
              and business_date >= ${from30}::date and business_date < ${today}::date)
            as prev_total,
          (select count(distinct business_date)::int from ${schema.movement}
            where tenant_id = ${tenantId} and type = 'expense' and deleted_at is null
              and business_date >= ${from30}::date and business_date < ${today}::date)
            as prev_days,
          exists (select 1 from app.points_event
            where tenant_id = ${tenantId} and rule = 'close_day' and ref_key = ${today})
            as closed,
          (select (points_level_at at time zone 'America/Caracas')::date::text
            from app.tenant where id = ${tenantId}) as level_day,
          (select points_level from app.tenant where id = ${tenantId}) as level,
          (select (created_at at time zone 'America/Caracas')::date::text
            from app.tenant where id = ${tenantId}) as created_day
      `),
    );
    const kept = [...(await keptDays(tx, tenantId)).keys()].filter((d) => d <= today).sort();
    const lastKept = kept.at(-1) ?? null;
    const daysBetween = (a: string, b: string) =>
      Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
    const expensesToday = todayTotals.expenses.total;
    const prevAvg = new Decimal(sig?.prev_total ?? 0).div(30);
    const busyDay =
      (sig?.prev_days ?? 0) >= 7 && expensesToday.gt(0) && expensesToday.gte(prevAvg.mul(2))
        ? expensesToday
        : null;
    const seen = new Set(
      (
        await tx
          .select({ key: sql<string>`${schema.auditLog.after}->>'key'` })
          .from(schema.auditLog)
          .where(
            and(eq(schema.auditLog.tenantId, tenantId), eq(schema.auditLog.action, MOMENT_ACTION)),
          )
      ).map((r) => r.key),
    );

    const owner = (await tenantPhones(tx, tenantId)).find((p) => p.role === "owner");
    const raw = account?.name ?? owner?.displayName ?? "";
    const name = raw.trim().split(/\s+/)[0] || null;
    const level = (sig?.level ?? 1) as Level;
    const rocco = roccoFor({
      now,
      name,
      today: todayTotals,
      lastRecord:
        sig?.last_type === "income" ? "income" : sig?.last_type === "expense" ? "expense" : null,
      noSpendToday: streak.noSpendToday,
      keptToday: streak.keptToday,
      streak: streak.current,
      daysSinceKept: lastKept ? daysBetween(lastKept, today) : null,
      accountDays: sig?.created_day ? daysBetween(sig.created_day, today) : 0,
      xp: flags.xp,
      noSpendPoints: POINT_RULES.no_spend_day,
      levelUpToday: sig?.level_day === today && level > 1 ? LEVEL_NAMES[level] : null,
      firstRecordToday: sig?.first_day === today,
      budget: await budgetToday(tx, tenantId, today),
      busyDay,
      dayClosed: Boolean(sig?.closed),
      seen,
    });
    // Una sola vez: el momento que se muestra queda como visto.
    if (rocco.moment)
      await tx.insert(schema.auditLog).values({
        tenantId,
        actorType: "user",
        actorId: userId,
        action: MOMENT_ACTION,
        entity: "tenant",
        entityId: tenantId,
        after: { key: rocco.moment },
        channel: "dashboard",
        createdAt: now,
      });
    return {
      name,
      today: todayTotals,
      records,
      streak: streak.current,
      noSpendToday: streak.noSpendToday,
      canNoSpend: flags.noSpend && !streak.recordedToday && records === 0,
      points,
      rate: rate.current ? { date: rate.current.effectiveDate, value: rate.current.value } : null,
      rocco,
    };
  });
}
