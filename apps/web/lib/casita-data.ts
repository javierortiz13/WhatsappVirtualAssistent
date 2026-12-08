import "server-only";
import {
  getRateInfo,
  habitSettings,
  LEVEL_NAMES,
  type Level,
  pointsView,
  streakFor,
  syncPoints,
  tenantPhones,
} from "@caja/core";
import { Decimal } from "@caja/core/domain";
import { eq, rows, schema, sql, withTenant } from "@caja/db";
import type { Today } from "./casita";
import { db } from "./db";
import { todayInCaracas } from "./queries";

export type CasitaData = {
  name: string | null;
  today: Today;
  /** Registros de hoy (gastos e ingresos): el plato. */
  records: number;
  streak: number;
  noSpendToday: boolean;
  /** «Hoy no gasté» (C7): con `noSpend` encendido y nada anotado hoy (ni gastos ni ingresos). */
  canNoSpend: boolean;
  points: { total: number; level: Level; levelName: string } | null;
  rate: { date: string; value: Decimal } | null;
};

/** Lo que muestra la casita del dueño, hoy (día de Caracas). */
export async function casitaData(
  tenantId: string,
  userId: string,
  now: Date = new Date(),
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
    let points: CasitaData["points"] = null;
    if (flags.xp) {
      await syncPoints(tx, tenantId, now, { flags });
      const v = await pointsView(tx, tenantId, now);
      points = { total: v.total, level: v.level, levelName: LEVEL_NAMES[v.level] };
    }
    const owner = (await tenantPhones(tx, tenantId)).find((p) => p.role === "owner");
    const raw = account?.name ?? owner?.displayName ?? "";
    return {
      name: raw.trim().split(/\s+/)[0] || null,
      today: todayTotals,
      records,
      streak: streak.current,
      noSpendToday: streak.noSpendToday,
      canNoSpend: flags.noSpend && !streak.recordedToday && records === 0,
      points,
      rate: rate.current ? { date: rate.current.effectiveDate, value: rate.current.value } : null,
    };
  });
}
