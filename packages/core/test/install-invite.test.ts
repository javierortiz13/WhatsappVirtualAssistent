import { and, eq, schema, sql, withTenant } from "@caja/db";
import type { ProcessMessageJob } from "@caja/db/queue";
import { seedTenant } from "@caja/db/seed";
import { createTestDb } from "@caja/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { LlmClient, LlmResponse } from "../src/agent/llm";
import { createAgent } from "../src/agent/loop";
import { addDays, businessDateOf } from "../src/domain/dates";
import { Decimal } from "../src/domain/money";
import { ingestWebhook } from "../src/inbox/ingest";
import { isInstallAsk } from "../src/inbox/install-invite";
import { type ProcessDeps, processInbound } from "../src/inbox/process";
import { runReengage } from "../src/inbox/reengage";
import { saveHabitSettings } from "../src/ledger/habits";
import { markAppInstalled } from "../src/ledger/points";
import { es } from "../src/render/index";
import { MetaClient } from "../src/whatsapp/client";
import * as fx from "./fixtures";

/**
 * Invitación a instalar (A-0059): una vez, en los días 1–2 desde el registro, al final de la
 * respuesta (o del mensaje de la mañana), nunca encima de E3, de un pago ni de un error; y los
 * +20 de `app_installed` una sola vez.
 */
const OWNER = "584121234567";
const CASHIER = "584149876543";
const DAY = 86_400_000;
const URL_UTM =
  "https://holarocco.com/instalar?utm_source=whatsapp&utm_medium=bot&utm_campaign=instalar";
const INVITE = `¿Me quieres más a mano? Ponme en la pantalla de inicio de tu teléfono y entra a tu panel con un toque, como una app. La primera vez que me abras desde ahí te sumo *+20 puntos* 🐾\n${URL_UTM}`;

const at = (hh: number, mm: number, dayOffset = 0) => {
  const d = addDays(businessDateOf(new Date()), dayOffset);
  return new Date(`${d}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00-04:00`);
};

const expense = (amount: string, description: string): LlmResponse["toolCalls"] => [
  {
    id: "e",
    name: "draft_expense",
    input: {
      amount,
      currency: "USD",
      description,
      category_name: "",
      when: "",
      rate: "",
      corrects_draft: false,
    },
  },
];
const llm: LlmClient = {
  model: "fake",
  async complete(req) {
    const last = req.turns[req.turns.length - 1];
    const text = last && "text" in last ? (last.text ?? "") : "";
    return {
      toolCalls: text.includes("gasté 5$")
        ? expense("5", "café")
        : text.includes("gasté 6$")
          ? expense("6", "pan")
          : [{ id: "q", name: "ask_clarification", input: { question: "¿Qué?", options: [] } }],
      text: null,
      stopReason: "tool_use" as const,
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      model: "fake",
    };
  },
  costUsd: () => new Decimal(0),
};

describe("invitación a instalar (A-0059)", () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  let tenantId = "";
  const clock = { now: at(12, 0) };
  const sent: { to: string; body: Record<string, unknown> }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (!init?.method || init.method === "GET")
      return new Response(JSON.stringify({ quality_rating: "GREEN" }), { status: 200 });
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (body.status !== "read" && !u.endsWith("/media")) sent.push({ to: String(body.to), body });
    return new Response(JSON.stringify({ messages: [{ id: `wamid.OUT.${Math.random()}` }] }), {
      status: 200,
    });
  }) as typeof fetch;
  const meta = new MetaClient({ accessToken: "T", phoneNumberId: fx.PHONE_NUMBER_ID, fetchImpl });
  const deps = (): ProcessDeps => ({
    db: t.db,
    metaFor: () => meta,
    agent: createAgent({ llm, now: () => clock.now }),
    now: () => clock.now,
    config: {
      assistantName: "Rocco",
      dashboardUrl: "https://caja.test",
      supportHint: null,
      privacyContact: "privacidad@caja.test",
      unknownReplyMax: 50,
      unknownReplyWindowMs: 3_600_000,
      maxEventAgeMs: 12 * 3_600_000,
      maxTextLength: 500,
      captionWaitMs: 0,
      knownMax: 10_000,
      paymentDest: {
        pago_movil: "Banco de prueba | 0412 0000000 | V-1",
        zelle: null,
        binance: null,
      },
    },
  });
  async function tap(id: string) {
    const jobs: ProcessMessageJob[] = [];
    const p = structuredClone(fx.buttonReply) as unknown as {
      entry: {
        changes: {
          value: { messages: Record<string, unknown>[]; contacts: { wa_id: string }[] };
        }[];
      }[];
    };
    const v = p.entry[0]?.changes[0]?.value;
    const m = v?.messages[0];
    if (m) {
      m.from = OWNER;
      m.id = `wamid.TAP${++seq}`;
      m.timestamp = String(Math.floor(clock.now.getTime() / 1000));
      m.interactive = { type: "button_reply", button_reply: { id, title: "x" } };
      delete m.context;
    }
    if (v?.contacts[0]) v.contacts[0].wa_id = OWNER;
    await ingestWebhook(
      { db: t.db, now: () => clock.now, enqueue: async (_tx, job) => void jobs.push(job) },
      p,
    );
    await processInbound(deps(), jobs[0] as ProcessMessageJob);
    const last = sent.at(-1)?.body;
    return String(
      (last?.text as { body?: string } | undefined)?.body ??
        (last?.interactive as { body: { text: string } } | undefined)?.body.text ??
        "",
    );
  }
  let seq = 0;
  async function send(text: string, phone = OWNER) {
    const jobs: ProcessMessageJob[] = [];
    const p = structuredClone(fx.textMessage(`wamid.I${++seq}`, text)) as unknown as {
      entry: {
        changes: {
          value: {
            messages: { from: string; timestamp: string }[];
            contacts: { wa_id: string }[];
          };
        }[];
      }[];
    };
    const v = p.entry[0]?.changes[0]?.value;
    if (v?.messages[0]) {
      v.messages[0].from = phone;
      v.messages[0].timestamp = String(Math.floor(clock.now.getTime() / 1000));
    }
    if (v?.contacts[0]) v.contacts[0].wa_id = phone;
    await ingestWebhook(
      { db: t.db, now: () => clock.now, enqueue: async (_tx, job) => void jobs.push(job) },
      p,
    );
    await processInbound(deps(), jobs[0] as ProcessMessageJob);
    const last = sent.at(-1)?.body;
    return String(
      (last?.text as { body?: string } | undefined)?.body ??
        (last?.interactive as { body: { text: string } } | undefined)?.body.text ??
        "",
    );
  }
  const inviteMarks = () =>
    withTenant(t.db, tenantId, async (tx) =>
      (await tx.select({ tc: schema.message.toolCalls }).from(schema.message))
        .flatMap((m) => (m.tc ?? []) as { name: string; args?: Record<string, unknown> }[])
        .filter((c) => c.name === "install_invite"),
    );
  /** El negocio se registró hace `days` días (día de Caracas). */
  const registeredDaysAgo = (days: number) =>
    withTenant(t.db, tenantId, (tx) =>
      tx
        .update(schema.tenant)
        .set({ createdAt: new Date(clock.now.getTime() - days * DAY) })
        .where(eq(schema.tenant.id, tenantId)),
    );

  beforeAll(async () => {
    t = await createTestDb();
    tenantId = await seedTenant(t.db, { name: "Ana", businessType: "personal", ownerPhone: OWNER });
    for (let i = 0; i < 40; i++)
      await t.db
        .insert(schema.bcvRate)
        .values({
          effectiveDate: addDays(businessDateOf(new Date()), 5 - i),
          rate: "200.00000000",
          source: "test",
        })
        .onConflictDoNothing();
    await withTenant(t.db, tenantId, (tx) =>
      tx.insert(schema.phoneNumber).values({
        tenantId,
        e164: CASHIER,
        role: "employee",
        status: "active",
        verifiedAt: new Date(),
      }),
    );
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    sent.length = 0;
    clock.now = at(12, 0);
    await withTenant(t.db, tenantId, async (tx) => {
      await tx.delete(schema.pendingAction);
      await tx.delete(schema.pointsEvent);
      await tx.delete(schema.movement);
      await tx.delete(schema.message);
      await tx
        .update(schema.tenant)
        .set({ appInstalledAt: null, status: "trial", trialEndsAt: at(12, 0, 30) })
        .where(eq(schema.tenant.id, tenantId));
    });
    await t.db.delete(schema.auditLog);
    await t.db.delete(schema.appSetting).where(eq(schema.appSetting.key, "reengage_state"));
    await t.db.update(schema.phoneNumber).set({
      reengageOptInAt: null,
      reengageDeclinedAt: null,
      nudgeOptInAt: null,
      nudgeOffAt: null,
      prefPending: null,
    });
    await saveHabitSettings(
      t.db,
      {
        prefs: true,
        nudge: true,
        xp: true,
        installInvite: true,
        reengageAsk: false,
        cadence: false,
        reengageTemplate: false,
      },
      "test",
      clock.now,
    );
    await registeredDaysAgo(1);
  });

  it("día 1, dentro de la ventana: al final de la respuesta a su mensaje, con el enlace; una sola vez", async () => {
    const reply = await send("hola");
    expect(reply.endsWith(`\n\n${INVITE}`)).toBe(true);
    expect(await inviteMarks()).toEqual([{ name: "install_invite", args: { via: "reply" } }]);
    // Ya enviada: no se repite (ni ese día ni el siguiente).
    expect(await send("hola")).not.toContain(URL_UTM);
    clock.now = at(12, 0, 1);
    expect(await send("hola")).not.toContain(URL_UTM);
    expect(await inviteMarks()).toHaveLength(1);
  });

  it("día 0 no, día 2 sí, día 3 no", async () => {
    await registeredDaysAgo(0);
    expect(await send("hola")).not.toContain(URL_UTM);
    await registeredDaysAgo(3);
    expect(await send("hola")).not.toContain(URL_UTM);
    await registeredDaysAgo(2);
    expect(await send("hola")).toContain(URL_UTM);
  });

  it("con el interruptor apagado (o sin `xp`), no", async () => {
    await saveHabitSettings(t.db, { installInvite: false }, "test", clock.now);
    expect(await send("hola")).not.toContain(URL_UTM);
    await saveHabitSettings(t.db, { installInvite: true, xp: false }, "test", clock.now);
    expect(await send("hola")).not.toContain(URL_UTM);
    expect(await inviteMarks()).toEqual([]);
  });

  it("al empleado nunca", async () => {
    expect(await send("hola", CASHIER)).not.toContain(URL_UTM);
    expect(await inviteMarks()).toEqual([]);
  });

  it("con E3 en el mismo turno espera al siguiente toque (siempre en los días 1–2)", async () => {
    await saveHabitSettings(t.db, { reengageAsk: true }, "test", clock.now);
    const card = await send("gasté 5$ en café");
    expect(card).toContain(es.REENGAGE_ASK_LINES.E3);
    expect(card).not.toContain(URL_UTM);
    expect(await inviteMarks()).toEqual([]);
    expect(await send("hola")).toContain(URL_UTM);
  });

  it("encima de un pago no: espera al siguiente toque", async () => {
    const offer = await tap("renew:pago_movil:personal:1");
    expect(offer).not.toContain(URL_UTM);
    expect(await inviteMarks()).toEqual([]);
    expect(await send("hola")).toContain(URL_UTM);
  });

  it("«instalar», «app» o «descargar» (el mensaje entero) responden con el enlace; no cuenta como la invitación", async () => {
    await registeredDaysAgo(5);
    expect(await send("Instalar")).toBe(es.installAskReply().body);
    expect(es.installAskReply().body).toBe(
      `Te explico cómo ponerme en tu pantalla de inicio, paso a paso: ${URL_UTM}`,
    );
    expect(await send("¿app?")).toBe(es.installAskReply().body);
    expect(await inviteMarks()).toEqual([]);
    expect(isInstallAsk("descargar")).toBe(true);
    expect(isInstallAsk("gasté 5$ en una app")).toBe(false);
    expect(isInstallAsk("aplicación")).toBe(false);
    // Con el interruptor apagado, va como un mensaje cualquiera.
    await saveHabitSettings(t.db, { installInvite: false }, "test", clock.now);
    expect(await send("instalar")).not.toBe(es.installAskReply().body);
  });

  it("después del mensaje de la mañana (M) en el día 1; con la ventana cerrada no sale nada", async () => {
    await saveHabitSettings(t.db, { reengageAsk: true, cadence: true }, "test", clock.now);
    await t.db
      .insert(schema.appSetting)
      .values({
        key: "reengage_state",
        value: { minuteDay: businessDateOf(at(8, 0)) },
      })
      .onConflictDoNothing();
    // Ventana cerrada: no escribió en las últimas 24 h.
    clock.now = at(8, 0);
    await runReengage(t.db, meta, { now: at(8, 0) });
    expect(sent).toEqual([]);
    expect(await inviteMarks()).toEqual([]);
    // Escribió anoche (la ventana está abierta): M lleva la invitación al final.
    await withTenant(t.db, tenantId, async (tx) => {
      const [p] = await tx
        .select({ id: schema.phoneNumber.id })
        .from(schema.phoneNumber)
        .where(eq(schema.phoneNumber.e164, OWNER));
      await tx.insert(schema.message).values({
        tenantId,
        phoneId: p?.id as string,
        direction: "in",
        kind: "text",
        body: "x",
        createdAt: at(6, 0),
      });
    });
    await runReengage(t.db, meta, { now: at(8, 0) });
    const m = sent.at(-1)?.body.interactive as { body: { text: string } } | undefined;
    expect(m?.body.text.endsWith(`\n\n${INVITE}`)).toBe(true);
    expect(await inviteMarks()).toEqual([{ name: "install_invite", args: { via: "M" } }]);
  });

  describe("+20 de `app_installed`", () => {
    const events = () =>
      withTenant(t.db, tenantId, (tx) =>
        tx
          .select({ rule: schema.pointsEvent.rule, points: schema.pointsEvent.points })
          .from(schema.pointsEvent)
          .where(
            and(
              eq(schema.pointsEvent.tenantId, tenantId),
              eq(schema.pointsEvent.rule, "app_installed"),
            ),
          ),
      );
    const mark = (when = clock.now) =>
      withTenant(t.db, tenantId, (tx) => markAppInstalled(tx, tenantId, when));

    it("una sola vez: dos llamadas seguidas, una sola fecha y un solo +20", async () => {
      expect(await mark()).toEqual({ awarded: true });
      expect(await mark(new Date(clock.now.getTime() + 1000))).toEqual({ awarded: false });
      expect(await events()).toEqual([{ rule: "app_installed", points: 20 }]);
      const [tn] = await withTenant(t.db, tenantId, (tx) =>
        tx
          .select({ at: schema.tenant.appInstalledAt })
          .from(schema.tenant)
          .where(eq(schema.tenant.id, tenantId)),
      );
      expect(tn?.at?.getTime()).toBe(clock.now.getTime());
      // Ya instalado: tampoco hay invitación.
      expect(await send("hola")).not.toContain(URL_UTM);
    });

    it("sin el interruptor o sin `xp`: nada (ni la fecha ni los puntos)", async () => {
      await saveHabitSettings(t.db, { installInvite: false }, "test", clock.now);
      expect(await mark()).toEqual({ awarded: false });
      await saveHabitSettings(t.db, { installInvite: true, xp: false }, "test", clock.now);
      expect(await mark()).toEqual({ awarded: false });
      expect(await events()).toEqual([]);
      const [tn] = await withTenant(t.db, tenantId, (tx) =>
        tx
          .select({ n: sql<number>`count(*)::int` })
          .from(schema.tenant)
          .where(and(eq(schema.tenant.id, tenantId), sql`app_installed_at is not null`)),
      );
      expect(tn?.n).toBe(0);
    });

    it("«Instalarme en tu teléfono +20» en las listas de puntos, con el interruptor", () => {
      const flags = { dailyClose: true, reminders: true, referrals: false };
      expect(
        es.pointsHow({ business: false, flags: { ...flags, installInvite: true } }).body,
      ).toContain("instalarme en tu teléfono +20");
      expect(es.pointsHow({ business: false, flags }).body).not.toContain("instalarme");
      const rows = es
        .pointsHowRows({ business: false, flags: { ...flags, installInvite: true } })
        .flatMap((g) => g.rows);
      expect(rows).toContainEqual(
        expect.objectContaining({
          action: "Instalarme en tu teléfono",
          points: "+20",
          note: "Abriéndome desde el ícono de tu pantalla de inicio.",
        }),
      );
      // En el panel va justo después de «Conectar tu panel».
      const actions = rows.map((r) => r.action);
      expect(actions[actions.indexOf("Conectar tu panel") + 1]).toBe("Instalarme en tu teléfono");
      // En el chat, en la misma línea de «Una sola vez» que «conectar tu panel».
      for (const business of [false, true]) {
        const all = es.pointsHow({
          business,
          flags: { dailyClose: true, reminders: true, referrals: false, installInvite: true },
        });
        const line = all.body.split("\n").find((l) => l.includes("conectar tu panel"));
        expect(line).toContain("instalarme en tu teléfono +20");
      }
    });

    it("la lista de puntos del chat no pasa de 1.024 con ninguna combinación de interruptores (también «Hoy no gasté» +2)", () => {
      const on = [false, true];
      for (const business of on)
        for (const dailyClose of on)
          for (const reminders of on)
            for (const referrals of on)
              for (const installInvite of on)
                for (const noSpend of on) {
                  const out = es.pointsHow({
                    business,
                    flags: { dailyClose, reminders, referrals, installInvite, noSpend },
                  });
                  expect(out.body.length).toBeLessThanOrEqual(1024);
                }
      // El peor caso (negocio y todo encendido): la línea de Invitando sin «Las reglas, en…»; el
      // botón «Invitar a alguien» va debajo.
      const worst = es.pointsHow({
        business: true,
        flags: { dailyClose: true, reminders: true, referrals: true, installInvite: true },
      });
      expect(worst.body).toContain(
        "• Por cada persona nueva que invites: +50 cuando anota algo y +100 cuando paga su primer mes, y a ti te toca un mes de regalo\n",
      );
      expect(worst.body).not.toContain("Las reglas, en");
      expect(worst.body.length).toBe(1011);
    });
  });
});
