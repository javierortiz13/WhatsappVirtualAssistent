import { readFileSync } from "node:fs";
import { CLOSET_CATALOG, type ClosetItem } from "@caja/core";
import { describe, expect, it } from "vitest";
import { CLOSET_MSG, closetAllowed, itemStatus, shieldLine } from "../lib/closet";

/** Su closet (casita v4) en el panel: quién puede, el estado de cada artículo y las acciones. */
const item = (id: string) => CLOSET_CATALOG.find((i) => i.id === id) as ClosetItem;

describe("solo el dueño, con la casita y xp", () => {
  const base = { flag: true, preview: false, vercelEnv: "production", role: "owner", xp: true };
  it("dueño con la casita y xp: sí", () => {
    expect(closetAllowed(base)).toBe(true);
  });
  it("empleado, sin casita o sin xp: no", () => {
    expect(closetAllowed({ ...base, role: "employee" })).toBe(false);
    expect(closetAllowed({ ...base, flag: false })).toBe(false);
    expect(closetAllowed({ ...base, xp: false })).toBe(false);
  });
  it("cada acción del closet pasa por la misma guarda y por la transacción del negocio", () => {
    const src = readFileSync(new URL("../app/(app)/closet/actions.ts", import.meta.url), "utf8");
    expect(src).toContain('"use server"');
    expect(src).toContain("closetAllowed({");
    expect(src).toContain("withTenant(db(), tenant.id");
    for (const a of ["buyItemAction", "buyShieldAction", "wearItemAction", "takeOffAction"])
      expect(src).toMatch(new RegExp(`export async function ${a}[\\s\\S]*?await run\\(`));
  });
});

describe("estado de cada artículo", () => {
  const s = {
    level: 2 as const,
    huesitos: 100,
    owned: new Set(["panuelo-verde", "casita-basica", "panuelo-azul", "mantita", "bufanda-roja"]),
    worn: { cuello: "bufanda-roja", fondo: "casita-basica" } as const,
  };
  it("puesta, la tiene, comprar, le faltan, gris por nivel", () => {
    expect(itemStatus(item("bufanda-roja"), s, 12)).toEqual({ kind: "worn" });
    expect(itemStatus(item("panuelo-verde"), s, 12)).toEqual({ kind: "owned" });
    expect(itemStatus(item("bufanda-azul"), s, 12)).toEqual({ kind: "buy" });
    expect(itemStatus(item("planta"), s, 12)).toEqual({ kind: "short", missing: 20 });
    expect(itemStatus(item("boina"), s, 12)).toEqual({ kind: "locked", level: 3 });
    expect(itemStatus(item("libreta"), s, 12)).toEqual({ kind: "locked", level: 3 });
  });
  it("Navidad: gratis en diciembre, cerrado el resto del año (salvo si ya lo tomó)", () => {
    expect(itemStatus(item("gorro-navidad"), s, 12)).toEqual({ kind: "season" });
    expect(itemStatus(item("gorro-navidad"), s, 11)).toEqual({ kind: "season_closed" });
    const took = { ...s, owned: new Set([...s.owned, "gorro-navidad"]) };
    expect(itemStatus(item("gorro-navidad"), took, 3)).toEqual({ kind: "owned" });
  });
  it("K4 y los avisos (borradores)", () => {
    expect(shieldLine(1, 2)).toBe("Te queda 1 de 2");
    for (const k of ["comprado", "balance", "locked", "owned", "season", "max", "error"])
      expect(CLOSET_MSG[k]?.text).toBeTruthy();
  });
  it("los huesitos nunca llevan valor en dinero", () => {
    const page = readFileSync(new URL("../app/(app)/closet/page.tsx", import.meta.url), "utf8");
    const texts = [page, JSON.stringify(CLOSET_MSG)].join("\n");
    // `${` es de las plantillas de JS, no un signo de dólar.
    expect(texts).not.toMatch(/huesitos?[^\n]{0,20}(\$(?!\{)|Bs|USD|dólar)/);
    expect(texts).not.toMatch(/(\$(?!\{)|Bs|USD|dólar)[^\n]{0,20}huesitos?/);
  });
});
