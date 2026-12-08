import { describe, expect, it } from "vitest";
import { asIsoDate } from "../src/domain/dates";
import { firstName, levelAllows } from "../src/inbox/cadence";
import { consentTextVersion, consentVersionOf } from "../src/render/es-VE";
import { es } from "../src/render/index";
import type { Outbound } from "../src/render/outbound";

/**
 * Ritmo diario v2 (agencia 04/12, A-0055): los textos palabra por palabra, los botones y las
 * versiones de consentimiento.
 */
const d = (s: string) => asIsoDate(s);
const ids = (o: Outbound | ReturnType<typeof es.cadenceMorning>) =>
  o.type === "buttons" ? o.buttons.map((b) => [b.id, b.title]) : [];

describe("{ritual} de M", () => {
  it("lun · mar–jue · vie · sáb · dom; el 15 y el último día del mes, «Día de quincena» (gana)", () => {
    // Diciembre de 2026: el 7 es lunes.
    expect(es.cadenceRitual(d("2026-12-07"))).toBe("Lunes de arranque 💪");
    expect(es.cadenceRitual(d("2026-12-08"))).toBe("¿Cómo va la semana?");
    expect(es.cadenceRitual(d("2026-12-09"))).toBe("¿Cómo va la semana?");
    expect(es.cadenceRitual(d("2026-12-10"))).toBe("¿Cómo va la semana?");
    expect(es.cadenceRitual(d("2026-12-11"))).toBe("Viernes de cierre");
    expect(es.cadenceRitual(d("2026-12-12"))).toBe("Sábado tranqui");
    expect(es.cadenceRitual(d("2026-12-13"))).toBe("Domingo de descanso");
    // El 15 de diciembre es martes; el 31, jueves; el 28 de febrero de 2027, domingo.
    expect(es.cadenceRitual(d("2026-12-15"))).toBe("Día de quincena");
    expect(es.cadenceRitual(d("2026-12-31"))).toBe("Día de quincena");
    expect(es.cadenceRitual(d("2027-02-28"))).toBe("Día de quincena");
    expect(es.cadenceRitual(d("2026-11-30"))).toBe("Día de quincena");
    expect(es.cadenceRitual(d("2026-12-30"))).toBe("¿Cómo va la semana?");
  });
});

describe("M, A y N", () => {
  it("M con y sin nombre; botones; «Menos mensajes» solo si se pide", () => {
    const m = es.cadenceMorning({ name: "Ana", date: d("2026-12-07"), lessButton: true });
    expect(m.body).toBe(
      "¡Buenos días, Ana! Lunes de arranque 💪 🐾 En cortico: si hoy gastas en algo, me lo mandas como te salga y yo lo anoto.",
    );
    expect(ids(m)).toEqual([
      ["menu:expense", "Anotar gasto"],
      ["rate:today", "Tasa de hoy"],
      ["pref:cadence_less", "Menos mensajes"],
    ]);
    const sin = es.cadenceMorning({ name: null, date: d("2026-12-08"), lessButton: false });
    expect(sin.body).toBe(
      "¡Buenos días! ¿Cómo va la semana? 🐾 En cortico: si hoy gastas en algo, me lo mandas como te salga y yo lo anoto.",
    );
    expect(ids(sin)).toHaveLength(2);
  });

  it("A con y sin nombre; «Nada por ahora» responde y no marca el día", () => {
    const a = es.cadenceLunch({ name: "Ana", lessButton: false });
    expect(a.body).toBe(
      "¿Qué tal el día, Ana? En cortico, 2 cosas: 1) ¿almorzaste en la calle? 2) ¿algún otro gasto en la mañana?",
    );
    expect(ids(a)).toEqual([
      ["menu:expense", "Te mando audio"],
      ["cad:nada", "Nada por ahora"],
    ]);
    expect(es.cadenceLunch({ name: null, lessButton: true }).body).toBe(
      "¿Qué tal el día? En cortico, 2 cosas: 1) ¿almorzaste en la calle? 2) ¿algún otro gasto en la mañana?",
    );
    expect(es.cadenceNothing().body).toBe("Tranqui. Si sale algo, aquí estoy 🐾");
  });

  it("N con movimientos: hasta 3 líneas (descripción, monto, moneda) y «y {n} más»", () => {
    const n = es.cadenceNightMoves({
      moves: [
        { description: "café", amount: "5.00", currency: "USD" },
        { description: "pan", amount: "1200.50", currency: "VES" },
        { description: "taxi", amount: "3.00", currency: "USD" },
        { description: "agua", amount: "1.00", currency: "USD" },
        { description: "chicle", amount: "0.50", currency: "USD" },
      ],
      lessButton: false,
    });
    expect(n.body).toBe(
      [
        "Fino, queda así hoy:",
        "• café · $5,00",
        "• pan · Bs 1.200,50",
        "• taxi · $3,00",
        "y 2 más",
        "¿Me faltó algo?",
      ].join("\n"),
    );
    expect(ids(n)).toEqual([
      ["cad:ya", "Ya está"],
      ["menu:expense", "Me faltó uno"],
    ]);
    const one = es.cadenceNightMoves({
      moves: [{ description: "café", amount: "5", currency: "USD" }],
      lessButton: true,
    });
    expect(one.body).toBe("Fino, queda así hoy:\n• café · $5,00\n¿Me faltó algo?");
    expect(ids(one).at(-1)).toEqual(["pref:cadence_less", "Menos mensajes"]);
  });

  it("N sin movimientos, con y sin nombre", () => {
    const n = es.cadenceNightEmpty({ name: "Ana", date: d("2026-12-07"), lessButton: false });
    expect(n.body).toBe(
      "¿Cómo cerró el día, Ana? Si hubo gastos, me los dices al toque. Si no, tranqui: toca *Hoy no gasté* y la racha sigue 🔥",
    );
    expect(ids(n)).toEqual([
      ["habit:nospend:2026-12-07", "Hoy no gasté"],
      ["menu:expense", "Te digo ahora"],
    ]);
    expect(
      es.cadenceNightEmpty({ name: null, date: d("2026-12-07"), lessButton: false }).body,
    ).toBe(
      "¿Cómo cerró el día? Si hubo gastos, me los dices al toque. Si no, tranqui: toca *Hoy no gasté* y la racha sigue 🔥",
    );
  });

  it("el aviso único, al final, si cabe", () => {
    expect(es.CADENCE_NOTICE).toBe(
      "Ahora te acompaño más: mientras me escribas, te escribo hasta 3 veces al día (mañana, almuerzo y noche). Si prefieres menos, toca *Menos mensajes*; para apagarlo, escribe *no me recuerdes*.",
    );
    const m = es.cadenceMorning({ name: "Ana", date: d("2026-12-07"), lessButton: true });
    expect(es.withCadenceNotice(m)?.body).toBe(`${m.body}\n\n${es.CADENCE_NOTICE}`);
    const long = { ...m, body: "x".repeat(900) };
    expect(es.withCadenceNotice(long)).toBeNull();
  });

  it("«menos mensajes», «más mensajes»", () => {
    expect(es.cadenceLessDone().body).toBe(
      "Listo, te escribo una sola vez al día, en la noche. Para volver a lo de antes: *más mensajes*.",
    );
    expect(es.cadenceMoreDone().body).toBe(
      "Dale, vuelvo a acompañarte durante el día: hasta 3 mensajes mientras me escribas.",
    );
  });

  it("el nombre de pila: la primera palabra, si es un nombre; si no, se omite", () => {
    expect(firstName("ana maría pérez")).toBe("Ana");
    expect(firstName("JOSÉ")).toBe("José");
    expect(firstName("  Luis ")).toBe("Luis");
    expect(firstName(null)).toBeNull();
    expect(firstName("🐶 Toby")).toBeNull();
    expect(firstName("123")).toBeNull();
    expect(firstName("")).toBeNull();
  });

  it("niveles: completo M/A/N/E1 · ligero N/E1 · solo_noche N · apagado nada", () => {
    const all = ["M", "A", "N", "E1"] as const;
    const allowed = (l: "completo" | "ligero" | "solo_noche" | "apagado") =>
      all.filter((f) => levelAllows(l, f));
    expect(allowed("completo")).toEqual(["M", "A", "N", "E1"]);
    expect(allowed("ligero")).toEqual(["N", "E1"]);
    expect(allowed("solo_noche")).toEqual(["N"]);
    expect(allowed("apagado")).toEqual([]);
  });
});

describe("E3 v3, E3-sí, E3-reg y las plantillas", () => {
  const ASK =
    "¿Y si un día no me escribes? Te mando un recordatorio al día, máximo 3 días, y paro. Lo apagas cuando quieras.";
  it("E3 = E3-n = E3-r = E3-reg (v3)", () => {
    expect(es.REENGAGE_ASK_LINES).toEqual({ E3: ASK, "E3-n": ASK, "E3-r": ASK, "E3-reg": ASK });
  });

  it("5A (orden del 08/12): la tarjeta con E3 queda «Sí, recuérdame» · «Corregir» · «Deshacer», sin «No»", () => {
    const card: Outbound = {
      type: "buttons",
      body: "✅ Gasto guardado",
      buttons: [
        { id: "fix:x", title: "Corregir" },
        { id: "cancel:x", title: "Deshacer" },
      ],
    };
    for (const id of ["E3", "E3-n"] as const) {
      const out = es.withReengageAsk(card, id);
      expect(out?.body).toBe(`✅ Gasto guardado\n\n${ASK}`);
      expect(ids(out as Outbound)).toEqual([
        ["pref:reengage_yes", "Sí, recuérdame"],
        ["fix:x", "Corregir"],
        ["cancel:x", "Deshacer"],
      ]);
    }
    // E3-r con lugar: también «No, gracias».
    const one: Outbound = { ...card, buttons: [{ id: "cancel:x", title: "Deshacer" }] };
    expect(ids(es.withReengageAsk(one, "E3-r") as Outbound).map((b) => b[1])).toEqual([
      "Sí, recuérdame",
      "Deshacer",
      "No, gracias",
    ]);
    // E3-r con dos botones: sin «No», «Sí, recuérdame» primero.
    expect(ids(es.withReengageAsk(card, "E3-r") as Outbound).map((b) => b[1])).toEqual([
      "Sí, recuérdame",
      "Corregir",
      "Deshacer",
    ]);
  });

  it("E3-sí v3", () => {
    expect(es.reengageYes().body).toBe(
      "Dale, quedamos así 🐾 Si un día no me escribes, te mando un recordatorio, máximo 3 días. Para apagarlo: *no me recuerdes*.",
    );
  });

  it("d1, d2, d3 y E3-t: MARKETING, sin variables, con su pie y sus botones", () => {
    const FOOT = "Rocco · asistente automático · aceptaste recordatorios";
    expect(es.REENGAGE_TEMPLATE_TEXTS).toEqual({
      d1: {
        name: "rocco_recordatorio_d1",
        body: "Epa, ¿cómo va todo? En cortico: ¿hubo algún gasto hoy? Me lo dices en un audio y yo lo anoto. Si no hubo nada, toca *Hoy no gasté*.",
        footer: FOOT,
        buttons: ["Anotar gasto", "Hoy no gasté", "No me escribas"],
      },
      d2: {
        name: "rocco_recordatorio_d2",
        body: "Seguimiento rápido 🐾 ¿Quedaron gastos de estos días sin anotar? Mándamelos todos juntos y yo los ordeno. No tiene que ser hoy.",
        footer: FOOT,
        buttons: ["Te los mando", "Mañana lo vemos", "No me escribas"],
      },
      d3: {
        name: "rocco_recordatorio_d3",
        body: "Hasta aquí te escribo yo, no quiero ser intenso 😄 Cuando quieras retomar, me mandas un gasto y seguimos donde quedamos.",
        footer: FOOT,
        buttons: ["Retomar ahora", "No me escribas"],
      },
    });
    expect(es.REASK_TEMPLATE_TEXT.body).toBe(
      "Epa, soy Rocco 🐾 Si un día no me escribes, ¿te mando un recordatorio para anotar tus gastos? Uno al día, máximo 3 días, y paro. Lo apagas cuando quieras.",
    );
    expect(es.REASK_TEMPLATE_TEXT.footer).toBe(FOOT);
    expect(es.reengageLater().body).toBe("Dale, mañana te pregunto 🐾");
    for (const t of [...Object.values(es.REENGAGE_TEMPLATE_TEXTS), es.REASK_TEMPLATE_TEXT])
      expect(t.body).not.toMatch(/\{\{/);
  });

  it("E3-reg y el aviso en el mensaje final del registro: después de «Arranquemos…», con «Sí, dale» y «No, gracias»", () => {
    const plain = es.signupTour("https://holarocco.com", "personal");
    expect(es.signupTour("https://holarocco.com", "personal", false, false)).toEqual(plain);
    const v2 = es.signupTour("https://holarocco.com", "personal", false, false, {
      notice: true,
      ask: true,
    });
    expect(v2.type).toBe("buttons");
    expect(v2.shown).toEqual({ notice: true, ask: true });
    expect(v2.type === "buttons" && v2.body).toBe(
      `${plain.type === "text" ? plain.body : ""}\n\n${es.CADENCE_NOTICE}\n\n${ASK}`,
    );
    expect(ids(v2)).toEqual([
      ["pref:reengage_yes", "Sí, dale"],
      ["pref:reengage_no", "No, gracias"],
    ]);
    expect(v2.type === "buttons" && v2.body.length).toBeLessThanOrEqual(1024);
    // Negocio: con el aviso no cabe en 1.024; el aviso queda para el primer toque.
    const biz = es.signupTour("https://holarocco.com", "business", false, false, {
      notice: true,
      ask: true,
    });
    expect(biz.shown).toEqual({ notice: false, ask: true });
    expect(
      biz.type === "buttons" &&
        biz.body.endsWith(
          `Arranquemos: escríbeme tu primer gasto, por ejemplo _gasté 5$ en café_.\n\n${ASK}`,
        ),
    ).toBe(true);
    // Con «no me escribas» en el registro, nada de esto.
    expect(
      es.signupTour("https://holarocco.com", "personal", false, true, { notice: true, ask: true })
        .type,
    ).toBe("text");
  });
});

describe("H45 y H46 v1.6 y las versiones", () => {
  const CAD = "• Los mensajes del día (mañana, almuerzo y noche)";
  const E1 = "• El recordatorio para anotar, aunque no me hayas escrito";
  it("la viñeta nueva va antes de la de E1; sin el ritmo diario, como antes", () => {
    const h45 = es.prefNudgesOffCard(false, true, true).body.split("\n");
    expect(h45.slice(1, 4)).toEqual(["• El mensaje de la noche", CAD, E1]);
    const h46 = es.prefAllOffCard(true, true).body.split("\n");
    expect(h46.slice(1, 4)).toEqual(["• El mensaje de la noche", CAD, E1]);
    expect(es.prefNudgesOffCard(false, true).body).not.toContain(CAD);
    expect(es.prefAllOffCard(true).body).not.toContain(CAD);
  });
  it("versiones: H45/H46 v1.4 → v1.5 → v1.6; E3 v3; E1-d1/d2/d3, RD-menos, RD-mas, RD-aviso v1", () => {
    expect(consentVersionOf("H45", false)).toBe("v1.4");
    expect(consentVersionOf("H45", true)).toBe("v1.5");
    expect(consentVersionOf("H46", true, true)).toBe("v1.6");
    expect(consentTextVersion).toMatchObject({
      H45: "v1.6",
      H46: "v1.6",
      E3: "v3",
      "E3-n": "v3",
      "E3-r": "v3",
      "E3-reg": "v3",
      "E3-t": "v3",
      "E1-d1": "v1",
      "E1-d2": "v1",
      "E1-d3": "v1",
      "RD-menos": "v1",
      "RD-mas": "v1",
      "RD-aviso": "v1",
    });
  });
});
