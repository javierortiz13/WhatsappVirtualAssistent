import { and, eq, schema, withTenant } from "@caja/db";
import type { ProcessMessageJob } from "@caja/db/queue";
import { createTestDb } from "@caja/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { LlmClient } from "../src/agent/llm";
import { createAgent } from "../src/agent/loop";
import { Decimal } from "../src/domain/money";
import { ingestWebhook } from "../src/inbox/ingest";
import { type ProcessDeps, processInbound } from "../src/inbox/process";
import { saveSignupFlowSettings } from "../src/onboarding/chat-signup";
import {
  PIN_VIDEO_MEDIA_MAX_AGE_MS,
  pinVideoCounts,
  sendPinVideo,
} from "../src/onboarding/pin-video";
import { onboardingCategories } from "../src/onboarding/register";
import { es } from "../src/render/index";
import { MetaClient } from "../src/whatsapp/client";
import * as fx from "./fixtures";

/**
 * F01 «Fíjame» (A-0057): una vez por negocio, justo después del último mensaje del registro
 * (clásico y rápido), el video con su texto; si falla, la imagen. Solo al dueño.
 */
const CAPTION = "¿Me fijas arriba? Así me encuentras rápido cuando tengas algo que anotar 🐾";

type Sent = { to: string; body: Record<string, unknown> };

const llm: LlmClient = {
  model: "fake",
  async complete() {
    return {
      toolCalls: [{ id: "x", name: "ask_clarification", input: { question: "¿?", options: [] } }],
      text: null,
      stopReason: "tool_use",
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      model: "fake",
    };
  },
  costUsd: () => new Decimal(0),
};

describe("F01 «Fíjame»", () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  const clock = { now: new Date("2026-12-08T14:00:00Z") };
  const now = () => clock.now;
  const sent: Sent[] = [];
  let uploads: string[] = [];
  /** Qué tipo de mensaje falla (video, image) y si la subida falla. */
  const fail = { video: false, image: false, upload: false };
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("/media")) {
      if (fail.upload)
        return new Response(JSON.stringify({ error: { message: "x", code: 100 } }), {
          status: 400,
        });
      const file = (init?.body as FormData | undefined)?.get("file") as File;
      uploads.push(file.name);
      return new Response(JSON.stringify({ id: `MEDIA.${file.name}.${uploads.length}` }), {
        status: 200,
      });
    }
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (body.status === "read")
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    if ((body.type === "video" && fail.video) || (body.type === "image" && fail.image))
      return new Response(JSON.stringify({ error: { message: "x", code: 131053 } }), {
        status: 400,
      });
    sent.push({ to: String(body.to), body });
    return new Response(JSON.stringify({ messages: [{ id: `wamid.OUT.${sent.length}` }] }), {
      status: 200,
    });
  }) as typeof fetch;
  const meta = new MetaClient({ accessToken: "T", phoneNumberId: fx.PHONE_NUMBER_ID, fetchImpl });
  const assets = {
    load: async (kind: "video" | "png") => new Uint8Array(kind === "video" ? [1, 2, 3] : [4, 5]),
  };
  const deps = (fastNumbers: string[] = []): ProcessDeps => ({
    db: t.db,
    metaFor: () => meta,
    agent: createAgent({ llm, now }),
    now,
    pinVideo: assets,
    config: {
      assistantName: "Rocco",
      dashboardUrl: "https://holarocco.test",
      supportHint: null,
      unknownReplyMax: 5,
      unknownReplyWindowMs: 3_600_000,
      maxEventAgeMs: 12 * 3_600_000,
      maxTextLength: 500,
      captionWaitMs: 0,
      signupFastNumbers: fastNumbers,
    },
  });
  let seq = 0;
  async function deliver(from: string, payload: Record<string, unknown>, fast: string[] = []) {
    const jobs: ProcessMessageJob[] = [];
    const p = payload as {
      entry: {
        changes: { value: { contacts: unknown[]; messages: Record<string, unknown>[] } }[];
      }[];
    };
    const value = p.entry[0]?.changes[0]?.value;
    if (value) {
      value.contacts[0] = { profile: { name: "Ana Pérez" }, wa_id: from };
      const m = value.messages[0];
      if (m) {
        m.from = from;
        m.id = `wamid.F${++seq}`;
        m.timestamp = String(Math.floor(clock.now.getTime() / 1000));
      }
    }
    await ingestWebhook({ db: t.db, now, enqueue: async (_tx, job) => void jobs.push(job) }, p);
    return processInbound(deps(fast), jobs[0] as ProcessMessageJob);
  }
  const say = (from: string, body: string, fast: string[] = []) =>
    deliver(from, structuredClone(fx.textMessage("x", body)) as never, fast);
  async function tap(from: string, id: string, fast: string[] = []) {
    const p = structuredClone(fx.buttonReply) as unknown as {
      entry: { changes: { value: { messages: { interactive: Record<string, unknown> }[] } }[] }[];
    };
    const m = p.entry[0]?.changes[0]?.value.messages[0];
    if (m) {
      m.interactive.button_reply = { id, title: "x" };
      delete (m as Record<string, unknown>).context;
    }
    return deliver(from, p as never, fast);
  }
  /** Deja un número en el presupuesto del registro clásico (lo último antes de terminar). */
  let parked = 0;
  async function parkAtBudget() {
    const e164 = `5841455${String(7000 + ++parked)}`;
    await t.db.insert(schema.signup).values({
      e164,
      step: "budget",
      data: {
        name: "Ana",
        kind: "personal",
        businessType: "personal",
        currency: "USD",
        categories: onboardingCategories(undefined, "personal"),
      },
      messages: 4,
      createdAt: clock.now,
      updatedAt: clock.now,
    });
    return e164;
  }
  const videosTo = (to: string) => sent.filter((s) => s.to === to && s.body.type === "video");
  const imagesTo = (to: string) => sent.filter((s) => s.to === to && s.body.type === "image");
  const tenantOf = async (e164: string) => {
    const [p] = await t.db
      .select({ id: schema.phoneNumber.id, tenantId: schema.phoneNumber.tenantId })
      .from(schema.phoneNumber)
      .where(eq(schema.phoneNumber.e164, e164));
    return { phoneId: p?.id as string, tenantId: p?.tenantId as string };
  };
  const pinAudits = async (tenantId: string) =>
    withTenant(t.db, tenantId, (tx) =>
      tx
        .select({ after: schema.auditLog.after })
        .from(schema.auditLog)
        .where(
          and(eq(schema.auditLog.action, "pin_video"), eq(schema.auditLog.tenantId, tenantId)),
        ),
    );

  beforeAll(async () => {
    t = await createTestDb();
    await t.db
      .insert(schema.bcvRate)
      .values({ effectiveDate: "2026-12-08", rate: "200.00000000", source: "test" });
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    Object.assign(fail, { video: false, image: false, upload: false });
    await saveSignupFlowSettings(t.db, { fast: false, pinVideo: true }, "test", clock.now);
    await t.db.delete(schema.appSetting).where(eq(schema.appSetting.key, "pin_video_media"));
  });

  it("registro clásico: el video sale justo después del último mensaje, con su texto exacto", async () => {
    const e164 = await parkAtBudget();
    const before = sent.length;
    await tap(e164, "signup:bud:skip");
    const mine = sent.slice(before).filter((s) => s.to === e164);
    // signupDone, el tour y después el video.
    expect(mine.map((s) => s.body.type)).toEqual(["text", "text", "video"]);
    expect(mine[2]?.body.video).toMatchObject({ caption: CAPTION });
    expect(es.PIN_VIDEO_CAPTION).toBe(CAPTION);
    const { tenantId } = await tenantOf(e164);
    expect(await pinAudits(tenantId)).toEqual([{ after: { result: "sent" } }]);
  });

  it("registro rápido: después del único mensaje final", async () => {
    const e164 = "584145559001";
    await say(e164, "hola", [e164]);
    await tap(e164, "signup:kind:personal", [e164]);
    const before = sent.length;
    await tap(e164, "signup:cur:USD", [e164]);
    const mine = sent.slice(before).filter((s) => s.to === e164);
    expect(mine.map((s) => s.body.type)).toEqual(["text", "video"]);
    expect(videosTo(e164)).toHaveLength(1);
  });

  it("el media id se reusa entre negocios y se vuelve a subir cuando vence (29 días)", async () => {
    uploads = [];
    await tap(await parkAtBudget(), "signup:bud:skip");
    await tap(await parkAtBudget(), "signup:bud:skip");
    expect(uploads).toEqual(["rocco-f01-fijame.mp4"]);
    clock.now = new Date(clock.now.getTime() + PIN_VIDEO_MEDIA_MAX_AGE_MS + 60_000);
    try {
      await t.db
        .insert(schema.bcvRate)
        .values({ effectiveDate: "2027-01-06", rate: "200.00000000", source: "test" })
        .onConflictDoNothing();
      await tap(await parkAtBudget(), "signup:bud:skip");
      expect(uploads).toEqual(["rocco-f01-fijame.mp4", "rocco-f01-fijame.mp4"]);
    } finally {
      clock.now = new Date("2026-12-08T14:00:00Z");
    }
  });

  it("si el video falla, sale la imagen con el mismo texto (fallback_png); si también falla, failed", async () => {
    fail.video = true;
    const e164 = await parkAtBudget();
    await tap(e164, "signup:bud:skip");
    expect(videosTo(e164)).toEqual([]);
    expect(imagesTo(e164)).toHaveLength(1);
    expect(imagesTo(e164)[0]?.body.image).toMatchObject({ caption: CAPTION });
    expect(await pinAudits((await tenantOf(e164)).tenantId)).toEqual([
      { after: { result: "fallback_png" } },
    ]);
    // La subida falla: tampoco hay imagen.
    Object.assign(fail, { video: false, upload: true });
    await t.db.delete(schema.appSetting).where(eq(schema.appSetting.key, "pin_video_media"));
    const e2 = await parkAtBudget();
    await tap(e2, "signup:bud:skip");
    expect([videosTo(e2), imagesTo(e2)]).toEqual([[], []]);
    const { tenantId } = await tenantOf(e2);
    expect(await pinAudits(tenantId)).toEqual([{ after: { result: "failed" } }]);
    const counts = await pinVideoCounts(t.db, [tenantId, (await tenantOf(e164)).tenantId]);
    expect(counts).toEqual({ sent: 0, fallback_png: 1, failed: 1 });
  });

  it("segundo registro del mismo negocio: no se repite", async () => {
    const e164 = await parkAtBudget();
    await tap(e164, "signup:bud:skip");
    const created = await tenantOf(e164);
    expect(await sendPinVideo(t.db, meta, assets, created, e164, clock.now)).toBeNull();
    expect(videosTo(e164)).toHaveLength(1);
  });

  it("a un empleado nunca", async () => {
    const owner = await parkAtBudget();
    await tap(owner, "signup:bud:skip");
    const { tenantId } = await tenantOf(owner);
    // Un negocio sin F01 todavía (se borra su fila) y su empleado.
    await withTenant(t.db, tenantId, (tx) =>
      tx.delete(schema.auditLog).where(eq(schema.auditLog.action, "pin_video")),
    );
    const [emp] = await withTenant(t.db, tenantId, (tx) =>
      tx
        .insert(schema.phoneNumber)
        .values({ tenantId, e164: "584149990001", role: "employee", status: "active" })
        .returning({ id: schema.phoneNumber.id }),
    );
    const r = await sendPinVideo(
      t.db,
      meta,
      assets,
      { tenantId, phoneId: emp?.id as string },
      "584149990001",
      clock.now,
    );
    expect(r).toBeNull();
    expect(videosTo("584149990001")).toEqual([]);
  });

  it("con el interruptor apagado, nada", async () => {
    await saveSignupFlowSettings(t.db, { pinVideo: false }, "test", clock.now);
    const e164 = await parkAtBudget();
    await tap(e164, "signup:bud:skip");
    expect([videosTo(e164), imagesTo(e164)]).toEqual([[], []]);
  });
});
