import { eq, schema, withTenant } from "@caja/db";
import type { ProcessMessageJob } from "@caja/db/queue";
import { seedTenant } from "@caja/db/seed";
import { createTestDb } from "@caja/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { LlmClient } from "../src/agent/llm";
import { createAgent } from "../src/agent/loop";
import { saveLaunchSettings } from "../src/billing/launch";
import { approvePayment, rejectPayment } from "../src/billing/payments";
import { amountMatches } from "../src/billing/renew";
import { Decimal } from "../src/domain/money";
import { splitPagoMovilDest } from "../src/domain/pago-movil";
import { ingestWebhook } from "../src/inbox/ingest";
import { sendPaymentNotices } from "../src/inbox/notices";
import { type ProcessDeps, processInbound } from "../src/inbox/process";
import { sweepOrphanAttachments } from "../src/ledger/attachments";
import { eraseTenant } from "../src/onboarding/erase";
import { MemoryObjectStore } from "../src/storage/store";
import type { ReceiptExtraction, ReceiptReader } from "../src/vision/receipt";
import { MetaClient } from "../src/whatsapp/client";
import * as fx from "./fixtures";

/**
 * Cobro por Pago Móvil (pedido de la agencia, 04/12, commit 2): la captura del comprobante es el
 * reporte del pago, el aviso de aprobado o rechazado llega siempre y los datos para pagar van uno
 * por línea.
 */
type Sent = { to: string; body: Record<string, unknown> };
type Interactive = {
  body: { text: string };
  action: { buttons: { reply: { id: string; title: string } }[] };
};
const textOf = (s: Sent | undefined) =>
  String(
    (s?.body.text as { body?: string } | undefined)?.body ??
      (s?.body.interactive as Interactive | undefined)?.body.text ??
      "",
  );
const buttonsOf = (s: Sent | undefined) =>
  (s?.body.interactive as Interactive | undefined)?.action.buttons.map((b) => b.reply) ?? [];

function fakeMeta() {
  const sent: Sent[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("/MEDIA_IMG"))
      return Response.json({
        id: "MEDIA_IMG",
        url: "https://lookaside.test/img/1",
        mime_type: "image/jpeg",
      });
    if (u.startsWith("https://lookaside.test/"))
      return new Response(new Uint8Array(2000), {
        status: 200,
        headers: { "content-type": "image/jpeg", "content-length": "2000" },
      });
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (body.status !== "read" && body.type !== "reaction")
      sent.push({ to: String(body.to ?? ""), body });
    return new Response(JSON.stringify({ messages: [{ id: `wamid.OUT.${Math.random()}` }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return {
    sent,
    client: new MetaClient({ accessToken: "T", phoneNumberId: fx.PHONE_NUMBER_ID, fetchImpl }),
  };
}

/** El comprobante de un Pago Móvil ya hecho: el lector lo clasifica como gasto («expense»). */
const proof = (total: string, reference = "004512345678"): ReceiptExtraction => ({
  is_receipt: true,
  total,
  currency: "VES",
  date: "",
  vendor: "Pago Móvil BDV",
  line_items_count: 0,
  confidence: 0.95,
  reference,
  document_type: "expense",
});

function fakeVision(e: ReceiptExtraction): ReceiptReader {
  return {
    provider: "fake",
    async read() {
      return {
        extraction: e,
        usage: { inputTokens: 1000, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 },
        costUsd: "0.004000",
      };
    },
  };
}

/** El agente: con la lectura de una factura arma el gasto (el flujo de siempre). */
const llmCalls: string[] = [];
const llm: LlmClient = {
  model: "fake",
  async complete(req) {
    const last = req.turns[req.turns.length - 1];
    const text = last && "text" in last ? (last.text ?? "") : "";
    llmCalls.push(text);
    const m = /total ([\d.]+) (USD|VES)/.exec(text);
    return {
      toolCalls: [
        {
          id: "g1",
          name: "draft_expense",
          input: {
            amount: m?.[1] ?? "1",
            currency: m?.[2] ?? "VES",
            description: "Pago Móvil BDV",
            category_name: "",
            when: "",
            rate: "",
            corrects_draft: false,
          },
        },
      ],
      text: null,
      stopReason: "tool_use",
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      model: "fake",
    };
  },
  costUsd: () => new Decimal("0.001"),
};

const OWNER = "584121234567";
const ADMIN = { userId: "11111111-1111-4111-8111-111111111111", email: "admin@x.com" };
/** Plan Negocio ($19,99) a la tasa euro de 973,93 = Bs 19.468,86. */
const BS_DAY1 = "19468.86";

describe("cobro por Pago Móvil", () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  let tenantId: string;
  let clock = new Date("2026-12-04T15:00:00Z");
  const now = () => clock;
  const jobs: ProcessMessageJob[] = [];
  let seq = 0;
  const store = new MemoryObjectStore();

  beforeAll(async () => {
    t = await createTestDb();
    tenantId = await seedTenant(t.db, {
      name: "Autolavado",
      businessType: "car_wash",
      ownerPhone: OWNER,
    });
    await t.db.insert(schema.bcvRate).values({
      effectiveDate: "2026-12-03",
      rate: "866.56000000",
      rateEur: "973.93000000",
      source: "test",
    });
    await saveLaunchSettings(t.db, { beta: false, surveyDay: 10, valueDay: 12 }, "test", clock);
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    clock = new Date(Math.max(clock.getTime(), Date.now()) + 3 * 24 * 3_600_000);
    await withTenant(t.db, tenantId, async (tx) => {
      await tx.delete(schema.payment);
      await tx.delete(schema.pendingAction);
      await tx
        .update(schema.tenant)
        .set({
          status: "trial",
          plan: "negocio",
          trialEndsAt: new Date(clock.getTime() + 10 * 24 * 3_600_000),
        })
        .where(eq(schema.tenant.id, tenantId));
    });
  });

  function deps(client: MetaClient, vision: ReceiptReader | null = null): ProcessDeps {
    return {
      db: t.db,
      metaFor: () => client,
      agent: createAgent({ llm, now }),
      vision,
      store,
      now,
      config: {
        assistantName: "x",
        dashboardUrl: "https://caja.test",
        supportHint: "WhatsApp +58 424 0000000",
        unknownReplyMax: 50,
        unknownReplyWindowMs: 3_600_000,
        maxEventAgeMs: 10 * 365 * 24 * 3_600_000,
        maxTextLength: 500,
        knownMax: 1000,
        captionWaitMs: 30,
        paymentDest: {
          pago_movil: "Banco de Venezuela | 04120000000 | V-1234567",
          zelle: "pagos@x.com · Javier",
        },
      },
    };
  }
  const ingest = async (payload: unknown) => {
    jobs.length = 0;
    await ingestWebhook(
      { db: t.db, now, enqueue: async (_tx, job) => void jobs.push(job) },
      payload,
    );
    return jobs[0] as ProcessMessageJob;
  };
  async function send(client: MetaClient, body: string) {
    const p = JSON.parse(JSON.stringify(fx.textMessage(`wamid.CP${++seq}`, body)));
    return processInbound(deps(client), await ingest(p));
  }
  async function tap(client: MetaClient, id: string, title: string) {
    const p = JSON.parse(JSON.stringify(fx.buttonReply));
    p.entry[0].changes[0].value.messages[0].id = `wamid.CPB${++seq}`;
    p.entry[0].changes[0].value.messages[0].interactive.button_reply = { id, title };
    return processInbound(deps(client), await ingest(p));
  }
  async function sendImage(client: MetaClient, vision: ReceiptReader) {
    const p = JSON.parse(JSON.stringify(fx.imageMessage));
    p.entry[0].changes[0].value.messages[0].id = `wamid.CPI${++seq}`;
    delete p.entry[0].changes[0].value.messages[0].image.caption;
    return processInbound(deps(client, vision), await ingest(p));
  }
  const payments = () =>
    withTenant(t.db, tenantId, (tx) =>
      tx.select().from(schema.payment).orderBy(schema.payment.createdAt),
    );
  const attachment = (id: string | null | undefined) =>
    withTenant(t.db, tenantId, (tx) =>
      tx
        .select()
        .from(schema.attachment)
        .where(eq(schema.attachment.id, id ?? "00000000-0000-4000-8000-000000000000")),
    ).then((r) => r[0]);
  /** Abre la intención de Pago Móvil (el dueño tocó «Pago móvil»). */
  const openPagoMovil = (client: MetaClient) =>
    tap(client, "renew:pago_movil:negocio:1", "Pago móvil");

  it("los datos para pagar van uno por línea, con el monto de hoy sin separador de miles", async () => {
    const { sent, client } = fakeMeta();
    await openPagoMovil(client);
    const [, mm, dd] = new Date(clock.getTime() - 4 * 3_600_000)
      .toISOString()
      .slice(0, 10)
      .split("-");
    expect(textOf(sent[0])).toBe(
      [
        "*Pago móvil* · Plan Negocio, 1 mes",
        "0102 Banco de Venezuela",
        "04120000000",
        "V-1234567",
        `Monto de hoy, ${dd}/${mm}: Bs 19468,86`,
        "Cuando pagues, mándame la referencia o la captura del comprobante. Ejemplo: _ref 123456_",
      ].join("\n"),
    );
  });

  it("con intención abierta y el monto que coincide: botón «Sí, es mi pago» y el pago se reporta con la captura", async () => {
    const { sent, client } = fakeMeta();
    await openPagoMovil(client);
    llmCalls.length = 0;
    // ±2 %: el banco a veces cobra o redondea distinto.
    await sendImage(client, fakeVision(proof("19500.00")));
    expect(llmCalls).toEqual([]);
    expect(textOf(sent[1])).toBe(
      "Vi tu comprobante de Pago Móvil: Bs 19.500,00, ref 004512345678. ¿Es el pago de tu plan?",
    );
    expect(buttonsOf(sent[1])).toEqual([{ id: "renewproof:yes", title: "Sí, es mi pago" }]);
    expect(await payments()).toEqual([]);
    await tap(client, "renewproof:yes", "Sí, es mi pago");
    expect(textOf(sent[2])).toBe(
      "✅ Recibí tu pago: Plan Negocio, 1 mes, *Bs 19.468,86* (tasa euro 973,93), ref 004512345678. Lo verificamos y te aviso por aquí.",
    );
    const [p] = await payments();
    expect(p).toMatchObject({
      status: "pending",
      method: "pago_movil",
      amount: BS_DAY1,
      reference: "004512345678",
      altAmount: null,
    });
    // La captura queda como adjunto del pago, en el bucket y por negocio.
    const a = await attachment(p?.receiptAttachmentId);
    expect(a).toMatchObject({ kind: "payment", tenantId });
    expect(a?.storageKey.startsWith(`${tenantId}/`)).toBe(true);
    expect(store.objects.has(a?.storageKey ?? "")).toBe(true);
    // El barrido de fotos sin gasto no la toca.
    await withTenant(t.db, tenantId, (tx) =>
      sweepOrphanAttachments(tx, store, tenantId, new Date(clock.getTime() + 5 * 3_600_000), 0),
    );
    expect((await attachment(p?.receiptAttachmentId))?.deletedAt).toBeNull();
    // El botón otra vez no reporta dos veces.
    await tap(client, "renewproof:yes", "Sí, es mi pago");
    expect(await payments()).toHaveLength(1);
  });

  it("sin referencia legible: la pide, y «ref Y» reporta con la captura", async () => {
    const { sent, client } = fakeMeta();
    await openPagoMovil(client);
    await sendImage(client, fakeVision(proof(BS_DAY1, "")));
    expect(textOf(sent[1])).toBe(
      "Vi tu comprobante, pero no leo la referencia. Escríbemela así: ref 123456",
    );
    await send(client, "ref 778899");
    expect(textOf(sent[2])).toContain("ref 778899. Lo verificamos y te aviso por aquí.");
    const [p] = await payments();
    expect(p?.reference).toBe("778899");
    expect((await attachment(p?.receiptAttachmentId))?.kind).toBe("payment");
  });

  it("con intención abierta y otro monto: el flujo normal de gasto", async () => {
    const { sent, client } = fakeMeta();
    await openPagoMovil(client);
    llmCalls.length = 0;
    await sendImage(client, fakeVision(proof("1500.00")));
    expect(llmCalls).toHaveLength(1);
    expect(buttonsOf(sent[1]).some((b) => b.id === "renewproof:yes")).toBe(false);
    expect(await payments()).toEqual([]);
  });

  it("sin intención abierta: como hoy (el gasto, aunque el monto sea el del plan)", async () => {
    const { sent, client } = fakeMeta();
    llmCalls.length = 0;
    await sendImage(client, fakeVision(proof(BS_DAY1)));
    expect(llmCalls).toHaveLength(1);
    expect(buttonsOf(sent[0]).some((b) => b.id === "renewproof:yes")).toBe(false);
    expect(await payments()).toEqual([]);
  });

  it("negocio suspendido: la captura también reporta el pago; otra foto, «tu plan venció»", async () => {
    await withTenant(t.db, tenantId, (tx) =>
      tx
        .update(schema.tenant)
        .set({ status: "suspended", paidUntil: new Date(clock.getTime() - 5 * 24 * 3_600_000) })
        .where(eq(schema.tenant.id, tenantId)),
    );
    const { sent, client } = fakeMeta();
    await openPagoMovil(client);
    await sendImage(client, fakeVision(proof("900.00")));
    expect(textOf(sent[1])).toContain("Tu plan venció");
    await sendImage(client, fakeVision(proof(BS_DAY1)));
    expect(buttonsOf(sent[2])).toEqual([{ id: "renewproof:yes", title: "Sí, es mi pago" }]);
    await tap(client, "renewproof:yes", "Sí, es mi pago");
    expect(textOf(sent[3])).toContain("✅ Recibí tu pago");
    expect((await payments())[0]?.receiptAttachmentId).toBeTruthy();
  });

  it("al día siguiente: «ya pagué» va con el monto de hoy y el de ayer queda como alternativo (±2 %)", async () => {
    const { sent, client } = fakeMeta();
    await openPagoMovil(client);
    // Nueva tasa al día siguiente (Caracas).
    clock = new Date(clock.getTime() + 24 * 3_600_000);
    await t.db.insert(schema.bcvRate).values({
      effectiveDate: new Date(clock.getTime() - 4 * 3_600_000).toISOString().slice(0, 10),
      rate: "880.00000000",
      rateEur: "1000.00000000",
      source: "test",
    });
    // La captura con el monto de ayer también vale.
    await sendImage(client, fakeVision(proof(BS_DAY1)));
    expect(buttonsOf(sent[1])).toEqual([{ id: "renewproof:yes", title: "Sí, es mi pago" }]);
    await tap(client, "renewproof:yes", "Sí, es mi pago");
    const [p] = await payments();
    expect(p).toMatchObject({ amount: "19990.00", altAmount: BS_DAY1, currency: "VES" });
    expect(amountMatches(p?.altAmount ?? "0", "19500")).toBe(true);
    await t.db.delete(schema.bcvRate).where(eq(schema.bcvRate.rateEur, "1000.00000000"));
  });

  it("con la ventana abierta, como hoy: lo manda el housekeeping, no la respuesta", async () => {
    // Los mensajes guardan la hora real de la base: la ventana abierta se mide con el reloj real.
    clock = new Date();
    const { sent, client } = fakeMeta();
    await openPagoMovil(client);
    await send(client, "ref 321321");
    const [p] = await payments();
    await withTenant(t.db, tenantId, (tx) =>
      approvePayment(tx, tenantId, p?.id as string, ADMIN, now()),
    );
    await send(client, "hola");
    expect(textOf(sent.at(-1))).not.toContain("Pago verificado");
    expect(await sendPaymentNotices(t.db, client, { now: now(), supportHint: null })).toEqual({
      sent: 1,
      skipped: 0,
    });
    expect(textOf(sent.at(-1))).toMatch(/^✅ Pago verificado/);
  });

  it("aprobado a las 30 h (ventana cerrada): sale con la respuesta a su próximo mensaje, una sola vez", async () => {
    const { sent, client } = fakeMeta();
    await openPagoMovil(client);
    await send(client, "ref 123123");
    const [p] = await payments();
    clock = new Date(clock.getTime() + 30 * 3_600_000);
    await withTenant(t.db, tenantId, (tx) =>
      approvePayment(tx, tenantId, p?.id as string, ADMIN, now()),
    );
    // El housekeeping no lo puede mandar (ventana cerrada) y no lo marca.
    expect(await sendPaymentNotices(t.db, client, { now: now(), supportHint: null })).toEqual({
      sent: 0,
      skipped: 0,
    });
    // Su próximo mensaje, más tarde (el housekeeping ya tuvo su vuelta).
    clock = new Date(clock.getTime() + 15 * 60_000);
    const before = sent.length;
    await send(client, "hola");
    expect(sent).toHaveLength(before + 1);
    expect(textOf(sent.at(-1))).toMatch(/^✅ Pago verificado\. Tu plan Negocio quedó activo/);
    expect((await payments())[0]?.notifiedAt).not.toBeNull();
    await send(client, "hola");
    expect(textOf(sent.at(-1))).not.toContain("Pago verificado");
    // Y el housekeeping ya no lo repite.
    expect(await sendPaymentNotices(t.db, client, { now: now(), supportHint: null })).toEqual({
      sent: 0,
      skipped: 0,
    });
  });

  it("rechazado con el negocio suspendido y la ventana cerrada: va arriba de «tu plan venció»", async () => {
    await withTenant(t.db, tenantId, (tx) =>
      tx
        .update(schema.tenant)
        .set({ status: "suspended", paidUntil: new Date(clock.getTime() - 5 * 24 * 3_600_000) })
        .where(eq(schema.tenant.id, tenantId)),
    );
    const { sent, client } = fakeMeta();
    await openPagoMovil(client);
    await send(client, "ref 456456");
    const [p] = await payments();
    clock = new Date(clock.getTime() + 30 * 3_600_000);
    await withTenant(t.db, tenantId, (tx) =>
      rejectPayment(tx, tenantId, p?.id as string, ADMIN, "no llegó", now()),
    );
    clock = new Date(clock.getTime() + 15 * 60_000);
    await send(client, "hola, gasté 10$");
    expect(textOf(sent.at(-1))).toMatch(
      /^No pudimos verificar tu pago con referencia 456456\. Motivo: no llegó\.[\s\S]*\n\nTu plan venció/,
    );
  });
});

describe("datos de cobro del Pago Móvil", () => {
  it("«banco | teléfono | cédula»: el banco con su código; sin las tres partes, null", () => {
    expect(splitPagoMovilDest("Banesco | 04141234567 | V-12345678")).toEqual({
      bank: "0134 Banesco",
      phone: "04141234567",
      id: "V-12345678",
    });
    expect(splitPagoMovilDest("0102 | 04141234567 | J-401234567")?.bank).toBe(
      "0102 Banco de Venezuela",
    );
    expect(splitPagoMovilDest("Banco de Venezuela · 0412 0000000 · C.I. 1.234.567")).toBeNull();
    expect(splitPagoMovilDest("Banesco | 04141234567")).toBeNull();
  });

  it("±2 %", () => {
    expect(amountMatches("19468.86", "19858.23")).toBe(true);
    expect(amountMatches("19468.86", "19079.49")).toBe(true);
    expect(amountMatches("19468.86", "19079.40")).toBe(false);
    expect(amountMatches("19468.86", "19900")).toBe(false);
    expect(amountMatches("19468.86", "0")).toBe(false);
  });
});

describe("migración 0039", () => {
  it("borrar el negocio con un pago que tiene su captura no falla (ON DELETE SET NULL)", async () => {
    const t = await createTestDb();
    try {
      const id = await seedTenant(t.db, {
        name: "Bodega",
        businessType: "retail",
        ownerPhone: "584141112233",
      });
      const erased = await withTenant(t.db, id, async (tx) => {
        const [a] = await tx
          .insert(schema.attachment)
          .values({
            tenantId: id,
            kind: "payment",
            storageKey: `${id}/2026-12/x.jpg`,
            mimeType: "image/jpeg",
            sizeBytes: 10,
          })
          .returning({ id: schema.attachment.id });
        await tx.insert(schema.payment).values({
          tenantId: id,
          plan: "negocio",
          method: "pago_movil",
          amount: "19468.86",
          currency: "VES",
          amountUsd: "19.99",
          receiptAttachmentId: a?.id ?? null,
          altAmount: "19000.00",
        });
        return eraseTenant(tx, id);
      });
      expect(erased.storageKeys).toContain(`${id}/2026-12/x.jpg`);
    } finally {
      await t.close();
    }
  });
});
