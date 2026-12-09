import { randomUUID } from "node:crypto";
import { saveHabitSettings, saveRewardSettings } from "@caja/core";
import { addDays, businessDateOf } from "@caja/core/domain";
import { and, eq, schema, withTenant } from "@caja/db";
import { seedTenant } from "@caja/db/seed";
import { createTestDb } from "@caja/db/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Casita v2: lo que `casitaData` lee de la base para Rocco (contra una base de prueba). Reloj real:
 * los registros se crean ahora. Solo se prueba lo que no depende de la hora del día.
 */
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ db: () => state.db }));

describe("casitaData (base de prueba)", () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  const userId = randomUUID();
  let n = 0;
  beforeAll(async () => {
    t = await createTestDb();
    state.db = t.db;
    await t.db
      .insert(schema.userAccount)
      .values({ id: userId, email: "ana@ejemplo.com", name: "Ana Pérez" });
    await saveHabitSettings(t.db, { xp: true, noSpend: true }, "test", new Date());
    await saveRewardSettings(
      t.db,
      { xpOnSince: addDays(businessDateOf(new Date()), -60) },
      "test",
      new Date(),
    );
  });
  afterAll(() => t.close());

  async function tenant(daysOld = 30) {
    const id = await seedTenant(t.db, {
      name: "Bodega",
      businessType: "retail",
      ownerPhone: `58414${String(1_000_000 + ++n)}`,
    });
    await withTenant(t.db, id, (tx) =>
      tx
        .update(schema.tenant)
        .set({ createdAt: new Date(Date.now() - daysOld * 86_400_000) })
        .where(eq(schema.tenant.id, id)),
    );
    const owner = await withTenant(
      t.db,
      id,
      async (tx) => (await tx.select().from(schema.phoneNumber))[0]?.id ?? "",
    );
    return { id, owner };
  }
  const expense = (
    tn: { id: string; owner: string },
    usd: string,
    o: { at?: Date; categoryId?: string } = {},
  ) =>
    withTenant(t.db, tn.id, (tx) =>
      tx.insert(schema.movement).values({
        tenantId: tn.id,
        type: "expense",
        amount: usd,
        currency: "USD",
        amountUsd: usd,
        amountVes: "0.00",
        rateValue: "200.00000000",
        rateSource: "manual",
        businessDate: businessDateOf(o.at ?? new Date()),
        paymentMethod: "unspecified",
        origin: "single",
        sourceChannel: "text",
        createdByPhoneId: tn.owner,
        createdAt: o.at ?? new Date(),
        ...(o.categoryId ? { categoryId: o.categoryId } : {}),
      }),
    );
  const moments = (tenantId: string) =>
    withTenant(t.db, tenantId, (tx) =>
      tx
        .select({ after: schema.auditLog.after })
        .from(schema.auditLog)
        .where(
          and(eq(schema.auditLog.tenantId, tenantId), eq(schema.auditLog.action, "casita_moment")),
        ),
    );
  const load = async (tenantId: string) => {
    const { casitaData } = await import("../lib/casita-data");
    return casitaData(tenantId, userId, new Date());
  };

  it("la primera anotación: Celebrando una vez; la segunda vez, ya no", async () => {
    const tn = await tenant();
    await expense(tn, "3.00");
    const first = await load(tn.id);
    expect(first.rocco).toMatchObject({
      state: "celebrando",
      text: "¡Tu primera anotación! Así de fácil 🐾",
      moment: "cel:first",
    });
    expect(first.name).toBe("Ana");
    expect(first.records).toBe(1);
    expect((await moments(tn.id)).map((m) => (m.after as { key: string }).key)).toEqual([
      "cel:first",
    ]);
    const again = await load(tn.id);
    expect(again.rocco.state).not.toBe("celebrando");
    expect(await moments(tn.id)).toHaveLength(1);
  });

  it("se pasó del presupuesto hoy: Preocupado una vez, con cuánto", async () => {
    const tn = await tenant();
    // Ya anotó antes (no es la primera anotación).
    await expense(tn, "1.00", { at: new Date(Date.now() - 10 * 86_400_000) });
    const [cat] = await withTenant(t.db, tn.id, (tx) =>
      tx.select().from(schema.category).where(eq(schema.category.tenantId, tn.id)).limit(1),
    );
    if (!cat) throw new Error("sin categorías");
    await withTenant(t.db, tn.id, (tx) =>
      tx
        .insert(schema.budget)
        .values({ tenantId: tn.id, categoryId: cat.id, period: "monthly", amountUsd: "10.00" }),
    );
    await expense(tn, "15.00", { categoryId: cat.id });
    const d = await load(tn.id);
    expect(d.rocco.state).toBe("preocupado");
    expect(d.rocco.text).toBe("Te pasaste por $5,00. Lo dejo anotado.");
    expect((await load(tn.id)).rocco.text).not.toContain("Te pasaste");
  });

  it("3 días sin nada: Echado (si no es de noche con racha)", async () => {
    const tn = await tenant();
    await expense(tn, "1.00", { at: new Date(Date.now() - 4 * 86_400_000) });
    expect((await load(tn.id)).rocco.state).toBe("echado");
  });

  it("puntos y huesitos: al lanzar, iguales (sin canjes); el nivel, con xp", async () => {
    const tn = await tenant();
    const d = await load(tn.id);
    expect(d.points).toMatchObject({ level: 1, levelName: "Cachorro" });
    // Los 20 de terminar el registro.
    expect(d.points?.total).toBe(20);
    expect(d.points?.huesitos).toBe(20);
  });
});
