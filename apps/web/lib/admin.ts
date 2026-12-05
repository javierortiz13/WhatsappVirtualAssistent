import "server-only";
import {
  bookedThisMonth,
  CADENCE_GUARD_DAYS,
  type CadenceStats,
  cadenceStats,
  caracasMonth,
  Decimal,
  founderDiscount,
  guardPaused,
  type HabitStats,
  type HabitSummary,
  habitStats,
  invitedByChat,
  isPaying,
  latestRates,
  leyendaPct,
  type MonthUsage,
  monthlyRevenueUsd,
  monthOutbound,
  monthUsage,
  type NudgeStats,
  nudgeStats,
  type PointsStats,
  planById,
  pointsStats,
  pointsView,
  type ReengageStats,
  type ReferralStats,
  type ReminderStats,
  reengageCapState,
  reengageSkipCounts,
  reengageStats,
  referralBookedThisMonth,
  referralStats,
  reminderStats,
  rewardSettings,
  type SubscriptionState,
  signupCountsByDay,
  subscriptionState,
  sumCadenceStats,
  sumCounts,
  summarizeHabits,
  summarizePoints,
  summarizeReferrals,
  sumNudgeStats,
  sumReengageStats,
  sumReminderStats,
  type TenantPhone,
  tenantPhones,
  trialSpend,
} from "@caja/core";
import { businessDateOf } from "@caja/core/domain";
import { errorText } from "@caja/core/log";
import {
  and,
  desc,
  eq,
  everyTenantId,
  gte,
  isNotNull,
  isNull,
  rows,
  schema,
  sql,
  withTenant,
} from "@caja/db";
import { notFound, redirect } from "next/navigation";
import { db } from "./db";
import { env } from "./env";
import { currentSession } from "./session";

/**
 * Panel de administración de la plataforma (fase 1 de cobros, 02/10/2026). Solo entran los
 * correos de PLATFORM_ADMIN_EMAILS. Recorre los negocios uno a uno bajo RLS (`withTenant`), igual
 * que el housekeeping: no hay claves de administrador en el navegador ni lecturas sin tenant.
 */
export type Admin = { userId: string; email: string };

export function adminEmails(): string[] {
  return (env().PLATFORM_ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export async function requireAdmin(): Promise<Admin> {
  const session = await currentSession();
  if (!session) redirect("/login");
  if (!adminEmails().includes(session.user.email.toLowerCase())) notFound();
  return { userId: session.user.id, email: session.user.email };
}

export type TenantRow = {
  id: string;
  name: string;
  businessType: string;
  plan: string;
  planPrice: number;
  cap: number;
  status: string;
  createdAt: Date;
  state: SubscriptionState;
  /** En la papelera (0017): cuándo se borra para siempre. */
  purgeAfter: Date | null;
  deletedAt: Date | null;
  suspendedAt: Date | null;
  owner: TenantPhone | null;
  usage: MonthUsage;
  pendingPayments: number;
  /** Parte del costo de Meta que le toca este mes (solo lo que pasa del cupo gratis). */
  metaCostUsd: Decimal;
  /** Ingreso del mes: precio del plan si está pagado; 0 en prueba, cortesía o suspendido. */
  revenueUsd: Decimal;
  marginUsd: Decimal;
  /** CRM (0019). */
  signupChannel: string;
  founderUntil: string | null;
  crmTags: string[];
  /** Cuenta del equipo (etiqueta CRM "interna"): fuera del embudo, los ingresos y los conteos. */
  internal: boolean;
  survey: Record<string, string>;
  lastInboundAt: Date | null;
  /** Movimientos en las primeras 24 h: 3 o más = activado. */
  firstDayMovements: number;
  health: Health;
};

/** Semáforo del CRM: escribió hace 2 días o menos, hasta 6, o más (o nunca). */
export type Health = "green" | "amber" | "red";
export function healthOf(last: Date | null, now: Date): Health {
  if (!last) return "red";
  const days = (now.getTime() - last.getTime()) / 86_400_000;
  return days <= 2 ? "green" : days <= 6 ? "amber" : "red";
}

const FREE_TIER = 1000;

export async function loadTenants(now: Date): Promise<TenantRow[]> {
  // Defensa en profundidad: el layout no se vuelve a renderizar en cada navegación.
  await requireAdmin();
  const conn = db();
  const ids = await everyTenantId(conn);
  const base = [];
  for (const id of ids) {
    base.push(
      await withTenant(conn, id, async (tx) => {
        const [t] = await tx.select().from(schema.tenant).where(eq(schema.tenant.id, id));
        const phones = await tenantPhones(tx, id);
        const usage = await monthUsage(tx, id, now);
        const pendingCount = (
          await tx
            .select({ status: schema.payment.status })
            .from(schema.payment)
            .where(eq(schema.payment.tenantId, id))
        ).filter((p) => p.status === "pending").length;
        if (!t) return null;
        // El último pago de plan aprobado: lo que de verdad paga por mes (descuentos incluidos).
        const [lastPlanPayment] = await tx
          .select({
            plan: schema.payment.plan,
            months: schema.payment.months,
            amountUsd: schema.payment.amountUsd,
          })
          .from(schema.payment)
          .where(
            and(
              eq(schema.payment.tenantId, id),
              eq(schema.payment.status, "approved"),
              eq(schema.payment.kind, "plan"),
            ),
          )
          .orderBy(desc(schema.payment.createdAt))
          .limit(1);
        const [act] = rows<{ last_in: string | null; first_day: number | string }>(
          await tx.execute(sql`
            select (select max(created_at) from app.message
                     where tenant_id = ${id} and direction = 'in')::text as last_in,
                   (select count(*) from app.movement
                     where tenant_id = ${id} and deleted_at is null
                       and created_at < ${new Date(t.createdAt.getTime() + 86_400_000).toISOString()}::timestamptz
                   ) as first_day
          `),
        );
        return {
          t,
          phones,
          usage,
          pendingCount,
          lastPlanPayment: lastPlanPayment ?? null,
          lastInboundAt: act?.last_in ? new Date(act.last_in) : null,
          firstDayMovements: Number(act?.first_day ?? 0),
        };
      }),
    );
  }
  const present = base.filter((b): b is NonNullable<typeof b> => b !== null);
  // Meta cobra por número de la plataforma: el excedente del mes se reparte por salientes.
  const totalOut = present.reduce((n, b) => n + b.usage.outbound, 0);
  const metaTotal = new Decimal(Math.max(totalOut - FREE_TIER, 0)).mul(env().META_MSG_RATE_USD);
  return present.map(
    ({ t, phones, usage, pendingCount, lastPlanPayment, lastInboundAt, firstDayMovements }) => {
      const plan = planById(t.plan);
      const state = subscriptionState(t, now);
      const paying = t.status === "active" && t.paidUntil !== null && state.kind !== "expired";
      // Lo que paga por mes (con el 40 % de fundador o Leyenda), no el precio de lista.
      const revenue = paying ? monthlyRevenueUsd(t, lastPlanPayment, now) : new Decimal(0);
      const meta = totalOut ? metaTotal.mul(usage.outbound).div(totalOut) : new Decimal(0);
      return {
        id: t.id,
        name: t.name,
        businessType: t.businessType,
        plan: t.plan,
        planPrice: plan.priceUsd,
        cap: plan.messagesPerMonth + (t.extraMonth === usage.month ? t.extraMessages : 0),
        status: t.status,
        createdAt: t.createdAt,
        state,
        purgeAfter: t.deletedAt ? t.purgeAfter : null,
        deletedAt: t.deletedAt,
        suspendedAt: t.suspendedAt,
        owner: phones.find((p) => p.role === "owner") ?? null,
        usage,
        pendingPayments: pendingCount,
        metaCostUsd: meta.toDecimalPlaces(4),
        revenueUsd: revenue,
        marginUsd: revenue.minus(usage.aiCostUsd).minus(meta).toDecimalPlaces(2),
        signupChannel: t.signupChannel,
        founderUntil: t.founderUntil,
        crmTags: t.crmTags,
        internal: isInternal(t.crmTags),
        survey: (t.survey ?? {}) as Record<string, string>,
        lastInboundAt,
        firstDayMovements,
        health: healthOf(lastInboundAt, now),
      };
    },
  );
}

export type AbandonedSignup = {
  id: string;
  e164: string;
  name: string | null;
  step: string;
  /** Personal o negocio, si ya lo dijo. */
  kind: "personal" | "business" | null;
  messages: number;
  updatedAt: Date;
  /** Recordatorios del registro (signup-reminders US-SR-09). */
  rescueVia: string | null;
  rescueAt: Date | null;
  contactOffAt: Date | null;
  founderContactedAt: Date | null;
};

/** Cuentas del rescate del registro en 30 días (SR-ADM): solo números. */
export type RescueFunnel = {
  windowSent: number;
  windowFinished: number;
  holdout: number;
  holdoutFinished: number;
  templateSent: number;
  templateResume: number;
  templateStop: number;
  templateFinished: number;
  /** Borrado a los 90 días (US-AD-05.6): borradas en 90 días y filas que quedan solo con la marca. */
  purgeDeleted: number;
  purgeKept: number;
};

/**
 * Embudo del CRM (0019): registros por WhatsApp (empezados, terminados, abandonados) y, sobre los
 * negocios, cuántos se activaron, siguen activos y pagan. `signup` es global (sin RLS).
 */
/** Etiqueta CRM que marca una cuenta del equipo (16/10): no es cliente. */
export const INTERNAL_TAG = "interna";
export const isInternal = (tags: string[]) =>
  tags.some((t) => t.trim().toLowerCase() === INTERNAL_TAG);

/** Filas que la limpieza de 90 días dejó con solo el número y la marca. */
async function keptMarks(): Promise<number> {
  const [r] = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.signup)
    .where(isNotNull(schema.signup.purgedAt));
  return r?.n ?? 0;
}

export async function loadFunnel(tenants: TenantRow[], now: Date) {
  await requireAdmin();
  const s = schema.signup;
  const all = await db()
    .select()
    .from(s)
    // Una fila vaciada a los 90 días no es un registro (US-AD-05.6): ni en la lista ni en el embudo.
    .where(and(gte(s.createdAt, new Date(now.getTime() - 90 * 86_400_000)), isNull(s.purgedAt)))
    .orderBy(desc(s.updatedAt));
  // Solo clientes: las cuentas internas (etiqueta "interna") no cuentan.
  const live = tenants.filter((t) => !t.purgeAfter && !t.internal);
  const abandoned: AbandonedSignup[] = all
    .filter((r) => !r.completedAt && now.getTime() - r.updatedAt.getTime() > 30 * 60_000)
    // 50 para que el fundador marque todo el pendiente antes del lote (US-SR-09).
    .slice(0, 50)
    .map((r) => {
      const data = (r.data ?? {}) as { name?: string; kind?: "personal" | "business" };
      return {
        id: r.id,
        e164: r.e164,
        name: data.name ?? r.profileName,
        step: r.step,
        kind: data.kind ?? null,
        messages: r.messages,
        updatedAt: r.updatedAt,
        rescueVia: r.rescueVia,
        rescueAt: r.rescueAt,
        contactOffAt: r.contactOffAt,
        founderContactedAt: r.founderContactedAt,
      };
    });
  const since30 = now.getTime() - 30 * 86_400_000;
  const arm = (via: string, recent: boolean) =>
    all.filter(
      (r) => r.rescueVia === via && r.rescueAt && (!recent || r.rescueAt.getTime() >= since30),
    );
  const finishedAfter = (list: typeof all) =>
    list.filter((r) => r.completedAt && r.rescueAt && r.completedAt > r.rescueAt).length;
  const counts = sumCounts(
    (
      await signupCountsByDay(
        db(),
        businessDateOf(new Date(now.getTime() - 90 * 86_400_000)),
        businessDateOf(now),
      )
    ).map((d) => d.counts),
  );
  const windowRows = arm("window", true);
  const holdoutRows = arm("holdout", true);
  const templateRows = arm("template", false);
  const rescue: RescueFunnel = {
    windowSent: windowRows.length,
    windowFinished: finishedAfter(windowRows),
    holdout: holdoutRows.length,
    holdoutFinished: finishedAfter(holdoutRows),
    templateSent: templateRows.length,
    templateResume: counts["resume:template"] ?? 0,
    templateStop: counts["stop:template"] ?? 0,
    templateFinished: finishedAfter(templateRows),
    purgeDeleted: counts.purge_deleted ?? 0,
    purgeKept: await keptMarks(),
  };
  return {
    chatStarted: all.length,
    chatCompleted: all.filter((r) => r.completedAt).length,
    webSignups: live.filter((t) => t.signupChannel === "dashboard").length,
    tenants: live.length,
    activated: live.filter((t) => t.firstDayMovements >= 3).length,
    active7: live.filter(
      (t) => t.lastInboundAt && now.getTime() - t.lastInboundAt.getTime() <= 7 * 86_400_000,
    ).length,
    paying: live.filter((t) => t.revenueUsd.gt(0)).length,
    abandoned,
    rescue,
  };
}

/** Respuestas de la encuesta de precio y del "¿seguimos?" (0019), contadas por opción. */
export function surveyTally(tenants: TenantRow[]) {
  const tally = (key: string) => {
    const out: Record<string, number> = {};
    for (const t of tenants) {
      const v = t.survey[key];
      if (v) out[v] = (out[v] ?? 0) + 1;
    }
    return out;
  };
  return { fair: tally("fair"), expensive: tally("expensive"), continue: tally("continue") };
}

export type PendingPayment = typeof schema.payment.$inferSelect & { tenantName: string };

export async function loadPendingPayments(): Promise<PendingPayment[]> {
  return (await loadPayments(new Date())).pending;
}

/**
 * Pagos por verificar (el más viejo primero) y los revisados este mes de Caracas (aprobados o
 * devueltos, el más nuevo primero), con la misma lectura de antes (rediseño 08/11).
 */
export async function loadPayments(
  now: Date,
): Promise<{ pending: PendingPayment[]; approvedMonth: PendingPayment[] }> {
  // Defensa en profundidad: el layout no se vuelve a renderizar en cada navegación.
  await requireAdmin();
  const conn = db();
  const month = businessDateOf(now).slice(0, 7);
  const pending: PendingPayment[] = [];
  const approvedMonth: PendingPayment[] = [];
  for (const id of await everyTenantId(conn)) {
    const rows = await withTenant(conn, id, async (tx) => {
      const [t] = await tx
        .select({ name: schema.tenant.name })
        .from(schema.tenant)
        .where(eq(schema.tenant.id, id));
      const list = await tx
        .select()
        .from(schema.payment)
        .where(eq(schema.payment.tenantId, id))
        .orderBy(desc(schema.payment.createdAt));
      return list.map((p) => ({ ...p, tenantName: t?.name ?? "?" }));
    });
    for (const p of rows) {
      if (p.status === "pending") pending.push(p);
      else if (
        (p.status === "approved" || p.status === "reversed") &&
        businessDateOf(p.reviewedAt ?? p.createdAt).slice(0, 7) === month
      )
        approvedMonth.push(p);
    }
  }
  return {
    pending: pending.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
    approvedMonth: approvedMonth.sort(
      (a, b) => (b.reviewedAt ?? b.createdAt).getTime() - (a.reviewedAt ?? a.createdAt).getTime(),
    ),
  };
}

export async function loadTenantDetail(tenantId: string, now: Date) {
  // Defensa en profundidad: el layout no se vuelve a renderizar en cada navegación.
  await requireAdmin();
  const conn = db();
  if (!(await everyTenantId(conn)).includes(tenantId)) notFound();
  return withTenant(conn, tenantId, async (tx) => {
    const [t] = await tx.select().from(schema.tenant).where(eq(schema.tenant.id, tenantId));
    if (!t) notFound();
    const [phones, usage, trial, payments, history] = await Promise.all([
      tenantPhones(tx, tenantId),
      monthUsage(tx, tenantId, now),
      trialSpend(tx, t, { metaRateUsd: env().META_MSG_RATE_USD }),
      tx
        .select()
        .from(schema.payment)
        .where(eq(schema.payment.tenantId, tenantId))
        .orderBy(desc(schema.payment.createdAt)),
      tx
        .select()
        .from(schema.auditLog)
        .where(and(eq(schema.auditLog.tenantId, tenantId), eq(schema.auditLog.channel, "admin")))
        .orderBy(desc(schema.auditLog.createdAt))
        .limit(20),
    ]);
    const system = await tx
      .select()
      .from(schema.auditLog)
      .where(
        and(eq(schema.auditLog.tenantId, tenantId), eq(schema.auditLog.action, "suspend_expired")),
      )
      .orderBy(desc(schema.auditLog.createdAt))
      .limit(5);
    // P4 (US-429, US-417): nivel, total y regalos; el % de Leyenda para el monto esperado.
    const points = await pointsView(tx, tenantId, now);
    // P4-B (SEC-P4-13): el código solo en la ficha de su propio negocio.
    const [referralCode] = await tx
      .select({ code: schema.referralCode.code, disabledAt: schema.referralCode.disabledAt })
      .from(schema.referralCode)
      .where(eq(schema.referralCode.tenantId, tenantId));
    const leyenda = points ? await leyendaPct(tx, t, now) : 0;
    return {
      referralCode: referralCode ?? null,
      points,
      founderPct: founderDiscount(t, now),
      leyendaPct: leyenda,
      tenant: t,
      plan: planById(t.plan),
      state: subscriptionState(t, now),
      phones,
      usage,
      trial,
      payments,
      history: [...history, ...system].sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      ),
    };
  });
}

export async function loadRates() {
  // Defensa en profundidad: el layout no se vuelve a renderizar en cada navegación.
  await requireAdmin();
  return latestRates(db());
}

/**
 * Tarjeta "Hábito" (PRD hábitos US-107, plan de medición §5 filas 1–4): solo clientes, solo
 * conteos. Los mismos números que `pnpm metrics`: los dos usan `habitStats` y `summarizeHabits`.
 * Los de la papelera entran solo donde el plan los cuenta (días antes de borrarse y su cohorte).
 */
export async function loadHabits(tenants: TenantRow[], now: Date): Promise<HabitSummary | null> {
  await requireAdmin();
  const conn = db();
  const stats: HabitStats[] = [];
  try {
    for (const t of tenants) {
      if (t.internal) continue;
      stats.push(await withTenant(conn, t.id, (tx) => habitStats(tx, t, now)));
    }
  } catch (err) {
    // Sin la migración 0025 (app.no_spend_day) la tarjeta no se puede calcular; el resto sigue.
    console.error(JSON.stringify({ level: "error", msg: "admin hábito", detail: errorText(err) }));
    return null;
  }
  return summarizeHabits(stats);
}

/**
 * Recordatorios de los últimos 7 días (PRD hábitos US-309, US-311): solo conteos y estados, nunca
 * el texto, la contraparte ni el monto (F3-5). Los mismos números que `pnpm metrics`.
 */
export async function loadReminderStats(
  tenants: TenantRow[],
  now: Date,
  days = 7,
): Promise<ReminderStats | null> {
  await requireAdmin();
  const conn = db();
  const since = new Date(now.getTime() - days * 86_400_000);
  const list: ReminderStats[] = [];
  try {
    for (const t of tenants) {
      if (t.internal) continue;
      list.push(await withTenant(conn, t.id, (tx) => reminderStats(tx, t.id, since)));
    }
  } catch (err) {
    console.error(
      JSON.stringify({ level: "error", msg: "admin recordatorios", detail: errorText(err) }),
    );
    return null;
  }
  return sumReminderStats(list);
}

/** Aviso de las 8 pm, últimos 7 días (hábitos US-209): solo conteos, sin teléfonos ni textos. */
export async function loadNudgeStats(
  tenants: TenantRow[],
  now: Date,
  days = 7,
): Promise<NudgeStats | null> {
  await requireAdmin();
  const conn = db();
  const since = new Date(now.getTime() - days * 86_400_000);
  const list: NudgeStats[] = [];
  try {
    for (const t of tenants) {
      if (t.internal) continue;
      list.push(await withTenant(conn, t.id, (tx) => nudgeStats(tx, t.id, since, now)));
    }
  } catch (err) {
    console.error(JSON.stringify({ level: "error", msg: "admin aviso", detail: errorText(err) }));
    return null;
  }
  return sumNudgeStats(list);
}

/**
 * Retención E1–E3 (agencia 19/11 §1.9, §2, §7.5), últimos `days` días: solo conteos, nunca
 * teléfonos, nombres ni textos. Los saltos de E1 son globales (cada teléfono una vez por razón y
 * día); el tope y la tarifa son los que usó el worker en su última vuelta.
 */
export async function loadReengage(
  tenants: TenantRow[],
  now: Date,
  days = 30,
): Promise<{
  stats: ReengageStats;
  skips: Record<string, number>;
  capUsd: number | null;
  rateUsd: number | null;
  /** Ritmo diario v2 (A-0055): por franja y nivel, 7 días (la ventana de la guardia). */
  cadence: CadenceStats;
  /** Franjas que la guardia pausó (todas las cuentas, como el worker). */
  guardPaused: string[];
} | null> {
  await requireAdmin();
  const conn = db();
  const since = new Date(now.getTime() - days * 86_400_000);
  const guardSince = new Date(now.getTime() - CADENCE_GUARD_DAYS * 86_400_000);
  try {
    const list: ReengageStats[] = [];
    const cadenceList: CadenceStats[] = [];
    const guardList: CadenceStats[] = [];
    for (const t of tenants) {
      const c = await withTenant(conn, t.id, (tx) => cadenceStats(tx, t.id, guardSince));
      guardList.push(c);
      if (t.internal) continue;
      cadenceList.push(c);
      list.push(await withTenant(conn, t.id, (tx) => reengageStats(tx, t.id, since, now)));
    }
    const cap = await reengageCapState(conn);
    const guard = sumCadenceStats(guardList);
    return {
      stats: sumReengageStats(list),
      skips: await reengageSkipCounts(conn, businessDateOf(since)),
      ...cap,
      cadence: sumCadenceStats(cadenceList),
      guardPaused: (["M", "A", "N", "E1"] as const).filter((f) => guardPaused(guard.byFranja[f])),
    };
  } catch (err) {
    // Sin la migración 0040 la tarjeta no se puede calcular; el resto sigue.
    console.error(
      JSON.stringify({ level: "error", msg: "admin retención", detail: errorText(err) }),
    );
    return null;
  }
}

/**
 * Mensajes que salieron del número este mes (3A, 05/11): los de todos los negocios, internos
 * incluidos, más los del registro por WhatsApp (que no se guardan en `message`). Meta regala
 * 1.000 de servicio al mes por número. Solo el total.
 */
export async function loadMonthOutbound(tenants: TenantRow[], now: Date): Promise<number | null> {
  await requireAdmin();
  const conn = db();
  try {
    let n = 0;
    for (const t of tenants)
      n += await withTenant(conn, t.id, (tx) => monthOutbound(tx, t.id, now));
    const today = businessDateOf(now);
    const c = sumCounts(
      (await signupCountsByDay(conn, `${today.slice(0, 8)}01`, today)).map((d) => d.counts),
    );
    return n + (c.sends ?? 0) + (c.template_sends ?? 0);
  } catch (err) {
    console.error(
      JSON.stringify({ level: "error", msg: "admin salientes", detail: errorText(err) }),
    );
    return null;
  }
}

/**
 * «Puntos y premios» (PRD hábitos v4.2.1 §P4.9, US-429): filas 1–3 y 7, solo clientes y solo
 * conteos y dólares reservados. Las mismas cuentas que `pnpm metrics` (`pointsStats`).
 */
export async function loadPoints(tenants: TenantRow[], now: Date) {
  await requireAdmin();
  const conn = db();
  const settings = await rewardSettings(conn);
  const month = caracasMonth(now).key;
  try {
    const list: PointsStats[] = [];
    for (const t of tenants) {
      if (t.internal) continue;
      list.push(await withTenant(conn, t.id, (tx) => pointsStats(tx, t.id, now)));
    }
    const booked = await bookedThisMonth(conn, month);
    // Fila 5: los +50 de los invitados del mes, en su propio contador (0037, seguridad F2).
    const invitees = await referralBookedThisMonth(conn, month).catch(() => null);
    return {
      summary: summarizePoints(list),
      settings,
      booked: Number(booked.toFixed(2)),
      bookedInvitees: invitees ? Number(invitees.toFixed(2)) : 0,
      // El 10 % de Leyenda se reserva sin grant: lo que queda del contador.
      alert: settings.alertMonth === month && !settings.alertDismissed,
    };
  } catch (err) {
    // Sin la migración 0035 la tarjeta no se puede calcular; el resto sigue.
    console.error(JSON.stringify({ level: "error", msg: "admin puntos", detail: errorText(err) }));
    return { summary: null, settings, booked: 0, bookedInvitees: 0, alert: false };
  }
}

export type RefReviewRow = {
  tenantId: string;
  tenantName: string;
  grantId: string;
  /** Días desde que se aprobó el pago del invitado. */
  days: number;
  canApprove: boolean;
  flags: Record<string, boolean>;
  inviterPlan: string;
  inviterPaying: boolean;
  inviteePlan: string | null;
  inviteeAmountUsd: string | null;
  /** La cuenta invitada se eliminó (A50): sigue en revisión. */
  inviteeErased: boolean;
};

/**
 * Invitaciones (§P4.9 filas 4–6) y la lista de meses de regalo por revisar (US-422, A36). Solo
 * clientes. Del invitado, solo su plan y el monto de su pago (regla 9); nunca su nombre.
 */
export async function loadReferrals(tenants: TenantRow[], now: Date) {
  await requireAdmin();
  const conn = db();
  try {
    const list: ReferralStats[] = [];
    const review: RefReviewRow[] = [];
    for (const t of tenants) {
      if (t.internal) continue;
      await withTenant(conn, t.id, async (tx) => {
        list.push(await referralStats(tx, t.id, now));
        const pending = await tx
          .select()
          .from(schema.rewardGrant)
          .where(
            and(
              eq(schema.rewardGrant.tenantId, t.id),
              eq(schema.rewardGrant.kind, "ref_month"),
              eq(schema.rewardGrant.status, "pending_review"),
            ),
          );
        const [row] = pending.length
          ? await tx.select().from(schema.tenant).where(eq(schema.tenant.id, t.id))
          : [];
        for (const g of pending) {
          const pay = g.referralId
            ? rows<{ plan: string; amount_usd: string }>(
                await tx.execute(sql`select * from app.referral_invitee_payment(${g.referralId})`),
              )[0]
            : undefined;
          const since = g.sourceApprovedAt?.getTime() ?? now.getTime();
          review.push({
            tenantId: t.id,
            tenantName: t.name,
            grantId: g.id,
            days: Math.floor((now.getTime() - since) / 86_400_000),
            canApprove: now.getTime() - since >= 7 * 86_400_000,
            flags: (g.flags ?? {}) as Record<string, boolean>,
            inviterPlan: t.plan,
            inviterPaying: row ? isPaying(row, now) : false,
            inviteePlan: pay?.plan ?? null,
            inviteeAmountUsd: pay?.amount_usd ?? null,
            inviteeErased: g.referralId === null,
          });
        }
      });
    }
    return { summary: summarizeReferrals(list, await invitedByChat(conn)), review };
  } catch (err) {
    console.error(
      JSON.stringify({ level: "error", msg: "admin invitaciones", detail: errorText(err) }),
    );
    return { summary: null, review: [] as RefReviewRow[] };
  }
}
