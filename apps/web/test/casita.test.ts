import { readFileSync } from "node:fs";
import { Decimal } from "@caja/core/domain";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  backFor,
  bebederoFor,
  bubbleFor,
  casitaEnabled,
  comparisonLine,
  fondoFor,
  periodBounds,
  platoFor,
  previousMonthToDate,
  sceneLabel,
  streakText,
  tabFor,
  waPrefixLink,
} from "../lib/casita";
import type { CasitaData } from "../lib/casita-data";

/** La casita de Rocco v1 (A-0060): interruptor, escena, textos, enlaces y pestañas. */
const at = (hhmm: string) => new Date(`2026-12-08T${hhmm}:00-04:00`);
const zero = { n: 0, total: new Decimal(0) };

describe("interruptor: quién ve la casita", () => {
  const base = { flag: false, preview: false, vercelEnv: "production", role: "owner" };
  it("apagado → el panel de hoy", () => {
    expect(casitaEnabled(base)).toBe(false);
  });
  it("CASITA_PREVIEW=1 en el preview → la casita, aunque el interruptor esté apagado", () => {
    expect(casitaEnabled({ ...base, preview: true, vercelEnv: "preview" })).toBe(true);
  });
  it("CASITA_PREVIEW=1 en producción → nada (solo vale en el preview)", () => {
    expect(casitaEnabled({ ...base, preview: true, vercelEnv: "production" })).toBe(false);
  });
  it("empleado → el panel de hoy, con el interruptor o con el preview", () => {
    expect(casitaEnabled({ ...base, role: "employee", flag: true })).toBe(false);
    expect(casitaEnabled({ ...base, role: "employee", preview: true, vercelEnv: "preview" })).toBe(
      false,
    );
  });
  it("interruptor encendido → el dueño la ve", () => {
    expect(casitaEnabled({ ...base, flag: true })).toBe(true);
  });
});

describe("escena", () => {
  it("plato con 0, 1, 2 y 3+ registros", () => {
    expect(platoFor(0)).toBe("plato-0");
    expect(platoFor(1)).toBe("plato-1");
    expect(platoFor(2)).toBe("plato-2");
    expect(platoFor(3)).toBe("plato-lleno");
    expect(platoFor(12)).toBe("plato-lleno");
  });
  it("bebedero con y sin «Hoy no gasté»", () => {
    expect(bebederoFor(true)).toBe("bebedero-lleno");
    expect(bebederoFor(false)).toBe("bebedero-vacio");
  });
  it("fondo por hora de Caracas, en los bordes de las 12:00 y las 18:00", () => {
    expect(fondoFor(at("00:00"))).toBe("manana");
    expect(fondoFor(at("11:59"))).toBe("manana");
    expect(fondoFor(at("12:00"))).toBe("tarde");
    expect(fondoFor(at("17:59"))).toBe("tarde");
    expect(fondoFor(at("18:00"))).toBe("noche");
    expect(fondoFor(at("23:59"))).toBe("noche");
    // 15:59 UTC son las 11:59 en Caracas: todavía es de mañana.
    expect(fondoFor(new Date("2026-12-08T15:59:00Z"))).toBe("manana");
  });
});

describe("textos", () => {
  it("C1: 1 día, n días", () => {
    expect(streakText(1)).toBe("1 día");
    expect(streakText(12)).toBe("12 días");
    expect(streakText(0)).toBe("0 días");
  });
  it("burbuja Esperando (mañana y tarde), con y sin nombre", () => {
    const today = { expenses: zero, incomes: zero };
    expect(bubbleFor({ now: at("09:00"), name: "Ana", today }).text).toBe(
      "¡Buenos días, Ana! ¿Qué anotamos hoy?",
    );
    expect(bubbleFor({ now: at("09:00"), name: null, today }).text).toBe(
      "¡Buenos días! ¿Qué anotamos hoy?",
    );
    expect(bubbleFor({ now: at("12:00"), name: "Ana", today }).text).toBe(
      "¿Qué anotamos hoy, Ana?",
    );
    expect(bubbleFor({ now: at("15:00"), name: null, today }).text).toBe("¿Qué anotamos hoy?");
  });
  it("burbuja Contento: «Fino, hoy van {n}: {total}» (1 → «va 1»)", () => {
    expect(
      bubbleFor({
        now: at("10:00"),
        name: "Ana",
        today: { expenses: { n: 2, total: new Decimal("18.5") }, incomes: zero },
      }),
    ).toEqual({ state: "contento", text: "Fino, hoy van 2: $18,50" });
    expect(
      bubbleFor({
        now: at("10:00"),
        name: "Ana",
        today: { expenses: { n: 1, total: new Decimal(5) }, incomes: zero },
      }).text,
    ).toBe("Fino, hoy va 1: $5,00");
    // Después de «Hoy no gasté»: el agradecimiento (sin puntos en v1), a cualquier hora.
    for (const t of ["09:00", "19:30"])
      expect(
        bubbleFor({
          now: at(t),
          name: "Ana",
          today: { expenses: zero, incomes: zero },
          noSpendToday: true,
        }),
      ).toEqual({
        state: "contento",
        text: "¡Gracias por el agüita! Día tranquilo, anotado. La racha sigue 🔥",
      });
    // Solo entró plata: lo que entró.
    expect(
      bubbleFor({
        now: at("10:00"),
        name: "Ana",
        today: { expenses: zero, incomes: { n: 1, total: new Decimal(60) } },
      }).text,
    ).toBe("Fino, hoy va 1: $60,00");
  });
  it("C10: el aria-label de la escena, con la tasa y su fecha", () => {
    expect(
      sceneLabel({
        state: "contento",
        today: {
          expenses: { n: 2, total: new Decimal("18.5") },
          incomes: { n: 1, total: new Decimal(60) },
        },
        streak: 12,
        rate: { date: "2026-12-08", value: new Decimal("936.96") },
      }),
    ).toBe(
      "Rocco contento. Hoy salieron $18,50 y entraron $60,00. Racha de 12 días. Tasa BCV del 08/12: 936,96 Bs por dólar.",
    );
  });
});

describe("enlaces de wa.me", () => {
  it("C5 con «Anotar:» y C6 con «Cobré:»", () => {
    expect(waPrefixLink("584120000000", "Anotar: ")).toBe(
      "https://wa.me/584120000000?text=Anotar:%20",
    );
    const cobre = waPrefixLink("584120000000", "Cobré: ");
    expect(cobre).toBe("https://wa.me/584120000000?text=Cobr%C3%A9:%20");
    expect(decodeURIComponent(new URL(cobre ?? "").searchParams.get("text") ?? "")).toBe("Cobré: ");
  });
  it("sin número del bot, sin enlace", () => {
    expect(waPrefixLink(undefined, "Anotar: ")).toBeNull();
  });
});

describe("pestañas y regreso", () => {
  it("la pestaña activa", () => {
    expect(tabFor("/inicio")).toBe("casita");
    expect(tabFor("/mi-plata")).toBe("plata");
    expect(tabFor("/movimientos/abc")).toBe("plata");
    expect(tabFor("/ajustes/cuentas")).toBe("plata");
    expect(tabFor("/closet")).toBe("closet");
    expect(tabFor("/logros")).toBe("closet");
    expect(tabFor("/ajustes")).toBe("ajustes");
    expect(tabFor("/ajustes/plan")).toBe("ajustes");
  });
  it("M6: ‹ Mi plata en las sub-pantallas; nada en las cuatro pestañas", () => {
    expect(backFor("/cierres")).toEqual({ href: "/mi-plata", label: "Mi plata" });
    expect(backFor("/ajustes/exportar")).toEqual({ href: "/mi-plata", label: "Mi plata" });
    expect(backFor("/ajustes/perfil")).toEqual({ href: "/ajustes", label: "Ajustes" });
    expect(backFor("/logros")).toEqual({ href: "/closet", label: "Su closet" });
    for (const p of ["/inicio", "/mi-plata", "/closet", "/ajustes"]) expect(backFor(p)).toBeNull();
  });
});

describe("Mi plata", () => {
  it("Hoy, Semana (de lunes a hoy) y Mes", () => {
    expect(periodBounds("2026-12-08", "hoy")).toEqual({ from: "2026-12-08", to: "2026-12-08" });
    expect(periodBounds("2026-12-08", "semana")).toEqual({ from: "2026-12-07", to: "2026-12-08" });
    expect(periodBounds("2026-12-06", "semana")).toEqual({ from: "2026-11-30", to: "2026-12-06" });
    expect(periodBounds("2026-12-08", "mes")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });
  it("M3: frente al mes anterior a esta fecha; sin datos, se oculta", () => {
    expect(previousMonthToDate("2026-03-31")).toEqual({
      from: "2026-02-01",
      to: "2026-02-28",
      name: "febrero",
    });
    expect(
      comparisonLine({
        now: new Decimal(100),
        before: new Decimal(138),
        beforeCount: 4,
        monthName: "noviembre",
      }),
    ).toBe("Gastos ↓ $38,00 frente a noviembre a esta fecha");
    expect(
      comparisonLine({
        now: new Decimal(150),
        before: new Decimal(100),
        beforeCount: 4,
        monthName: "noviembre",
      }),
    ).toBe("Gastos ↑ $50,00 frente a noviembre a esta fecha");
    expect(
      comparisonLine({
        now: new Decimal(1),
        before: new Decimal(0),
        beforeCount: 0,
        monthName: "x",
      }),
    ).toBeNull();
  });
});

// ---------------------------------------------------------------- la pantalla

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: () => {}, usePathname: () => "/inicio" }));
vi.mock("../app/(app)/casita/actions", () => ({ markNoSpendAction: async () => {} }));

describe("la casita, dibujada", () => {
  const base: CasitaData = {
    name: "Ana",
    today: { expenses: zero, incomes: zero },
    records: 0,
    streak: 3,
    noSpendToday: false,
    canNoSpend: true,
    points: { total: 340, level: 2, levelName: "Guardián" },
    rate: { date: "2026-12-08", value: new Decimal("936.96") },
  };
  afterEach(() => vi.resetModules());
  const draw = async (data: CasitaData, now = at("09:00")) => {
    const { CasitaHome } = await import("../app/(app)/casita/casita-home");
    return renderToStaticMarkup(createElement(CasitaHome, { data, now, waNumber: "584120000000" }));
  };

  it("C7 «Hoy no gasté» cuando se puede; escondido cuando hoy hay gastos", async () => {
    expect(await draw(base)).toContain("Hoy no gasté");
    const spent = await draw({
      ...base,
      records: 1,
      canNoSpend: false,
      today: { expenses: { n: 1, total: new Decimal(5) }, incomes: zero },
    });
    expect(spent).not.toContain("Hoy no gasté");
    expect(spent).toContain("plato-1.webp");
  });

  it("después de «Hoy no gasté»: C7b y el bebedero lleno", async () => {
    const html = await draw({ ...base, noSpendToday: true, canNoSpend: false });
    expect(html).toContain("Anotar algo más");
    expect(html).toContain("bebedero-lleno.webp");
    expect(html).toContain("¡Gracias por el agüita! Día tranquilo, anotado. La racha sigue 🔥");
    expect(html).not.toContain("¿Qué anotamos hoy");
    expect(html).not.toContain(">Hoy no gasté<");
  });

  it("los botones abren WhatsApp con «Anotar:» y «Cobré:»; el 💵 en aria-hidden", async () => {
    const html = await draw(base);
    expect(html).toContain('href="https://wa.me/584120000000?text=Anotar:%20"');
    expect(html).toContain('href="https://wa.me/584120000000?text=Cobr%C3%A9:%20"');
    expect(html).toMatch(/<span aria-hidden="true" class="casita-emoji">💵<\/span>Cobré/);
  });

  it("la tasa con su fecha, la racha, puntos y nivel; el fondo de la mañana", async () => {
    const html = await draw(base);
    expect(html).toContain("Tasa BCV · 08/12");
    expect(html).toContain("936,96");
    expect(html).toContain("3 días");
    expect(html).toContain("340 pts");
    expect(html).toContain("Guardián");
    expect(html).toContain("fondos/manana.webp");
    expect(html).toContain("¡Buenos días, Ana! ¿Qué anotamos hoy?");
  });

  it("sin xp, ni puntos ni nivel", async () => {
    const html = await draw({ ...base, points: null });
    expect(html).not.toContain("pts");
  });

  it("imágenes con width y height; Rocco y el fondo primero, lo demás lazy", async () => {
    const html = await draw(base);
    const imgs = html.match(/<img [^>]*>/g) ?? [];
    expect(imgs.length).toBeGreaterThan(4);
    for (const i of imgs) expect(i).toMatch(/width="\d+"[^>]*height="\d+"/);
    const rocco = imgs.find((i) => i.includes("1-esperando")) ?? "";
    const plato = imgs.find((i) => i.includes("plato-")) ?? "";
    expect(rocco).not.toContain('loading="lazy"');
    expect(plato).toContain('loading="lazy"');
  });
});

describe("el panel de hoy no cambia con la casita apagada", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  it("el layout, /inicio y /ajustes solo cambian detrás de casitaMode", () => {
    expect(read("../app/(app)/layout.tsx")).toMatch(
      /if \(await casitaMode\(session\)\)[\s\S]*<Shell \{\.\.\.\(await shellProps\(session\)\)\}>/,
    );
    expect(read("../app/(app)/inicio/page.tsx")).toMatch(
      /if \(await casitaMode\(session\)\) \{[\s\S]*?return \([\s\S]*?<CasitaHome/,
    );
    expect(read("../app/(app)/ajustes/page.tsx")).toMatch(
      /if \(await casitaMode\(session\)\) \{[\s\S]*?<CasitaAjustes/,
    );
  });
  it("Mi plata y Su closet no existen sin la casita (vuelven a /inicio)", () => {
    for (const p of ["../app/(app)/mi-plata/page.tsx", "../app/(app)/closet/page.tsx"])
      expect(read(p)).toContain('if (!(await casitaMode(session))) redirect("/inicio");');
  });
});
