import { eq, schema, withTenant } from "@caja/db";
import { seedTenant } from "@caja/db/seed";
import { createTestDb } from "@caja/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { trialSpend } from "../src/billing/trial";
import { addDays, asIsoDate, businessDateOf } from "../src/domain/dates";
import { cadenceStats, guardPaused, sumCadenceStats } from "../src/inbox/cadence";
import { runHabitNudges } from "../src/inbox/nudge";
import { runReengage } from "../src/inbox/reengage";
import { saveHabitSettings } from "../src/ledger/habits";
import { es } from "../src/render/index";
import { MetaClient } from "../src/whatsapp/client";
import * as fx from "./fixtures";

/**
 * Ritmo diario v2 (agencia 04/12, A-0055): las franjas M, A y N por la cola `reengage`, cada regla,
 * los niveles, la guardia, el cierre en lugar de N, el aviso único y el contador de la prueba.
 */
const OWNER = "584121234567";
const OWNER_B = "584121234568";
const CASHIER = "584149876543";
const DAY = 86_400_000;

const at = (hh: number, mm: number, dayOffset = 0) => {
  const d = addDays(businessDateOf(new Date()), dayOffset);
  return new Date(`${d}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00-04:00`);
};
const TODAY = () => asIsoDate(businessDateOf(at(12, 0)));

describe("ritmo diario v2 (cola `reengage`)", () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  let tenantId = "";
  let tenantB = "";
  let phoneId = "";
  let phoneB = "";
  let cashierId = "";
  type Post = { to: string; body: Record<string, unknown> };
  const posts: Post[] = [];
  const quality = { phone: "GREEN" };
  /** El próximo envío falla: sin respuesta de Meta (red) o con un error de Meta. */
  let fail: "network" | "meta" | null = null;
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (!init?.method || init.method === "GET") {
      if (u.includes("message_templates"))
        return new Response(
          JSON.stringify({
            data: [
              {
                name: decodeURIComponent(/name=([^&]+)/.exec(u)?.[1] ?? ""),
                status: "APPROVED",
                category: "MARKETING",
                quality_score: { score: "GREEN" },
              },
            ],
          }),
          { status: 200 },
        );
      return new Response(
        JSON.stringify({
          quality_rating: quality.phone,
          whatsapp_business_manager_messaging_limit: "TIER_1K",
        }),
        { status: 200 },
      );
    }
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const f = fail;
    fail = null;
    if (f === "network") throw new TypeError("fetch failed");
    if (f === "meta")
      return new Response(JSON.stringify({ error: { message: "x", code: 131026 } }), {
        status: 400,
      });
    posts.push({ to: String(body.to), body });
    return new Response(
      JSON.stringify({ messages: [{ id: `wamid.C${posts.length}`, message_status: "accepted" }] }),
      { status: 200 },
    );
  }) as typeof fetch;
  const meta = new MetaClient({ accessToken: "T", phoneNumberId: fx.PHONE_NUMBER_ID, fetchImpl });
  const run = (now: Date) =>
    runReengage(t.db, meta, {
      now,
      capUsd: 10,
      rateUsd: 0.074,
      cadenceTemplates: {
        d1: "rocco_recordatorio_d1",
        d2: "rocco_recordatorio_d2",
        d3: "rocco_recordatorio_d3",
        language: "es",
        wabaId: "WABA",
      },
    });

  const wrote = (when: Date, tid = tenantId, pid = phoneId) =>
    withTenant(t.db, tid, (tx) =>
      tx.insert(schema.message).values({
        tenantId: tid,
        phoneId: pid,
        direction: "in",
        kind: "text",
        body: "x",
        createdAt: when,
      }),
    );
  const record = (when: Date, description = "café", amount = "5.00", tid = tenantId) =>
    withTenant(t.db, tid, (tx) =>
      tx.insert(schema.movement).values({
        tenantId: tid,
        type: "expense",
        amount,
        currency: "USD",
        amountUsd: amount,
        amountVes: "1000.00",
        rateValue: "200.00000000",
        rateSource: "manual",
        businessDate: businessDateOf(when),
        paymentMethod: "unspecified",
        origin: "single",
        sourceChannel: "text",
        description,
        createdByPhoneId: phoneId,
        createdAt: when,
      }),
    );
  const touch = (
    f: string,
    when: Date,
    extra: { name: string; args?: Record<string, unknown> }[] = [],
    tid = tenantId,
    pid = phoneId,
  ) =>
    withTenant(t.db, tid, (tx) =>
      tx.insert(schema.message).values({
        tenantId: tid,
        phoneId: pid,
        direction: "out",
        kind: "buttons",
        body: "x",
        status: "ok",
        createdAt: when,
        toolCalls: [{ name: "cadence", args: { f, level: "completo" } }, ...extra],
      }),
    );
  const outWith = (name: string, when: Date) =>
    withTenant(t.db, tenantId, (tx) =>
      tx.insert(schema.message).values({
        tenantId,
        phoneId,
        direction: "out",
        kind: "text",
        body: "x",
        status: "ok",
        createdAt: when,
        toolCalls: [{ name }],
      }),
    );
  const setPhone = (v: Partial<typeof schema.phoneNumber.$inferInsert>, pid = phoneId) =>
    t.db.update(schema.phoneNumber).set(v).where(eq(schema.phoneNumber.id, pid));
  const marks = async (tid = tenantId) =>
    withTenant(t.db, tid, async (tx) =>
      (await tx.select().from(schema.message))
        .filter((m) => m.direction === "out" && JSON.stringify(m.toolCalls).includes('"cadence"'))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
    );
  const text = (p: Post | undefined) =>
    String(
      (p?.body.interactive as { body?: { text?: string } } | undefined)?.body?.text ??
        (p?.body.text as { body?: string } | undefined)?.body ??
        "",
    );
  const buttons = (p: Post | undefined) =>
    (
      (p?.body.interactive as { action?: { buttons?: { reply: { id: string } }[] } } | undefined)
        ?.action?.buttons ?? []
    ).map((b) => b.reply.id);
  /** La vuelta de la cola, y lo que dice del ritmo diario. */
  const tick = async (now: Date) => (await run(now)).cadence;
  /** Ya vio el aviso único (en el registro): los textos salen solos. */
  const noticeSeen = () =>
    withTenant(t.db, tenantId, (tx) =>
      tx.insert(schema.auditLog).values({
        tenantId,
        actorType: "system",
        actorId: null,
        action: "cadence_notice",
        entity: "phone_number",
        entityId: phoneId,
        after: { source: "signup", text_id: "RD-aviso", text_version: "v1" },
        channel: "whatsapp",
      }),
    );

  beforeAll(async () => {
    t = await createTestDb();
    tenantId = await seedTenant(t.db, { name: "Ana", businessType: "personal", ownerPhone: OWNER });
    tenantB = await seedTenant(t.db, { name: "Bea", businessType: "food", ownerPhone: OWNER_B });
    const phones = await t.db.select().from(schema.phoneNumber);
    phoneId = phones.find((p) => p.e164 === OWNER)?.id ?? "";
    phoneB = phones.find((p) => p.e164 === OWNER_B)?.id ?? "";
    await withTenant(t.db, tenantId, async (tx) => {
      const [c] = await tx
        .insert(schema.phoneNumber)
        .values({ tenantId, e164: CASHIER, role: "employee", status: "active" })
        .returning({ id: schema.phoneNumber.id });
      cashierId = c?.id ?? "";
    });
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    posts.length = 0;
    quality.phone = "GREEN";
    fail = null;
    for (const tid of [tenantId, tenantB])
      await withTenant(t.db, tid, async (tx) => {
        await tx.delete(schema.movement);
        await tx.delete(schema.noSpendDay);
        await tx.delete(schema.message);
        await tx
          .update(schema.tenant)
          .set({
            crmTags: [],
            status: "trial",
            createdAt: new Date(at(12, 0).getTime() - DAY),
            trialEndsAt: new Date(at(12, 0).getTime() + 30 * DAY),
            surveySentAt: null,
            valueSentAt: null,
          })
          .where(eq(schema.tenant.id, tid));
      });
    await t.db.delete(schema.auditLog);
    await t.db.delete(schema.appSetting).where(eq(schema.appSetting.key, "reengage_state"));
    await t.db.update(schema.phoneNumber).set({
      nudgeOptInAt: null,
      nudgeOffAt: null,
      unsolicitedOffAt: null,
      nudgePausedUntil: null,
      prefPending: null,
      reengageOptInAt: null,
      reengageDeclinedAt: null,
      reengageMinute: null,
      cadenceLevel: null,
      displayName: null,
    });
    await setPhone({ displayName: "ana maría" });
    await saveHabitSettings(
      t.db,
      {
        prefs: true,
        nudge: true,
        noSpend: true,
        streakLine: false,
        dailyClose: false,
        reengageAsk: true,
        cadence: true,
        reengageTemplate: false,
        nightRotation: false,
      },
      "test",
      at(12, 0),
    );
    await t.db
      .insert(schema.appSetting)
      .values({ key: "reengage_state", value: { minuteDay: TODAY() } })
      .onConflictDoUpdate({
        target: schema.appSetting.key,
        set: { value: { minuteDay: TODAY() } },
      });
  });

  it("M a las 08:00, sin respuesta = completo: texto, botones, marca y el aviso único al final (una sola vez)", async () => {
    await wrote(at(9, 0, -1));
    expect((await run(at(7, 55))).outside).toBe(true);
    const r = await tick(at(8, 0));
    expect(r?.sent.M).toBe(1);
    expect(posts).toHaveLength(1);
    const m = es.cadenceMorning({ name: "Ana", date: TODAY(), lessButton: true });
    expect(text(posts[0])).toBe(`${m.body}\n\n${es.CADENCE_NOTICE}`);
    expect(buttons(posts[0])).toEqual(["menu:expense", "rate:today", "pref:cadence_less"]);
    expect((await marks())[0]?.toolCalls).toEqual([
      { name: "cadence", args: { f: "M", level: "completo" } },
      { name: "cadence_notice" },
    ]);
    // Una M al día.
    await tick(at(8, 5));
    expect(posts).toHaveLength(1);
    // A: sin el aviso (ya lo vio) y sin «Menos mensajes» (no es el primer toque del día).
    await wrote(at(9, 0));
    expect((await tick(at(12, 30)))?.sent.A).toBe(1);
    expect(text(posts[1])).toBe(es.cadenceLunch({ name: "Ana", lessButton: false }).body);
    expect(buttons(posts[1])).toEqual(["menu:expense", "cad:nada"]);
  });

  it("nunca M ni A con la ventana cerrada (ni con menos de 10 min de margen)", async () => {
    await tick(at(8, 5));
    await tick(at(12, 35));
    // Escribió ayer a las 08:12: hoy a las 08:05 quedan 7 min de ventana.
    await wrote(at(8, 12, -1));
    await tick(at(8, 5));
    expect(posts).toEqual([]);
  });

  it("solo de 08:00 a 20:25: N a las 20:30 no sale", async () => {
    await wrote(at(18, 0));
    expect((await tick(at(20, 30)))?.outside).toBe(true);
    expect(posts).toEqual([]);
    expect((await tick(at(20, 25)))?.sent.N).toBe(1);
  });

  it("3 h o más entre dos toques (cualquier mensaje por cuenta propia)", async () => {
    await noticeSeen();
    await wrote(at(6, 0));
    await outWith("reminder_b", at(10, 0));
    expect((await tick(at(12, 30)))?.skipped).toMatchObject({ gap: 1 });
    expect((await tick(at(13, 5)))?.sent.A).toBe(1);
  });

  it("salta si escribió en los últimos 90 min", async () => {
    await noticeSeen();
    await wrote(at(11, 30));
    expect((await tick(at(12, 30)))?.skipped).toMatchObject({ recent_inbound: 1 });
    expect((await tick(at(13, 1)))?.sent.A).toBe(1);
  });

  it("máximo 3 al día", async () => {
    await noticeSeen();
    await touch("M", at(8, 0));
    await touch("A", at(12, 30));
    await touch("E1", at(16, 0));
    await wrote(at(17, 0));
    expect((await tick(at(20, 5)))?.skipped).toMatchObject({ daily_max: 1 });
    expect(posts).toEqual([]);
  });

  it("un aviso de la prueba o del ciclo ocupa el lugar de M (A sí sale)", async () => {
    await noticeSeen();
    await wrote(at(9, 0, -1));
    await outWith("lifecycle_value", at(4, 30));
    expect((await tick(at(8, 5)))?.skipped).toMatchObject({ lifecycle: 1 });
    await wrote(at(9, 0));
    expect((await tick(at(12, 30)))?.sent.A).toBe(1);
  });

  it("dos toques seguidos sin respuesta → solo N hasta su próximo mensaje", async () => {
    await noticeSeen();
    await wrote(at(12, 45, -1));
    await touch("N", at(20, 0, -1));
    await touch("M", at(8, 0));
    expect((await tick(at(12, 30)))?.skipped).toMatchObject({ unanswered: 1 });
    // Escribió: vuelve A.
    await wrote(at(9, 0));
    expect((await tick(at(12, 31)))?.sent.A).toBe(1);
  });

  it("…pero N sí sale después de dos sin respuesta", async () => {
    await noticeSeen();
    await wrote(at(20, 30, -1));
    await touch("M", at(8, 0));
    await touch("A", at(12, 30));
    expect((await tick(at(20, 5)))?.sent.N).toBe(1);
    expect(text(posts[0])).toBe(
      es.cadenceNightEmpty({ name: "Ana", date: TODAY(), lessButton: false }).body,
    );
  });

  it("3 días seguidos con toque y sin día cumplido → 14 días en pausa (como siempre)", async () => {
    await wrote(at(6, 0));
    for (const d of [-3, -2, -1]) await touch("N", at(20, 0, d));
    expect((await tick(at(8, 0)))?.paused).toBe(1);
    const [p] = await t.db
      .select()
      .from(schema.phoneNumber)
      .where(eq(schema.phoneNumber.id, phoneId));
    expect(p?.nudgePausedUntil?.getTime()).toBe(at(8, 0).getTime() + 14 * DAY);
    expect(posts).toEqual([]);
  });

  it("solo el dueño, sin «interna», negocio no bloqueado; una tarjeta de apagado pendiente frena todo", async () => {
    await wrote(at(7, 0, 0), tenantId, cashierId);
    await tick(at(8, 0));
    expect(posts).toEqual([]);
    await wrote(at(6, 0));
    const tag = (crmTags: string[], status = "trial") =>
      withTenant(t.db, tenantId, (tx) =>
        tx.update(schema.tenant).set({ crmTags, status }).where(eq(schema.tenant.id, tenantId)),
      );
    await tag(["interna"]);
    expect((await tick(at(8, 0)))?.skipped).toMatchObject({ internal: 1 });
    await tag([], "suspended");
    expect((await tick(at(8, 0)))?.skipped).toMatchObject({ tenant_blocked: 1 });
    await tag([]);
    await setPhone({ prefPending: "nudges_off", prefPendingAt: at(7, 30) });
    expect((await tick(at(8, 0)))?.skipped).toMatchObject({ pending_opt_out: 1 });
    expect(posts).toEqual([]);
  });

  it("los toques no cuentan para la prueba (ni los 100 mensajes ni el costo)", async () => {
    await wrote(at(6, 0));
    const spend = () =>
      withTenant(t.db, tenantId, async (tx) => {
        const [tn] = await tx.select().from(schema.tenant).where(eq(schema.tenant.id, tenantId));
        if (!tn) throw new Error("sin negocio");
        const s = await trialSpend(tx, tn);
        return { replies: s.replies, messages: s.messages, meta: s.metaUsd.toString() };
      });
    const before = await spend();
    await tick(at(8, 0));
    await wrote(at(9, 0));
    const mid = await spend();
    await tick(at(12, 30));
    expect(posts).toHaveLength(2);
    expect(await spend()).toEqual(mid);
    expect(mid.replies).toBe(before.replies);
    expect(mid.messages).toBe(before.messages + 1);
  });

  it("niveles: ligero y solo_noche no reciben M ni A, sí N; apagado («no me recuerdes») nada", async () => {
    await noticeSeen();
    await wrote(at(6, 0));
    await setPhone({ cadenceLevel: "ligero" });
    expect((await tick(at(8, 0)))?.skipped).toMatchObject({ level: 1 });
    await setPhone({ cadenceLevel: "solo_noche" });
    expect((await tick(at(12, 30)))?.skipped).toMatchObject({ level: 1 });
    expect(posts).toEqual([]);
    await wrote(at(18, 0));
    expect((await tick(at(20, 0)))?.sent.N).toBe(1);
    // N no lleva «Menos mensajes» fuera del nivel completo.
    expect(buttons(posts[0])).toEqual([`habit:nospend:${TODAY()}`, "menu:expense"]);
    await withTenant(t.db, tenantId, (tx) => tx.delete(schema.message));
    await wrote(at(18, 0));
    await setPhone({ cadenceLevel: "completo", nudgeOffAt: at(7, 0) });
    await tick(at(20, 5));
    expect(posts).toHaveLength(1);
  });

  it("A salta si hubo un movimiento o «sin gastos» desde M (no antes)", async () => {
    await noticeSeen();
    await wrote(at(6, 0));
    await record(at(7, 30));
    await tick(at(8, 0));
    await wrote(at(9, 0));
    expect((await tick(at(12, 30)))?.sent.A).toBe(1);
    await withTenant(t.db, tenantId, async (tx) => {
      await tx.delete(schema.movement);
      await tx.delete(schema.message);
    });
    await wrote(at(6, 0));
    await tick(at(8, 0));
    await wrote(at(9, 0));
    await withTenant(t.db, tenantId, (tx) =>
      tx
        .insert(schema.noSpendDay)
        .values({ tenantId, phoneId, day: TODAY(), createdAt: at(9, 30) }),
    );
    expect((await tick(at(12, 30)))?.skipped).toMatchObject({ kept_since_m: 1 });
  });

  it("N con los movimientos de hoy (hasta 3 y «y {n} más»)", async () => {
    await noticeSeen();
    await wrote(at(18, 0));
    await record(at(9, 0), "café", "5.00");
    await record(at(10, 0), "pan", "2.00");
    await record(at(11, 0), "taxi", "3.00");
    await record(at(12, 0), "agua", "1.00");
    expect((await tick(at(20, 0)))?.sent.N).toBe(1);
    expect(text(posts[0])).toBe(
      "Fino, queda así hoy:\n• café · $5,00\n• pan · $2,00\n• taxi · $3,00\ny 1 más\n¿Me faltó algo?",
    );
    expect(buttons(posts[0])).toEqual(["cad:ya", "menu:expense", "pref:cadence_less"]);
  });

  it("con `dailyClose` y el día cumplido, sale el cierre en lugar de N, nunca los dos", async () => {
    await saveHabitSettings(t.db, { dailyClose: true }, "test", at(12, 0));
    await noticeSeen();
    await wrote(at(18, 0));
    await record(at(9, 0));
    const r = await tick(at(20, 0));
    expect(r).toMatchObject({ closes: 1, sent: { N: 1 } });
    expect(text(posts[0])).toMatch(/^Hoy anotaste \*\$5,00\* en gastos/);
    const [m] = await marks();
    expect(m?.toolCalls).toEqual([
      { name: "cadence", args: { f: "N", level: "completo", close: true } },
      { name: "habit_close", args: { n: 1 } },
    ]);
    await tick(at(20, 5));
    expect(posts).toHaveLength(1);
    // Solo «sin gastos» hoy: nada que cerrar y nada de N.
    await withTenant(t.db, tenantId, async (tx) => {
      await tx.delete(schema.movement);
      await tx.delete(schema.message);
      await tx.insert(schema.noSpendDay).values({ tenantId, phoneId, day: TODAY() });
    });
    await wrote(at(18, 0));
    expect((await tick(at(20, 0)))?.skipped).toMatchObject({ kept_today: 1 });
  });

  it("el mensaje de las 8 pm de siempre no sale con el ritmo diario encendido", async () => {
    await setPhone({ nudgeOptInAt: at(8, 0, -20) });
    await record(at(12, 0, -2));
    await record(at(12, 0, -1));
    await wrote(at(12, 0));
    expect(await runHabitNudges(t.db, meta, { now: at(20, 5) })).toMatchObject({
      sent: 0,
      cadence: true,
    });
    expect(posts).toEqual([]);
  });

  it("guardia: más de 3 quejas por cada 100 envíos en 7 días pausa esa franja sola; /admin lo ve", async () => {
    await noticeSeen();
    // 10 M enviados a otro negocio y 1 «no me recuerdes» con franja M.
    for (let k = 0; k < 10; k++) await touch("M", at(8, k, -2), [], tenantB, phoneB);
    await withTenant(t.db, tenantB, (tx) =>
      tx.insert(schema.auditLog).values({
        tenantId: tenantB,
        actorType: "phone",
        actorId: phoneB,
        action: "nudge_off",
        entity: "phone_number",
        entityId: phoneB,
        after: { source: "button", text_id: "H45", text_version: "v1.6", franja: "M" },
        channel: "whatsapp",
      }),
    );
    await wrote(at(6, 0));
    const r = await tick(at(8, 0));
    expect(r?.guardPaused).toEqual(["M"]);
    expect(r?.skipped).toMatchObject({ guard: 1 });
    await wrote(at(9, 0));
    expect((await tick(at(12, 30)))?.sent.A).toBe(1);
    const since = new Date(at(12, 0).getTime() - 7 * DAY);
    const all = sumCadenceStats([
      await withTenant(t.db, tenantId, (tx) => cadenceStats(tx, tenantId, since)),
      await withTenant(t.db, tenantB, (tx) => cadenceStats(tx, tenantB, since)),
    ]);
    expect(all.byFranja.M).toMatchObject({ sent: 10, nudgesOff: 1 });
    expect(guardPaused(all.byFranja.M)).toBe(true);
    // 3 por cada 100 exactos no pausa.
    expect(guardPaused({ ...all.byFranja.M, sent: 34, nudgesOff: 1 })).toBe(false);
    expect(guardPaused({ ...all.byFranja.M, sent: 100, nudgesOff: 2, less: 1 })).toBe(false);
    expect(guardPaused({ ...all.byFranja.M, sent: 100, nudgesOff: 2, less: 2 })).toBe(true);
  });

  it("calidad del número distinta de GREEN → solo N", async () => {
    await noticeSeen();
    quality.phone = "YELLOW";
    await wrote(at(6, 0));
    expect((await tick(at(8, 0)))?.skipped).toMatchObject({ quality: 1 });
    await wrote(at(18, 0));
    expect((await tick(at(20, 0)))?.sent.N).toBe(1);
  });

  it("/admin: por franja (enviados, respuesta y día cumplido en 2 h, quejas) y teléfonos por nivel", async () => {
    await touch("M", at(8, 0));
    await wrote(at(8, 30));
    await record(at(9, 0));
    await touch("N", at(20, 0, -1));
    await withTenant(t.db, tenantId, (tx) =>
      tx.insert(schema.auditLog).values([
        {
          tenantId,
          actorType: "phone",
          actorId: phoneId,
          action: "cadence_less",
          entity: "phone_number",
          entityId: phoneId,
          after: { source: "button", text_id: "RD-menos", text_version: "v1", franja: "M" },
          channel: "whatsapp",
        },
        {
          tenantId,
          actorType: "phone",
          actorId: phoneId,
          action: "all_off",
          entity: "phone_number",
          entityId: phoneId,
          after: { source: "button", text_id: "H46", text_version: "v1.6", franja: "N" },
          channel: "whatsapp",
        },
      ]),
    );
    await setPhone({ cadenceLevel: "ligero" });
    const s = await withTenant(t.db, tenantId, (tx) =>
      cadenceStats(tx, tenantId, new Date(at(12, 0).getTime() - 7 * DAY)),
    );
    expect(s.byFranja.M).toEqual({
      sent: 1,
      replied2h: 1,
      kept2h: 1,
      less: 1,
      nudgesOff: 0,
      allOff: 0,
    });
    expect(s.byFranja.N).toMatchObject({ sent: 1, replied2h: 0, allOff: 1 });
    expect(s.levels).toEqual({ completo: 0, ligero: 1, solo_noche: 0, apagado: 0 });
    expect(JSON.stringify(s)).not.toContain(OWNER.slice(-7));
  });

  it("con `habits.cadence` apagado no corre nada de esto", async () => {
    await saveHabitSettings(t.db, { cadence: false }, "test", at(12, 0));
    await wrote(at(6, 0));
    const r = await run(at(8, 0));
    expect(r.cadence).toBeUndefined();
    expect(posts).toEqual([]);
  });
  describe("el aviso único (punto 4 de la revisión de 9fafce5)", () => {
    const hasNotice = (p: Post | undefined) => text(p).endsWith(`\n\n${es.CADENCE_NOTICE}`);

    it("va en el primer toque libre: A si M no salió (el ciclo ocupó M)", async () => {
      await wrote(at(9, 0, -1));
      await outWith("lifecycle_value", at(4, 30));
      await tick(at(8, 5));
      expect(posts).toEqual([]);
      await wrote(at(9, 0));
      await tick(at(12, 30));
      expect(hasNotice(posts[0])).toBe(true);
      expect(text(posts[0])).toBe(
        `${es.cadenceLunch({ name: "Ana", lessButton: true }).body}\n\n${es.CADENCE_NOTICE}`,
      );
    });

    it("va en el primer toque libre: N para ligero (no recibe M ni A); el siguiente ya no lo lleva", async () => {
      await setPhone({ cadenceLevel: "ligero" });
      await wrote(at(6, 0));
      await tick(at(8, 0));
      await wrote(at(9, 0));
      await tick(at(12, 30));
      expect(posts).toEqual([]);
      await wrote(at(18, 0));
      await tick(at(20, 0));
      expect(hasNotice(posts[0])).toBe(true);
      await wrote(at(18, 0, 1));
      await tick(at(20, 0, 1));
      expect(posts).toHaveLength(2);
      expect(hasNotice(posts[1])).toBe(false);
    });

    it("nunca sale un toque sin él: N con descripciones larguísimas se acorta y lo lleva (≤ 1.024)", async () => {
      await wrote(at(18, 0));
      for (const [k, h] of [9, 10, 11].entries()) await record(at(h, 0), `${"x".repeat(400)}${k}`);
      await tick(at(20, 0));
      expect(hasNotice(posts[0])).toBe(true);
      expect(text(posts[0]).length).toBeLessThanOrEqual(1024);
      expect(text(posts[0])).toContain(`• ${"x".repeat(59)}… · $5,00`);
      // Todos los toques, con lo más largo que pueden llevar, caben con el aviso.
      const long = {
        description: "y".repeat(500),
        amount: "99999999.99",
        currency: "VES" as const,
      };
      for (const out of [
        es.cadenceMorning({ name: "Maximiliano", date: TODAY(), lessButton: true }),
        es.cadenceLunch({ name: "Maximiliano", lessButton: true }),
        es.cadenceNightEmpty({ name: "Maximiliano", date: TODAY(), lessButton: true }),
        es.cadenceNightMoves({ moves: [long, long, long, long], lessButton: true }),
      ])
        expect(es.withCadenceNotice(out)).not.toBeNull();
    });

    it("solo cuenta como visto si salió OK: sin respuesta de Meta, lo lleva el siguiente toque", async () => {
      await wrote(at(6, 0));
      fail = "network";
      await tick(at(8, 0));
      expect(posts).toEqual([]);
      const [m] = await marks();
      expect(m?.status).toBe("unknown");
      expect(m?.toolCalls).toContainEqual({ name: "cadence_notice" });
      await wrote(at(9, 0));
      await tick(at(12, 30));
      expect(hasNotice(posts[0])).toBe(true);
    });

    it("solo cuenta como visto si salió OK: con un error de Meta, el próximo toque (pasados los 7 días) lo lleva", async () => {
      await wrote(at(6, 0));
      fail = "meta";
      await tick(at(8, 0));
      expect((await marks())[0]?.status).toBe("failed");
      // El fallo frena 7 días (failed_recent); después, el aviso va en el próximo toque.
      await withTenant(t.db, tenantId, (tx) =>
        tx
          .update(schema.message)
          .set({ createdAt: at(8, 0, -8) })
          .where(eq(schema.message.status, "failed")),
      );
      await wrote(at(9, 0));
      await tick(at(12, 30));
      expect(hasNotice(posts[0])).toBe(true);
    });

    it("nunca va en una plantilla (E1): la plantilla sale sola y el aviso queda para el siguiente toque", async () => {
      await saveHabitSettings(t.db, { reengageTemplate: true }, "test", at(12, 0));
      await setPhone({ reengageOptInAt: at(12, 0, -20), reengageMinute: 600 });
      expect((await tick(at(10, 5)))?.sent.E1).toBe(1);
      expect(posts[0]?.body.type).toBe("template");
      const [m] = await marks();
      expect(m?.toolCalls).not.toContainEqual({ name: "cadence_notice" });
      await wrote(at(14, 0));
      await tick(at(20, 0));
      expect(hasNotice(posts[1])).toBe(true);
    });
  });
});
