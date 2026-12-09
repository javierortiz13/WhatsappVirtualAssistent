import { randomUUID } from "node:crypto";
import { eq, schema, withTenant } from "@caja/db";
import { seedTenant } from "@caja/db/seed";
import { createTestDb } from "@caja/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CLOSET_RULE, saveRewardSettings } from "../src/billing/rewards";
import { addDays, businessDateOf } from "../src/domain/dates";
import {
  buyClosetItem,
  buyStreakShield,
  CLOSET_CATALOG,
  closetLockedText,
  closetState,
  SHIELD_PRICE,
  takeOffClosetSlot,
  wearClosetItem,
} from "../src/ledger/closet";
import { saveHabitSettings, streakFor } from "../src/ledger/habits";
import { pointsView, syncPoints } from "../src/ledger/points";

/**
 * Su closet (casita v4, agencia 09/12): huesitos = ganados − canjeados, compras en una transacción,
 * gratis por nivel y de temporada, lo puesto, y el protector de racha (con el cruce de medianoche
 * de Caracas). Reloj fijo: el mediodía de Caracas del 09/12/2026.
 */
const DAY = 86_400_000;
const NOW = new Date("2026-12-09T16:00:00Z");
const TODAY = businessDateOf(NOW);
/** Un instante de Caracas (UTC−4) como Date. */
const ccs = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00-04:00`);

describe("Su closet (v4)", () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  let n = 0;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await saveHabitSettings(t.db, { xp: true }, "test", NOW);
    await saveRewardSettings(t.db, { xpOnSince: addDays(TODAY, -60) }, "test", NOW);
  });

  async function tenant() {
    const id = await seedTenant(t.db, {
      name: "Ana",
      businessType: "retail",
      ownerPhone: `58416${String(1_000_000 + ++n)}`,
    });
    await withTenant(t.db, id, (tx) =>
      tx
        .update(schema.tenant)
        .set({ createdAt: new Date(NOW.getTime() - 90 * DAY) })
        .where(eq(schema.tenant.id, id)),
    );
    const owner = await withTenant(t.db, id, async (tx) => {
      const [p] = await tx.select().from(schema.phoneNumber);
      return p?.id ?? "";
    });
    return { id, owner };
  }
  /** Puntos a mano en el libro (una regla que suma). */
  const give = (id: string, points: number) =>
    withTenant(t.db, id, (tx) =>
      tx.insert(schema.pointsEvent).values({
        tenantId: id,
        rule: "ref_paid",
        refKey: randomUUID(),
        points,
        businessDate: TODAY,
      }),
    );
  const state = (id: string, now = NOW) => withTenant(t.db, id, (tx) => closetState(tx, id, now));
  const buy = (id: string, item: string, now = NOW) =>
    withTenant(t.db, id, (tx) => buyClosetItem(tx, id, item, now));
  const shield = (id: string, token = randomUUID().replaceAll("-", ""), now = NOW) =>
    withTenant(t.db, id, (tx) => buyStreakShield(tx, id, token, now));
  const charges = (id: string) =>
    withTenant(t.db, id, (tx) =>
      tx.select().from(schema.pointsEvent).where(eq(schema.pointsEvent.tenantId, id)),
    ).then((r) => r.filter((e) => e.rule === CLOSET_RULE));
  const record = (tn: { id: string; owner: string }, at: Date) =>
    withTenant(t.db, tn.id, (tx) =>
      tx.insert(schema.movement).values({
        tenantId: tn.id,
        type: "expense",
        amount: "1.00",
        currency: "USD",
        amountUsd: "1.00",
        amountVes: "200.00",
        rateValue: "200.00000000",
        rateSource: "manual",
        businessDate: businessDateOf(at),
        paymentMethod: "unspecified",
        origin: "single",
        sourceChannel: "text",
        createdByPhoneId: tn.owner,
        createdAt: at,
      }),
    );
  const noSpend = (tn: { id: string; owner: string }, day: string) =>
    withTenant(t.db, tn.id, (tx) =>
      tx.insert(schema.noSpendDay).values({ tenantId: tn.id, phoneId: tn.owner, day }),
    );
  const streak = (id: string, now = NOW) => withTenant(t.db, id, (tx) => streakFor(tx, id, now));
  const shieldsOf = (id: string) =>
    withTenant(t.db, id, (tx) =>
      tx.select().from(schema.streakShield).where(eq(schema.streakShield.tenantId, id)),
    );
  /** Un protector comprado en ese instante (sin cobrar: solo para la racha). */
  const plantShield = (id: string, at: Date) =>
    withTenant(t.db, id, (tx) =>
      tx
        .insert(schema.streakShield)
        .values({ tenantId: id, token: randomUUID().replaceAll("-", ""), createdAt: at }),
    );

  describe("saldos", () => {
    it("al lanzar, los huesitos son iguales a los puntos (0 canjes)", async () => {
      const tn = await tenant();
      await give(tn.id, 300);
      const s = await state(tn.id);
      expect(s.points).toBe(300);
      expect(s.huesitos).toBe(300);
      expect(s.shields).toBe(0);
    });
  });

  describe("comprar", () => {
    it("con saldo: guarda el artículo y cobra en huesitos; los puntos no bajan", async () => {
      const tn = await tenant();
      await give(tn.id, 300);
      const r = await buy(tn.id, "bufanda-roja");
      expect(r).toMatchObject({ ok: true, charged: 40 });
      const s = await state(tn.id);
      expect(s.huesitos).toBe(260);
      expect(s.points).toBe(300);
      expect(s.owned.has("bufanda-roja")).toBe(true);
      const c = await charges(tn.id);
      expect(c.map((e) => [e.refKey, e.points])).toEqual([["item:bufanda-roja", -40]]);
    });
    it("sin saldo: no compra ni cobra", async () => {
      const tn = await tenant();
      await give(tn.id, 30);
      expect(await buy(tn.id, "bufanda-roja")).toEqual({ ok: false, error: "balance" });
      expect(await charges(tn.id)).toEqual([]);
      expect((await state(tn.id)).owned.has("bufanda-roja")).toBe(false);
    });
    it("sin el nivel: «Se abre en el nivel …»", async () => {
      const tn = await tenant();
      await give(tn.id, 300); // Guardián
      expect(await buy(tn.id, "sombrero-vaquero")).toEqual({ ok: false, error: "locked" });
      expect(closetLockedText(3)).toBe("Se abre en el nivel Pana Fiel");
      expect(await buy(tn.id, "sombrero-paja")).toMatchObject({ ok: true, charged: 120 });
    });
    it("el mismo artículo dos veces: la segunda no cobra", async () => {
      const tn = await tenant();
      await give(tn.id, 300);
      await buy(tn.id, "gorra-verde");
      expect(await buy(tn.id, "gorra-verde")).toEqual({ ok: false, error: "owned" });
      expect((await charges(tn.id)).length).toBe(1);
      expect((await state(tn.id)).huesitos).toBe(260);
    });
    it("dos toques a la vez: un solo cobro", async () => {
      const tn = await tenant();
      await give(tn.id, 300);
      const both = await Promise.all([buy(tn.id, "collar-cuero"), buy(tn.id, "collar-cuero")]);
      expect(both.filter((r) => r.ok)).toHaveLength(1);
      expect((await charges(tn.id)).length).toBe(1);
      expect((await state(tn.id)).huesitos).toBe(260);
    });
    it("el nivel no baja después de comprar", async () => {
      const tn = await tenant();
      await give(tn.id, 130); // Guardián (100)
      await withTenant(t.db, tn.id, (tx) => syncPoints(tx, tn.id, NOW));
      await buy(tn.id, "bufanda-rayas"); // 120 huesitos
      const s = await state(tn.id);
      expect(s.points).toBeGreaterThanOrEqual(130);
      expect(s.huesitos).toBe(s.points - 120);
      expect(s.level).toBe(2);
      const v = await withTenant(t.db, tn.id, (tx) => pointsView(tx, tn.id, NOW));
      expect(v.level).toBe(2);
      expect(v.total).toBe(s.points);
    });
    it("un artículo que no existe, o uno gratis, no se compra", async () => {
      const tn = await tenant();
      await give(tn.id, 300);
      expect(await buy(tn.id, "nada")).toEqual({ ok: false, error: "unknown" });
      expect(await buy(tn.id, "panuelo-azul")).toEqual({ ok: false, error: "free" });
    });
  });

  describe("gratis", () => {
    it("por nivel: los de su nivel y los de abajo, ninguno de arriba", async () => {
      const tn = await tenant();
      await give(tn.id, 450); // Pana Fiel (400)
      const s = await state(tn.id);
      for (const id of [
        "panuelo-verde",
        "casita-basica",
        "panuelo-azul",
        "mantita",
        "libreta",
        "lamparita",
      ])
        expect(s.owned.has(id)).toBe(true);
      for (const id of ["medalla-collar", "panuelo-dorado", "capa-corta", "trofeo"])
        expect(s.owned.has(id)).toBe(false);
      expect(s.huesitos).toBe(450);
    });
    it("Navidad: se toma gratis solo en diciembre y luego se queda", async () => {
      const tn = await tenant();
      const nov = new Date("2026-11-20T16:00:00Z");
      expect(await buy(tn.id, "gorro-navidad", nov)).toEqual({ ok: false, error: "season" });
      expect(await buy(tn.id, "gorro-navidad")).toMatchObject({ ok: true, charged: 0 });
      expect(await charges(tn.id)).toEqual([]);
      const enero = new Date("2027-01-15T16:00:00Z");
      expect((await state(tn.id, enero)).owned.has("gorro-navidad")).toBe(true);
    });
    it("el catálogo: ids únicos, los precios de cada grupo", () => {
      const ids = CLOSET_CATALOG.map((i) => i.id);
      expect(new Set(ids).size).toBe(ids.length);
      const price = (id: string) => CLOSET_CATALOG.find((i) => i.id === id)?.price;
      expect([
        price("bufanda-roja"),
        price("planta"),
        price("cojin"),
        price("collar-dorado"),
      ]).toEqual([40, 120, 250, 500]);
      expect(price("casita-dos-pisos")).toBe(900);
      expect(CLOSET_CATALOG.filter((i) => i.kind === "buy")).toHaveLength(19);
    });
  });

  describe("ponérselo", () => {
    it("uno por tipo; el pañuelo verde y la casita básica de siempre", async () => {
      const tn = await tenant();
      await give(tn.id, 300);
      expect((await state(tn.id)).worn).toEqual({
        cuello: "panuelo-verde",
        fondo: "casita-basica",
      });
      expect(
        await withTenant(t.db, tn.id, (tx) => wearClosetItem(tx, tn.id, "bufanda-roja", NOW)),
      ).toBe(false);
      await buy(tn.id, "bufanda-roja");
      await buy(tn.id, "bufanda-azul");
      await withTenant(t.db, tn.id, (tx) => wearClosetItem(tx, tn.id, "bufanda-roja", NOW));
      await withTenant(t.db, tn.id, (tx) => wearClosetItem(tx, tn.id, "bufanda-azul", NOW));
      expect((await state(tn.id)).worn.cuello).toBe("bufanda-azul");
      await withTenant(t.db, tn.id, (tx) => takeOffClosetSlot(tx, tn.id, "cuello"));
      expect((await state(tn.id)).worn.cuello).toBe("panuelo-verde");
    });
  });

  describe("protector de racha", () => {
    it("compra (50), el mismo toque no cobra dos veces, máximo 2, sin saldo", async () => {
      const tn = await tenant();
      await give(tn.id, 160);
      expect(await shield(tn.id, "toque-uno-1")).toMatchObject({
        ok: true,
        charged: SHIELD_PRICE,
        held: 1,
      });
      expect(await shield(tn.id, "toque-uno-1")).toMatchObject({ ok: true, charged: 0, held: 1 });
      expect(await shield(tn.id)).toMatchObject({ ok: true, held: 2 });
      expect(await shield(tn.id)).toEqual({ ok: false, error: "max" });
      expect((await state(tn.id)).huesitos).toBe(60);
      const pobre = await tenant();
      await give(pobre.id, 49);
      expect(await shield(pobre.id)).toEqual({ ok: false, error: "balance" });
    });
    it("se usa solo: un día sin nada después de la racha, y la racha sigue", async () => {
      const tn = await tenant();
      for (const d of [5, 4, 3, 2]) await record(tn, ccs(addDays(TODAY, -d), "10:00"));
      await plantShield(tn.id, ccs(addDays(TODAY, -3), "12:00"));
      const s = await streak(tn.id);
      expect(s.current).toBe(5);
      expect(s.last7.at(-2)?.state).toBe("protected");
      expect((await shieldsOf(tn.id))[0]?.usedOn).toBe(addDays(TODAY, -1));
      // Idempotente.
      await streak(tn.id);
      expect((await shieldsOf(tn.id)).filter((x) => x.usedOn)).toHaveLength(1);
    });
    it("sin protector la racha se corta; uno comprado después del día no lo cubre", async () => {
      const sin = await tenant();
      for (const d of [5, 4, 3, 2]) await record(sin, ccs(addDays(TODAY, -d), "10:00"));
      expect((await streak(sin.id)).current).toBe(0);
      await plantShield(sin.id, NOW);
      expect((await streak(sin.id)).current).toBe(0);
      expect((await shieldsOf(sin.id))[0]?.usedOn).toBeNull();
    });
    it("dos días sin nada y un solo protector: cubre el primero y la racha se corta", async () => {
      const tn = await tenant();
      for (const d of [6, 5, 4, 3]) await record(tn, ccs(addDays(TODAY, -d), "10:00"));
      await plantShield(tn.id, ccs(addDays(TODAY, -4), "12:00"));
      expect((await streak(tn.id)).current).toBe(0);
      expect((await shieldsOf(tn.id))[0]?.usedOn).toBe(addDays(TODAY, -2));
    });
    it("medianoche de Caracas: el día se cubre recién cuando cerró", async () => {
      const tn = await tenant();
      const d1 = addDays(TODAY, -1);
      // Último registro: antier a las 23:59 de Caracas (ya es UTC del día siguiente).
      await record(tn, ccs(addDays(TODAY, -2), "23:59"));
      await plantShield(tn.id, ccs(addDays(TODAY, -2), "12:00"));
      // Ayer a las 23:59 (Caracas): ayer todavía no cerró, nada se usa.
      expect((await streak(tn.id, ccs(d1, "23:59"))).current).toBe(1);
      expect((await shieldsOf(tn.id))[0]?.usedOn).toBeNull();
      // Hoy 00:00:30 (Caracas): ayer cerró sin nada, el protector lo cubre.
      const justAfter = new Date(ccs(TODAY, "00:00").getTime() + 30_000);
      expect((await streak(tn.id, justAfter)).current).toBe(2);
      expect((await shieldsOf(tn.id))[0]?.usedOn).toBe(d1);
    });
    it("un día protegido no da +5 ni regala el bono de 7 (no cuenta en «la mitad»)", async () => {
      // 7 días seguidos: 3 con registro, 3 «Hoy no gasté» y 1 protegido → 3 de 7, sin bono.
      const tn = await tenant();
      for (const d of [7, 6, 5]) await record(tn, ccs(addDays(TODAY, -d), "10:00"));
      for (const d of [3, 2, 1]) await noSpend(tn, addDays(TODAY, -d));
      // El día −4 sin nada: lo cubre un protector comprado el −5.
      await plantShield(tn.id, ccs(addDays(TODAY, -5), "12:00"));
      await withTenant(t.db, tn.id, (tx) => syncPoints(tx, tn.id, NOW));
      expect((await shieldsOf(tn.id))[0]?.usedOn).toBe(addDays(TODAY, -4));
      expect((await streak(tn.id)).current).toBe(7);
      const ev = await withTenant(t.db, tn.id, (tx) =>
        tx.select().from(schema.pointsEvent).where(eq(schema.pointsEvent.tenantId, tn.id)),
      );
      expect(ev.filter((e) => e.rule === "streak_bonus")).toEqual([]);
      expect(ev.some((e) => e.rule === "record_day" && e.refKey === addDays(TODAY, -4))).toBe(
        false,
      );
      // Control: con ese día anotado (4 de 7) sí hay bono.
      const otro = await tenant();
      for (const d of [7, 6, 5, 4]) await record(otro, ccs(addDays(TODAY, -d), "10:00"));
      for (const d of [3, 2, 1]) await noSpend(otro, addDays(TODAY, -d));
      await withTenant(t.db, otro.id, (tx) => syncPoints(tx, otro.id, NOW));
      const ev2 = await withTenant(t.db, otro.id, (tx) =>
        tx.select().from(schema.pointsEvent).where(eq(schema.pointsEvent.tenantId, otro.id)),
      );
      expect(ev2.filter((e) => e.rule === "streak_bonus")).toHaveLength(1);
    });
  });
});
