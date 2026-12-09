import { describe, expect, it } from "vitest";
import { POINT_RULES } from "../src/billing/rewards";
import { pointsHow, pointsHowRows, pointsRules } from "../src/render/points-es";

/**
 * Casita v2 (agencia 09/12): «Hoy no gasté» +2 pasa de «Lo que no suma» a «Cada día» en el chat,
 * en el panel y en /puntos, con `noSpend` encendido. Sin él, todo como antes.
 */
const base = { dailyClose: true, reminders: true, referrals: false };

describe("«Hoy no gasté» +2 en las listas de puntos", () => {
  it("chat: con noSpend, en «Cada día» y fuera de «Lo que no suma»", () => {
    const body = pointsHow({ business: true, flags: { ...base, noSpend: true } }).body;
    const cada = body.slice(body.indexOf("*Cada día*"), body.indexOf("*Una sola vez*"));
    expect(cada).toContain("• Marcar *Hoy no gasté* en un día sin gastos: +2");
    expect(body.slice(body.indexOf("*Lo que no suma*"))).not.toContain("Hoy no gasté");
  });
  it("chat: sin noSpend, como antes («da 0 puntos»)", () => {
    const body = pointsHow({ business: true, flags: base }).body;
    expect(body).toContain("• «Hoy no gasté nada»: cuida tu racha, pero da 0 puntos");
    expect(body).not.toContain("un día sin gastos: +2");
  });
  it("panel: la fila en «Cada día» con su regla, y nada en «Lo que no suma»", () => {
    const groups = pointsHowRows({ business: true, flags: { ...base, noSpend: true } });
    const cada = groups.find((g) => g.title === "Cada día")?.rows ?? [];
    expect(cada).toContainEqual(
      expect.objectContaining({
        action: "Marcar «Hoy no gasté» en un día sin gastos",
        points: "+2",
        note: `Si ese día anotas un gasto después, cambian por los +${POINT_RULES.record_day} de anotar.`,
        rule: "no_spend_day",
      }),
    );
    const nada = groups.find((g) => g.title === "Lo que no suma")?.rows ?? [];
    expect(nada.map((r) => r.action).join(" ")).not.toContain("Hoy no gasté");
  });
  it("/puntos: la regla, solo con noSpend", () => {
    const on = pointsRules({ dailyClose: true, noSpend: true }).join("\n");
    expect(on).toContain("marcas un día sin gastos");
    expect(on).toContain(
      "Un día sin gastos que marcas con «Hoy no gasté» suma 2 puntos, una vez por día. Si ese mismo día anotas un gasto después, esos puntos cambian por los de anotar; un ingreso no los cambia.",
    );
    expect(pointsRules({ dailyClose: true }).join("\n")).not.toContain("sin gastos");
  });
  it("panel y chat sin noSpend: «Hoy no gasté nada» sigue en «Lo que no suma»", () => {
    const groups = pointsHowRows({ business: true, flags: base });
    const nada = groups.find((g) => g.title === "Lo que no suma")?.rows ?? [];
    expect(nada.map((r) => r.action)).toContain("«Hoy no gasté nada»");
  });
  it("chat: 1.024 caracteres o menos con cualquier combinación de interruptores", () => {
    const keys = ["dailyClose", "reminders", "referrals", "noSpend", "installInvite"] as const;
    for (let m = 0; m < 2 ** keys.length; m++) {
      const flags = Object.fromEntries(keys.map((k, i) => [k, Boolean(m & (1 << i))]));
      for (const business of [true, false])
        expect(pointsHow({ business, flags: flags as never }).body.length).toBeLessThanOrEqual(
          1024,
        );
    }
  });
});
