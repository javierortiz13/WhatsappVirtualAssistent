import { eq, schema, withTenant } from "@caja/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { businessDateOf } from "../src/domain/dates";
import { parsePanelPrefix } from "../src/inbox/panel-prefix";
import * as es from "../src/render/es-VE";
import { botHarness } from "./bot-harness";

/**
 * Los botones de la casita (A-0060): «Darle de comer» abre WhatsApp con `Anotar: ` y «Cobré» con
 * `Cobré: `. Sin parser nuevo: el prefijo se quita y la IA recibe el resto (con «Cobré», sabe que
 * es un ingreso). Solo el prefijo: Rocco pregunta y no registra nada.
 */
describe("parsePanelPrefix", () => {
  it("reconoce los dos prefijos, con o sin tilde y en cualquier caja", () => {
    expect(parsePanelPrefix("Anotar: 5$ pan")).toEqual({ kind: "anotar", rest: "5$ pan" });
    expect(parsePanelPrefix("Cobré: 30$ venta")).toEqual({ kind: "cobre", rest: "30$ venta" });
    expect(parsePanelPrefix("cobre:30$")).toEqual({ kind: "cobre", rest: "30$" });
    expect(parsePanelPrefix("ANOTAR:   ")).toEqual({ kind: "anotar", rest: "" });
  });
  it("lo demás no es prefijo", () => {
    expect(parsePanelPrefix("cobré 30$ de una venta")).toBeNull();
    expect(parsePanelPrefix("anotar el gasto: 5$")).toBeNull();
    expect(parsePanelPrefix("gasté 5$ en pan")).toBeNull();
  });
});

describe("«Anotar:» y «Cobré:» en el bot", () => {
  let h: Awaited<ReturnType<typeof botHarness>>;
  const movements = () =>
    withTenant(h.t.db, h.tenantId, (tx) =>
      tx.select().from(schema.movement).where(eq(schema.movement.tenantId, h.tenantId)),
    );

  beforeAll(async () => {
    h = await botHarness({
      knownMax: 1000,
      script: {
        "30$ venta": [
          {
            id: "i",
            name: "draft_income_single",
            input: {
              amount: "30",
              currency: "USD",
              method: "cash_usd",
              description: "Venta",
              category_name: "",
              when: "",
              rate: "",
              corrects_draft: false,
            },
          },
        ],
        "5$ pan": [
          {
            id: "e",
            name: "draft_expense",
            input: {
              amount: "5",
              currency: "USD",
              description: "Pan",
              category_name: "",
              when: "",
              rate: "",
              corrects_draft: false,
            },
          },
        ],
      },
    });
    await h.t.db
      .insert(schema.bcvRate)
      .values({
        effectiveDate: businessDateOf(new Date()),
        rate: "200.00000000",
        source: "test",
      })
      .onConflictDoNothing();
  });
  afterAll(() => h.t.close());
  beforeEach(async () => {
    await withTenant(h.t.db, h.tenantId, async (tx) => {
      await tx.delete(schema.pendingAction);
      await tx.delete(schema.movement);
      await tx.delete(schema.message);
    });
    h.llm.seen.length = 0;
  });

  it("«Cobré: 30$ venta» → un ingreso de 30 USD; la IA no ve el prefijo y sabe que entró plata", async () => {
    await h.send("Cobré: 30$ venta");
    const rows = await movements();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "income", currency: "USD", description: "Venta" });
    expect(Number(rows[0]?.amount)).toBe(30);
    const seen = h.llm.seen.join("\n");
    expect(seen).toContain("30$ venta");
    expect(seen).not.toContain("Cobré: 30$");
    expect(seen).toContain("Regístralo como ingreso");
    expect(rows[0]?.description).not.toMatch(/cobr[eé]|anotar/i);
  });

  it("«Cobré:» solo → Rocco pregunta cuánto, sin la IA y sin registrar", async () => {
    const calls = h.llm.calls;
    expect(await h.send("Cobré:")).toBe(es.panelPrefixAsk("cobre").body);
    expect(es.panelPrefixAsk("cobre").body).toBe(
      "¿Cuánto cobraste y de qué? Por ejemplo: cobré 20$ de un corte. También me lo puedes decir en un audio.",
    );
    expect(h.llm.calls).toBe(calls);
    expect(await movements()).toHaveLength(0);
  });

  it("«Anotar: 5$ pan» → un gasto, sin el prefijo y sin el contexto de ingreso", async () => {
    await h.send("Anotar: 5$ pan");
    const rows = await movements();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "expense", currency: "USD", description: "Pan" });
    const seen = h.llm.seen.join("\n");
    expect(seen).not.toContain("Anotar:");
    expect(seen).not.toContain("Regístralo como ingreso");
  });

  it("«Anotar:» solo → Rocco pregunta qué anotar, sin la IA y sin registrar", async () => {
    const calls = h.llm.calls;
    expect(await h.send("Anotar: ")).toBe(es.panelPrefixAsk("anotar").body);
    expect(es.panelPrefixAsk("anotar").body).toBe(
      "¿Qué anotamos? Por ejemplo: 15$ de champú. También me puedes mandar un audio o la foto de la factura.",
    );
    expect(h.llm.calls).toBe(calls);
    expect(await movements()).toHaveLength(0);
  });
});
