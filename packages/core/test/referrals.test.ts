import { randomUUID } from "node:crypto";
import { and, eq, rows, schema, sql, withTenant } from "@caja/db";
import { seedTenant } from "@caja/db/seed";
import { createTestDb } from "@caja/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approvePayment, recordPayment } from "../src/billing/payments";
import {
  approveRefMonth,
  attachReferral,
  codeCheck,
  grantInviteeMessages,
  inviterSweep,
  isCodeShape,
  lateCode,
  myPeople,
  newCode,
  parseInviteCode,
  ReviewRefused,
  referralCodeFor,
  refuseRefMonth,
  setReferralCodePaused,
  syncInvitee,
} from "../src/billing/referrals";
import { saveRewardSettings } from "../src/billing/rewards";
import { trialMessageCap } from "../src/billing/trial";
import { caracasMonth } from "../src/billing/usage";
import { businessDateOf } from "../src/domain/dates";
import { Decimal } from "../src/domain/money";
import { pendingPointsLine, pointsReply } from "../src/inbox/points-chat";
import { saveHabitSettings } from "../src/ledger/habits";
import { syncPoints } from "../src/ledger/points";
import { handleSignup } from "../src/onboarding/chat-signup";
import { eraseTenant } from "../src/onboarding/erase";
import {
  INVITE_FIELD,
  INVITEE_NOTICE,
  inviteReply,
  lateCodeReply,
  REVERSALS_CARD,
  reversalLine,
} from "../src/render/points-es";

/**
 * Invitaciones (PRD hábitos v4.2.1, P4-B: US-412, US-418, US-419, US-421, US-422, US-423). Las
 * funciones de 0036 con su RLS, la unión, los pasos, el lado del que invita y el mes de regalo.
 */
const DAY = 86_400_000;
const reviewer = { userId: randomUUID(), email: "admin@ejemplo.com" };

describe("invitaciones (P4-B)", () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  let n = 0;
  beforeAll(async () => {
    t = await createTestDb();
    await t.db.insert(schema.userAccount).values({ id: reviewer.userId, email: reviewer.email });
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await saveHabitSettings(t.db, { xp: true, rewards: true, referrals: true }, "test", new Date());
    await saveRewardSettings(
      t.db,
      { xpOnSince: "2020-01-01" as never, referralsOnSince: "2020-01-01" as never },
      "test",
      new Date(),
    );
  });

  async function tenant(opts: Partial<typeof schema.tenant.$inferInsert> = {}) {
    const phone = `58414${String(1_000_000 + ++n)}`;
    const id = await seedTenant(t.db, { name: "N", businessType: "retail", ownerPhone: phone });
    if (Object.keys(opts).length)
      await withTenant(t.db, id, (tx) =>
        tx.update(schema.tenant).set(opts).where(eq(schema.tenant.id, id)),
      );
    const owner = await withTenant(t.db, id, async (tx) => {
      const [p] = await tx.select().from(schema.phoneNumber);
      return p?.id ?? "";
    });
    return { id, owner, phone };
  }
  const record = (tn: { id: string; owner: string }, at: Date) =>
    withTenant(t.db, tn.id, (tx) =>
      tx.insert(schema.movement).values({
        tenantId: tn.id,
        type: "expense",
        amount: "1.00",
        currency: "USD",
        amountUsd: "1.00",
        amountVes: "200.00",
        rateValue: "200.00000000",
        rateSource: "manual",
        businessDate: businessDateOf(at),
        paymentMethod: "unspecified",
        origin: "single",
        sourceChannel: "text",
        createdByPhoneId: tn.owner,
        createdAt: at,
      }),
    );
  /** Quien invita: 3 días con registro y su código. */
  async function inviter(opts: Partial<typeof schema.tenant.$inferInsert> = {}) {
    const a = await tenant(opts);
    for (const d of [1, 2, 3]) await record(a, new Date(Date.now() - d * DAY));
    const code = await withTenant(t.db, a.id, (tx) => referralCodeFor(tx, a.id));
    return { ...a, code: code as string };
  }
  const pay = (id: string, at: Date, approve = true) =>
    withTenant(t.db, id, (tx) =>
      recordPayment(
        tx,
        {
          tenantId: id,
          plan: "personal",
          months: 1,
          method: "zelle",
          amount: new Decimal("5.99"),
          currency: "USD",
          rateKind: null,
          rateValue: null,
          amountUsd: new Decimal("5.99"),
          reference: null,
          notes: null,
        },
        reviewer,
        at,
        { approve },
      ),
    );
  const sweep = (id: string, now = new Date()) =>
    withTenant(t.db, id, (tx) => inviterSweep(tx, id, now));
  const referralsOf = (inviterId: string) =>
    withTenant(t.db, inviterId, (tx) =>
      tx.select().from(schema.referral).where(eq(schema.referral.tenantId, inviterId)),
    );
  const grantsOf = (id: string) =>
    withTenant(t.db, id, (tx) =>
      tx.select().from(schema.rewardGrant).where(eq(schema.rewardGrant.tenantId, id)),
    );
  const pointsOf = async (id: string, rule: string) =>
    (
      await withTenant(t.db, id, (tx) =>
        tx
          .select()
          .from(schema.pointsEvent)
          .where(and(eq(schema.pointsEvent.tenantId, id), eq(schema.pointsEvent.rule, rule))),
      )
    ).reduce((a, e) => a + e.points, 0);
  const tenantRow = async (id: string) =>
    (
      await withTenant(t.db, id, (tx) =>
        tx.select().from(schema.tenant).where(eq(schema.tenant.id, id)),
      )
    )[0];
  const notices = (id: string) =>
    withTenant(t.db, id, (tx) =>
      tx.select().from(schema.pointsNotice).where(eq(schema.pointsNotice.tenantId, id)),
    );

  it("el código: 6 del alfabeto, 2 dígitos; las frases del primer mensaje", () => {
    for (let i = 0; i < 200; i++) expect(isCodeShape(newCode())).toBe(true);
    expect(isCodeShape("PRUEBA")).toBe(false);
    expect(isCodeShape("RK4M7Q")).toBe(true);
    expect(isCodeShape("RK4M7O")).toBe(false);
    expect(parseInviteCode("Hola Rocco, me invitó K7M2QX", { alone: false })).toBe("K7M2QX");
    expect(parseInviteCode("hola rocco", { alone: false })).toBeNull();
    expect(parseInviteCode("PRUEBA", { alone: true })).toBeNull();
    expect(parseInviteCode("rk4m7q", { alone: true })).toBe("RK4M7Q");
    expect(parseInviteCode("mi código es el rk4m7q", { alone: false })).toBe("RK4M7Q");
  });

  it("sin 3 días con registro no hay código (P-3); un código mal escrito no consulta nada", async () => {
    const a = await tenant();
    await record(a, new Date(Date.now() - DAY));
    expect(await withTenant(t.db, a.id, (tx) => referralCodeFor(tx, a.id))).toBeNull();
    expect(await withTenant(t.db, a.id, (tx) => codeCheck(tx, "R!"))).toBe("none");
    const b = await inviter();
    expect(await withTenant(t.db, a.id, (tx) => codeCheck(tx, b.code))).toBe("ok");
  });

  it("unión, +50, activo (+50), pagó (+100 y mes en revisión), aprobado a los 7 días", async () => {
    const a = await inviter({ status: "active", paidUntil: new Date(Date.now() + 10 * DAY) });
    const b = await tenant();
    const r = await withTenant(t.db, b.id, (tx) => attachReferral(tx, a.code, "web"));
    expect(r).toBe("attached");
    const tope = await withTenant(t.db, b.id, (tx) => grantInviteeMessages(tx, b.id, new Date()));
    expect(tope).toBe(50);
    const bt = await tenantRow(b.id);
    expect(trialMessageCap(bt as never)).toBe(150);
    // Una sola vez.
    expect(await withTenant(t.db, b.id, (tx) => attachReferral(tx, a.code, "late"))).toBe(
      "already",
    );

    await record(b, new Date());
    await withTenant(t.db, b.id, (tx) => syncInvitee(tx));
    await sweep(a.id);
    expect(await pointsOf(a.id, "ref_active")).toBe(50);
    expect((await notices(a.id)).map((x) => x.kind)).toContain("ref_active");

    // Pago aprobado hace 8 días (dentro de 90 desde el registro).
    await pay(b.id, new Date(Date.now() - 8 * DAY));
    await withTenant(t.db, b.id, (tx) => syncInvitee(tx));
    expect((await referralsOf(a.id))[0]?.stage).toBe("paid");
    await sweep(a.id);
    expect(await pointsOf(a.id, "ref_paid")).toBe(100);
    const [g] = (await grantsOf(a.id)).filter((x) => x.kind === "ref_month");
    expect(g?.status).toBe("pending_review");
    const before = (await tenantRow(a.id))?.paidUntil;
    expect(
      await withTenant(t.db, a.id, (tx) =>
        approveRefMonth(tx, a.id, g?.id as string, reviewer, new Date()),
      ),
    ).toBe("applied");
    const after = (await tenantRow(a.id))?.paidUntil;
    expect((after?.getTime() ?? 0) - (before?.getTime() ?? 0)).toBe(30 * DAY);
    // Aprobar otra vez → rechazado (ya no está en revisión).
    await expect(
      withTenant(t.db, a.id, (tx) =>
        approveRefMonth(tx, a.id, g?.id as string, reviewer, new Date()),
      ),
    ).rejects.toBeInstanceOf(ReviewRefused);
    expect((await notices(a.id)).map((x) => x.kind)).toContain("ref_paid");
    // «Mi gente»: Persona 1, pagó.
    expect(await withTenant(t.db, a.id, (tx) => myPeople(tx, a.id))).toEqual([
      { n: 1, stage: "paid" },
    ]);
  });

  it("aprobar el día 6 → rechazado; un rechazo → RW8e y el +100 se queda", async () => {
    const a = await inviter({ status: "active", paidUntil: new Date(Date.now() + 10 * DAY) });
    const b = await tenant();
    await withTenant(t.db, b.id, (tx) => attachReferral(tx, a.code, "chat"));
    await pay(b.id, new Date(Date.now() - 6 * DAY));
    await withTenant(t.db, b.id, (tx) => syncInvitee(tx));
    await sweep(a.id);
    const [g] = (await grantsOf(a.id)).filter((x) => x.kind === "ref_month");
    const e = await withTenant(t.db, a.id, (tx) =>
      approveRefMonth(tx, a.id, g?.id as string, reviewer, new Date()),
    ).catch((x) => x);
    expect(e).toBeInstanceOf(ReviewRefused);
    expect((e as ReviewRefused).reason).toBe("too_soon");
    await withTenant(t.db, a.id, (tx) => refuseRefMonth(tx, a.id, g?.id as string, new Date()));
    expect((await notices(a.id)).map((x) => x.kind)).toContain("ref_refused");
    expect(await pointsOf(a.id, "ref_paid")).toBe(100);
    await expect(
      withTenant(t.db, a.id, (tx) =>
        approveRefMonth(tx, a.id, g?.id as string, reviewer, new Date()),
      ),
    ).rejects.toBeInstanceOf(ReviewRefused);
    expect(await withTenant(t.db, a.id, (tx) => myPeople(tx, a.id))).toEqual([]);
  });

  it("quien invita en la prueba: el mes espera y se suma con su primer pago", async () => {
    const a = await inviter();
    const b = await tenant();
    await withTenant(t.db, b.id, (tx) => attachReferral(tx, a.code, "web"));
    await pay(b.id, new Date(Date.now() - 8 * DAY));
    await withTenant(t.db, b.id, (tx) => syncInvitee(tx));
    await sweep(a.id);
    const [g] = (await grantsOf(a.id)).filter((x) => x.kind === "ref_month");
    expect(
      await withTenant(t.db, a.id, (tx) =>
        approveRefMonth(tx, a.id, g?.id as string, reviewer, new Date()),
      ),
    ).toBe("waiting");
    const p = await pay(a.id, new Date());
    const [g2] = (await grantsOf(a.id)).filter((x) => x.kind === "ref_month");
    expect(g2?.status).toBe("applied");
    const at = await tenantRow(a.id);
    // 30 del pago + 30 del regalo, desde el fin de la prueba.
    const from = Math.max(Date.now(), at?.trialEndsAt?.getTime() ?? 0);
    expect(Math.round(((at?.paidUntil?.getTime() ?? 0) - from) / DAY)).toBe(60);
    expect(p.paymentId).toBeTruthy();
  });

  it("devolución antes de aplicar el mes → cancelado, −100, RW8f; dos → código pausado (RW8g)", async () => {
    const a = await inviter({ status: "active", paidUntil: new Date(Date.now() + 10 * DAY) });
    const reverse = async (bId: string, paymentId: string) => {
      await withTenant(t.db, bId, (tx) =>
        tx
          .update(schema.payment)
          .set({ status: "reversed", reversedAt: new Date() })
          .where(eq(schema.payment.id, paymentId)),
      );
      await withTenant(t.db, bId, (tx) => syncInvitee(tx));
      await sweep(a.id);
    };
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const b = await tenant();
      await withTenant(t.db, b.id, (tx) => attachReferral(tx, a.code, "web"));
      const p = await pay(b.id, new Date(Date.now() - 8 * DAY));
      await withTenant(t.db, b.id, (tx) => syncInvitee(tx));
      await sweep(a.id);
      ids.push(b.id, p.paymentId);
    }
    // La primera: el mes ya aplicado → sin línea (F-1).
    const grants = (await grantsOf(a.id)).filter((x) => x.kind === "ref_month");
    await withTenant(t.db, a.id, (tx) =>
      approveRefMonth(tx, a.id, grants[0]?.id as string, reviewer, new Date()),
    );
    const appliedFor = grants[0]?.referralId;
    const refs = await referralsOf(a.id);
    const first = refs.find((r) => r.id === appliedFor);
    const second = refs.find((r) => r.id !== appliedFor);
    const pairs = [ids.slice(0, 2), ids.slice(2, 4)];
    const pairOf = (inv: string | undefined) => pairs.find((p) => p[0] === inv) as string[];
    const p1 = pairOf(first?.inviteeTenantId);
    await reverse(p1[0] as string, p1[1] as string);
    expect((await notices(a.id)).map((x) => x.kind)).not.toContain("ref_reversed");
    expect(await pointsOf(a.id, "ref_paid")).toBe(200);
    // La segunda: en revisión → cancelada, −100, RW8f; y con dos, el código se pausa.
    const p2 = pairOf(second?.inviteeTenantId);
    await reverse(p2[0] as string, p2[1] as string);
    const kinds = (await notices(a.id)).map((x) => x.kind);
    expect(kinds).toContain("ref_reversed");
    expect(kinds).toContain("code_paused");
    expect(await pointsOf(a.id, "ref_paid")).toBe(100);
    const [code] = await withTenant(t.db, a.id, (tx) =>
      tx.select().from(schema.referralCode).where(eq(schema.referralCode.tenantId, a.id)),
    );
    expect(code?.disabledReason).toBe("reversals");
    // Pausado: no une a nadie más.
    const c = await tenant();
    expect(await withTenant(t.db, c.id, (tx) => attachReferral(tx, a.code, "web"))).toBe(
      "not_found",
    );
  });

  it("número que ya usó Rocco → returning, sin regalos; su propio código no", async () => {
    const a = await inviter();
    const b = await tenant();
    await t.db.insert(schema.signup).values({ e164: b.phone, step: "name", data: {} });
    expect(await withTenant(t.db, b.id, (tx) => attachReferral(tx, a.code, "web"))).toBe(
      "returning",
    );
    expect(await withTenant(t.db, a.id, (tx) => attachReferral(tx, a.code, "web"))).toBe("invalid");
    expect(await withTenant(t.db, a.id, (tx) => myPeople(tx, a.id))).toEqual([]);
  });

  it("el séptimo que paga en 12 meses no suma mes ni puntos (RW8d)", async () => {
    const a = await inviter({ status: "active", paidUntil: new Date(Date.now() + 10 * DAY) });
    for (let i = 0; i < 7; i++) {
      const b = await tenant();
      await withTenant(t.db, b.id, (tx) => attachReferral(tx, a.code, "web"));
      await pay(b.id, new Date(Date.now() - 8 * DAY));
      await withTenant(t.db, b.id, (tx) => syncInvitee(tx));
      await sweep(a.id);
    }
    const months = (await grantsOf(a.id)).filter((x) => x.kind === "ref_month");
    expect(months.filter((g) => g.status === "pending_review")).toHaveLength(6);
    expect(months.filter((g) => g.status === "cancelled")).toHaveLength(1);
    expect(await pointsOf(a.id, "ref_paid")).toBe(600);
    expect((await notices(a.id)).map((x) => x.kind)).toContain("ref_capped");
  });

  it("código tardío: 7 días, 3 intentos, nunca después de un pago aprobado", async () => {
    const a = await inviter();
    const b = await tenant();
    const late = (text: string) =>
      withTenant(t.db, b.id, (tx) => lateCode(tx, b.id, text, new Date()));
    expect((await late("me invitó ZZZ22Z")).kind).toBe("not_found");
    expect((await late("me invitó ZZZ23Z")).kind).toBe("not_found");
    const ok = await late(`me invitó ${a.code}`);
    expect(ok).toMatchObject({ kind: "attached", tope: 50 });
    expect((await late(`me invitó ${a.code}`)).kind).toBe("closed");
    const c = await tenant();
    await pay(c.id, new Date());
    expect(
      (await withTenant(t.db, c.id, (tx) => lateCode(tx, c.id, `me invitó ${a.code}`, new Date())))
        .kind,
    ).toBe("closed");
    const d = await tenant({ createdAt: new Date(Date.now() - 8 * DAY) });
    expect(
      (await withTenant(t.db, d.id, (tx) => lateCode(tx, d.id, `me invitó ${a.code}`, new Date())))
        .kind,
    ).toBe("too_late");
  });

  it("RLS: caja_app no lee las invitaciones de otro ni escribe un paso", async () => {
    const a = await inviter();
    const b = await tenant();
    await withTenant(t.db, b.id, (tx) => attachReferral(tx, a.code, "web"));
    const asApp = <T>(
      tenantId: string,
      fn: (tx: Parameters<Parameters<typeof t.db.transaction>[0]>[0]) => Promise<T>,
    ) =>
      t.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
        await tx.execute(sql`set local role caja_app`);
        return fn(tx);
      });
    // El invitado no ve la fila (es del que invita).
    expect(await asApp(b.id, (tx) => tx.select().from(schema.referral))).toEqual([]);
    expect((await asApp(a.id, (tx) => tx.select().from(schema.referral))).length).toBe(1);
    // Nadie escribe un paso a mano.
    await expect(
      asApp(a.id, (tx) => tx.execute(sql`update app.referral set stage = 'paid'`)),
    ).rejects.toThrow();
    // Sin pago aprobado, la función no marca «pagó».
    await asApp(b.id, (tx) => tx.execute(sql`select app.referral_sync_invitee()`));
    expect((await referralsOf(a.id))[0]?.stage).toBe("signed_up");
    // La función interna del dueño del código no es de caja_app.
    await expect(
      asApp(b.id, (tx) => tx.execute(sql`select app.referral_code_owner(${a.code})`)),
    ).rejects.toThrow();
  });

  it("borrar a cualquiera de los dos borra la invitación; el regalo queda sin referral_id", async () => {
    const a = await inviter({ status: "active", paidUntil: new Date(Date.now() + 10 * DAY) });
    const b = await tenant();
    await withTenant(t.db, b.id, (tx) => attachReferral(tx, a.code, "web"));
    await pay(b.id, new Date(Date.now() - 8 * DAY));
    await withTenant(t.db, b.id, (tx) => syncInvitee(tx));
    await sweep(a.id);
    await withTenant(t.db, b.id, (tx) => eraseTenant(tx, b.id));
    expect(await referralsOf(a.id)).toEqual([]);
    const [g] = (await grantsOf(a.id)).filter((x) => x.kind === "ref_month");
    expect([g?.referralId, g?.paymentId, g?.status]).toEqual([null, null, "pending_review"]);
    expect(g?.sourceApprovedAt).toBeTruthy();
    const left = rows<{ n: number }>(
      await t.db.execute(
        sql`select count(*)::int as n from app.referral where invitee_tenant_id = ${b.id}`,
      ),
    );
    expect(left[0]?.n).toBe(0);
  });

  it("registro por chat con código: RW6i y 150 antes del nombre; la invitación con la cuenta", async () => {
    const a = await inviter();
    const e164 = "584169990001";
    const input = (text: string | null, replyId: string | null = null) => ({
      e164,
      waUserId: null,
      profileName: "Ana",
      text,
      replyId,
    });
    const first = await handleSignup(t.db, input(`Hola Rocco, me invitó ${a.code}`), {
      dashboardUrl: "https://x.test",
    });
    const intro = String((first.outbound[0] as { body: string }).body);
    expect(intro).toContain("*31 días o 150 mensajes gratis*");
    expect(intro).toContain("_Llegaste con la invitación de alguien que usa Rocco:");
    const [row] = await t.db.select().from(schema.signup).where(eq(schema.signup.e164, e164));
    expect(row?.data).toEqual({ ref: a.code });
    // Sin cuenta todavía, ninguna fila `referral` (P-4).
    expect(await referralsOf(a.id)).toEqual([]);
    await t.db
      .update(schema.signup)
      .set({
        step: "budget",
        data: {
          ref: a.code,
          name: "Ana",
          kind: "personal",
          businessType: "personal",
          currency: "USD",
          categories: ["Comida"],
          accounts: [],
        },
      })
      .where(eq(schema.signup.e164, e164));
    const done = await handleSignup(t.db, input(null, "signup:bud:skip"), {
      dashboardUrl: "https://x.test",
    });
    expect(String((done.outbound[0] as { body: string }).body)).toContain("150 mensajes");
    const tenantId = done.created?.tenantId as string;
    const [b] = await withTenant(t.db, tenantId, (tx) =>
      tx.select().from(schema.tenant).where(eq(schema.tenant.id, tenantId)),
    );
    expect(b?.extraMessages).toBe(50);
    expect((await referralsOf(a.id)).map((r) => r.via)).toEqual(["chat"]);
  });

  it("registro rápido con código en el primer mensaje: la invitación y el +50 con la cuenta", async () => {
    const a = await inviter();
    const e164 = "584169990002";
    const cfg = { dashboardUrl: "https://x.test", fastNumbers: [e164] };
    const input = (text: string | null, replyId: string | null = null) => ({
      e164,
      waUserId: null,
      profileName: "Ana",
      text,
      replyId,
    });
    await handleSignup(t.db, input(`Hola Rocco, me invitó ${a.code}`), cfg);
    const [row] = await t.db.select().from(schema.signup).where(eq(schema.signup.e164, e164));
    expect(row?.data).toEqual({ flow: "fast", name: "Ana", ref: a.code });
    await handleSignup(t.db, input(null, "signup:kind:personal"), cfg);
    const done = await handleSignup(t.db, input("en dólares"), cfg);
    expect(String((done.outbound[0] as { body: string }).body)).toContain("150 mensajes");
    const tenantId = done.created?.tenantId as string;
    const [b] = await withTenant(t.db, tenantId, (tx) =>
      tx.select().from(schema.tenant).where(eq(schema.tenant.id, tenantId)),
    );
    expect(b?.extraMessages).toBe(50);
    expect((await referralsOf(a.id)).map((r) => r.via)).toEqual(["chat"]);
  });

  it("C-1: registro rápido con código → RW6i en cursiva debajo de la privacidad (con y sin nombre); sin «150»; sin código, no", async () => {
    const a = await inviter();
    for (const profileName of ["Ana", null]) {
      const e164 = `58416999${String(3000 + ++n)}`;
      const cfg = { dashboardUrl: "https://x.test", fastNumbers: [e164] };
      const first = await handleSignup(
        t.db,
        {
          e164,
          waUserId: null,
          profileName,
          text: `Hola Rocco, me invitó ${a.code}`,
          replyId: null,
        },
        cfg,
      );
      const body = String((first.outbound[0] as { body: string }).body);
      expect(
        body.endsWith(
          `_Al seguir aceptas la política de privacidad: https://x.test/privacidad_\n_${INVITEE_NOTICE}_`,
        ),
      ).toBe(true);
      expect(body).not.toContain("150");
      const other = `58416999${String(3000 + ++n)}`;
      const plain = await handleSignup(
        t.db,
        { e164: other, waUserId: null, profileName, text: "hola rocco", replyId: null },
        { dashboardUrl: "https://x.test", fastNumbers: [other] },
      );
      expect(String((plain.outbound[0] as { body: string }).body)).not.toContain(INVITEE_NOTICE);
    }
  });

  it("«empezar de nuevo» no pierde el código: registro rápido y el de siempre terminan con +50", async () => {
    for (const fast of [true, false]) {
      const a = await inviter();
      const e164 = `58416999${String(4000 + ++n)}`;
      const cfg = { dashboardUrl: "https://x.test", fastNumbers: fast ? [e164] : [] };
      const input = (text: string | null, replyId: string | null = null) => ({
        e164,
        waUserId: null,
        profileName: "Ana",
        text,
        replyId,
      });
      await handleSignup(t.db, input(`Hola Rocco, me invitó ${a.code}`), cfg);
      await handleSignup(t.db, input("empezar de nuevo"), cfg);
      const [row] = await t.db.select().from(schema.signup).where(eq(schema.signup.e164, e164));
      expect(row?.data).toMatchObject({ ref: a.code });
      await handleSignup(t.db, input("Ana"), cfg);
      await handleSignup(t.db, input(null, "signup:kind:personal"), cfg);
      let done = await handleSignup(t.db, input(null, "signup:cur:USD"), cfg);
      if (!fast) {
        await handleSignup(t.db, input(null, "signup:cat:ok"), cfg);
        done = await handleSignup(t.db, input(null, "signup:bud:skip"), cfg);
      }
      expect(done.step).toBe("done");
      const tenantId = done.created?.tenantId as string;
      const [b] = await withTenant(t.db, tenantId, (tx) =>
        tx.select().from(schema.tenant).where(eq(schema.tenant.id, tenantId)),
      );
      expect(b?.extraMessages).toBe(50);
      expect((await referralsOf(a.id)).map((r) => r.via)).toEqual(["chat"]);
    }
  });

  it("primer mensaje sin código, o con un código que no existe: el registro de siempre", async () => {
    for (const text of ["hola rocco", "Hola Rocco, me invitó ZZ22ZZ", "PRUEBA"]) {
      const out = await handleSignup(
        t.db,
        {
          e164: `58416999${String(1000 + ++n)}`,
          waUserId: null,
          profileName: null,
          text,
          replyId: null,
        },
        { dashboardUrl: "https://x.test" },
      );
      const body = String((out.outbound[0] as { body: string }).body);
      expect(body).toContain("*31 días o 100 mensajes gratis*");
      expect(body).not.toContain("invitación");
    }
  });

  it("textos RW-late y RW4-i (v1.2)", () => {
    expect(lateCodeReply({ kind: "attached", code: "RK4M7Q", tope: 50 }).body).toBe(
      "Listo, quedó anotado que te invitó RK4M7Q. Tu prueba ahora trae 50 mensajes más: son 150. Si pagas tu primer mes en los 90 días desde tu registro, esa persona recibe un mes de regalo. Y solo verá en qué paso vas, nunca tu nombre, tu número, tus montos ni tus movimientos.",
    );
    expect(lateCodeReply({ kind: "closed" }).body).toBe(
      "Ya no se puede agregar un código de invitación a esta cuenta. Las reglas: holarocco.com/puntos",
    );
    const two = inviteReply({ code: "RK4M7Q" });
    expect(two).toHaveLength(2);
    expect(String((two[1] as { body: string }).body).endsWith("holarocco.com/?ref=RK4M7Q")).toBe(
      true,
    );
    expect(inviteReply("not_eligible")[0]).toEqual({
      type: "text",
      body: "Tu enlace para invitar aparece cuando hayas anotado algo en 3 días distintos.",
    });
  });
  it("seguridad F2: los +50 van a su contador y no le quitan espacio a los regalos de nivel", async () => {
    await saveRewardSettings(t.db, { monthlyCeilingUsd: 1 }, "test", new Date());
    try {
      const month = caracasMonth(new Date()).key;
      const booked = async (table: typeof schema.rewardMonth | typeof schema.referralMonth) =>
        Number((await t.db.select().from(table).where(eq(table.month, month)))[0]?.bookedUsd ?? 0);
      const ceilingBefore = await booked(schema.rewardMonth);
      const refBefore = await booked(schema.referralMonth);
      for (let i = 0; i < 3; i++) {
        const b = await tenant();
        expect(
          await withTenant(t.db, b.id, (tx) => grantInviteeMessages(tx, b.id, new Date())),
        ).toBe(50);
      }
      expect(await booked(schema.rewardMonth)).toBe(ceilingBefore);
      expect((await booked(schema.referralMonth)) - refBefore).toBeCloseTo(3.15, 2);
      // Un Guardián ($0,42) todavía cabe bajo el tope de $1 y se aplica.
      const c = await tenant();
      await withTenant(t.db, c.id, (tx) =>
        tx.insert(schema.pointsEvent).values({
          tenantId: c.id,
          rule: "ref_paid",
          refKey: randomUUID(),
          points: 100,
          businessDate: businessDateOf(new Date()),
        }),
      );
      await withTenant(t.db, c.id, (tx) => syncPoints(tx, c.id, new Date()));
      const [n2] = (await grantsOf(c.id)).filter((g) => g.kind === "level_n2");
      expect([n2?.status, n2?.costUsdEstimate]).toEqual(["applied", "0.42"]);
      expect(await booked(schema.rewardMonth)).toBeCloseTo(ceilingBefore + 0.42, 2);
    } finally {
      await saveRewardSettings(t.db, { monthlyCeilingUsd: 20 }, "test", new Date());
    }
  });

  it("W-2 b: «Invitar a alguien» con el código pausado nunca responde la línea P-3 por devoluciones", async () => {
    const a = await inviter();
    const ask = () =>
      withTenant(t.db, a.id, (tx) =>
        pointsReply(
          tx,
          {
            tenantId: a.id,
            role: "owner",
            personal: false,
            inTrial: true,
            dashboardUrl: "https://x.test",
            privacyContact: "privacidad@ejemplo.com",
            now: new Date(),
          },
          "invite",
          "text",
        ),
      );
    const pause = (reason: "reversals" | "admin") =>
      withTenant(t.db, a.id, (tx) =>
        tx
          .update(schema.referralCode)
          .set({ disabledAt: new Date(), disabledReason: reason })
          .where(eq(schema.referralCode.tenantId, a.id)),
      );
    await pause("reversals");
    expect((await ask())?.outbound).toEqual([
      {
        type: "text",
        body: "Pausamos tu código para invitar porque dos de tus invitaciones dejaron de contar. Si crees que es un error, escríbenos a privacidad@ejemplo.com.",
      },
    ]);
    // Pausa manual: la línea de W-2 (a), v1.4; nunca la P-3.
    await pause("admin");
    expect((await ask())?.outbound).toEqual([{ type: "text", body: W2A }]);
  });

  const W2A =
    "Pausamos tu código para invitar porque vimos una invitación hecha solo para sumar puntos. Si crees que es un error, escríbenos a privacidad@ejemplo.com.";

  it("W-2 a: «Pausar código» deja un aviso con su línea para la próxima respuesta; reactivar no avisa", async () => {
    const a = await inviter();
    const at = new Date();
    expect(
      await withTenant(t.db, a.id, (tx) => setReferralCodePaused(tx, a.id, "disable", at)),
    ).toBeTruthy();
    // Pausar otra vez no cambia nada ni repite el aviso.
    expect(
      await withTenant(t.db, a.id, (tx) => setReferralCodePaused(tx, a.id, "disable", at)),
    ).toBeNull();
    const [code] = await withTenant(t.db, a.id, (tx) =>
      tx.select().from(schema.referralCode).where(eq(schema.referralCode.tenantId, a.id)),
    );
    expect(code?.disabledReason).toBe("admin");
    // La línea que sale con la próxima respuesta del dueño (p. ej. «mis puntos»).
    const first = await withTenant(t.db, a.id, async (tx) => {
      const p = await pendingPointsLine(tx, a.id, "privacidad@ejemplo.com", at);
      await p?.commit();
      return p?.line;
    });
    expect(first).toBe(W2A);
    expect(
      await withTenant(t.db, a.id, (tx) =>
        pendingPointsLine(tx, a.id, "privacidad@ejemplo.com", at),
      ),
    ).toBeNull();
    // Reactivar: sin aviso.
    expect(
      await withTenant(t.db, a.id, (tx) => setReferralCodePaused(tx, a.id, "enable", at)),
    ).toBeTruthy();
    expect(
      await withTenant(t.db, a.id, (tx) =>
        pendingPointsLine(tx, a.id, "privacidad@ejemplo.com", at),
      ),
    ).toBeNull();
  });

  it("W-1: el campo de /registro (RW6i-field v1.3), con los dos textos de ayuda y sin RW6i", () => {
    expect(INVITE_FIELD.label).toBe("Código de invitación (opcional)");
    expect(INVITE_FIELD.placeholder).toBe("6 letras y números");
    expect(INVITE_FIELD.help1).toBe(
      "Si es tu primera vez en Rocco, con el código tu prueba trae 50 mensajes más, y si pagas tu primer mes en los próximos 90 días, quien te invitó recibe un mes de regalo. Esa persona solo verá en qué paso vas, nunca tu nombre, tu número, tus montos ni tus movimientos.",
    );
    const h2 = INVITE_FIELD.help2;
    expect(`${h2.before}${h2.strong}${h2.after}`).toBe(
      "¿No lo tienes ahora? En tus primeros 7 días se lo puedes mandar a Rocco por el chat: me invitó y el código.",
    );
    expect(h2.strong).toBe("me invitó");
    expect(JSON.stringify(INVITE_FIELD)).not.toContain("por eso tu prueba trae");
  });

  it("W-3: «Puntos quitados» (RW5-9 v1.3) con una fila por razón", () => {
    const date = "2026-12-03";
    expect(reversalLine({ points: 100, reason: "ref_reversed", date })).toBe(
      "−100 puntos · Una de tus invitaciones dejó de contar · jue 03/12",
    );
    expect(reversalLine({ points: 5, reason: "record_deleted", date })).toBe(
      "−5 puntos · Un día dejó de contar: lo anotado se borró ese mismo día · jue 03/12",
    );
    expect(reversalLine({ points: 25, reason: "manual:our_error", date })).toBe(
      "−25 puntos · Los quitamos porque te los sumamos por un error nuestro · jue 03/12",
    );
    expect(reversalLine({ points: 1200, reason: "manual", date })).toBe(
      "−1.200 puntos · Los quitamos después de revisar tu cuenta · jue 03/12",
    );
    expect(REVERSALS_CARD.title).toBe("Puntos quitados");
    expect(REVERSALS_CARD.note).toBe(
      "Tu nivel no baja y los regalos que ya recibiste no se quitan.",
    );
    expect(REVERSALS_CARD.contest("privacidad@ejemplo.com")).toBe(
      "Si crees que alguno es un error, escríbenos a privacidad@ejemplo.com.",
    );
  });
});
