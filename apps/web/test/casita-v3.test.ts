import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Decimal } from "@caja/core/domain";
import { schema, withTenant } from "@caja/db";
import { seedTenant } from "@caja/db/seed";
import { createTestDb } from "@caja/db/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  backFor,
  budgetLine,
  budgetNote,
  dayHeader,
  dayName,
  donutGradient,
  donutSlices,
  emptyIncome,
  emptyMovements,
  groupByDay,
  rowTags,
  tabFor,
} from "../lib/casita";

/** La casita v3 (A-0060): S1 Movimientos, S2 Ingresos y ventas, S3 Categorías, S4, S5. */
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ db: () => state.db }));

const d = (n: number | string) => new Decimal(n);

describe("S1: encabezado de día y etiquetas", () => {
  it("dayName: «lunes 7» (día de Caracas, sin cero)", () => {
    expect(dayName("2026-12-07")).toBe("lunes 7");
    expect(dayName("2026-12-10")).toBe("jueves 10");
  });
  it("Hoy · Ayer · otro día, con el neto con signo", () => {
    expect(dayHeader("2026-12-09", "2026-12-09", d("-18.5"))).toBe("Hoy · miércoles 9 · −$18,50");
    expect(dayHeader("2026-12-08", "2026-12-09", d(4))).toBe("Ayer · martes 8 · +$4,00");
    expect(dayHeader("2026-12-03", "2026-12-09", d(0))).toBe("Jueves 3 · +$0,00");
  });
  it("groupByDay: un grupo por fecha, en orden, con gastos en − e ingresos en +", () => {
    const rows = [
      { businessDate: "2026-12-09", type: "expense", amountUsd: "10.00" },
      { businessDate: "2026-12-09", type: "income", amountUsd: "4.50" },
      { businessDate: "2026-12-07", type: "expense", amountUsd: "2.00" },
    ];
    const days = groupByDay(rows);
    expect(days.map((x) => x.date)).toEqual(["2026-12-09", "2026-12-07"]);
    expect(days[0]?.net.toFixed(2)).toBe("-5.50");
    expect(days[0]?.rows).toHaveLength(2);
    expect(days[1]?.net.toFixed(2)).toBe("-2.00");
    expect(groupByDay([])).toEqual([]);
  });
  it("rowTags: «por audio» y «lo anotó {empleado}» (solo el primer nombre)", () => {
    const base = { sourceChannel: "text", authorRole: "owner", authorName: "Ana Pérez" };
    expect(rowTags(base)).toEqual([]);
    expect(rowTags({ ...base, sourceChannel: "voice" })).toEqual(["por audio"]);
    expect(rowTags({ ...base, authorRole: "employee", authorName: "Luis Gómez" })).toEqual([
      "lo anotó Luis",
    ]);
    expect(rowTags({ sourceChannel: "voice", authorRole: "employee", authorName: null })).toEqual([
      "por audio",
      "lo anotó alguien del equipo",
    ]);
    expect(rowTags({ sourceChannel: "dashboard", authorRole: null, authorName: null })).toEqual([]);
  });
});

describe("textos vacíos (Contenido, 09/12)", () => {
  const v = { q: "", ym: "2026-12", today: "2026-12-09", monthName: "noviembre" };
  it("S1: este mes, otro mes, y con búsqueda", () => {
    expect(emptyMovements(v)).toBe("Nada anotado este mes.");
    expect(emptyMovements({ ...v, ym: "2026-11" })).toBe("Nada anotado en noviembre.");
    expect(emptyMovements({ ...v, q: "pan" })).toBe("Nada con «pan» este mes.");
    expect(emptyMovements({ ...v, q: "pan", ym: "2026-11" })).toBe("Nada con «pan» en noviembre.");
  });
  it("S2: personal e ingresos; negocio, ingresos ni ventas", () => {
    expect(emptyIncome("diciembre", true)).toBe("En diciembre no hay ingresos anotados.");
    expect(emptyIncome("diciembre", false)).toBe(
      "En diciembre no hay ingresos ni ventas anotados.",
    );
  });
});

describe("S2/S3: la dona", () => {
  it("de mayor a menor, porcentajes y un color por porción", () => {
    const s = donutSlices([
      { key: "a", name: "Sueldo", usd: d(30) },
      { key: "b", name: "Ventas", usd: d(70) },
      { key: "c", name: "Nada", usd: d(0) },
    ]);
    expect(s.map((x) => [x.name, x.pct])).toEqual([
      ["Ventas", 70],
      ["Sueldo", 30],
    ]);
    expect(new Set(s.map((x) => x.color)).size).toBe(2);
    expect(donutGradient(s)).toBe("conic-gradient(#3fe0b0 0.0% 70.0%, #f5b04c 70.0% 100.0%)");
  });
  it("más de 6 → 5 y «Otros» con el resto; sin total, ninguna", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      key: `k${i}`,
      name: `C${i}`,
      usd: d(10 - i),
    }));
    const s = donutSlices(many);
    expect(s).toHaveLength(6);
    expect(s[5]?.name).toBe("Otros");
    expect(s[5]?.usd.toNumber()).toBe(5 + 4 + 3);
    expect(donutSlices([{ key: "x", name: "X", usd: d(0) }])).toEqual([]);
  });
});

describe("S3: tope y lo que queda", () => {
  it("budgetLine: al mes, a la quincena o sin tope", () => {
    expect(budgetLine({ amountUsd: d(200), period: "monthly" })).toBe("de $200,00 al mes");
    expect(budgetLine({ amountUsd: d(80), period: "biweekly" })).toBe("de $80,00 a la quincena");
    expect(budgetLine(null)).toBe("sin tope");
  });
  it("budgetNote: «Te quedan» por debajo del aviso, «Ojo: vas en» desde el 80 % o pasado", () => {
    expect(budgetNote({ remainingUsd: d(45), pct: 55 }, 80)).toEqual({
      text: "Te quedan $45,00",
      warn: false,
    });
    expect(budgetNote({ remainingUsd: d(10), pct: 80 }, 80)).toEqual({
      text: "Ojo: vas en 80 %",
      warn: true,
    });
    expect(budgetNote({ remainingUsd: d(-5), pct: 102 }, 80).text).toBe("Ojo: vas en 102 %");
  });
});

describe("pestañas: las sub-pantallas cuelgan de Mi plata", () => {
  it("S1–S5 → pestaña Mi plata y «‹ Mi plata»", () => {
    for (const p of [
      "/movimientos",
      "/mi-plata/ingresos",
      "/ajustes/categorias",
      "/ajustes/cuentas",
      "/cierres",
    ]) {
      expect(tabFor(p)).toBe("plata");
      expect(backFor(p)).toEqual({ href: "/mi-plata", label: "Mi plata" });
    }
  });
});

describe("textos de §4 en las pantallas", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  const s1 = read("../app/(app)/casita/casita-movimientos.tsx");
  const s2 = read("../app/(app)/mi-plata/ingresos/page.tsx");
  const s3 = read("../app/(app)/casita/casita-categorias.tsx");
  const s4 = read("../app/(app)/ajustes/cuentas/page.tsx");
  const s5 = read("../app/(app)/cierres/page.tsx");
  const hub = read("../app/(app)/mi-plata/page.tsx");
  it.each([
    [
      s1,
      [
        "Todo",
        "Gastos",
        "Más ▾",
        "Eliminados",
        "Por categoría",
        "Por fuente",
        "Buscar",
        "Yo",
        "Equipo",
        "Toca un movimiento para verlo, corregirlo o borrarlo.",
      ],
    ],
    [
      s2,
      [
        "Ingresos y ventas",
        "De dónde entró",
        "Toca para ver cada una",
        "Últimos ingresos",
        "Anotar un ingreso",
        ["Ingresos de $", "{monthName} por fuente"].join(""),
      ],
    ],
    [
      s3,
      [
        "Toca una categoría para ver sus gastos",
        "Tus categorías",
        "Editar",
        "+ Ponerle un tope",
        "+ Nueva categoría",
        "Nombre, tope (mensual o quincenal) y desactivar.",
      ],
    ],
    [
      s4,
      [
        "Total en tus cuentas",
        "a la tasa BCV del",
        "Agregar una cuenta",
        "Cambios USDT",
        "Si cobras en USDT y pagas en Bs",
      ],
    ],
    [
      s5,
      [
        '"Día"',
        '"Semana"',
        '"Rango"',
        ["Cierre de hoy · $", "{dayName(today)}"].join(""),
        "Entró",
        "Salió",
        "Neto del día",
        "Neto de los últimos 7 días",
        "Exportar este cierre a Excel",
        "Rango: hasta 12 meses.",
      ],
    ],
  ])("cada texto está", (src, texts) => {
    for (const t of texts) expect(src).toContain(t);
  });
  it("la tarjeta «Ingresos y ventas» de Mi plata abre S2", () => {
    expect(hub).toContain('href: "/mi-plata/ingresos"');
  });
  it("cada pantalla vieja solo cambia con la casita (casitaMode)", () => {
    for (const src of [
      s4,
      s5,
      read("../app/(app)/movimientos/page.tsx"),
      read("../app/(app)/ajustes/categorias/page.tsx"),
    ])
      expect(src).toContain("if (await casitaMode(session))");
    expect(s2).toContain('if (!(await casitaMode(session))) redirect("/inicio")');
  });
});

describe("casitaMovementsBetween (base de prueba)", () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  let tenantId = "";
  let owner = "";
  let employee = "";
  const panelUser = randomUUID();
  beforeAll(async () => {
    t = await createTestDb();
    state.db = t.db;
    tenantId = await seedTenant(t.db, {
      name: "Bodega",
      businessType: "retail",
      ownerPhone: "584140000001",
    });
    await withTenant(t.db, tenantId, async (tx) => {
      owner = (await tx.select().from(schema.phoneNumber))[0]?.id ?? "";
      await tx.insert(schema.userAccount).values({ id: panelUser, email: "panel@ejemplo.com" });
      employee = randomUUID();
      await tx.insert(schema.phoneNumber).values({
        id: employee,
        tenantId,
        e164: "584140000002",
        role: "employee",
        status: "active",
        displayName: "Luis Gómez",
      });
      const mv = (o: {
        desc: string;
        type?: string;
        by?: string | null;
        channel?: string;
        date?: string;
        deleted?: boolean;
      }) => ({
        tenantId,
        type: o.type ?? "expense",
        amount: "5.00",
        currency: "USD",
        amountUsd: "5.00",
        amountVes: "0.00",
        rateValue: "200.00000000",
        rateSource: "manual",
        businessDate: o.date ?? "2026-12-08",
        paymentMethod: "unspecified",
        origin: "single",
        sourceChannel: o.channel ?? "text",
        description: o.desc,
        ...(o.by === null ? { createdByUserId: panelUser } : { createdByPhoneId: o.by ?? owner }),
        ...(o.deleted ? { deletedAt: new Date() } : {}),
      });
      await tx
        .insert(schema.movement)
        .values([
          mv({ desc: "Harina PAN" }),
          mv({ desc: "Pan dulce 100%", by: employee, channel: "voice" }),
          mv({ desc: "Venta de queso", type: "income", by: employee }),
          mv({ desc: "Luz", by: null, channel: "dashboard" }),
          mv({ desc: "Pan viejo", deleted: true }),
          mv({ desc: "Pan de noviembre", date: "2026-11-30" }),
        ]);
    });
  });
  afterAll(() => t.close());

  const run = async (f: Parameters<typeof import("../lib/queries").casitaMovementsBetween>[3]) => {
    const { casitaMovementsBetween } = await import("../lib/queries");
    const rows = await casitaMovementsBetween(
      tenantId,
      "2026-12-01" as never,
      "2026-12-31" as never,
      f,
    );
    return rows.map((r) => r.description).sort();
  };

  it("sin filtros: el mes, sin eliminados, con el autor", async () => {
    expect(await run({})).toEqual(["Harina PAN", "Luz", "Pan dulce 100%", "Venta de queso"]);
    const { casitaMovementsBetween } = await import("../lib/queries");
    const rows = await casitaMovementsBetween(
      tenantId,
      "2026-12-01" as never,
      "2026-12-31" as never,
    );
    const dulce = rows.find((r) => r.description === "Pan dulce 100%");
    expect(rowTags(dulce as NonNullable<typeof dulce>)).toEqual(["por audio", "lo anotó Luis"]);
  });
  it("Buscar: sin distinguir mayúsculas; % y _ son literales", async () => {
    expect(await run({ search: "pan" })).toEqual(["Harina PAN", "Pan dulce 100%"]);
    expect(await run({ search: "100%" })).toEqual(["Pan dulce 100%"]);
    expect(await run({ search: "%" })).toEqual(["Pan dulce 100%"]);
    expect(await run({ search: "_" })).toEqual([]);
  });
  it("Yo · Equipo: el dueño y el panel son Yo; los empleados, Equipo", async () => {
    expect(await run({ who: "yo" })).toEqual(["Harina PAN", "Luz"]);
    expect(await run({ who: "equipo" })).toEqual(["Pan dulce 100%", "Venta de queso"]);
    expect(await run({ who: "equipo", type: "income" })).toEqual(["Venta de queso"]);
  });
  it("Eliminados", async () => {
    expect(await run({ deleted: true })).toEqual(["Pan viejo"]);
  });
  it("hasTeam: con un empleado, sí", async () => {
    const { hasTeam } = await import("../lib/queries");
    expect(await hasTeam(tenantId)).toBe(true);
    const solo = await seedTenant(t.db, {
      name: "Solo",
      businessType: "retail",
      ownerPhone: "584140000003",
    });
    expect(await hasTeam(solo)).toBe(false);
  });
});
