import { Decimal } from "@caja/core/domain";
import { describe, expect, it } from "vitest";
import {
  doubleTapLines,
  lupaText,
  NO_SPEND_BUBBLE,
  ROCCO_IMAGES,
  type RoccoSignals,
  roccoFor,
  STATE_LABEL,
  WAKE_TEXT,
} from "../lib/rocco";

/** Casita v2 (agencia 09/12): los estados de Rocco, su prioridad y los momentos de una sola vez. */
const at = (hhmm: string) => new Date(`2026-12-09T${hhmm}:00-04:00`);
const zero = { n: 0, total: new Decimal(0) };
const spent = (n: number, total: number) => ({
  expenses: { n, total: new Decimal(total) },
  incomes: zero,
});

/** Un día normal: racha de 3 que sigue hoy, sin nada especial. */
const base = (o: Partial<RoccoSignals> = {}): RoccoSignals => ({
  now: at("10:00"),
  name: "Ana",
  today: { expenses: zero, incomes: zero },
  lastRecord: null,
  noSpendToday: false,
  keptToday: false,
  streak: 3,
  daysSinceKept: 1,
  accountDays: 40,
  xp: true,
  noSpendPoints: 2,
  levelUpToday: null,
  firstRecordToday: false,
  budget: { over: null, warn: null },
  busyDay: null,
  dayClosed: false,
  seen: new Set(),
  ...o,
});

describe("cada estado", () => {
  it("Esperando: mañana y tarde, con y sin nombre", () => {
    expect(roccoFor(base())).toMatchObject({
      state: "esperando",
      text: "¡Buenos días, Ana! ¿Qué anotamos hoy?",
    });
    expect(roccoFor(base({ name: null })).text).toBe("¡Buenos días! ¿Qué anotamos hoy?");
    expect(roccoFor(base({ now: at("12:00") })).text).toBe("¿Qué anotamos hoy, Ana?");
    expect(roccoFor(base({ now: at("17:59"), name: null })).text).toBe("¿Qué anotamos hoy?");
  });

  it("Contento: lo anotado; después de un cobro; después de «Hoy no gasté» (+2 con xp)", () => {
    expect(
      roccoFor(base({ today: spent(2, 18.5), lastRecord: "expense", keptToday: true })),
    ).toMatchObject({ state: "contento", text: "Fino, hoy van 2: $18,50" });
    expect(
      roccoFor(base({ today: spent(1, 5), lastRecord: "expense", keptToday: true })).text,
    ).toBe("Fino, hoy va 1: $5,00");
    expect(
      roccoFor(
        base({
          today: {
            expenses: { n: 1, total: new Decimal(5) },
            incomes: { n: 1, total: new Decimal(60) },
          },
          lastRecord: "income",
          keptToday: true,
        }),
      ).text,
    ).toBe("¡Eso! Entraron $60,00. Anotado 💵");
    expect(roccoFor(base({ noSpendToday: true, keptToday: true })).text).toBe(
      "¡Gracias por el agüita! Día tranquilo: +2 pts. La racha sigue 🔥",
    );
    expect(roccoFor(base({ noSpendToday: true, keptToday: true, xp: false })).text).toBe(
      NO_SPEND_BUBBLE,
    );
  });

  it("Sediento: desde las 18:00 sin nada hoy (con racha de 1 o 0)", () => {
    expect(roccoFor(base({ now: at("17:59"), streak: 1 })).state).toBe("esperando");
    expect(roccoFor(base({ now: at("18:00"), streak: 1 }))).toMatchObject({
      state: "sediento",
      text: "¿Me das agüita? Si hoy no gastaste, toca «Hoy no gasté».",
    });
    expect(roccoFor(base({ now: at("23:59"), streak: 0, daysSinceKept: 2 })).state).toBe(
      "sediento",
    );
  });

  it("Racha en peligro: desde las 18:00, racha ≥ 2 y nada hoy; con el bono si faltan ≤ 2 días", () => {
    expect(roccoFor(base({ now: at("18:00"), streak: 3 }))).toMatchObject({
      state: "racha_en_peligro",
      text: "¡Tu racha de 3 días se apaga a medianoche! Anota algo o toca «Hoy no gasté» y la salvamos.",
    });
    expect(roccoFor(base({ now: at("19:00"), streak: 5 })).text).toBe(
      "¡Tu racha de 5 días se apaga a medianoche! Anota algo o toca «Hoy no gasté» y la salvamos. Te faltan 2 días para el bono de los 7.",
    );
    expect(roccoFor(base({ now: at("19:00"), streak: 14 })).text).toContain(
      "Te faltan 1 días para el bono de los 15.",
    );
    // Con algo hoy, no hay peligro.
    expect(
      roccoFor(
        base({ now: at("19:00"), keptToday: true, today: spent(1, 3), lastRecord: "expense" }),
      ).state,
    ).toBe("contento");
  });

  it("Echado: 3 días o más sin nada (también si nunca anotó y la cuenta tiene 3 días)", () => {
    expect(roccoFor(base({ streak: 0, daysSinceKept: 3 }))).toMatchObject({
      state: "echado",
      text: "Aquí estoy cuando quieras.",
    });
    expect(roccoFor(base({ streak: 0, daysSinceKept: 2 })).state).toBe("esperando");
    expect(roccoFor(base({ streak: 0, daysSinceKept: null, accountDays: 3 })).state).toBe("echado");
    expect(roccoFor(base({ streak: 0, daysSinceKept: null, accountDays: 1 })).state).toBe(
      "esperando",
    );
  });

  it("Dormido: el día cerrado, o desde las 21:00 con algo hoy", () => {
    expect(
      roccoFor(
        base({ dayClosed: true, keptToday: true, today: spent(1, 2), lastRecord: "expense" }),
      ),
    ).toMatchObject({
      state: "dormido",
      text: "Ya me voy a dormir. Mañana seguimos 🐾",
    });
    expect(roccoFor(base({ now: at("21:00"), keptToday: true, noSpendToday: true })).state).toBe(
      "dormido",
    );
    expect(roccoFor(base({ now: at("20:59"), keptToday: true, noSpendToday: true })).state).toBe(
      "contento",
    );
  });

  it("Preocupado: se pasó del presupuesto, el 80 %, el día movido", () => {
    expect(
      roccoFor(
        base({
          budget: { over: { key: "pre:over:c:2026-12-01", amount: new Decimal(12) }, warn: null },
        }),
      ),
    ).toMatchObject({
      state: "preocupado",
      text: "Te pasaste por $12,00. Lo dejo anotado.",
      moment: "pre:over:c:2026-12-01",
    });
    expect(
      roccoFor(base({ budget: { over: null, warn: { key: "pre:80:c:2026-12-01", pct: 83 } } }))
        .text,
    ).toBe("Ojo: vas en 83 % de tu presupuesto del mes.");
    expect(roccoFor(base({ busyDay: new Decimal(90) }))).toMatchObject({
      state: "preocupado",
      text: "Hoy fue un día movido: $90,00 en gastos. Lo dejo anotado.",
      moment: "pre:busy:2026-12-09",
    });
  });

  it("Celebrando: subir de nivel (sin el closet antes de v4), la racha de 7, 15 y 30, la primera anotación", () => {
    expect(roccoFor(base({ levelUpToday: "Guardián" }))).toMatchObject({
      state: "celebrando",
      text: "¡Subiste a nivel Guardián! 🐾",
      moment: "cel:level:Guardián",
    });
    expect(roccoFor(base({ levelUpToday: "Guardián", xp: false })).state).toBe("esperando");
    expect(roccoFor(base({ streak: 7, keptToday: true, noSpendToday: true })).text).toBe(
      "¡Una semana entera, Ana! 🔥",
    );
    expect(
      roccoFor(base({ streak: 7, keptToday: true, noSpendToday: true, name: null })).text,
    ).toBe("¡Una semana entera! 🔥");
    expect(roccoFor(base({ streak: 15, keptToday: true, noSpendToday: true })).text).toBe(
      "¡15 días seguidos! 🔥",
    );
    expect(roccoFor(base({ streak: 30, keptToday: true, noSpendToday: true })).text).toBe(
      "¡30 días seguidos! 🔥",
    );
    // La racha de 7 que todavía no cuenta hoy (termina ayer): no se celebra.
    expect(roccoFor(base({ streak: 7 })).state).toBe("esperando");
    expect(
      roccoFor(
        base({
          firstRecordToday: true,
          keptToday: true,
          today: spent(1, 3),
          lastRecord: "expense",
        }),
      ),
    ).toMatchObject({
      state: "celebrando",
      text: "¡Tu primera anotación! Así de fácil 🐾",
    });
  });
});

describe("prioridad: Celebrando > Preocupado > Racha en peligro > Echado > Sediento > Dormido > Contento > Esperando", () => {
  const all = base({
    now: at("21:30"),
    streak: 7,
    keptToday: true,
    today: spent(3, 90),
    lastRecord: "expense",
    busyDay: new Decimal(90),
    dayClosed: true,
  });
  it("Celebrando gana; vista, sale Preocupado; visto, el estado del día", () => {
    expect(roccoFor(all).state).toBe("celebrando");
    const s1 = new Set(["cel:streak:7:2026-12-09"]);
    expect(roccoFor({ ...all, seen: s1 }).state).toBe("preocupado");
    const s2 = new Set([...s1, "pre:busy:2026-12-09"]);
    expect(roccoFor({ ...all, seen: s2 }).state).toBe("dormido");
  });
  it("Racha en peligro antes que Echado y Sediento; Echado antes que Sediento", () => {
    expect(roccoFor(base({ now: at("19:00"), streak: 2 })).state).toBe("racha_en_peligro");
    expect(roccoFor(base({ now: at("19:00"), streak: 0, daysSinceKept: 4 })).state).toBe("echado");
    expect(roccoFor(base({ now: at("19:00"), streak: 1 })).state).toBe("sediento");
  });
  it("una celebración o un aviso ya visto no vuelve", () => {
    expect(roccoFor(base({ firstRecordToday: true, seen: new Set(["cel:first"]) })).state).toBe(
      "esperando",
    );
    expect(
      roccoFor(
        base({
          budget: { over: { key: "k", amount: new Decimal(1) }, warn: null },
          seen: new Set(["k"]),
        }),
      ).state,
    ).toBe("esperando");
  });
});

describe("imágenes, nombres y toques", () => {
  it("cada estado tiene su imagen y su nombre para el aria-label", () => {
    for (const s of Object.keys(ROCCO_IMAGES) as (keyof typeof ROCCO_IMAGES)[]) {
      expect(ROCCO_IMAGES[s].w).toBeGreaterThan(0);
      expect(STATE_LABEL[s]).toBeTruthy();
    }
    expect(ROCCO_IMAGES.dormido.file).toBe("7-dormido");
  });
  it("con lupa, despierto y el doble toque (la libreta solo si hoy hay registros)", () => {
    expect(lupaText({ date: "2026-12-09", value: new Decimal("936.96") })).toBe(
      "Tasa BCV de hoy (09/12): 936,96 Bs por dólar.",
    );
    expect(WAKE_TEXT).toBe("¿Mmm? Aquí estoy. Mañana seguimos.");
    expect(doubleTapLines(0)).toEqual([
      "En cortico: un audio y listo.",
      "Yo me encargo de las cuentas.",
    ]);
    expect(doubleTapLines(2)).toContain("Tu libreta está al día.");
  });
});
