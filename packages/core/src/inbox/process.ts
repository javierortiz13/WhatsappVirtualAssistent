import {
  and,
  type Db,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  ne,
  schema,
  sql,
  type Tx,
  withTenant,
} from "@caja/db";
import type { ProcessMessageJob } from "@caja/db/queue";
import { z } from "zod";
import { LlmUnavailableError } from "../agent/llm";
import { REMINDER_LINK } from "../agent/reminder-tools";
import {
  cleanCategoryName,
  deleteLastFlow,
  expenseDraftOutbound,
  expensesDraftOutbound,
} from "../agent/tools";
import type { AgentInput, AgentRunner, UnclearReceipt } from "../agent/types";
import {
  attachPendingRef,
  type CapStatus,
  claimNotices,
  currentRenewIntent,
  extractReference,
  matchRenewProof,
  maybeRenewReference,
  type PaymentDest,
  paymentNoticeOutbound,
  planById,
  planCapStatus,
  planFromName,
  RECHARGE_WORDS,
  RECHARGES,
  RENEW_WORDS,
  type RenewChatCtx,
  rechargeMethodsReply,
  rechargeOfferReply,
  rechargePayToReply,
  renewOfferReply,
  renewPayToReply,
  renewProofConfirmReply,
  renewProofReply,
  renewReferenceReply,
  TRIAL_MESSAGES,
  TRIAL_WARN_PCT,
  takePendingRef,
  trialSpend,
} from "../billing/index";
import {
  asIsoDate,
  businessDateOf,
  daysBetween,
  formatShortDate,
  isIsoDate,
} from "../domain/dates";
import { Decimal, parseVenezuelanAmount } from "../domain/money";
import { isUsable, pagoMovilData } from "../domain/pago-movil";
import {
  allowUnknownReply,
  canUse,
  checkKnownLimit,
  type ResolvedSender,
  resolveSender,
} from "../identity/resolve";
import { createAttachment, discardAttachment } from "../ledger/attachments";
import { budgetStatuses } from "../ledger/budgets";
import { ensureCategory } from "../ledger/categories";
import {
  type BsRateMode,
  completeExchange,
  createExchangeLot,
  deleteExchangeLot,
  ExchangeDraft,
  ExchangeError,
  implausibleExchangeRate,
  type LotPart,
  lotBalance,
  planAllocation,
  saveAllocation,
  setBsRateMode,
  takesFromLots,
} from "../ledger/exchange";
import {
  type AccountRef,
  accountBalances,
  amendMovement,
  applyBsChoice,
  awaitsBsChoice,
  cadenceOn,
  categoryExamples,
  createExpense,
  createIncomeDayTotal,
  createIncomeSingle,
  createTransfer,
  DeleteLastDraft,
  DeleteManyDraft,
  DRAFT_TTL_MS,
  dayTotals,
  deleteMovement,
  deleteTransfer,
  EditLastDraft,
  ExpenseDraft,
  ExpensesDraft,
  ensureIncomeCategories,
  ensureOtherCategory,
  eveningAskIsLast,
  existingDayTotal,
  expenseTotalForDay,
  habitSettings,
  IncomeDayTotalDraft,
  IncomeSingleDraft,
  insertDraft,
  isEveningNoAnswer,
  isNoSpendPhrase,
  listAccounts,
  markNoSpend,
  PAYMENT_METHOD_LABELS,
  type PaymentMethod,
  reengageOn,
  reengageTemplateOn,
  renderSummary,
  resolveAccount,
  resolveMismatch,
  streakFor,
  streakLineEverShown,
  streakShownToday,
  TransferDraft,
  TransferError,
  transferAmounts,
} from "../ledger/index";
import { isTooOld, lastMovementByPhone } from "../ledger/last-movement";
import { syncPoints } from "../ledger/points";
import { NoRateError, rateFor } from "../ledger/rate-for";
import { errorText, type Logger, maskPhone, silentLogger } from "../log";
import {
  canStartSignup,
  handleSignup,
  hasDashboardMember,
  recordSignupShown,
  redeemDashboardLink,
} from "../onboarding/chat-signup";
import { releaseStalePending, requestDeletion, restoreTenant } from "../onboarding/erase";
import { type PinVideoAssets, sendPinVideo } from "../onboarding/pin-video";
import { activatePhone, CODE_RE, verifyCode } from "../onboarding/register";
import { bumpSignupCounts } from "../onboarding/signup-counts";
import { getRateInfo } from "../rates/current";
import {
  isReminderListAsk,
  type ReminderChatCtx,
  reminderAgentContext,
  reminderAmPm,
  reminderListReply,
  reminderTap,
} from "../reminders/chat";
import { pendingRider } from "../reminders/rider";
import { getReminder, markReminderDone } from "../reminders/store";
import { es, IDS, mergeOutbound, type Outbound, parseReplyId } from "../render/index";
import type { SpeechClient } from "../speech/client";
import type { ObjectStore } from "../storage/store";
import type { BillReader } from "../vision/bill";
import {
  fixDayMonth,
  pagoMovilDescription,
  RECEIPT_MIN_CONFIDENCE,
  type ReceiptExtraction,
  type ReceiptReader,
} from "../vision/receipt";
import { LIMITS, LimitError, MetaApiError, type MetaClient } from "../whatsapp/client";
import type { InboundMessage } from "../whatsapp/types";
import {
  accountAnswer,
  accountAskFor,
  paySplit,
  payWithAccount,
  payWithNewAccount,
} from "./account-ask";
import { failedSendSet } from "./gate";
import {
  INSTALL_INVITE_MARK,
  installInviteDue,
  isInstallAsk,
  paymentTouched,
  withInstallInvite,
} from "./install-invite";
import { saveSurveyAnswer } from "./lifecycle";
import { parsePanelPrefix } from "./panel-prefix";
import {
  classifyPointsAsk,
  closeDayReply,
  lateCodeRoute,
  pendingPointsLine,
  pointsReply,
  recordsTouchedSince,
} from "./points-chat";
import {
  hasPrefsOff,
  prefState,
  REASK_TEMPLATE_MARK,
  REENGAGE_ASK_MARK,
  routePrefs,
} from "./prefs";
import { SPLIT_WORDS, splitFollowUp, splitFromPhoto } from "./split";

/**
 * Procesa un job `process-message` (Fase 3, flujo end-to-end). Corre en el worker, ya
 * serializado por teléfono por pg-boss. Reglas:
 * - Idempotente: si el evento ya está `done`, o ya existe una respuesta enviada para él, no repite.
 * - Desconocidos: texto fijo con rate limit, sin LLM, sin guardar contenido.
 * - Botones, menú, tasa y ayuda se resuelven sin LLM. El resto va al agente.
 * - Antes de enviar cada respuesta se registra `message(out, sending)`; si Meta responde con
 *   error se marca `failed` y se reintenta; si no hubo respuesta (red), no se reenvía.
 */
export type ProcessDeps = {
  db: Db;
  metaFor: (phoneNumberId: string) => MetaClient | null;
  agent: AgentRunner;
  /** Voz a texto (US-B5). Sin cliente, las notas de voz responden "llegan pronto". */
  speech?: SpeechClient | null;
  /** Lectura de facturas (US-B6). Sin lector, las fotos responden "llegan pronto". */
  vision?: ReceiptReader | null;
  /** Dividir la cuenta (06/10): lee renglones y reparte. Sin lector, la foto va como factura. */
  bills?: BillReader | null;
  /** Bucket privado para las fotos. Sin bucket, la foto se lee pero no se guarda como respaldo. */
  store?: ObjectStore | null;
  /** F01 «Fíjame» (A-0057): el video y la imagen. Sin ellos, no sale nada. */
  pinVideo?: PinVideoAssets | null;
  log?: Logger;
  now?: () => Date;
  config: {
    assistantName: string;
    dashboardUrl: string;
    supportHint: string | null;
    /** Correo de privacidad (D11): H13d-tag lo da cuando el equipo apagó los avisos. */
    privacyContact?: string;
    /** H53 (US-200): la línea de la política nueva sale una vez a cada dueño. Lo enciende el worker. */
    privacyNotice?: boolean;
    /** PR-R4, corte P4-A (US-428): «Actualizamos la política… por los puntos y los niveles». */
    privacyNoticeP4?: boolean;
    /** PR-R4 completo (P4-B): «…por los puntos, los niveles y las invitaciones». Reemplaza al de P4-A. */
    privacyNoticeP4b?: boolean;
    unknownReplyMax: number;
    unknownReplyWindowMs: number;
    /** Conocidos: mensajes por ventana antes de avisar una vez y callar (checklist S2). */
    knownMax?: number;
    knownWindowMs?: number;
    maxEventAgeMs: number;
    maxTextLength: number;
    /** Datos de cobro por método para renovar el plan por el bot (03/10). */
    paymentDest?: PaymentDest;
    /**
     * Cuánto espera un texto sin monto que el bot iba a contestar con una pregunta, por si detrás
     * viene la foto que describe (al reenviar, WhatsApp entrega el texto antes). 03/10.
     */
    captionWaitMs?: number;
    /** Números de prueba con el registro rápido aunque el interruptor esté apagado (29/10). */
    signupFastNumbers?: string[];
  };
};

/** Respuestas de error: la invitación a instalar nunca va encima (A-0059). */
const INSTALL_SKIP_BODIES = () => [
  es.llmDown().body,
  es.audioUnclear().body,
  es.audioTooLong().body,
];

/** Texto suelto + foto (03/10): espera por defecto y ventana para unirlos después. */
export const CAPTION_WAIT_MS = 6_000;
const CAPTION_LINK_MS = 2 * 60_000;

/** Checklist de seguridad S2: 30 mensajes por 5 minutos para números conocidos. */
export const KNOWN_MAX = 30;
export const KNOWN_WINDOW_MS = 5 * 60 * 1000;

export type ProcessOutcome = "done" | "ignored" | "expired" | "duplicate";

export async function processInbound(
  deps: ProcessDeps,
  job: ProcessMessageJob,
): Promise<ProcessOutcome> {
  const log = deps.log ?? silentLogger;
  const now = deps.now ?? (() => new Date());

  const [event] = await deps.db
    .select()
    .from(schema.webhookEvent)
    .where(eq(schema.webhookEvent.id, job.webhookEventId));
  if (!event) {
    log.warn({ webhookEventId: job.webhookEventId }, "evento no encontrado");
    return "ignored";
  }
  if (event.status === "done" || event.status === "ignored" || event.status === "expired")
    return "duplicate";

  const msg = reviveInbound(event.payload);
  const ageMs = now().getTime() - event.receivedAt.getTime();
  if (ageMs > deps.config.maxEventAgeMs) {
    await markEvent(deps.db, event.id, "expired", "evento demasiado viejo para responder");
    log.warn({ waMessageId: msg.waMessageId, ageMs }, "evento vencido");
    return "expired";
  }

  const meta = deps.metaFor(msg.phoneNumberId);
  if (!meta) {
    await markEvent(
      deps.db,
      event.id,
      "failed",
      `número de plataforma desconocido: ${msg.phoneNumberId}`,
    );
    log.error({ phoneNumberId: msg.phoneNumberId }, "sin cliente de Meta para este número");
    return "ignored";
  }
  await deps.db
    .update(schema.webhookEvent)
    .set({ status: "processing" })
    .where(eq(schema.webhookEvent.id, event.id));

  let resolved = await resolveSender(deps.db, msg.sender);
  // Número del dueño que alguien registró en el panel y nunca verificó: a las 48 h queda libre y
  // el que escribe puede crear su cuenta (seguridad F2).
  if (
    resolved?.phoneStatus === "pending" &&
    resolved.role === "owner" &&
    msg.sender.e164 &&
    (await releaseStalePending(deps.db, msg.sender.e164)).length
  )
    resolved = await resolveSender(deps.db, msg.sender);
  if (
    resolved &&
    resolved.phoneStatus === "pending" &&
    resolved.role === "owner" &&
    resolved.tenantStatus !== "suspended" &&
    resolved.tenantStatus !== "deleted"
  ) {
    return handlePendingOwner(deps, meta, msg, resolved, event.id, log, now);
  }
  // Plan vencido: el dueño sigue pudiendo renovar por el bot; el resto recibe "tu plan venció".
  // En la papelera (0017), igual: el dueño puede recuperarla; el resto recibe el aviso.
  const suspendedOwner =
    resolved?.phoneStatus === "active" &&
    (resolved.tenantStatus === "suspended" || resolved.tenantStatus === "deleted") &&
    resolved.role === "owner";
  // Número nuevo (0018): crea su cuenta en el chat con Rocco, sin LLM. Mismo límite de mensajes
  // que un conocido; con demasiados registros nuevos en la hora, el texto fijo de siempre.
  if (!resolved && msg.sender.e164 && (await canStartSignup(deps.db, msg.sender.e164, now()))) {
    return handleSignupMessage(deps, meta, msg, msg.sender.e164, event.id, log, now);
  }
  if (!resolved || (!canUse(resolved) && !suspendedOwner)) {
    const key = msg.sender.e164 ?? msg.sender.waUserId ?? msg.waMessageId;
    const reply = await allowUnknownReply(deps.db, key, {
      max: deps.config.unknownReplyMax,
      windowMs: deps.config.unknownReplyWindowMs,
      now: now(),
    });
    // Número activo de un negocio suspendido (plan vencido): no es un desconocido.
    const suspended = resolved?.phoneStatus === "active" && resolved.tenantStatus === "suspended";
    const deleting = resolved?.phoneStatus === "active" && resolved.tenantStatus === "deleted";
    if (reply && msg.sender.e164) {
      try {
        await meta.sendText(
          msg.sender.e164,
          suspended
            ? es.planExpired(deps.config.supportHint).body
            : deleting
              ? es.deletionPendingEmployee().body
              : es.unknownNumber(`${deps.config.dashboardUrl}/registro`).body,
        );
      } catch (err) {
        log.warn(
          { err: errMsg(err), from: maskPhone(msg.sender.e164) },
          "no se pudo responder a desconocido",
        );
      }
    }
    await markEvent(
      deps.db,
      event.id,
      "ignored",
      suspended
        ? "negocio suspendido"
        : deleting
          ? "negocio en la papelera"
          : resolved
            ? `número ${resolved.phoneStatus}`
            : "número desconocido",
    );
    log.info(
      { from: maskPhone(msg.sender.e164), replied: reply },
      "mensaje de número no habilitado",
    );
    return "ignored";
  }

  const to = msg.sender.e164 ?? msg.sender.waUserId ?? "";

  // Rate limit de conocidos: protege la cuota de LLM y de mensajes de servicio (ADR-014) de un
  // teléfono en bucle o robado. Al cruzar el límite un aviso; después, silencio sin tocar el LLM.
  const limit = await checkKnownLimit(deps.db, to, {
    max: deps.config.knownMax ?? KNOWN_MAX,
    windowMs: deps.config.knownWindowMs ?? KNOWN_WINDOW_MS,
    now: now(),
  });
  if (limit !== "ok") {
    if (limit === "notify" && msg.sender.e164) {
      try {
        await meta.sendText(msg.sender.e164, es.tooFast().body);
      } catch (err) {
        log.warn({ err: errMsg(err), from: maskPhone(msg.sender.e164) }, "aviso de límite falló");
      }
    }
    await markEvent(deps.db, event.id, "ignored", "límite de mensajes del remitente");
    log.warn({ from: maskPhone(msg.sender.e164), limit }, "remitente por encima del límite");
    return "ignored";
  }

  const outcome = await withTenant(deps.db, resolved.tenantId, async (tx) => {
    const [tenant] = await tx
      .select()
      .from(schema.tenant)
      .where(eq(schema.tenant.id, resolved.tenantId));
    if (!tenant) throw new Error("tenant no visible en la transacción");

    // Registro del mensaje entrante (idempotente por wa_message_id).
    await tx
      .insert(schema.message)
      .values({
        tenantId: resolved.tenantId,
        phoneId: resolved.phoneId,
        direction: "in",
        waMessageId: msg.waMessageId,
        kind: msg.kind,
        // El título del botón queda como cuerpo: el historial del agente ve "Dólares" o "Guardar".
        body: msg.kind === "text" ? msg.text : msg.kind === "interactive" ? msg.replyTitle : null,
        mediaId:
          msg.kind === "audio" || msg.kind === "image" || msg.kind === "document"
            ? msg.media.id
            : null,
        webhookEventId: event.id,
      })
      .onConflictDoNothing({ target: schema.message.waMessageId });

    // ¿Ya respondimos a este evento en un intento anterior?
    const prior = await tx
      .select({ id: schema.message.id, status: schema.message.status })
      .from(schema.message)
      .where(and(eq(schema.message.webhookEventId, event.id), eq(schema.message.direction, "out")));
    if (prior.some((p) => p.status === "ok" || p.status === "sending")) {
      return "duplicate" as const;
    }

    try {
      await meta.markReadWithTyping(msg.waMessageId);
    } catch (err) {
      log.debug({ err: errMsg(err) }, "indicador de escritura falló");
    }

    const started = now();
    const today = businessDateOf(started);

    // Empleado autorizado desde el dashboard: su primer mensaje lo activa y recibe la bienvenida.
    const [phone] = await tx
      .select({ verifiedAt: schema.phoneNumber.verifiedAt, name: schema.phoneNumber.displayName })
      .from(schema.phoneNumber)
      .where(eq(schema.phoneNumber.id, resolved.phoneId));
    const welcome: Outbound[] = [];
    if (phone && !phone.verifiedAt && resolved.role === "employee") {
      await activatePhone(
        tx,
        {
          tenantId: resolved.tenantId,
          phoneId: resolved.phoneId,
          waUserId: msg.sender.waUserId,
          displayName: msg.sender.displayName,
        },
        started,
      );
      welcome.push(es.welcomeEmployee(phone.name ?? msg.sender.displayName, tenant.name));
    }

    const ack = async (out: Outbound) => {
      try {
        const sent = await sendOutbound(meta, to, out);
        await tx.insert(schema.message).values({
          tenantId: resolved.tenantId,
          phoneId: resolved.phoneId,
          direction: "out",
          kind: out.type,
          body: bodyOf(out),
          status: "ok",
          waMessageId: sent.waMessageId,
          webhookEventId: event.id,
        });
      } catch (err) {
        log.debug({ err: errMsg(err) }, "acuse falló");
      }
    };
    // Prueba gratis (07/10): al pasar sus mensajes (o la red de seguridad en dólares), sin LLM ni
    // transcripción hasta activar el plan.
    const trial =
      !tenant.deletedAt && tenant.status === "trial" ? await trialSpend(tx, tenant) : null;
    const trialCapped = trial?.reached ?? false;
    // Límite duro del plan pagado (0019): pasado el tope del mes, solo recargar o cambiar de plan.
    const cap = trialCapped ? null : await planCapStatus(tx, tenant, started);
    const ctx: RouteCtx = {
      suspended: resolved.tenantStatus === "suspended",
      deleted: tenant.deletedAt ? { purgeAfter: tenant.purgeAfter } : null,
      trialCapped,
      trialMessages: trial?.byMessages ? trial.messageCap : null,
      monthCapped: cap?.reached ? { ...cap, planName: planById(tenant.plan).name } : null,
      inTrial: tenant.status === "trial",
      neverPaid: tenant.paidUntil === null,
      tenantId: resolved.tenantId,
      tenantName: tenant.name,
      personal: tenant.businessType === "personal",
      phoneId: resolved.phoneId,
      role: resolved.role,
      defaultCurrency: (tenant.defaultExpenseCurrency as "USD" | "VES" | null) ?? null,
      vesThreshold: tenant.vesThreshold,
      bsRateMode: (tenant.bsRateMode as BsRateMode | undefined) ?? "bcv",
      today,
      inboundId: msg.waMessageId,
      ack,
      mediaFollows: (waitMs) => mediaFollows(tx, event.id, event.receivedAt, msg.sender, waitMs),
    };
    const route = await routeMessage(tx, deps, msg, ctx);
    // Guardado al instante (0023): lo que el turno dejó anotado se guarda ya, y lo que una
    // corrección reemplazó se borra. Las tarjetas salen como "guardado" con Corregir y Deshacer.
    const habitMarks: { name: string; args: unknown }[] = [];
    route.outbound = await settleTurnDrafts(
      tx,
      ctx,
      route.outbound,
      now(),
      habitMarks,
      route.toolCalls,
    );
    // Primero: la pregunta de la leyenda lee la última marca del turno.
    if (habitMarks.length) route.toolCalls = [...habitMarks, ...route.toolCalls];
    // Puntos (P4, US-414; DQ-P4-2): después de guardar los borradores del turno y de deshacer lo
    // que una corrección reemplazó, para que el +5 vea lo que quedó. Solo si el turno tocó un
    // registro; el resto lo pone al día el mantenimiento (una vez por día) y «mis puntos».
    const habitFlags = await habitSettings(tx);
    if (habitFlags.xp && (await recordsTouchedSince(tx, resolved.tenantId, started)))
      await syncPoints(tx, resolved.tenantId, started, { flags: habitFlags });

    // Aviso único al 80 % de los mensajes de la prueba, después de la respuesta (solo al dueño).
    if (
      trial &&
      !trial.reached &&
      resolved.role === "owner" &&
      route.outbound.length &&
      trial.messages * 100 >= trial.messageCap * TRIAL_WARN_PCT &&
      tenant.capWarnedMonth !== "trial"
    ) {
      route.outbound.push(
        es.trialWarning({ left: trial.messageCap - trial.messages, cap: trial.messageCap }),
      );
      await tx
        .update(schema.tenant)
        .set({ capWarnedMonth: "trial" })
        .where(eq(schema.tenant.id, resolved.tenantId));
    }
    // Aviso único al 80 % del mes, después de la respuesta (solo al dueño).
    if (cap?.warn && resolved.role === "owner" && route.outbound.length) {
      route.outbound.push(es.capWarning({ used: cap.used, cap: cap.cap, month: cap.month }));
      await tx
        .update(schema.tenant)
        .set({ capWarnedMonth: cap.month })
        .where(eq(schema.tenant.id, resolved.tenantId));
    }

    // Una respuesta = un mensaje (ADR-014): la bienvenida viaja en el mismo envío que la respuesta.
    const first = welcome[0];
    const second = route.outbound[0];
    const outbound =
      first && second
        ? [...mergeOutbound(first, second), ...route.outbound.slice(1)]
        : [...welcome, ...route.outbound];

    // 04/12: el aviso de pago verificado o no verificado que quedó pendiente (la ventana estaba
    // cerrada) va arriba de la respuesta del dueño, en el mismo mensaje (ADR-014). También con el
    // negocio suspendido: es justo cuando más importa. Si no cabe, no se marca y espera. Solo los
    // revisados hace más de 10 min: con la ventana abierta los manda el housekeeping (cada 5 min),
    // como siempre.
    if (resolved.role === "owner" && (!route.noRider || route.paymentRider)) {
      const at = outbound.findIndex((o) => o.type !== "reaction");
      const target = outbound[at];
      if (target) {
        const max = target.type === "text" ? LIMITS.textBody : LIMITS.interactiveBody;
        const body = await tx
          .transaction(async (sp) => {
            const notices = await claimNotices(
              sp,
              resolved.tenantId,
              started,
              null,
              new Date(started.getTime() - NOTICE_RIDER_AFTER_MS),
            );
            if (!notices.length) return null;
            const lines = notices
              .map((n) => paymentNoticeOutbound(n, deps.config.supportHint).body)
              .join("\n\n");
            const joined = `${lines}\n\n${target.body}`;
            // No cabe: se deshace el savepoint (no quedan marcados).
            if (joined.length > max) throw NOTICE_NO_FIT;
            return joined;
          })
          .catch((err: unknown) => {
            if (err === NOTICE_NO_FIT) return null;
            throw err;
          });
        if (body) {
          outbound[at] = { ...target, body } as Outbound;
          route.toolCalls = [{ name: PAYMENT_NOTICE_RIDER, args: {} }, ...route.toolCalls];
        }
      }
    }

    // Recordatorios vencidos sin entregar (camino c, US-306): arriba de la respuesta del dueño, en
    // el mismo mensaje. Si no caben, esperan al turno siguiente.
    if (resolved.role === "owner" && !route.noRider) {
      const at = outbound.findIndex((o) => o.type !== "reaction");
      const target = outbound[at];
      const rider = target
        ? await pendingRider(tx, {
            tenantId: resolved.tenantId,
            phoneId: resolved.phoneId,
            now: started,
          })
        : null;
      if (rider && target) {
        const body = `${rider.lines}\n\n${target.body}`;
        if (body.length <= (target.type === "text" ? LIMITS.textBody : LIMITS.interactiveBody)) {
          await rider.commit();
          outbound[at] = { ...target, body } as Outbound;
          route.toolCalls = [...rider.marks, ...route.toolCalls];
        }
      }
    }
    // Puntos (US-425): una línea pendiente (RW2, RW8…) arriba de la respuesta del dueño, debajo de
    // H53/PR-R4 y encima de H28b/H23. Nunca en las respuestas sin rider ni con la cuenta detenida;
    // una sola por respuesta; si no cabe, espera al turno siguiente.
    if (
      resolved.role === "owner" &&
      !route.noRider &&
      !route.pointsLine &&
      !ctx.trialCapped &&
      !ctx.monthCapped
    ) {
      const at = outbound.findIndex((o) => o.type !== "reaction");
      const target = outbound[at];
      const pts = target
        ? await pendingPointsLine(
            tx,
            resolved.tenantId,
            deps.config.privacyContact ?? DEFAULT_PRIVACY_CONTACT,
            started,
          )
        : null;
      if (pts && target) {
        const body = `${pts.line}\n\n${target.body}`;
        if (body.length <= (target.type === "text" ? LIMITS.textBody : LIMITS.interactiveBody)) {
          await pts.commit();
          outbound[at] = { ...target, body } as Outbound;
          route.toolCalls = [pts.mark, ...route.toolCalls];
        }
      }
    }
    // Política de privacidad nueva (US-200, H53): una vez por teléfono del dueño, arriba de todo
    // (H53, luego H28b y H23). No en las tarjetas de avisos, eraseConfirm, la cuenta suspendida
    // ni una respuesta que es solo reacción: espera la siguiente.
    if (deps.config.privacyNotice && resolved.role === "owner" && !route.noRider) {
      const at = outbound.findIndex((o) => o.type !== "reaction");
      const target = outbound[at];
      if (target && !(await sentPrivacyNotice(tx, resolved.phoneId))) {
        const body = `${es.privacyNoticeLine(deps.config.dashboardUrl)}\n\n${target.body}`;
        if (body.length <= (target.type === "text" ? LIMITS.textBody : LIMITS.interactiveBody)) {
          outbound[at] = { ...target, body } as Outbound;
          route.toolCalls = [{ name: PRIVACY_NOTICE, args: {} }, ...route.toolCalls];
        }
      }
    }
    // PR-R4, corte P4-A (US-428): una vez por teléfono del dueño, con el mismo patrón que H53 y
    // nunca en la misma respuesta que H53 (una línea de política por respuesta).
    // Con P4-B, el PR-R4 completo (marca `privacy_notice_p4b`) reemplaza al corte de P4-A.
    const p4Marker = deps.config.privacyNoticeP4b
      ? PRIVACY_NOTICE_P4B
      : deps.config.privacyNoticeP4
        ? PRIVACY_NOTICE_P4
        : null;
    if (
      p4Marker &&
      resolved.role === "owner" &&
      !route.noRider &&
      !route.toolCalls.some((c) => c.name === PRIVACY_NOTICE)
    ) {
      const at = outbound.findIndex((o) => o.type !== "reaction");
      const target = outbound[at];
      if (target && !(await sentPrivacyNotice(tx, resolved.phoneId, p4Marker))) {
        const line =
          p4Marker === PRIVACY_NOTICE_P4B
            ? es.privacyNoticeP4b(deps.config.dashboardUrl)
            : es.privacyNoticeP4(deps.config.dashboardUrl);
        const body = `${line}\n\n${target.body}`;
        if (body.length <= (target.type === "text" ? LIMITS.textBody : LIMITS.interactiveBody)) {
          outbound[at] = { ...target, body } as Outbound;
          route.toolCalls = [{ name: p4Marker, args: {} }, ...route.toolCalls];
        }
      }
    }
    // Prueba extendida desde /admin o por el ajuste a 31 días (beta): el aviso va una vez, arriba de
    // la respuesta y sin mensaje aparte. Si no cabe en el cuerpo, espera al turno siguiente. Nunca
    // sobre una prueba agotada: diría "sigue anotando" encima de "no puedo registrar" (trial-31 T4).
    const extension =
      resolved.role === "owner" && tenant.status === "trial" && !tenant.deletedAt && !trialCapped
        ? await pendingTrialExtension(tx, tenant, started)
        : null;
    const at = outbound.findIndex((o) => o.type !== "reaction");
    const target = outbound[at];
    if (extension && target) {
      const body = `${es.trialExtended({ days: extension.days, endsOn: businessDateOf(extension.endsAt), used: Math.min(trial?.messages ?? 0, trial?.messageCap ?? TRIAL_MESSAGES), cap: trial?.messageCap ?? TRIAL_MESSAGES })}\n\n${target.body}`;
      if (body.length <= (target.type === "text" ? LIMITS.textBody : LIMITS.interactiveBody)) {
        outbound[at] = { ...target, body } as Outbound;
        // Primero, para no tapar la última marca del turno (la leyenda la lee al final).
        route.toolCalls = [
          { name: TRIAL_EXTENDED, args: { until: extension.endsAt.toISOString() } },
          ...route.toolCalls,
        ];
      }
    }
    // Invitación a instalar (A-0059): una vez, en los días 1–2 desde el registro, al final de la
    // respuesta al dueño. Nunca encima de E3, de un pago ni de un error: espera el siguiente toque.
    if (
      resolved.role === "owner" &&
      !route.noRider &&
      !ctx.trialCapped &&
      !ctx.monthCapped &&
      !route.toolCalls.some(
        (c) => c.name === REENGAGE_ASK_MARK || c.name === PAYMENT_NOTICE_RIDER,
      ) &&
      !outbound.some((o) => INSTALL_SKIP_BODIES().includes(o.body)) &&
      // Un turno de pago (renovar, recargar, la referencia o la captura): espera el siguiente.
      !(msg.kind === "interactive"
        ? /^(renew|renewref|renewproof|recharge):/.test(msg.replyId)
        : msg.kind === "text" && (RENEW_WORDS.test(msg.text) || RECHARGE_WORDS.test(msg.text)))
    ) {
      const last = outbound.findLastIndex((o) => o.type !== "reaction");
      const target = outbound[last];
      const withInvite = target ? withInstallInvite(target) : null;
      if (
        withInvite &&
        (await installInviteDue(tx, ctx, started)) &&
        !(await paymentTouched(tx, ctx, started))
      ) {
        outbound[last] = withInvite;
        route.toolCalls = [
          ...route.toolCalls,
          { name: INSTALL_INVITE_MARK, args: { via: "reply" } },
        ];
      }
    }
    for (const [i, out] of outbound.entries()) {
      // El costo y los tokens del turno van solo en la primera burbuja (BUG-1, jpsoftwaredev#24):
      // copiados en cada una, un turno de 2 burbujas contaba doble en el tope de la prueba, el
      // uso del mes y /admin. Las marcas sí van en todas: el turno siguiente lee la última.
      const lead = i === 0;
      const [row] = await tx
        .insert(schema.message)
        .values({
          tenantId: resolved.tenantId,
          phoneId: resolved.phoneId,
          direction: "out",
          kind: out.type,
          body: bodyOf(out),
          status: "sending",
          webhookEventId: event.id,
          toolCalls: route.toolCalls.length ? route.toolCalls : null,
          tokensIn: (lead && route.tokensIn) || null,
          tokensOut: (lead && route.tokensOut) || null,
          costUsd: lead ? route.costUsd : null,
          latencyMs: now().getTime() - started.getTime(),
        })
        .returning({ id: schema.message.id });
      if (!row) throw new Error("no se pudo registrar el mensaje saliente");
      try {
        const sent = await sendOutbound(meta, to, out);
        await tx
          .update(schema.message)
          .set({ status: "ok", waMessageId: sent.waMessageId })
          .where(eq(schema.message.id, row.id));
      } catch (err) {
        if (err instanceof MetaApiError) {
          // Meta respondió: sabemos que no se entregó. Marcar failed permite reintentar sin duplicar.
          // Por la clave (190), con su marca: no cuenta para `failed_recent` (30/11).
          await tx
            .update(schema.message)
            .set(failedSendSet(err))
            .where(eq(schema.message.id, row.id));
          if (!err.retryable) {
            log.warn(
              { status: err.status, code: err.code, to: maskPhone(to) },
              "Meta rechazó el envío",
            );
            continue;
          }
          // 429/5xx: no se entregó; deshacer y reintentar el turno es seguro.
          throw err;
        }
        if (err instanceof LimitError) {
          // No salió (se valida antes de enviar) y reintentar daría lo mismo: se registra y sigue.
          await tx
            .update(schema.message)
            .set({ status: "failed" })
            .where(eq(schema.message.id, row.id));
          log.error(
            { err: err.message, to: maskPhone(to) },
            "mensaje fuera de los límites de Meta",
          );
          continue;
        }
        // Red o tiempo agotado: no se sabe si Meta lo entregó. Deshacer el turno y reintentarlo
        // podía guardar dos veces lo confirmado y mandar dos "✅ Guardado"; se confirma lo hecho.
        await tx
          .update(schema.message)
          .set({ status: "unknown" })
          .where(eq(schema.message.id, row.id));
        log.warn({ err: errMsg(err), to: maskPhone(to) }, "envío sin confirmación de Meta");
      }
    }
    return "done" as const;
  });

  if (outcome === "duplicate") {
    await markEvent(deps.db, event.id, "done", null);
    log.info({ waMessageId: msg.waMessageId }, "ya respondido; se cierra el job");
    return "duplicate";
  }
  await markEvent(deps.db, event.id, "done", null);
  return "done";
}

/**
 * Un mensaje de alguien sin cuenta, dentro del registro por WhatsApp (0018). No se guarda en
 * `message` (no hay negocio todavía): lo respondido vive en `app.signup`.
 */
async function handleSignupMessage(
  deps: ProcessDeps,
  meta: MetaClient,
  msg: InboundMessage,
  e164: string,
  eventId: string,
  log: Logger,
  now: () => Date,
): Promise<ProcessOutcome> {
  const limit = await checkKnownLimit(deps.db, e164, {
    max: deps.config.knownMax ?? KNOWN_MAX,
    windowMs: deps.config.knownWindowMs ?? KNOWN_WINDOW_MS,
    now: now(),
  });
  if (limit !== "ok") {
    if (limit === "notify") {
      try {
        await meta.sendText(e164, es.tooFast().body);
      } catch (err) {
        log.warn({ err: errMsg(err), from: maskPhone(e164) }, "aviso de límite falló");
      }
    }
    await markEvent(deps.db, eventId, "ignored", "registro: límite de mensajes");
    return "ignored";
  }
  try {
    await meta.markReadWithTyping(msg.waMessageId);
  } catch (err) {
    log.debug({ err: errMsg(err) }, "indicador de escritura falló");
  }
  const text = msg.kind === "text" ? msg.text.slice(0, deps.config.maxTextLength) : null;
  const replyId = msg.kind === "interactive" ? msg.replyId : null;
  const result = await handleSignup(
    deps.db,
    {
      e164,
      waUserId: msg.sender.waUserId,
      profileName: msg.sender.displayName,
      text,
      replyId,
    },
    {
      dashboardUrl: deps.config.dashboardUrl,
      ...(deps.config.signupFastNumbers ? { fastNumbers: deps.config.signupFastNumbers } : {}),
    },
    now(),
  );
  let sends = 0;
  let lastOk = false;
  for (const out of result.outbound) {
    lastOk = false;
    try {
      await sendOutbound(meta, e164, out);
      if (out.type !== "reaction") sends += 1;
      lastOk = true;
    } catch (err) {
      log.warn({ err: errMsg(err), from: maskPhone(e164) }, "registro: no se pudo responder");
    }
  }
  // Ritmo diario v2: el aviso único y E3-reg cuentan como vistos solo si el mensaje final salió.
  const shown = result.cadenceShown;
  if (shown && lastOk)
    try {
      await recordSignupShown(deps.db, shown, shown, now());
    } catch (err) {
      log.warn({ err: errMsg(err) }, "registro: aviso del ritmo diario");
    }
  // F01 «Fíjame» (A-0057): justo después del último mensaje del registro, una vez por negocio.
  if (result.created && lastOk)
    try {
      await sendPinVideo(deps.db, meta, deps.pinVideo, result.created, e164, now(), log);
    } catch (err) {
      log.warn({ err: errMsg(err) }, "registro: F01");
    }
  // Contadores (US-SR-10): los envíos del registro no van a `message` y sí al cupo de Meta.
  try {
    const ev = result.rescueEvent;
    await bumpSignupCounts(deps.db, now(), {
      sends,
      ...(ev
        ? ev.kind === "stop_word"
          ? { stop_word: 1 }
          : { [`${ev.kind === "resume" ? "resume" : "stop"}:${ev.via}`]: 1 }
        : {}),
    });
  } catch (err) {
    log.warn({ err: errMsg(err) }, "registro: contadores");
  }
  await markEvent(deps.db, eventId, "done", `registro: ${result.step}`);
  log.info(
    { from: maskPhone(e164), step: result.step, created: Boolean(result.created) },
    "registro por WhatsApp",
  );
  return "done";
}

/**
 * Número del dueño en `pending` (US-A2): solo se acepta el código de 6 dígitos del dashboard. No se
 * guarda el contenido del mensaje ni se usa el LLM. Mismo límite de respuestas que un desconocido.
 */
async function handlePendingOwner(
  deps: ProcessDeps,
  meta: MetaClient,
  msg: InboundMessage,
  resolved: ResolvedSender,
  eventId: string,
  log: Logger,
  now: () => Date,
): Promise<ProcessOutcome> {
  const to = msg.sender.e164;
  const nowTs = now();
  const key = to ?? msg.sender.waUserId ?? msg.waMessageId;
  const allowed = await allowUnknownReply(deps.db, key, {
    max: deps.config.unknownReplyMax,
    windowMs: deps.config.unknownReplyWindowMs,
    now: nowTs,
  });
  const registerUrl = `${deps.config.dashboardUrl}/registro`;
  const outcome = await withTenant(deps.db, resolved.tenantId, async (tx) => {
    const code = msg.kind === "text" ? CODE_RE.exec(msg.text)?.[1] : undefined;
    if (!code) return { reply: es.askCode(registerUrl), note: "pendiente: sin código" };
    const result = await verifyCode(
      tx,
      {
        tenantId: resolved.tenantId,
        phoneId: resolved.phoneId,
        waUserId: msg.sender.waUserId,
        displayName: msg.sender.displayName,
      },
      code,
      nowTs,
    );
    if (result === "mismatch")
      return { reply: es.codeMismatch(), note: "pendiente: código incorrecto" };
    if (result === "expired")
      return { reply: es.codeExpired(registerUrl), note: "pendiente: código vencido" };
    // Seguridad F1: la invitación escrita en /registro se une recién ahora, con el número del
    // dueño ya probado desde WhatsApp. El código se borra antes (V-2); si la unión falla (punto de
    // guardado), el número queda vinculado y el código no vuelve.
    const pendingRef = await takePendingRef(tx, resolved.tenantId);
    if (pendingRef)
      await tx
        .transaction((sp) => attachPendingRef(sp, resolved.tenantId, pendingRef, nowTs))
        .catch((err) => log.warn({ err: errMsg(err) }, "registro web: invitación"));
    const [tenant] = await tx
      .select({ name: schema.tenant.name, businessType: schema.tenant.businessType })
      .from(schema.tenant)
      .where(eq(schema.tenant.id, resolved.tenantId));
    const rate = await getRateInfo(tx, businessDateOf(nowTs));
    return {
      reply: es.welcomeOwner(
        tenant?.name ?? "tu negocio",
        deps.config.assistantName,
        rate,
        tenant?.businessType === "personal",
      ),
      note: null,
    };
  });
  if (to && (allowed || outcome.note === null)) {
    try {
      await sendOutbound(meta, to, outcome.reply);
    } catch (err) {
      log.warn(
        { err: errMsg(err), from: maskPhone(to) },
        "no se pudo responder al número pendiente",
      );
    }
  }
  await markEvent(deps.db, eventId, outcome.note ? "ignored" : "done", outcome.note);
  log.info({ from: maskPhone(to), verified: outcome.note === null }, "mensaje de número pendiente");
  return outcome.note ? "ignored" : "done";
}

type RouteCtx = {
  /** Negocio suspendido: solo se atiende la renovación del plan, sin LLM. */
  suspended: boolean;
  /** Prueba gratis que llegó a su tope de gasto: igual que suspendido, con su propio aviso. */
  trialCapped?: boolean;
  /** Mensajes que incluye la prueba (para el aviso). */
  trialMessages?: number | null;
  /** Plan pagado que pasó sus mensajes del mes (0019): recargar o cambiar de plan. */
  monthCapped?: (CapStatus & { planName: string }) | null;
  /** En la prueba gratis: "recargar" ofrece activar el plan, no una recarga. */
  inTrial?: boolean;
  /** Nunca pagó: si está suspendido es porque terminó la prueba (y se le muestran los precios). */
  neverPaid?: boolean;
  /** En la papelera (0017): solo "recuperar mi cuenta"; lo demás, cuándo se borra. */
  deleted?: { purgeAfter: Date | null } | null;
  tenantId: string;
  tenantName: string;
  /** Cuenta personal (no un negocio): lo que entra son ingresos por fuente, no ventas (19/10). */
  personal?: boolean;
  phoneId: string;
  role: "owner" | "employee";
  defaultCurrency: "USD" | "VES" | null;
  vesThreshold: string;
  /** De dónde sale la tasa de los gastos en Bs (0012). */
  bsRateMode?: BsRateMode;
  today: ReturnType<typeof businessDateOf>;
  /** wa_message_id del mensaje entrante, para reaccionar sobre él. */
  inboundId: string;
  /** Envía y registra un acuse antes de terminar la ruta (reacción 🎧 mientras se transcribe). */
  ack: (out: Outbound) => Promise<void>;
  /** true si llega una foto o un PDF del mismo remitente antes de `waitMs`. */
  mediaFollows?: (waitMs: number) => Promise<boolean>;
};

type RouteResult = {
  outbound: Outbound[];
  /**
   * Respuesta que no lleva los recordatorios pendientes (camino c, US-306): las tarjetas de avisos
   * y sus respuestas, la cuenta suspendida o sin mensajes, la papelera.
   */
  noRider?: boolean;
  /** 04/12: el aviso de pago pendiente va aunque `noRider` (negocio suspendido). */
  paymentRider?: boolean;
  /** Ya es una línea de puntos (RW3-B): no lleva otra encima (una por respuesta, US-425). */
  pointsLine?: boolean;
  toolCalls: { name: string; args: unknown }[];
  tokensIn: number;
  tokensOut: number;
  costUsd: string | null;
};

const none = (outbound: Outbound[]): RouteResult => ({
  outbound,
  toolCalls: [],
  tokensIn: 0,
  tokensOut: 0,
  costUsd: null,
});

function renewCtx(deps: ProcessDeps, ctx: RouteCtx): RenewChatCtx {
  return {
    tenantId: ctx.tenantId,
    phoneId: ctx.phoneId,
    now: (deps.now ?? (() => new Date()))(),
    dest: deps.config.paymentDest ?? {},
    supportHint: deps.config.supportHint,
  };
}

/**
 * Negocio suspendido (solo llega el dueño): renovar sí, todo lo demás responde "tu plan venció".
 * Sin LLM: botones de renovación, la referencia del pago y palabras como "renovar" o "pagar".
 * Con la prueba en su tope (0016) es igual, con el aviso de la prueba: una vez al día por número
 * (cada respuesta también cuesta) y a los empleados solo "avísale al dueño".
 */
async function routeSuspended(
  tx: Tx,
  deps: ProcessDeps,
  msg: InboundMessage,
  ctx: RouteCtx,
): Promise<RouteResult> {
  if (ctx.monthCapped) {
    const capped = ctx.monthCapped;
    const notice = async (out: Outbound): Promise<RouteResult> =>
      (await markSentSince(
        tx,
        ctx.phoneId,
        MONTH_CAP,
        new Date(renewCtx(deps, ctx).now.getTime() - DAY_MS),
      ))
        ? none([])
        : { ...none([out]), toolCalls: [{ name: MONTH_CAP, args: {} }] };
    if (ctx.role !== "owner") return notice(es.monthLimitEmployee(ctx.tenantName));
    const routed = await routeRenewOnly(tx, deps, msg, ctx);
    return (
      routed ??
      notice(
        es.monthLimit({
          planName: capped.planName,
          cap: capped.cap,
          month: capped.month,
          recharges: RECHARGES,
        }),
      )
    );
  }
  if (ctx.trialCapped) {
    const notice = async (out: Outbound): Promise<RouteResult> =>
      (await markSentSince(
        tx,
        ctx.phoneId,
        TRIAL_CAP,
        new Date(renewCtx(deps, ctx).now.getTime() - DAY_MS),
      ))
        ? none([])
        : { ...none([out]), toolCalls: [{ name: TRIAL_CAP, args: {} }] };
    if (ctx.role !== "owner") return notice(es.trialLimitEmployee(ctx.tenantName));
    const routed = await routeRenewOnly(tx, deps, msg, ctx);
    return routed ?? notice(es.trialLimit(deps.config.supportHint, ctx.trialMessages ?? null));
  }
  const routed = await routeRenewOnly(tx, deps, msg, ctx);
  if (routed) return routed;
  // Terminó la prueba sin pagar: el aviso va con los precios y los botones para pagar.
  if (ctx.neverPaid) {
    const offer = await renewOfferReply(tx, renewCtx(deps, ctx));
    return none([{ ...offer, body: `${es.trialOver()}\n\n${offer.body}` } as Outbound]);
  }
  return none([es.planExpired(deps.config.supportHint)]);
}

/** Marca, en el saliente, del aviso de "la prueba llegó a su límite". */
const TRIAL_CAP = "trial_cap";
/** Marca del aviso "llegaste a los mensajes de tu plan este mes" (0019). */
const MONTH_CAP = "month_cap";
const DAY_MS = 24 * 60 * 60 * 1000;

/** "Hoy no gasté nada" (hábitos US-106): anota el día y responde una sola vez, con la racha. */
async function noSpend(
  tx: Tx,
  deps: ProcessDeps,
  ctx: RouteCtx,
  via: "word" | "button" | "answer",
): Promise<RouteResult> {
  const now = (deps.now ?? (() => new Date()))();
  const r = await markNoSpend(tx, { tenantId: ctx.tenantId, phoneId: ctx.phoneId, now });
  if (r.kind === "already_recorded") return none([es.noSpendReply({ kind: "already_recorded" })]);
  const reply =
    r.kind === "already_marked"
      ? es.noSpendReply({ kind: "already_marked", current: r.streak.current })
      : es.noSpendReply({
          kind: "marked",
          personal: !!ctx.personal,
          current: r.streak.current,
          bestBefore: r.streak.bestBefore,
          previous: r.streak.previous,
        });
  return {
    ...none([reply]),
    toolCalls: [{ name: "habit_no_spend", args: { n: r.streak.current, via } }],
  };
}

/**
 * La línea de racha para la tarjeta que se acaba de guardar (hábitos US-102), si toca: interruptor
 * `streakLine` encendido, 2 días o más (o el primer día tras cortarse una de 3 o más, H4) y sin línea
 * de racha hoy en este teléfono.
 */
async function streakLineFor(
  tx: Tx,
  ctx: RouteCtx,
  now: Date,
): Promise<{ text: string; args: { n: number; milestone?: number; restart?: true } } | null> {
  if (!(await habitSettings(tx)).streakLine) return null;
  if (await streakShownToday(tx, ctx.phoneId, now)) return null;
  const s = await streakFor(tx, ctx.tenantId, now);
  const text = es.streakLine({
    current: s.current,
    bestBefore: s.bestBefore,
    firstTime: !(await streakLineEverShown(tx, ctx.tenantId)),
    previous: s.previous,
  });
  if (!text) return null;
  const milestone = [7, 30, 100, 365].includes(s.current) ? { milestone: s.current } : {};
  const restart = s.current === 1 ? { restart: true as const } : {};
  return { text, args: { n: s.current, ...milestone, ...restart } };
}

/** Marca de la oferta del aviso de las 8 pm en la tarjeta (US-206). */
const NUDGE_OFFER = "habit_optin_offer";

/**
 * ¿Esta tarjeta del dueño puede llevar la oferta del aviso (US-206)? La racha entre 3 y 7 días,
 * los interruptores `nudge` y `prefs`, nada aceptado ni apagado en el teléfono y la oferta nunca
 * vista. Devuelve la racha, o null si no toca.
 */
async function nudgeOfferFor(tx: Tx, ctx: RouteCtx, now: Date): Promise<number | null> {
  const flags = await habitSettings(tx);
  // Con el mensaje de las 8 pm para todos (05/11) no hay nada que ofrecer.
  if (!flags.nudge || !flags.prefs || flags.dailyClose) return null;
  const p = await prefState(tx, ctx.phoneId, ctx.tenantId);
  if (p.nudgeOptInAt || p.nudgeOffAt || p.unsolicitedOffAt || p.tagged || p.prefPending)
    return null;
  const s = await streakFor(tx, ctx.tenantId, now);
  if (s.current < 3 || s.current > 7) return null;
  if (await markSentSince(tx, ctx.phoneId, NUDGE_OFFER, new Date(0))) return null;
  return s.current;
}

/**
 * Retención E3 (agencia 19/11 §3.1, A-0051): si la pregunta no cabe en la tarjeta del primer
 * movimiento, va en la próxima que quepa dentro de 48 h.
 */
export const REENGAGE_ASK_WINDOW_MS = 48 * 3_600_000;

/** ¿El primer movimiento cayó de 20:26 a 07:59 de Caracas? (E3-n). */
const askAtNight = (at: Date) => {
  const c = new Date(at.getTime() - 4 * 3_600_000);
  const m = c.getUTCHours() * 60 + c.getUTCMinutes();
  return m < 8 * 60 || m > 20 * 60 + 25;
};

/**
 * ¿Qué pregunta de E3 puede llevar esta tarjeta del dueño? Con `reengageAsk` (y `nudge` y
 * `prefs`), sin respuesta a ninguna pregunta y sin nada apagado ni pendiente:
 * - E3 / E3-n: el primer movimiento del negocio (gasto o ingreso) fue hace 48 h o menos y todavía
 *   no se le mostró. E3-n si ese movimiento fue de noche.
 * - E3-r: una sola vez, a quien ya anotó y no contestó; no mientras siga la pregunta anterior
 *   (E3 o E3-t de las últimas 48 h).
 * null si no toca. Nunca un mensaje aparte: solo como renglón de la tarjeta.
 */
async function reengageAskFor(tx: Tx, ctx: RouteCtx, now: Date): Promise<es.ReengageAskId | null> {
  if (ctx.role !== "owner") return null;
  if (!reengageOn(await habitSettings(tx))) return null;
  const p = await prefState(tx, ctx.phoneId, ctx.tenantId);
  if (
    p.reengageOptInAt ||
    p.reengageDeclinedAt ||
    p.nudgeOffAt ||
    p.unsolicitedOffAt ||
    p.tagged ||
    p.prefPending
  )
    return null;
  const [first] = await tx
    .select({ at: sql<Date>`min(${schema.movement.createdAt})` })
    .from(schema.movement)
    .where(eq(schema.movement.tenantId, ctx.tenantId));
  const firstAt = first?.at ? new Date(first.at) : null;
  if (!firstAt) return null;
  const m = schema.message;
  const asks = await tx
    .select({ at: m.createdAt, toolCalls: m.toolCalls })
    .from(m)
    .where(
      and(
        eq(m.phoneId, ctx.phoneId),
        eq(m.direction, "out"),
        inArray(m.status, ["ok", "unknown", "sending"]),
        sql`(${m.toolCalls} @> ${JSON.stringify([{ name: REENGAGE_ASK_MARK }])}::jsonb
             or ${m.toolCalls} @> ${JSON.stringify([{ name: REASK_TEMPLATE_MARK }])}::jsonb)`,
      ),
    );
  const variant = (tc: unknown) =>
    ((tc ?? []) as { name?: string; args?: { v?: string } }[]).find(
      (c) => c.name === REENGAGE_ASK_MARK,
    )?.args?.v ?? null;
  const firstAsks = asks.filter((a) => {
    const v = variant(a.toolCalls);
    return v === "E3" || v === "E3-n";
  });
  if (!firstAsks.length && now.getTime() - firstAt.getTime() <= REENGAGE_ASK_WINDOW_MS)
    return askAtNight(firstAt) ? "E3-n" : "E3";
  if (asks.some((a) => variant(a.toolCalls) === "E3-r")) return null;
  // Sin encimar preguntas: E3 (o la plantilla E3-t) de las últimas 48 h sigue abierta.
  const lastAsk = Math.max(0, ...asks.map((a) => a.at.getTime()));
  if (now.getTime() - lastAsk < REENGAGE_ASK_WINDOW_MS) return null;
  return "E3-r";
}

/** Marca del aviso "renové tu prueba" (beta, 20/10). */
const TRIAL_EXTENDED = "trial_extended";

const ExtendAudit = z.object({ trialEndsAt: z.string().nullable() }).passthrough();

/**
 * La extensión de la prueba que el dueño todavía no vio: los días sumados y el nuevo fin. Solo la
 * última, si su fin sigue siendo el de la prueba y está por delante, y si no hay un saliente con la
 * marca después de ella.
 */
async function pendingTrialExtension(
  tx: Tx,
  tenant: { id: string; trialEndsAt: Date | null },
  now: Date,
): Promise<{ days: number; endsAt: Date } | null> {
  const endsAt = tenant.trialEndsAt;
  if (!endsAt || endsAt.getTime() <= now.getTime()) return null;
  const a = schema.auditLog;
  const [last] = await tx
    .select({ before: a.before, after: a.after, createdAt: a.createdAt })
    .from(a)
    .where(and(eq(a.tenantId, tenant.id), eq(a.entity, "tenant"), eq(a.action, "extend")))
    .orderBy(desc(a.createdAt))
    .limit(1);
  if (!last) return null;
  const after = ExtendAudit.safeParse(last.after);
  const before = ExtendAudit.safeParse(last.before);
  if (!after.success || !after.data.trialEndsAt) return null;
  const until = new Date(after.data.trialEndsAt).getTime();
  if (Math.abs(until - endsAt.getTime()) > 1000) return null;
  const from = Math.max(
    last.createdAt.getTime(),
    before.success && before.data.trialEndsAt ? new Date(before.data.trialEndsAt).getTime() : 0,
  );
  const days = Math.round((until - from) / DAY_MS);
  if (days < 1) return null;
  const [seen] = await tx
    .select({ id: schema.message.id })
    .from(schema.message)
    .where(
      and(
        eq(schema.message.tenantId, tenant.id),
        eq(schema.message.direction, "out"),
        gt(schema.message.createdAt, last.createdAt),
        sql`${schema.message.toolCalls} @> ${JSON.stringify([{ name: TRIAL_EXTENDED }])}::jsonb`,
      ),
    )
    .limit(1);
  return seen ? null : { days, endsAt };
}

/** ¿Este número recibió, desde `since`, un saliente con la marca `name` en `tool_calls`? */
async function markSentSince(tx: Tx, phoneId: string, name: string, since: Date): Promise<boolean> {
  const [hit] = await tx
    .select({ id: schema.message.id })
    .from(schema.message)
    .where(
      and(
        eq(schema.message.phoneId, phoneId),
        eq(schema.message.direction, "out"),
        gt(schema.message.createdAt, since),
        sql`${schema.message.toolCalls} @> ${JSON.stringify([{ name }])}::jsonb`,
      ),
    )
    .limit(1);
  return !!hit;
}

const DEFAULT_PRIVACY_CONTACT = "privacidad@caja.jpsoftwaredev.com";

/** "eliminar mi cuenta" y parecidas, como mensaje completo (no "borrar mi cuenta Zelle"). */
export const ERASE_WORDS =
  /^\s*(?:quiero\s+)?(?:eliminar|borrar)\s+(?:mi\s+cuenta|mis\s+datos|mi\s+negocio)\s*[.!]*\s*$/i;
const ERASE_PROMPT = "erase_prompt";
const ERASE_WINDOW_MS = 10 * 60_000;

/**
 * Eliminar la cuenta por WhatsApp (0017, lo promete /eliminar-datos): solo el dueño, con
 * confirmación por botón dentro de 10 minutos. Funciona también con el plan vencido o la prueba en
 * su tope. Sin LLM.
 */
async function routeErase(
  tx: Tx,
  deps: ProcessDeps,
  msg: InboundMessage,
  ctx: RouteCtx,
): Promise<RouteResult | null> {
  const asked = msg.kind === "text" && ERASE_WORDS.test(msg.text);
  const parsed = msg.kind === "interactive" ? parseReplyId(msg.replyId) : null;
  if (!asked && parsed?.kind !== "erase") return null;
  if (ctx.role !== "owner") return none([es.eraseOwnerOnly()]);
  const dashboard = deps.config.dashboardUrl;
  if (asked)
    return {
      ...none([es.eraseConfirm(ctx.tenantName, dashboard)]),
      toolCalls: [{ name: ERASE_PROMPT, args: {} }],
    };
  if (parsed?.kind === "erase" && parsed.answer === "no") return none([es.eraseCancelled()]);
  const now = (deps.now ?? (() => new Date()))();
  const since = new Date(now.getTime() - ERASE_WINDOW_MS);
  if (!(await markSentSince(tx, ctx.phoneId, ERASE_PROMPT, since)))
    return none([es.eraseExpired()]);
  const purgeAfter = await requestDeletion(tx, {
    tenantId: ctx.tenantId,
    reason: "owner",
    actor: { type: "phone", id: ctx.phoneId },
    channel: "whatsapp",
    now,
  });
  return none([es.deletionScheduled(ctx.tenantName, purgeAfter)]);
}

/** "recuperar mi cuenta" y parecidas, como mensaje completo. */
export const RESTORE_WORDS =
  /^\s*(?:quiero\s+)?(?:recuperar|restaurar|reactivar)\s+(?:mi\s+cuenta|mis\s+datos|mi\s+negocio)\s*[.!]*\s*$/i;
const DELETION_NOTICE = "deletion_pending";

/**
 * Negocio en la papelera (0017; solo llega el dueño): "recuperar mi cuenta" lo saca; cualquier otra
 * cosa recibe una vez al día cuándo se borra. Sin LLM.
 */
async function routeDeleted(
  tx: Tx,
  deps: ProcessDeps,
  msg: InboundMessage,
  ctx: RouteCtx,
  deleted: { purgeAfter: Date | null },
): Promise<RouteResult> {
  const now = (deps.now ?? (() => new Date()))();
  if (msg.kind === "text" && RESTORE_WORDS.test(msg.text)) {
    await restoreTenant(tx, {
      tenantId: ctx.tenantId,
      actor: { type: "phone", id: ctx.phoneId },
      channel: "whatsapp",
      now,
    });
    const [t] = await tx
      .select({ status: schema.tenant.status })
      .from(schema.tenant)
      .where(eq(schema.tenant.id, ctx.tenantId));
    return none([es.tenantRestored(ctx.tenantName, t?.status === "suspended")]);
  }
  if (await markSentSince(tx, ctx.phoneId, DELETION_NOTICE, new Date(now.getTime() - DAY_MS)))
    return none([]);
  return {
    ...none([es.deletionPending(ctx.tenantName, deleted.purgeAfter)]),
    toolCalls: [{ name: DELETION_NOTICE, args: {} }],
  };
}

/** Renovación sin LLM (botones, referencia del pago, "renovar"); null si el mensaje no es eso. */
async function routeRenewOnly(
  tx: Tx,
  deps: ProcessDeps,
  msg: InboundMessage,
  ctx: RouteCtx,
): Promise<RouteResult | null> {
  const c = renewCtx(deps, ctx);
  if (msg.kind === "interactive") {
    const parsed = parseReplyId(msg.replyId);
    if (
      parsed.kind === "renew" ||
      parsed.kind === "renew_ref" ||
      parsed.kind === "renew_proof" ||
      parsed.kind === "recharge"
    )
      return routeInteractive(tx, deps, msg.replyId, ctx);
  }
  // 04/12: la captura del comprobante con la intención de pago abierta (negocio suspendido).
  if (
    (msg.kind === "image" || msg.kind === "document") &&
    ctx.role === "owner" &&
    (await currentRenewIntent(tx, ctx.phoneId, c.now))
  ) {
    const image = msg.kind === "image" ? msg : documentAsImage(msg);
    const r = image ? await handleImage(tx, deps, ctx, image, { proofOnly: true }) : null;
    if (r) return r;
  }
  if (msg.kind === "text") {
    const open = await currentRenewIntent(tx, ctx.phoneId, c.now);
    const reference = extractReference(msg.text, open !== null);
    if (reference) return none([await renewReferenceReply(tx, c, reference)]);
    if (RECHARGE_WORDS.test(msg.text) && ctx.role === "owner")
      return none([
        ctx.trialCapped || ctx.inTrial ? await renewOfferReply(tx, c) : rechargeOfferReply(c),
      ]);
    if (RENEW_WORDS.test(msg.text)) return none([await renewOfferReply(tx, c)]);
  }
  return null;
}

async function routeMessage(
  tx: Tx,
  deps: ProcessDeps,
  msg: InboundMessage,
  ctx: RouteCtx,
): Promise<RouteResult> {
  if (ctx.deleted)
    return { ...(await routeDeleted(tx, deps, msg, ctx, ctx.deleted)), noRider: true };
  const erase = await routeErase(tx, deps, msg, ctx);
  // eraseConfirm no lleva líneas encima (H53, H23).
  if (erase) return { ...erase, noRider: true };
  // Apagar y encender avisos (hábitos US-204, US-211): antes de la cuenta suspendida o sin
  // mensajes, para que un «no me escribas» siempre funcione. Sin la IA.
  const prefCtx = {
    tenantId: ctx.tenantId,
    phoneId: ctx.phoneId,
    role: ctx.role === "owner" ? ("owner" as const) : ("employee" as const),
    held: Boolean(ctx.suspended || ctx.trialCapped || ctx.monthCapped),
    privacyContact: deps.config.privacyContact ?? DEFAULT_PRIVACY_CONTACT,
    now: (deps.now ?? (() => new Date()))(),
    inboundId: ctx.inboundId,
    // E1 y E3-t: el toque de una plantilla trae el id del mensaje de Rocco al que responde.
    replyTo: msg.replyTo,
  };
  const prefs = await routePrefs(tx, prefCtx, {
    // Un «No me escribas» viejo del recordatorio del registro (US-SR-04) vale como la frase.
    text:
      msg.kind === "text"
        ? msg.text
        : msg.kind === "interactive" && msg.replyId === "signup:stop"
          ? "no me escribas"
          : null,
    replyId: msg.kind === "interactive" ? msg.replyId : null,
  });
  if (prefs) return { ...none(prefs.outbound), toolCalls: prefs.toolCalls, noRider: true };
  // Botones de un recordatorio (hábitos P3): también con la cuenta suspendida, para que Borrar
  // siempre funcione. Sin la IA.
  if (msg.kind === "interactive") {
    const tap = await routeReminderTap(tx, deps, msg.replyId, ctx);
    if (tap) return tap;
  }
  if (ctx.suspended || ctx.trialCapped || ctx.monthCapped)
    return { ...(await routeSuspended(tx, deps, msg, ctx)), noRider: true, paymentRider: true };
  // «Anotar: …» y «Cobré: …» de los botones de la casita (A-0060): sin el prefijo, el camino de
  // siempre. Solo el prefijo: Rocco pregunta, sin registrar.
  const panel = msg.kind === "text" ? parsePanelPrefix(msg.text) : null;
  if (panel && msg.kind === "text") {
    if (!panel.rest) return none([es.panelPrefixAsk(panel.kind)]);
    msg = { ...msg, text: panel.rest };
  }
  switch (msg.kind) {
    case "interactive":
      return routeInteractive(tx, deps, msg.replyId, ctx);
    case "text": {
      // Código del panel (0018): conecta el dashboard de quien se registró por WhatsApp.
      const linkCode = ctx.role === "owner" ? CODE_RE.exec(msg.text)?.[1] : undefined;
      if (linkCode) {
        const linked = await redeemDashboardLink(
          tx,
          { tenantId: ctx.tenantId, phoneId: ctx.phoneId },
          linkCode,
          (deps.now ?? (() => new Date()))(),
        );
        if (linked) return none([es.dashboardLinked(linked.email)]);
      }
      // Referencia de un pago del plan con la intención abierta ("ref 123456"): sin LLM.
      if (ctx.role === "owner") {
        const paid = await maybeRenewReference(tx, renewCtx(deps, ctx), msg.text);
        if (paid) return none([paid]);
      }
      const keyword = classifyKeyword(msg.text);
      // "recargar" (0019): en un plan pagado, la recarga; en la prueba, activar el plan.
      if (ctx.role === "owner" && RECHARGE_WORDS.test(msg.text) && msg.text.length <= 60)
        return none([
          ctx.inTrial
            ? await renewOfferReply(tx, renewCtx(deps, ctx))
            : rechargeOfferReply(renewCtx(deps, ctx)),
        ]);
      if (keyword === "menu") {
        const flags = await habitSettings(tx);
        const off = flags.prefs && (await hasPrefsOff(tx, ctx.phoneId));
        return none([
          es.menu(await getRateInfo(tx, ctx.today), ctx.personal, off ? es.PREFS_MENU_LINE : null),
        ]);
      }
      if (keyword === "rate") return none([es.rate(await getRateInfo(tx, ctx.today))]);
      if (keyword === "help")
        return none([
          es.help(
            deps.config.dashboardUrl,
            deps.config.supportHint,
            ctx.personal,
            !ctx.personal && (await listAccounts(tx, ctx.tenantId)).some((a) => a.kind === "cash"),
            await helpExtra(tx, ctx),
          ),
        ]);
      if (keyword === "dashboard")
        return none([
          es.dashboardLink(
            deps.config.dashboardUrl,
            ctx.role,
            ctx.role !== "owner" || (await hasDashboardMember(tx, ctx.tenantId)),
          ),
        ]);
      if (keyword === "close") return closeToday(tx, deps, ctx);
      // «instalar», «app», «descargar» (A-0059): el enlace a /instalar. No es la invitación.
      if (ctx.role === "owner" && isInstallAsk(msg.text) && (await habitSettings(tx)).installInvite)
        return none([es.installAskReply()]);
      if (keyword === "delete") return deleteLast(tx, deps, ctx, msg);
      // «mis recordatorios» (hábitos US-308): la lista, sin la IA.
      if (isReminderListAsk(msg.text) && (await habitSettings(tx)).reminders) {
        const list = await reminderListReply(tx, reminderChatCtx(deps, ctx));
        return { ...none(list.outbound), toolCalls: list.toolCalls };
      }
      // «mis puntos», «cómo sumo puntos», «qué regalos hay» (P4, US-424): sin la IA, con `xp`.
      const pointsAsk = classifyPointsAsk(msg.text);
      if (pointsAsk) {
        const r = await pointsReply(tx, pointsCtx(deps, ctx), pointsAsk, "text");
        if (r) return { ...none(r.outbound), toolCalls: r.toolCalls };
      }
      // «me invitó CODE» después del registro (P4-B, US-421): sin la IA, solo el dueño.
      {
        const r = await lateCodeRoute(tx, pointsCtx(deps, ctx), msg.text);
        if (r) return { ...none(r.outbound), toolCalls: r.toolCalls };
      }
      if (msg.text.length > deps.config.maxTextLength) return none([es.tooLong()]);
      // "Hoy no gasté nada" (hábitos US-106): sin la IA, solo el dueño y con su interruptor.
      if (ctx.role === "owner" && isNoSpendPhrase(msg.text) && (await habitSettings(tx)).noSpend)
        return noSpend(tx, deps, ctx, "word");
      // «Hola no», «nada», «no pana» justo después de la pregunta de la noche (10/11): es la
      // respuesta a esa pregunta, no algo para la IA. Solo si fue lo último que Rocco le mandó hoy.
      // A la PRIMERA pregunta (1B), un «no» o «No, gracias» escrito es el botón «No, gracias»: la
      // tarjeta para apagar (HN-1), nunca «hoy no hubo nada».
      if (ctx.role === "owner" && isEveningNoAnswer(msg.text)) {
        const asked = await eveningAskIsLast(tx, ctx.phoneId, (deps.now ?? (() => new Date()))());
        if (asked === "ask") {
          const r = await routePrefs(tx, prefCtx, { replyId: IDS.pref("nudges_off") });
          if (r) return { ...none(r.outbound), toolCalls: r.toolCalls, noRider: true };
        }
        if (asked === "plain" && (await habitSettings(tx)).noSpend)
          return noSpend(tx, deps, ctx, "answer");
      }
      // Respuesta a "¿quién consumió qué?" de una cuenta para dividir (06/10).
      if (deps.bills) {
        const split = await splitFollowUp(
          tx,
          deps.bills,
          ctx,
          msg.text,
          (deps.now ?? (() => new Date()))(),
        );
        if (split) return split;
      }
      // Respuesta corta a "¿Cómo lo pagaste?" (cash-in-drawer US-007): sin la IA.
      const paid = await accountAnswer(
        tx,
        ctx,
        msg.text,
        (deps.now ?? (() => new Date()))(),
        deps.config.dashboardUrl,
      );
      if (paid) return none([paid]);
      const result = await runAgent(tx, deps, ctx, msg.waMessageId, {
        kind: "text",
        text: msg.text,
        ...(panel ? { panelPrefix: panel.kind } : {}),
      });
      // "Registrar compra de cepillos y pala" reenviado con una foto: el texto llega primero. Si el
      // bot iba a preguntar y en unos segundos llega la foto, el texto no se contesta: la foto lo
      // toma como leyenda (`captionBefore`) y sale un solo borrador.
      const asked = result.toolCalls.at(-1)?.name === "ask_clarification";
      const wait = deps.config.captionWaitMs ?? CAPTION_WAIT_MS;
      if (asked && looksLikeCaption(msg.text) && ctx.mediaFollows && (await ctx.mediaFollows(wait)))
        return { ...result, outbound: [] };
      return result;
    }
    case "audio":
      return handleAudio(tx, deps, ctx, msg);
    case "image":
      return handleImage(tx, deps, ctx, msg);
    case "document":
      return handleDocument(tx, deps, ctx, msg);
    default:
      return none([es.unsupported()]);
  }
}

/** Nota de voz: 5 MB y 2 minutos como máximo. */
export const AUDIO_MAX_BYTES = 5 * 1024 * 1024;
export const AUDIO_MAX_SECONDS = 120;
/**
 * Si no se puede leer la duración del Ogg: una nota de WhatsApp (Opus mono, unos 16–24 kbps) de 2
 * minutos pesa ≈ 240–360 KB; con margen de 1,5× ≈ 540 KB. A medir con una nota real (seguridad F8).
 */
export const AUDIO_FALLBACK_BYTES = 540 * 1024;

/**
 * Duración de un Ogg/Opus sin decodificarlo (seguridad F8): la posición granular de la última
 * página dividida entre 48 000 (Opus siempre cuenta a 48 kHz). Null si no se encuentra.
 */
export function oggDurationSeconds(bytes: Uint8Array): number | null {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = buf.lastIndexOf("OggS");
  while (at >= 0) {
    if (at + 14 <= buf.length) {
      const granule = buf.readBigInt64LE(at + 6);
      // -1: la página no termina ningún paquete; se busca la anterior.
      if (granule >= 0n) return Number(granule) / 48_000;
    }
    at = at > 0 ? buf.lastIndexOf("OggS", at - 1) : -1;
  }
  return null;
}

/**
 * Nota de voz (US-B5): acuse con reacción, descarga en memoria, transcripción, y el texto va al
 * agente como si lo hubiera escrito. La transcripción queda como cuerpo del mensaje entrante (el
 * historial la ve); el audio no se guarda en ningún lado.
 */
async function handleAudio(
  tx: Tx,
  deps: ProcessDeps,
  ctx: RouteCtx,
  msg: Extract<InboundMessage, { kind: "audio" }>,
): Promise<RouteResult> {
  const log = deps.log ?? silentLogger;
  const meta = deps.metaFor(msg.phoneNumberId);
  if (!deps.speech || !meta) return none([es.mediaNotYet("audio")]);
  await ctx.ack(es.audioAck(msg.waMessageId));
  let text: string;
  try {
    const info = await meta.getMediaInfo(msg.media.id);
    const media = await meta.downloadMedia(info.url, AUDIO_MAX_BYTES);
    // Seguridad F8: el largo se mira antes de transcribir (y pagar) la nota.
    const seconds = oggDurationSeconds(media.bytes);
    if (
      (seconds !== null && seconds > AUDIO_MAX_SECONDS) ||
      (seconds === null && media.bytes.byteLength > AUDIO_FALLBACK_BYTES)
    )
      return none([es.audioTooLong()]);
    const t = await deps.speech.transcribe(media.bytes, media.mimeType ?? msg.media.mimeType);
    if (t.durationSeconds !== null && t.durationSeconds > AUDIO_MAX_SECONDS)
      return none([es.audioTooLong()]);
    log.info(
      { provider: deps.speech.provider, seconds: t.durationSeconds, confidence: t.confidence },
      "nota de voz transcrita",
    );
    text = t.text;
  } catch (err) {
    if (err instanceof LimitError) return none([es.audioTooLong()]);
    log.warn({ err: errMsg(err) }, "nota de voz: transcripción falló");
    return none([es.audioUnclear()]);
  }
  if (!text) return none([es.audioUnclear()]);
  if (text.length > deps.config.maxTextLength) text = text.slice(0, deps.config.maxTextLength);
  await tx
    .update(schema.message)
    .set({ body: text })
    .where(eq(schema.message.waMessageId, msg.waMessageId));
  const result = await runAgent(tx, deps, ctx, msg.waMessageId, { kind: "voice", text });
  const first = result.outbound[0];
  // Los borradores ya traen "Entendí: …" con la transcripción: no repetirla arriba (y no pasar
  // de los 1024 caracteres que admite un mensaje con botones).
  const showsTranscript = first?.body.includes("Entendí:") ?? false;
  return {
    ...result,
    outbound:
      first && !showsTranscript
        ? [...mergeOutbound(es.transcript(text), first), ...result.outbound.slice(1)]
        : result.outbound,
  };
}

/** Foto o PDF de factura: 5 MB como máximo; JPEG, PNG, WebP o PDF. */
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const PDF_MIME = "application/pdf";
/** Una factura cabe en pocas páginas; más páginas es otro documento y sube el costo de leerlo. */
export const PDF_MAX_PAGES = 5;

/**
 * Páginas de un PDF sin librería: cuenta los objetos `/Type /Page`. Si las páginas van dentro de
 * flujos comprimidos no se ven y devuelve 0 (desconocido); el tope de 5 MB sigue protegiendo.
 */
export function pdfPageCount(bytes: Uint8Array): number {
  const text = Buffer.from(bytes).toString("latin1");
  return (text.match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length;
}

const extOf = (filename: string | null) =>
  filename?.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";

/**
 * Documento (US-B6b): un PDF de factura o una foto mandada "como documento" se leen igual que una
 * foto. Cualquier otro archivo (Word, Excel...) se rechaza con un mensaje que dice qué sí se lee.
 */
async function handleDocument(
  tx: Tx,
  deps: ProcessDeps,
  ctx: RouteCtx,
  msg: Extract<InboundMessage, { kind: "document" }>,
): Promise<RouteResult> {
  const image = documentAsImage(msg);
  if (!image) return none([es.documentNotSupported(msg.filename)]);
  return handleImage(tx, deps, ctx, image);
}

/** Un PDF o una foto mandada «como documento» se lee como foto; cualquier otro archivo, null. */
function documentAsImage(
  msg: Extract<InboundMessage, { kind: "document" }>,
): Extract<InboundMessage, { kind: "image" }> | null {
  const mime = (msg.media.mimeType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const ext = extOf(msg.filename);
  const isPdf = mime === PDF_MIME || (!mime && ext === "pdf");
  const isImage = IMAGE_MIMES.has(mime) || (!mime && ["jpg", "jpeg", "png", "webp"].includes(ext));
  if (!isPdf && !isImage) return null;
  return {
    ...msg,
    kind: "image",
    media: { ...msg.media, mimeType: isPdf ? PDF_MIME : msg.media.mimeType },
  };
}

/** Marca, en el saliente, de la respuesta a la captura del comprobante del pago (04/12). */
const RENEW_PROOF = "renew_proof";
/** Marca del aviso de pago que fue arriba de una respuesta (04/12; no gasta cupo: es respuesta). */
const PAYMENT_NOTICE_RIDER = "notice_payment_reply";
const NOTICE_NO_FIT = new Error("el aviso de pago no cabe en la respuesta");
/** Un aviso de pago va con la respuesta si el housekeeping no lo pudo mandar en este tiempo. */
const NOTICE_RIDER_AFTER_MS = 10 * 60_000;

/**
 * La foto o el PDF al bucket, por negocio y mes, como adjunto: provisional del gasto («receipt»,
 * se vincula al Guardar) o del pago del plan («payment», 04/12, se ve en /admin). Sin bucket o si
 * falla, null: el gasto o el pago se registran igual.
 */
async function storeUpload(
  tx: Tx,
  deps: ProcessDeps,
  ctx: RouteCtx,
  msg: Extract<InboundMessage, { kind: "image" }>,
  bytes: Uint8Array,
  mimeType: string,
  kind: "receipt" | "payment",
): Promise<string | null> {
  if (!deps.store) return null;
  const ext =
    mimeType === PDF_MIME
      ? "pdf"
      : mimeType === "image/png"
        ? "png"
        : mimeType === "image/webp"
          ? "webp"
          : "jpg";
  const key = `${ctx.tenantId}/${ctx.today.slice(0, 7)}/${crypto.randomUUID()}.${ext}`;
  try {
    await deps.store.put(key, bytes, mimeType);
    return await createAttachment(tx, {
      tenantId: ctx.tenantId,
      kind,
      storageKey: key,
      mimeType,
      sizeBytes: bytes.byteLength,
      sha256: msg.media.sha256,
    });
  } catch (err) {
    const log = deps.log ?? silentLogger;
    log.warn({ err: errMsg(err) }, "foto: no se pudo guardar el respaldo");
    return null;
  }
}

/**
 * Foto de factura (US-B6): acuse 🧾, descarga, lectura con el modelo de visión, foto al bucket
 * como adjunto provisional, y la lectura al agente para que arme el borrador de gasto. Si no es
 * factura o la confianza es baja, pregunta; el adjunto se vincula al confirmar y se borra si se
 * cancela o vence.
 */
async function handleImage(
  tx: Tx,
  deps: ProcessDeps,
  ctx: RouteCtx,
  msg: Extract<InboundMessage, { kind: "image" }>,
): Promise<RouteResult>;
/** `proofOnly` (negocio suspendido): solo el comprobante del pago abierto; si no lo es, null. */
async function handleImage(
  tx: Tx,
  deps: ProcessDeps,
  ctx: RouteCtx,
  msg: Extract<InboundMessage, { kind: "image" }>,
  opts: { proofOnly: true },
): Promise<RouteResult | null>;
async function handleImage(
  tx: Tx,
  deps: ProcessDeps,
  ctx: RouteCtx,
  msg: Extract<InboundMessage, { kind: "image" }>,
  opts: { proofOnly?: boolean } = {},
): Promise<RouteResult | null> {
  const log = deps.log ?? silentLogger;
  const meta = deps.metaFor(msg.phoneNumberId);
  if (!deps.vision || !meta) return none([es.mediaNotYet("image")]);
  await ctx.ack(es.imageAck(msg.waMessageId));
  // Sin leyenda propia, la toma del texto que llegó suelto justo antes (reenvíos).
  if (!msg.caption?.trim()) {
    const caption = await captionBefore(
      tx,
      ctx.phoneId,
      msg.waMessageId,
      (deps.now ?? (() => new Date()))(),
    );
    if (caption) msg = { ...msg, caption };
  }
  let bytes: Uint8Array;
  let mimeType: string;
  try {
    const info = await meta.getMediaInfo(msg.media.id);
    const media = await meta.downloadMedia(info.url, IMAGE_MAX_BYTES);
    bytes = media.bytes;
    mimeType =
      (media.mimeType ?? msg.media.mimeType ?? "image/jpeg").split(";")[0]?.trim() ?? "image/jpeg";
  } catch (err) {
    if (err instanceof LimitError)
      return none([msg.media.mimeType === PDF_MIME ? es.pdfTooBig() : es.imageTooBig()]);
    log.warn({ err: errMsg(err) }, "foto: descarga falló");
    return none([es.receiptUnclear()]);
  }
  // El tipo lo dice Meta al descargar; un PDF además empieza con "%PDF-".
  if (mimeType === "application/octet-stream" && msg.media.mimeType === PDF_MIME)
    mimeType = PDF_MIME;
  const isPdf = mimeType === PDF_MIME;
  if (isPdf && Buffer.from(bytes.subarray(0, 5)).toString("latin1") !== "%PDF-")
    return none([es.receiptUnclear()]);
  if (!isPdf && !IMAGE_MIMES.has(mimeType)) return none([es.notAReceipt()]);
  if (isPdf) {
    const pages = pdfPageCount(bytes);
    if (pages > PDF_MAX_PAGES) return none([es.pdfTooManyPages(pages, PDF_MAX_PAGES)]);
  }

  // "Dividir" en la leyenda (06/10): cuánto paga cada quien, no un gasto.
  if (!opts.proofOnly && deps.bills && msg.caption && SPLIT_WORDS.test(msg.caption))
    try {
      return await splitFromPhoto(
        tx,
        deps.bills,
        ctx,
        { bytes, mimeType },
        msg.caption,
        (deps.now ?? (() => new Date()))(),
      );
    } catch (err) {
      log.warn({ err: errMsg(err) }, "dividir: lectura falló");
      return none([es.splitUnreadable()]);
    }

  let read: Awaited<ReturnType<ReceiptReader["read"]>>;
  try {
    read = await deps.vision.read(bytes, mimeType, { businessName: ctx.tenantName });
  } catch (err) {
    log.warn({ err: errMsg(err) }, "foto: lectura falló");
    return none([es.receiptUnclear()]);
  }
  // Fecha leída como mes/día (03/10: "03/10/2026" salió 10 de marzo): se corrige antes del agente.
  const e = { ...read.extraction, date: fixDayMonth(read.extraction.date, ctx.today) };
  log.info(
    {
      isReceipt: e.is_receipt,
      confidence: e.confidence,
      currency: e.currency,
      costUsd: read.costUsd,
    },
    "factura leída",
  );
  // 04/12: con una intención de pago abierta, la captura de su Pago Móvil (un «gasto» cuyo monto
  // coincide ±2 %) es el reporte del pago del plan, no un gasto. Monto distinto: lo de siempre.
  const proof =
    ctx.role === "owner" && e.document_type === "expense" && e.total
      ? await matchRenewProof(tx, renewCtx(deps, ctx), { total: e.total, currency: e.currency })
      : null;
  if (proof)
    return {
      ...none([
        await renewProofReply(tx, proof, {
          total: e.total,
          reference: e.reference,
          attachmentId: await storeUpload(tx, deps, ctx, msg, bytes, mimeType, "payment"),
        }),
      ]),
      toolCalls: [{ name: RENEW_PROOF, args: {} }],
      costUsd: read.costUsd,
      tokensIn: read.usage.inputTokens,
      tokensOut: read.usage.outputTokens,
    };
  if (opts.proofOnly) return null;
  const isPagoMovil = e.document_type === "pago_movil";
  // Captura de un cambio en Binance (04/10): borrador del cambio, sin foto ni agente.
  if (e.document_type === "usdt_exchange")
    return {
      ...(await handleExchangeShot(tx, ctx, msg, e, deps.now ?? (() => new Date()))),
      costUsd: read.costUsd,
      tokensIn: read.usage.inputTokens,
      tokensOut: read.usage.outputTokens,
    };
  if (!e.is_receipt && !isPagoMovil) return none([es.notAReceipt()]);

  // Respaldo en el bucket (provisional hasta Guardar). Sin bucket, el gasto se registra igual.
  const attachmentId = await storeUpload(tx, deps, ctx, msg, bytes, mimeType, "receipt");

  const readCost = {
    costUsd: read.costUsd,
    tokensIn: read.usage.inputTokens,
    tokensOut: read.usage.outputTokens,
  };
  if (e.document_type === "pago_movil")
    return handlePagoMovil(tx, deps, ctx, msg, e, attachmentId, readCost);

  if (e.confidence < RECEIPT_MIN_CONFIDENCE || !e.total) {
    // Una sola pregunta con todo lo que falta; la respuesta siguiente arma el borrador con la
    // foto (ver `unclearReceiptBefore`). El total dudoso se muestra para que lo confirme.
    const unclear: UnclearReceipt = {
      total: e.total || null,
      currency: e.currency,
      vendor: e.vendor || null,
      documentType: e.document_type,
    };
    await tx
      .update(schema.message)
      .set({
        body: `[${isPdf ? "PDF" : "foto"} de factura que no se pudo leer bien]${e.total ? ` posible total ${e.total} ${e.currency}` : ""}${e.vendor ? ` · ${e.vendor}` : ""}`,
      })
      .where(eq(schema.message.waMessageId, msg.waMessageId));
    return {
      ...none([
        es.receiptUnclear({
          keptPhoto: attachmentId !== null,
          guess: e.total ? { total: e.total, currency: e.currency } : null,
        }),
      ]),
      toolCalls: [{ name: UNCLEAR_RECEIPT, args: { ...unclear, attachmentId } }],
      ...readCost,
    };
  }

  const summary = `[${isPdf ? "PDF" : "foto"} de factura] ${e.vendor || "proveedor no legible"} · ${e.total} ${e.currency}${e.date ? ` · ${e.date}` : ""}`;
  await tx
    .update(schema.message)
    .set({ body: summary })
    .where(eq(schema.message.waMessageId, msg.waMessageId));
  const result = await runAgent(
    tx,
    deps,
    ctx,
    msg.waMessageId,
    { kind: "receipt", extracted: e, caption: msg.caption },
    attachmentId,
  );
  const first = result.outbound[0];
  // Si el agente preguntó algo (la fecha, la moneda) en vez de armar el borrador, la respuesta
  // siguiente registra con lo leído y hereda la foto, como con la factura ilegible.
  const question: { name: string; args: unknown }[] =
    isDraftOutbound(first) || !attachmentId
      ? []
      : [
          {
            name: UNCLEAR_RECEIPT,
            args: {
              total: e.total || null,
              currency: e.currency,
              vendor: e.vendor || null,
              documentType: e.document_type === "sales" ? "sales" : "expense",
              source: "receipt_question",
              attachmentId,
            },
          },
        ];
  return {
    ...result,
    toolCalls: [...result.toolCalls, ...question],
    costUsd: sumCost(result.costUsd, read.costUsd),
    tokensIn: result.tokensIn + read.usage.inputTokens,
    tokensOut: result.tokensOut + read.usage.outputTokens,
    outbound: first
      ? [...mergeOutbound(es.receiptRead({ ...e, isPdf }), first), ...result.outbound.slice(1)]
      : result.outbound,
  };
}

/**
 * Foto con datos de pago móvil (03/10): el resumen y cada dato en su mensaje para copiar y pegar
 * en el banco. Con monto, abajo va el borrador de gasto con la foto (Guardar cuando pague); sin
 * monto, se pregunta y la respuesta siguiente arma el borrador (como la factura ilegible).
 */
/**
 * Captura de una orden P2P de Binance (04/10): "Sell USDT · Fiat Amount Bs30,000 · Total Quantity
 * 30.88 USDT". La tasa sale de lo que de verdad cambió (Bs ÷ USDT = 971,50), no del "USDT Price"
 * (973,15): la diferencia es la comisión, y lo que importa es cuánto USDT costaron esos Bs.
 */
async function handleExchangeShot(
  tx: Tx,
  ctx: RouteCtx,
  msg: Extract<InboundMessage, { kind: "image" }>,
  e: ReceiptExtraction,
  now: () => Date,
): Promise<RouteResult> {
  const x = e.exchange;
  if (x?.side === "buy") return handleBuyShot(tx, ctx, msg, e, now);
  const num = (v: string | undefined) => {
    const t = (v ?? "").trim();
    return /^\d+(\.\d+)?$/.test(t) && Number(t) > 0 ? new Decimal(t) : null;
  };
  const ex = completeExchange({
    usd: num(x?.usdt_amount),
    ves: num(x?.fiat_amount) ?? (e.currency === "VES" ? num(e.total) : null),
    rate: num(x?.price),
  });
  if (!ex) return none([es.exchangeShotUnclear()]);
  const read = e.date && isIsoDate(e.date) ? e.date : null;
  const businessDate =
    read && read <= ctx.today && daysBetween(asIsoDate(read), ctx.today) <= 31 ? read : ctx.today;
  const absurd = await implausibleExchangeRate(tx, ex.rate, asIsoDate(businessDate));
  if (absurd) return none([es.exchangeShotUnclear()]);
  await tx
    .update(schema.message)
    .set({
      body: `[captura de cambio de USDT] ${ex.usd.toFixed(2)} USDT → ${ex.ves.toFixed(2)} VES`,
    })
    .where(eq(schema.message.waMessageId, msg.waMessageId));
  // Cuentas (0013): los USDT salen de Binance (o la nombrada en el texto) y los Bs entran al banco.
  const accounts = await listAccounts(tx, ctx.tenantId);
  const caption = msg.caption ?? "";
  const to = resolveAccount(accounts, {
    currency: "VES",
    text: caption,
    preferKind: "bank",
    strictCurrency: true,
  });
  const from = resolveAccount(accounts, {
    currency: "USD",
    text: caption,
    preferKind: "crypto",
    strictCurrency: true,
  });
  const payload: ExchangeDraft = {
    usd: ex.usd.toFixed(2),
    ves: ex.ves.toFixed(2),
    rate: ex.rate.toFixed(8),
    businessDate,
    accountId: to?.id ?? null,
    accountName: to?.name ?? null,
    fromAccountId: from?.id ?? null,
    fromAccountName: from?.name ?? null,
  };
  const { pendingId } = await insertDraft(
    tx,
    {
      tenantId: ctx.tenantId,
      phoneId: ctx.phoneId,
      kind: "create_exchange",
      payload,
      replaces: null,
    },
    now(),
  );
  const draft = es.exchangeDraft({ pendingId, ...payload, today: ctx.today });
  return none([...mergeOutbound(es.exchangeShotRead(), draft)]);
}

/**
 * Captura de una COMPRA de USDT en Binance (0014): con cuentas, es una transferencia de la cuenta
 * en Bs (el banco, o la nombrada en el texto) a Binance. Sin cuentas no hay a dónde llevarla.
 */
async function handleBuyShot(
  tx: Tx,
  ctx: RouteCtx,
  msg: Extract<InboundMessage, { kind: "image" }>,
  e: ReceiptExtraction,
  now: () => Date,
): Promise<RouteResult> {
  const accounts = await listAccounts(tx, ctx.tenantId);
  const caption = msg.caption ?? "";
  const from = resolveAccount(accounts, {
    currency: "VES",
    text: caption,
    preferKind: "bank",
    strictCurrency: true,
  });
  const to = resolveAccount(accounts, {
    currency: "USD",
    text: caption,
    preferKind: "crypto",
    strictCurrency: true,
  });
  if (!from || !to) return none([es.exchangeBuyShot()]);
  const x = e.exchange;
  const num = (v: string | undefined) => {
    const t = (v ?? "").trim();
    return /^\d+(\.\d+)?$/.test(t) && Number(t) > 0 ? new Decimal(t) : null;
  };
  const amounts = transferAmounts(from, to, {
    fromAmount: num(x?.fiat_amount) ?? (e.currency === "VES" ? num(e.total) : null),
    toAmount: num(x?.usdt_amount),
    rate: num(x?.price),
  });
  if (!amounts || amounts === "use_exchange") return none([es.exchangeShotUnclear()]);
  const read = e.date && isIsoDate(e.date) ? e.date : null;
  const businessDate =
    read && read <= ctx.today && daysBetween(asIsoDate(read), ctx.today) <= 31 ? read : ctx.today;
  const rate = amounts.fromAmount.div(amounts.toAmount);
  if (await implausibleExchangeRate(tx, rate, asIsoDate(businessDate)))
    return none([es.exchangeShotUnclear()]);
  await tx
    .update(schema.message)
    .set({
      body: `[captura de compra de USDT] ${amounts.fromAmount.toFixed(2)} VES → ${amounts.toAmount.toFixed(2)} USDT`,
    })
    .where(eq(schema.message.waMessageId, msg.waMessageId));
  const side = (a: AccountRef) => ({ id: a.id, name: a.name, currency: a.currency, kind: a.kind });
  const payload: TransferDraft = {
    from: side(from),
    to: side(to),
    fromAmount: amounts.fromAmount.toFixed(2),
    toAmount: amounts.toAmount.toFixed(2),
    fee: null,
    businessDate,
    description: null,
  };
  const { pendingId } = await insertDraft(
    tx,
    { tenantId: ctx.tenantId, phoneId: ctx.phoneId, kind: "create_transfer", payload },
    now(),
  );
  const draft = es.transferDraft({ pendingId, ...payload, today: ctx.today });
  return none([...mergeOutbound(es.exchangeShotRead("buy"), draft)]);
}

async function handlePagoMovil(
  tx: Tx,
  deps: ProcessDeps,
  ctx: RouteCtx,
  msg: Extract<InboundMessage, { kind: "image" }>,
  e: ReceiptExtraction,
  attachmentId: string | null,
  readCost: { costUsd: string; tokensIn: number; tokensOut: number },
): Promise<RouteResult> {
  const data = pagoMovilData(e.payee ?? { bank: "", phone: "", id_number: "", holder: "" });
  if (!isUsable(data)) return { ...none([es.pagoMovilUnclear()]), ...readCost };

  const t = e.total.trim();
  const raw = t ? (/^\d+(\.\d+)?$/.test(t) ? new Decimal(t) : parseVenezuelanAmount(t)) : null;
  let amount: { ves: Decimal; usd: Decimal | null; rate: Decimal | null } | null = null;
  if (raw?.gt(0)) {
    if (e.currency === "USD") {
      try {
        const { rate } = await rateFor(tx, ctx.today);
        amount = {
          ves: raw.mul(rate.value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
          usd: raw,
          rate: rate.value,
        };
      } catch (err) {
        if (!(err instanceof NoRateError)) throw err;
      }
    } else amount = { ves: raw.toDecimalPlaces(2, Decimal.ROUND_HALF_UP), usd: null, rate: null };
  }
  const who = pagoMovilDescription(e);
  await tx
    .update(schema.message)
    .set({
      body: `[foto de datos de pago móvil] ${who}${amount ? ` · ${amount.ves.toFixed(2)} VES` : " · sin monto"}`,
    })
    .where(eq(schema.message.waMessageId, msg.waMessageId));
  const info = es.pagoMovil(data, amount);

  if (!amount) {
    const follow: UnclearReceipt = {
      total: null,
      currency: "VES",
      vendor: who,
      documentType: "expense",
      source: "pago_movil",
    };
    return {
      // Un solo mensaje: los datos para copiar y la pregunta del monto.
      ...none([info]),
      toolCalls: [{ name: UNCLEAR_RECEIPT, args: { ...follow, attachmentId } }],
      ...readCost,
    };
  }
  const result = await runAgent(
    tx,
    deps,
    ctx,
    msg.waMessageId,
    { kind: "receipt", extracted: e, caption: msg.caption },
    attachmentId,
  );
  const draftCard = result.outbound[0];
  // "Toca Guardar" solo encima de un borrador; una aclaración del agente va tal cual.
  const isDraft = isDraftOutbound(draftCard);
  // Son los datos para pagar, no el pago hecho: este no se guarda solo (0022), espera su Guardar.
  const first = isDraft ? await withSaveButton(tx, draftCard) : draftCard;
  return {
    ...result,
    costUsd: sumCost(result.costUsd, readCost.costUsd),
    tokensIn: result.tokensIn + readCost.tokensIn,
    tokensOut: result.tokensOut + readCost.tokensOut,
    outbound: [
      info,
      ...(first && isDraft
        ? [...mergeOutbound(es.pagoMovilDraftLead(), first), ...result.outbound.slice(1)]
        : result.outbound),
    ],
  };
}

/** El mensaje entrante anterior del teléfono es una foto o un PDF de hace menos de 2 minutos. */
async function mediaJustBefore(
  tx: Tx,
  phoneId: string,
  currentWaMessageId: string,
  now: Date,
): Promise<boolean> {
  const [prev] = await tx
    .select({ kind: schema.message.kind })
    .from(schema.message)
    .where(
      and(
        eq(schema.message.phoneId, phoneId),
        eq(schema.message.direction, "in"),
        ne(schema.message.kind, "reaction"),
        ne(schema.message.waMessageId, currentWaMessageId),
        gt(schema.message.createdAt, new Date(now.getTime() - CAPTION_LINK_MS)),
      ),
    )
    .orderBy(desc(schema.message.createdAt))
    .limit(1);
  return prev?.kind === "image" || prev?.kind === "document";
}

/** Un borrador: tarjeta con Guardar, Corregir o Cancelar. */
function isDraftOutbound(o: Outbound | undefined): boolean {
  return o?.type === "buttons" && o.buttons.some((b) => /^(confirm|fix|cancel):/.test(b.id));
}

/**
 * Vuelve a poner "Guardar" en una tarjeta que se guardaría sola y le apaga el autoguardado (0022).
 * Para lo que todavía no pasó, como los datos de un pago móvil por hacer.
 */
async function withSaveButton(tx: Tx, card: Outbound | undefined): Promise<Outbound | undefined> {
  if (card?.type !== "buttons") return card;
  const ref = card.buttons.find((b) => /^(fix|cancel):/.test(b.id));
  const pendingId = ref?.id.slice(ref.id.indexOf(":") + 1);
  if (!pendingId || card.buttons.some((b) => b.id.startsWith("confirm:"))) return card;
  await tx
    .update(schema.pendingAction)
    .set({ autoSave: false })
    .where(eq(schema.pendingAction.id, pendingId));
  const { footer: _footer, ...rest } = card;
  return {
    ...rest,
    buttons: [{ id: IDS.confirm(pendingId), title: "Guardar" }, ...card.buttons].slice(0, 3),
  };
}

/** Un texto sin cifras y corto puede ser la leyenda de una foto que viene detrás. */
function looksLikeCaption(text: string): boolean {
  return !/\d/.test(text) && text.trim().length > 0 && text.length <= 200;
}

/**
 * Espera (sondeando cada 400 ms) a que entre una foto o un documento del mismo remitente después
 * de este evento. Lee `webhook_event` en la misma transacción (READ COMMITTED: cada consulta ve lo
 * que la ingesta ya confirmó); la cola por teléfono no procesa la foto porque va detrás del texto.
 */
async function mediaFollows(
  db: Tx,
  eventId: string,
  receivedAt: Date,
  sender: InboundMessage["sender"],
  waitMs: number,
): Promise<boolean> {
  const who = sender.e164
    ? sql`${schema.webhookEvent.payload}->'sender'->>'e164' = ${sender.e164}`
    : sender.waUserId
      ? sql`${schema.webhookEvent.payload}->'sender'->>'waUserId' = ${sender.waUserId}`
      : null;
  if (!who) return false;
  const deadline = Date.now() + waitMs;
  for (;;) {
    const [hit] = await db
      .select({ id: schema.webhookEvent.id })
      .from(schema.webhookEvent)
      .where(
        and(
          ne(schema.webhookEvent.id, eventId),
          // Todavía en cola: la foto que viene detrás de este texto, no una ya atendida.
          eq(schema.webhookEvent.status, "received"),
          gte(schema.webhookEvent.receivedAt, receivedAt),
          sql`${schema.webhookEvent.payload}->>'kind' in ('image', 'document')`,
          who,
        ),
      )
      .limit(1);
    if (hit) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, Math.min(400, Math.max(0, deadline - Date.now()))));
  }
}

/**
 * La leyenda de una foto que llegó como texto aparte justo antes (03/10): el mensaje entrante
 * anterior del teléfono, de hace menos de 2 minutos, es un texto sin cifras que el bot no contestó
 * (esperaba la foto) o contestó con una pregunta. Si no, null.
 */
async function captionBefore(
  tx: Tx,
  phoneId: string,
  currentWaMessageId: string,
  now: Date,
): Promise<string | null> {
  const [prev] = await tx
    .select({
      kind: schema.message.kind,
      body: schema.message.body,
      webhookEventId: schema.message.webhookEventId,
    })
    .from(schema.message)
    .where(
      and(
        eq(schema.message.phoneId, phoneId),
        eq(schema.message.direction, "in"),
        ne(schema.message.kind, "reaction"),
        ne(schema.message.waMessageId, currentWaMessageId),
        gt(schema.message.createdAt, new Date(now.getTime() - CAPTION_LINK_MS)),
      ),
    )
    .orderBy(desc(schema.message.createdAt))
    .limit(1);
  if (prev?.kind !== "text" || !prev.body || !looksLikeCaption(prev.body) || !prev.webhookEventId)
    return null;
  const replies = await tx
    .select({ toolCalls: schema.message.toolCalls })
    .from(schema.message)
    .where(
      and(
        eq(schema.message.webhookEventId, prev.webhookEventId),
        eq(schema.message.direction, "out"),
        ne(schema.message.kind, "reaction"),
      ),
    );
  const onlyAsked = replies.every((r) => {
    const calls = Array.isArray(r.toolCalls) ? (r.toolCalls as { name?: string }[]) : [];
    return calls.at(-1)?.name === "ask_clarification";
  });
  return onlyAsked ? prev.body.trim() : null;
}

function sumCost(a: string | null, b: string | null): string | null {
  if (!a && !b) return null;
  return new Decimal(a ?? 0).plus(b ?? 0).toFixed(6);
}

function reminderChatCtx(deps: ProcessDeps, ctx: RouteCtx): ReminderChatCtx {
  return {
    tenantId: ctx.tenantId,
    phoneId: ctx.phoneId,
    role: ctx.role,
    inboundId: ctx.inboundId,
    now: (deps.now ?? (() => new Date()))(),
  };
}

async function routeReminderTap(
  tx: Tx,
  deps: ProcessDeps,
  replyId: string,
  ctx: RouteCtx,
): Promise<RouteResult | null> {
  const parsed = parseReplyId(replyId);
  const c = reminderChatCtx(deps, ctx);
  const r =
    parsed.kind === "reminder"
      ? await reminderTap(tx, c, parsed.action, parsed.id)
      : parsed.kind === "reminder_ampm"
        ? await reminderAmPm(tx, c, parsed.half)
        : parsed.kind === "reminder_list"
          ? await reminderListReply(tx, c)
          : null;
  return r ? { ...none(r.outbound), toolCalls: r.toolCalls } : null;
}

async function routeInteractive(
  tx: Tx,
  deps: ProcessDeps,
  replyId: string,
  ctx: RouteCtx,
): Promise<RouteResult> {
  const parsed = parseReplyId(replyId);
  switch (parsed.kind) {
    case "menu":
      if (parsed.action === "expense") return none([es.promptExpense()]);
      if (parsed.action === "income") return none([es.promptIncome(ctx.personal)]);
      return closeToday(tx, deps, ctx);
    case "confirm":
    case "fix":
    case "cancel":
    case "choice": {
      // Un id de botón viene del cliente: si no es un UUID, no toca la base.
      if (!UUID_RE.test(parsed.pendingId)) return none([es.confirmationExpired()]);
      const [pending] = await tx
        .select()
        .from(schema.pendingAction)
        .where(
          and(
            eq(schema.pendingAction.id, parsed.pendingId),
            eq(schema.pendingAction.phoneId, ctx.phoneId),
          ),
        )
        .for("update");
      const nowTs = (deps.now ?? (() => new Date()))();
      // Tarjeta ya guardada (0023): Deshacer la borra y Corregir la reabre, aun pasados los 15
      // minutos; Guardar no la guarda otra vez.
      if (pending?.savedIds?.length && pending.status !== "cancelled") {
        if (parsed.kind === "cancel") {
          const undone = await undoSaved(tx, pending, ctx, nowTs);
          if (!undone) return none([es.undoBlocked(pending.kind)]);
          await tx
            .update(schema.pendingAction)
            .set({ status: "cancelled", resolvedAt: nowTs, savedIds: null })
            .where(eq(schema.pendingAction.id, pending.id));
          return none([es.cancelled(ctx.inboundId)]);
        }
        if (parsed.kind === "fix") {
          await tx
            .update(schema.pendingAction)
            .set({ payload: sql`${schema.pendingAction.payload} - 'fixing'` })
            .where(
              and(
                eq(schema.pendingAction.phoneId, ctx.phoneId),
                eq(schema.pendingAction.status, "pending"),
              ),
            );
          await tx
            .update(schema.pendingAction)
            .set({
              status: "pending",
              resolvedAt: null,
              payload: sql`${schema.pendingAction.payload} || '{"fixing": true}'::jsonb`,
              expiresAt: new Date(nowTs.getTime() + DRAFT_TTL_MS),
            })
            .where(eq(schema.pendingAction.id, pending.id));
          return none([es.promptFix()]);
        }
        return none([es.draftAlreadySaved()]);
      }
      if (pending?.autoSave && pending.status === "cancelled" && pending.kind !== "renew_plan")
        return none([es.alreadyUndone()]);
      // Lo que se guardó solo con el barrido de 0022 no tiene `saved_ids`.
      if (pending?.autoSave && pending.status === "confirmed")
        return none([es.draftAlreadySaved()]);
      if (pending?.status !== "pending" || pending.expiresAt.getTime() < nowTs.getTime()) {
        return none([es.confirmationExpired()]);
      }
      if (parsed.kind === "cancel") {
        await tx
          .update(schema.pendingAction)
          .set({ status: "cancelled", resolvedAt: nowTs })
          .where(eq(schema.pendingAction.id, pending.id));
        // La foto o el PDF provisional de un borrador cancelado se borra (US-B6), sea gasto o venta.
        const payload = pending.payload as {
          attachmentId?: string | null;
          items?: { attachmentId?: string | null }[];
        };
        const atts = [payload.attachmentId, ...(payload.items ?? []).map((i) => i.attachmentId)];
        for (const att of atts)
          if (att)
            await discardAttachment(tx, deps.store ?? null, ctx.tenantId, att, nowTs, deps.log);
        // Cancelar se confirma con una reacción sobre el toque del botón: gratis (ADR-014).
        return none([es.cancelled(ctx.inboundId)]);
      }
      if (parsed.kind === "fix") {
        // Con varios borradores en cola, solo uno queda en corrección: el del botón tocado.
        await tx
          .update(schema.pendingAction)
          .set({ payload: sql`${schema.pendingAction.payload} - 'fixing'` })
          .where(
            and(
              eq(schema.pendingAction.phoneId, ctx.phoneId),
              eq(schema.pendingAction.status, "pending"),
            ),
          );
        await tx
          .update(schema.pendingAction)
          .set({
            payload: sql`${schema.pendingAction.payload} || '{"fixing": true}'::jsonb`,
            expiresAt: new Date(nowTs.getTime() + DRAFT_TTL_MS),
          })
          .where(eq(schema.pendingAction.id, pending.id));
        return none([es.promptFix()]);
      }
      if (parsed.kind === "choice" && (parsed.key === "usdt" || parsed.key === "bcv")) {
        // "¿De dónde salieron estos Bs?" (0012): se rehace el borrador a esa tasa y sale con Guardar.
        if (pending.kind === "create_expense") {
          const draft = ExpenseDraft.parse(pending.payload);
          const [item] = await applyBsChoice(tx, ctx.tenantId, [draft], parsed.key);
          if (!item) return none([es.confirmationExpired()]);
          await tx
            .update(schema.pendingAction)
            .set({ payload: item, expiresAt: new Date(nowTs.getTime() + DRAFT_TTL_MS) })
            .where(eq(schema.pendingAction.id, pending.id));
          return none([
            expenseDraftOutbound(pending.id, item, ctx.today, false, ctx.role === "owner"),
          ]);
        }
        if (pending.kind === "create_expenses") {
          const draft = ExpensesDraft.parse(pending.payload);
          const items = await applyBsChoice(tx, ctx.tenantId, draft.items, parsed.key);
          await tx
            .update(schema.pendingAction)
            .set({
              payload: { ...draft, items },
              expiresAt: new Date(nowTs.getTime() + DRAFT_TTL_MS),
            })
            .where(eq(schema.pendingAction.id, pending.id));
          return none([
            expensesDraftOutbound(pending.id, items, ctx.today, false, ctx.role === "owner"),
          ]);
        }
        return none([es.confirmationExpired()]);
      }
      if (parsed.kind === "choice") {
        if (pending.kind !== "create_income_day_total") return none([es.confirmationExpired()]);
        // Reemplazar da de baja la venta del día de todos (también la del dueño): solo el dueño.
        if (parsed.key === "replace" && ctx.role !== "owner") return none([es.replaceOwnerOnly()]);
        const draft = IncomeDayTotalDraft.parse(pending.payload);
        if (parsed.key === "stated" || parsed.key === "breakdown") {
          const resolved = resolveMismatch(draft, parsed.key);
          await tx
            .update(schema.pendingAction)
            .set({ payload: resolved, expiresAt: new Date(nowTs.getTime() + DRAFT_TTL_MS) })
            .where(eq(schema.pendingAction.id, pending.id));
          return none([
            es.incomeDayTotalDraft({
              pendingId: pending.id,
              ...resolved,
              today: ctx.today,
              replacedPrevious: false,
              methodLabel: (m) => PAYMENT_METHOD_LABELS[m as PaymentMethod] ?? m,
            }),
          ]);
        }
        // replace / append: ejecutar con el modo elegido.
        return executePending(
          tx,
          { ...pending, payload: { ...draft, mode: parsed.key } },
          ctx,
          nowTs,
        );
      }
      return executePending(tx, pending, ctx, nowTs);
    }
    case "pay":
    case "pay_split":
    case "pay_new": {
      const nowTs = (deps.now ?? (() => new Date()))();
      if (parsed.kind === "pay")
        return none([await payWithAccount(tx, ctx, parsed.pendingId, parsed.accountId, nowTs)]);
      if (parsed.kind === "pay_split")
        return none([await paySplit(tx, ctx, parsed.pendingId, nowTs)]);
      return none([
        await payWithNewAccount(
          tx,
          ctx,
          parsed.pendingId,
          parsed.starterId,
          nowTs,
          deps.config.dashboardUrl,
        ),
      ]);
    }
    case "currency": {
      // Respuesta a "¿500 en qué moneda?": vuelve al agente con el historial de los últimos
      // 30 minutos, que contiene el mensaje original y la pregunta.
      const label = parsed.currency === "USD" ? "dólares (USD)" : "bolívares (VES)";
      return runAgent(tx, deps, ctx, ctx.inboundId, {
        kind: "text",
        text: `Respuesta al botón de moneda: ${label}. Registra lo del mensaje anterior en esa moneda.`,
      });
    }
    case "renew": {
      if (ctx.role !== "owner") return none([es.renewOwnerOnly()]);
      if (parsed.plan === "recharge" || parsed.plan.startsWith("recharge-"))
        return none([
          await rechargePayToReply(
            tx,
            renewCtx(deps, ctx),
            parsed.method,
            parsed.plan.startsWith("recharge-") ? parsed.plan.slice(9) : null,
          ),
        ]);
      const plan = planFromName(parsed.plan);
      if (!plan) return none([await renewOfferReply(tx, renewCtx(deps, ctx))]);
      return none([
        await renewPayToReply(tx, renewCtx(deps, ctx), {
          method: parsed.method,
          plan,
          months: parsed.months,
        }),
      ]);
    }
    case "renew_proof": {
      if (ctx.role !== "owner") return none([es.renewOwnerOnly()]);
      return none([await renewProofConfirmReply(tx, renewCtx(deps, ctx))]);
    }
    case "renew_ref": {
      if (ctx.role !== "owner") return none([es.renewOwnerOnly()]);
      return none([
        await renewReferenceReply(tx, renewCtx(deps, ctx), parsed.reference, parsed.method),
      ]);
    }
    case "bs_mode": {
      if (ctx.role !== "owner") return none([es.bsModeOwnerOnly()]);
      await setBsRateMode(tx, {
        tenantId: ctx.tenantId,
        mode: parsed.mode,
        actor: { phoneId: ctx.phoneId },
        channel: "whatsapp",
      });
      return none([es.bsModeSet(parsed.mode)]);
    }
    case "category": {
      const [cat] = await tx
        .select({ name: schema.category.name })
        .from(schema.category)
        .where(
          and(
            eq(schema.category.tenantId, ctx.tenantId),
            eq(schema.category.id, parsed.categoryId),
          ),
        );
      if (!cat) return none([es.clarification("No encontré esa categoría. ¿Cuál es?", [])]);
      return runAgent(tx, deps, ctx, ctx.inboundId, {
        kind: "text",
        text: `Respuesta al botón de categoría: ${JSON.stringify(cat.name)}. Aplícala a lo del mensaje anterior.`,
      });
    }
    case "category_new_no":
      return none([es.categoryCreateDeclined()]);
    case "category_new": {
      // «Sí, créala» (11/11): solo el dueño. Se crea y, si ese gasto sigue siendo su último (y
      // de menos de 30 min), se propone el cambio con la confirmación de siempre.
      if (ctx.role !== "owner") return none([es.outOfScope()]);
      const name = cleanCategoryName(parsed.name);
      const { result } = await ensureCategory(
        tx,
        { tenantId: ctx.tenantId, phoneId: ctx.phoneId },
        name,
        "expense",
      );
      const now = (deps.now ?? (() => new Date()))();
      const last = await lastMovementByPhone(tx, ctx.tenantId, ctx.phoneId);
      if (!last || last.id !== parsed.movementId || isTooOld(last, now))
        return none([es.categoryCreatedOnly(name, deps.config.dashboardUrl, result)]);
      return runAgent(tx, deps, ctx, ctx.inboundId, {
        kind: "text",
        text: `Cambia la categoría de mi último gasto a ${JSON.stringify(name)}.`,
      });
    }
    case "recharge": {
      if (ctx.role !== "owner") return none([es.renewOwnerOnly()]);
      return none([await rechargeMethodsReply(tx, renewCtx(deps, ctx), parsed.id)]);
    }
    case "survey": {
      // Encuesta del día 10 y resumen del día 12 (0019): solo el dueño responde.
      if (ctx.role !== "owner") return none([es.outOfScope()]);
      await saveSurveyAnswer(
        tx,
        ctx.tenantId,
        parsed.question,
        parsed.answer,
        (deps.now ?? (() => new Date()))(),
      );
      if (parsed.question === "fair") return none([es.surveyExpensive()]);
      if (parsed.question === "expensive") return none([es.surveyThanks()]);
      return none([
        parsed.answer === "yes" ? es.valueYes() : es.valueDoubts(deps.config.supportHint),
      ]);
    }
    case "habit_nospend": {
      // «Hoy no gasté nada» del aviso de las 8 pm (hábitos US-212): las reglas de la frase, solo el
      // dueño y con los dos interruptores. Un toque de otro día no anota nada (A21, H52e).
      // «Hoy no gasté» de la plantilla E1 (retención C5): también con `reengageTemplate`.
      const flags = await habitSettings(tx);
      if (ctx.role !== "owner" || !((flags.noSpend && flags.nudge) || reengageTemplateOn(flags)))
        return none([es.outOfScope()]);
      const today = businessDateOf((deps.now ?? (() => new Date()))());
      if (parsed.date !== today)
        return {
          ...none([es.noSpendStale()]),
          toolCalls: [{ name: "habit_no_spend_stale", args: {} }],
        };
      return noSpend(tx, deps, ctx, "button");
    }
    case "habit_close": {
      // Cierre del día de las 8 pm: «Eso es todo» → ✅ (gratis); «Anotar algo más» → el ejemplo.
      // Cualquier toque ya es un mensaje suyo: la ventana de 24 h sigue abierta hasta mañana.
      if (ctx.role !== "owner") return none([es.outOfScope()]);
      if (parsed.action === "done") {
        // P4 (US-426, A44): con `xp`, el +2 y RW3-B en lugar del ✅ (un solo texto por cierre).
        const pts = await closeDayReply(
          tx,
          { tenantId: ctx.tenantId, now: (deps.now ?? (() => new Date()))() },
          parsed.date,
        );
        if (pts) return { ...none(pts.outbound), toolCalls: pts.toolCalls, pointsLine: true };
        return none([{ type: "reaction", body: "✅", waMessageId: ctx.inboundId }]);
      }
      return none([es.eveningCloseMore(!!ctx.personal)]);
    }
    case "points": {
      // Botones de «mis puntos» (US-424); «Invitar a alguien» con `referrals` (P4-B).
      const r = await pointsReply(tx, pointsCtx(deps, ctx), parsed.action, "button");
      return r ? { ...none(r.outbound), toolCalls: r.toolCalls } : none([es.outOfScope()]);
    }
    case "rate_today":
    case "cadence": {
      // Ritmo diario v2 (A-0055): «Tasa de hoy» de M (la misma lectura que «tasa»), «Nada por
      // ahora» de A (no marca el día), «Ya está» de N (cierra, sin otra respuesta) y «Mañana lo
      // vemos» de la plantilla d2 (es un mensaje suyo: la corrida vuelve a empezar).
      if (!cadenceOn(await habitSettings(tx))) return none([es.outOfScope()]);
      if (parsed.kind === "rate_today") return none([es.rate(await getRateInfo(tx, ctx.today))]);
      if (ctx.role !== "owner") return none([es.outOfScope()]);
      const marks = [{ name: "cadence_tap", args: { action: parsed.action } }];
      if (parsed.action === "nada") return { ...none([es.cadenceNothing()]), toolCalls: marks };
      if (parsed.action === "later") return { ...none([es.reengageLater()]), toolCalls: marks };
      return { ...none([]), toolCalls: marks };
    }
    case "signup":
      // Un toque viejo del recordatorio del registro, ya con cuenta (US-SR-04): el menú.
      return none([es.menu(await getRateInfo(tx, ctx.today), ctx.personal)]);
    default:
      return none([es.outOfScope()]);
  }
}

/** "bórralo" sin LLM: borrador de borrado del último movimiento del teléfono. */
async function deleteLast(
  tx: Tx,
  deps: ProcessDeps,
  ctx: RouteCtx,
  msg: InboundMessage,
): Promise<RouteResult> {
  const outcome = await deleteLastFlow({
    tx,
    ctx: {
      tenantId: ctx.tenantId,
      tenantName: ctx.tenantName,
      phoneId: ctx.phoneId,
      role: ctx.role,
      defaultCurrency: ctx.defaultCurrency,
      vesThreshold: ctx.vesThreshold,
      categories: [],
      today: ctx.today,
      sourceMessageDbId: null,
      attachmentId: null,
      sourceChannel: "text",
      dashboardUrl: deps.config.dashboardUrl,
    },
    userText: msg.kind === "text" ? msg.text : "",
    now: (deps.now ?? (() => new Date()))(),
    drafts: { fixing: null, latest: null },
  });
  return outcome.kind === "terminal" ? none(outcome.outbound) : none([es.outOfScope()]);
}

/** "cierre" y el botón Ver cierre: cierre de hoy sin LLM. Solo el dueño. */
async function closeToday(tx: Tx, deps: ProcessDeps, ctx: RouteCtx): Promise<RouteResult> {
  if (ctx.role !== "owner") return none([es.ownerOnly()]);
  return none([
    await renderSummary(tx, {
      tenantId: ctx.tenantId,
      today: ctx.today,
      dashboardUrl: deps.config.dashboardUrl,
      period: "today",
      from: null,
      to: null,
      categoryName: null,
      personal: ctx.personal ?? false,
    }),
  ]);
}

/** Marca, en el saliente, de "no pude leer bien la factura": la respuesta siguiente la usa. */
const UNCLEAR_RECEIPT = "receipt_unclear";
const UNCLEAR_WINDOW_MS = 30 * 60_000;

const UnclearMark = z.object({
  name: z.literal(UNCLEAR_RECEIPT),
  args: z.object({
    total: z.string().nullable(),
    currency: z.string().nullable(),
    vendor: z.string().nullable(),
    documentType: z.enum(["expense", "sales", "unknown"]),
    source: z.enum(["receipt", "pago_movil", "receipt_question"]).default("receipt"),
    attachmentId: z.string().uuid().nullable(),
  }),
});

/**
 * Si lo último que respondió el bot (en los últimos 30 minutos) fue "no pude leer bien la
 * factura", lo que se leyó y la foto guardada; si no, null. Las reacciones (acuses) no cuentan.
 */
async function unclearReceiptBefore(
  tx: Tx,
  phoneId: string,
  now: Date,
): Promise<{ receipt: UnclearReceipt; attachmentId: string | null } | null> {
  const [last] = await tx
    .select({ toolCalls: schema.message.toolCalls })
    .from(schema.message)
    .where(
      and(
        eq(schema.message.phoneId, phoneId),
        eq(schema.message.direction, "out"),
        ne(schema.message.kind, "reaction"),
        gt(schema.message.createdAt, new Date(now.getTime() - UNCLEAR_WINDOW_MS)),
      ),
    )
    .orderBy(desc(schema.message.createdAt))
    .limit(1);
  const calls: unknown[] = Array.isArray(last?.toolCalls) ? last.toolCalls : [];
  const mark = UnclearMark.safeParse(
    calls.find((c) => (c as { name?: string } | null)?.name === UNCLEAR_RECEIPT),
  );
  if (!mark.success) return null;
  const { attachmentId, ...receipt } = mark.data.args;
  return { receipt, attachmentId };
}

async function runAgent(
  tx: Tx,
  deps: ProcessDeps,
  ctx: RouteCtx,
  waMessageId: string | null,
  input: AgentInput,
  attachmentId: string | null = null,
): Promise<RouteResult> {
  const log = deps.log ?? silentLogger;
  // Respuesta a una factura ilegible: el agente registra con lo que escribió y hereda la foto.
  if ((input.kind === "text" || input.kind === "voice") && waMessageId && !attachmentId) {
    const prev = await unclearReceiptBefore(tx, ctx.phoneId, (deps.now ?? (() => new Date()))());
    if (prev) {
      input = { ...input, afterUnclearReceipt: prev.receipt };
      attachmentId = prev.attachmentId;
    }
  }
  // Texto sin cifras justo después de una foto: puede ser su leyenda llegada aparte.
  if (
    input.kind === "text" &&
    waMessageId &&
    !input.afterUnclearReceipt &&
    looksLikeCaption(input.text)
  )
    input = {
      ...input,
      afterMedia: await mediaJustBefore(
        tx,
        ctx.phoneId,
        waMessageId,
        (deps.now ?? (() => new Date()))(),
      ),
    };
  await ensureOtherCategory(tx, ctx.tenantId);
  // Cuentas personales: lo que entra va por fuente (salario, freelance…); se crean la primera vez.
  if (ctx.personal) await ensureIncomeCategories(tx, ctx.tenantId);
  const incomeCategories = ctx.personal
    ? await tx
        .select({ id: schema.category.id, name: schema.category.name })
        .from(schema.category)
        .where(
          and(
            eq(schema.category.tenantId, ctx.tenantId),
            eq(schema.category.kind, "income"),
            eq(schema.category.isActive, true),
          ),
        )
        .orderBy(schema.category.sortOrder)
    : [];
  const categories = await tx
    .select({ id: schema.category.id, name: schema.category.name })
    .from(schema.category)
    .where(
      and(
        eq(schema.category.tenantId, ctx.tenantId),
        eq(schema.category.kind, "expense"),
        eq(schema.category.isActive, true),
      ),
    )
    .orderBy(schema.category.sortOrder);
  const [current] = waMessageId
    ? await tx
        .select({ id: schema.message.id })
        .from(schema.message)
        .where(eq(schema.message.waMessageId, waMessageId))
    : [];
  const accounts = await listAccounts(tx, ctx.tenantId);
  const reminders = await reminderAgentContext(tx, {
    tenantId: ctx.tenantId,
    phoneId: ctx.phoneId,
    role: ctx.role,
    now: (deps.now ?? (() => new Date()))(),
  });
  try {
    const result = await deps.agent.run(
      tx,
      {
        tenantId: ctx.tenantId,
        tenantName: ctx.tenantName,
        phoneId: ctx.phoneId,
        role: ctx.role,
        defaultCurrency: ctx.defaultCurrency,
        vesThreshold: ctx.vesThreshold,
        bsRateMode: ctx.bsRateMode ?? "bcv",
        accounts,
        ...(!ctx.personal && accounts.some((a) => a.kind === "cash") ? { asksAccount: true } : {}),
        categories,
        ...(ctx.personal ? { personal: true, incomeCategories } : {}),
        categoryExamples: await categoryExamples(tx, ctx.tenantId),
        today: ctx.today,
        sourceMessageDbId: current?.id ?? null,
        sourceWaMessageId: waMessageId,
        attachmentId,
        sourceChannel: input.kind === "text" ? "text" : input.kind === "voice" ? "voice" : "image",
        dashboardUrl: deps.config.dashboardUrl,
        billing: { dest: deps.config.paymentDest ?? {}, supportHint: deps.config.supportHint },
        ...(reminders ? { reminders } : {}),
      },
      input,
    );
    return {
      outbound: result.outbound,
      toolCalls: result.toolCalls,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      costUsd: result.costUsd,
    };
  } catch (err) {
    if (err instanceof LlmUnavailableError) {
      log.error({ err: err.message }, "LLM no disponible");
      return none([es.llmDown()]);
    }
    throw err;
  }
}

/**
 * Cómo quedan los presupuestos de las categorías que tocó lo recién guardado, una línea por
 * presupuesto y en la ventana de la fecha de cada gasto. Solo el dueño los ve.
 */
async function budgetLinesFor(
  tx: Tx,
  ctx: RouteCtx,
  items: { categoryId: string | null; businessDate: string }[],
  alertsOnly = false,
): Promise<string[]> {
  if (ctx.role !== "owner") return [];
  const byDate = new Map<string, Set<string>>();
  for (const i of items) {
    if (!i.categoryId) continue;
    const set = byDate.get(i.businessDate) ?? new Set<string>();
    set.add(i.categoryId);
    byDate.set(i.businessDate, set);
  }
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const [date, ids] of byDate) {
    for (const b of await budgetStatuses(tx, ctx.tenantId, asIsoDate(date), [...ids])) {
      const key = `${b.categoryId}:${b.from}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (alertsOnly && !es.budgetAlert(b)) continue;
      lines.push(es.budgetLine(b, ctx.today));
    }
  }
  return lines;
}

/** Ejecuta un borrador confirmado. Cada tipo de acción escribe en el ledger dentro de la transacción. */
async function executePending(
  tx: Tx,
  pending: typeof schema.pendingAction.$inferSelect,
  ctx: RouteCtx,
  nowTs: Date,
): Promise<RouteResult> {
  switch (pending.kind) {
    case "create_expense": {
      const draft = ExpenseDraft.parse(pending.payload);
      const fromLots = await saveDraftExpense(tx, ctx, draft);
      await tx
        .update(schema.pendingAction)
        .set({ status: "confirmed", resolvedAt: nowTs })
        .where(eq(schema.pendingAction.id, pending.id));
      const total = await expenseTotalForDay(tx, ctx.tenantId, asIsoDate(draft.businessDate));
      const budgets = await budgetLinesFor(tx, ctx, [draft]);
      const saved = ownerView(
        ctx,
        es.expenseSaved(total.usd, total.count, budgets, dayWord(ctx, draft.businessDate)),
        "✅ Guardado.",
      );
      return none([
        await withLeftLines(tx, ctx, saved, { accountIds: [draft.accountId], fromLots }),
      ]);
    }
    case "create_expenses": {
      const draft = ExpensesDraft.parse(pending.payload);
      let fromLots = false;
      for (const item of draft.items)
        fromLots = (await saveDraftExpense(tx, ctx, item)) || fromLots;
      await tx
        .update(schema.pendingAction)
        .set({ status: "confirmed", resolvedAt: nowTs })
        .where(eq(schema.pendingAction.id, pending.id));
      const last = draft.items[draft.items.length - 1];
      const total = await expenseTotalForDay(
        tx,
        ctx.tenantId,
        asIsoDate(last?.businessDate ?? ctx.today),
      );
      const budgets = await budgetLinesFor(tx, ctx, draft.items);
      const saved = ownerView(
        ctx,
        es.expensesSaved(
          draft.items.length,
          total.usd,
          total.count,
          budgets,
          dayWord(ctx, last?.businessDate ?? ctx.today),
        ),
        `✅ Guardados ${draft.items.length} gastos.`,
      );
      return none([
        await withLeftLines(tx, ctx, saved, {
          accountIds: draft.items.map((i) => i.accountId),
          fromLots,
        }),
      ]);
    }
    case "create_exchange": {
      const draft = ExchangeDraft.parse(pending.payload);
      await createExchangeLot(tx, {
        tenantId: ctx.tenantId,
        businessDate: draft.businessDate,
        usd: new Decimal(draft.usd),
        ves: new Decimal(draft.ves),
        rate: new Decimal(draft.rate),
        actor: { phoneId: ctx.phoneId },
        channel: "whatsapp",
        accountId: draft.accountId ?? null,
        fromAccountId: draft.fromAccountId ?? null,
      });
      await tx
        .update(schema.pendingAction)
        .set({ status: "confirmed", resolvedAt: nowTs })
        .where(eq(schema.pendingAction.id, pending.id));
      const balances =
        draft.accountId || draft.fromAccountId ? await accountBalances(tx, ctx.tenantId) : [];
      return none([
        es.exchangeSaved({
          usd: draft.usd,
          ves: draft.ves,
          rate: draft.rate,
          left: await lotBalance(tx, ctx.tenantId, draft.accountId ?? null),
          accounts: balances.filter(
            (a) => a.id === draft.accountId || a.id === draft.fromAccountId,
          ),
          // El primer cambio de un negocio a la BCV: ¿sus gastos en Bs salen de aquí?
          askMode: ctx.role === "owner" && (ctx.bsRateMode ?? "bcv") === "bcv",
        }),
      ]);
    }
    case "create_transfer": {
      const draft = TransferDraft.parse(pending.payload);
      try {
        await createTransfer(tx, {
          tenantId: ctx.tenantId,
          fromAccountId: draft.from.id,
          toAccountId: draft.to.id,
          fromAmount: new Decimal(draft.fromAmount),
          toAmount: new Decimal(draft.toAmount),
          fee: draft.fee ? new Decimal(draft.fee) : null,
          businessDate: asIsoDate(draft.businessDate),
          description: draft.description,
          actor: { phoneId: ctx.phoneId },
          channel: "whatsapp",
        });
      } catch (err) {
        // Una cuenta archivada mientras esperaba el Guardar.
        if (err instanceof TransferError) {
          await tx
            .update(schema.pendingAction)
            .set({ status: "cancelled", resolvedAt: nowTs })
            .where(eq(schema.pendingAction.id, pending.id));
          return none([es.transferUnclear("from", [])]);
        }
        throw err;
      }
      await tx
        .update(schema.pendingAction)
        .set({ status: "confirmed", resolvedAt: nowTs })
        .where(eq(schema.pendingAction.id, pending.id));
      const balances = await accountBalances(tx, ctx.tenantId);
      return none([
        es.transferSaved(
          draft,
          balances.filter((a) => a.id === draft.from.id || a.id === draft.to.id),
        ),
      ]);
    }
    case "create_income_day_total": {
      let draft = IncomeDayTotalDraft.parse(pending.payload);
      // La venta del día se revisa de nuevo al Guardar: otro borrador o el empleado pudieron
      // registrarla después de armar este. Sin esto, Guardar la sumaba dos veces.
      if (!draft.mode && draft.existingUsd === null) {
        const now = await existingDayTotal(tx, ctx.tenantId, asIsoDate(draft.businessDate));
        if (now.count > 0) {
          draft = { ...draft, existingUsd: now.usd.toFixed(2) };
          await tx
            .update(schema.pendingAction)
            .set({ payload: draft })
            .where(eq(schema.pendingAction.id, pending.id));
        }
      }
      // Un desglose sin cuadrar o un día ya cerrado no se guardan con "Guardar": piden decisión.
      if (draft.mismatch || (draft.existingUsd !== null && !draft.mode)) {
        return none([
          es.incomeDayTotalDraft({
            pendingId: pending.id,
            ...draft,
            today: ctx.today,
            replacedPrevious: false,
            methodLabel: (m) => PAYMENT_METHOD_LABELS[m as PaymentMethod] ?? m,
          }),
        ]);
      }
      const created = await createIncomeDayTotal(tx, {
        tenantId: ctx.tenantId,
        businessDate: asIsoDate(draft.businessDate),
        lines: draft.lines.map((l) => ({
          method: l.method,
          amount: new Decimal(l.amount),
          currency: l.currency,
          accountId: l.accountId ?? null,
        })),
        replace: draft.mode === "replace",
        actor: { phoneId: ctx.phoneId },
        sourceChannel: draft.sourceChannel,
        sourceMessageId: draft.sourceMessageId,
        attachmentId: draft.attachmentId,
        rate: {
          id: draft.rateId,
          value: draft.rateValue,
          effectiveDate: asIsoDate(draft.rateEffectiveDate),
          source: draft.rateSource,
        },
      });
      await tx
        .update(schema.pendingAction)
        .set({ status: "confirmed", resolvedAt: nowTs })
        .where(eq(schema.pendingAction.id, pending.id));
      const totals = await dayTotals(tx, ctx.tenantId, asIsoDate(draft.businessDate));
      const saved = ownerView(
        ctx,
        es.incomeSaved(totals.salesUsd, totals.expensesUsd, {
          replaced: created.replaced,
          isToday: draft.businessDate === ctx.today,
          dateLabel: formatShortDate(asIsoDate(draft.businessDate)),
          personal: ctx.personal ?? false,
        }),
        "✅ Venta guardada.",
      );
      return none([
        await withLeftLines(tx, ctx, saved, {
          accountIds: draft.lines.map((l) => l.accountId),
          fromLots: false,
        }),
      ]);
    }
    case "create_income_single": {
      const draft = IncomeSingleDraft.parse(pending.payload);
      await createIncomeSingle(tx, {
        tenantId: ctx.tenantId,
        businessDate: asIsoDate(draft.businessDate),
        line: {
          method: draft.method,
          amount: new Decimal(draft.amount),
          currency: draft.currency,
          accountId: draft.accountId ?? null,
          categoryId: draft.categoryId ?? null,
        },
        description: draft.description,
        actor: { phoneId: ctx.phoneId },
        sourceChannel: draft.sourceChannel,
        sourceMessageId: draft.sourceMessageId,
        attachmentId: draft.attachmentId,
        rate: {
          id: draft.rateId,
          value: draft.rateValue,
          effectiveDate: asIsoDate(draft.rateEffectiveDate),
          source: draft.rateSource,
        },
      });
      await tx
        .update(schema.pendingAction)
        .set({ status: "confirmed", resolvedAt: nowTs })
        .where(eq(schema.pendingAction.id, pending.id));
      const totals = await dayTotals(tx, ctx.tenantId, asIsoDate(draft.businessDate));
      const saved = ownerView(
        ctx,
        es.incomeSaved(totals.salesUsd, totals.expensesUsd, {
          replaced: 0,
          isToday: draft.businessDate === ctx.today,
          dateLabel: formatShortDate(asIsoDate(draft.businessDate)),
          personal: ctx.personal ?? false,
        }),
        ctx.personal ? "✅ Ingreso guardado." : "✅ Venta guardada.",
      );
      return none([
        await withLeftLines(tx, ctx, saved, { accountIds: [draft.accountId], fromLots: false }),
      ]);
    }
    case "edit_last": {
      const draft = EditLastDraft.parse(pending.payload);
      const after = await amendMovement(tx, {
        tenantId: ctx.tenantId,
        draft,
        actor: { phoneId: ctx.phoneId },
        now: nowTs,
      });
      await tx
        .update(schema.pendingAction)
        .set({ status: "confirmed", resolvedAt: nowTs })
        .where(eq(schema.pendingAction.id, pending.id));
      if (!after) return none([es.alreadyGone()]);
      return none([
        ownerView(
          ctx,
          es.amended(
            draft.type,
            await totalsFor(tx, ctx, draft.type, asIsoDate(after.businessDate)),
          ),
          "✅ Corregido.",
        ),
      ]);
    }
    case "delete_last": {
      const many = DeleteManyDraft.safeParse(pending.payload);
      if (many.success) {
        const items = many.data.items;
        let removed = 0;
        let lastGone: { businessDate: string } | null = null;
        for (const item of items) {
          const gone = await deleteMovement(tx, {
            tenantId: ctx.tenantId,
            movementId: item.movementId,
            actor: { phoneId: ctx.phoneId },
            now: nowTs,
          });
          if (gone) {
            removed += 1;
            lastGone = gone;
          }
        }
        await tx
          .update(schema.pendingAction)
          .set({ status: "confirmed", resolvedAt: nowTs })
          .where(eq(schema.pendingAction.id, pending.id));
        if (!removed || !lastGone) return none([es.alreadyGone()]);
        const type = items.every((i) => i.type === items[0]?.type)
          ? (items[0]?.type ?? null)
          : null;
        const sameDay = items.every(
          (i) => i.snapshot.businessDate === items[0]?.snapshot.businessDate,
        );
        const totals =
          type && sameDay ? await totalsFor(tx, ctx, type, asIsoDate(lastGone.businessDate)) : null;
        return none([
          es.deletedMany(removed, items.length, type, ctx.role === "owner" ? totals : null),
        ]);
      }
      const draft = DeleteLastDraft.parse(pending.payload);
      const gone = await deleteMovement(tx, {
        tenantId: ctx.tenantId,
        movementId: draft.movementId,
        actor: { phoneId: ctx.phoneId },
        now: nowTs,
      });
      await tx
        .update(schema.pendingAction)
        .set({ status: "confirmed", resolvedAt: nowTs })
        .where(eq(schema.pendingAction.id, pending.id));
      if (!gone) return none([es.alreadyGone()]);
      return none([
        ownerView(
          ctx,
          es.deleted(
            draft.type,
            await totalsFor(tx, ctx, draft.type, asIsoDate(gone.businessDate)),
          ),
          "✅ Eliminado.",
        ),
      ]);
    }
    default:
      return none([es.confirmationExpired()]);
  }
}

/**
 * Los totales del día son del dueño (DISENO-MVP: el empleado registra, no ve cierres). Al
 * empleado se le confirma sin cifras del negocio.
 */
/**
 * Escribe un renglón de un borrador de gasto. Si es de los lotes de cambio, la tasa se vuelve a
 * calcular aquí con los lotes bloqueados (otro gasto pudo tomar de ellos desde el borrador) y se
 * deja constancia de qué lote pagó. Devuelve true si salió de los lotes.
 */
async function saveDraftExpense(tx: Tx, ctx: RouteCtx, item: ExpenseDraft): Promise<boolean> {
  const businessDate = asIsoDate(item.businessDate);
  let rate = {
    id: item.rateId,
    value: item.rateValue,
    effectiveDate: asIsoDate(item.rateEffectiveDate),
    source: item.rateSource,
  };
  let parts: LotPart[] = [];
  const accountId = item.accountId ?? null;
  // De los lotes (su tasa) o de una cuenta en Bs (a la BCV, pero sus Bs salen de los lotes de la
  // cuenta para que queden al día).
  const plan = takesFromLots("expense", item.currency, item.rateSource, accountId)
    ? await planAllocation(tx, ctx.tenantId, new Decimal(item.amount), { lock: true, accountId })
    : null;
  if (plan) parts = plan.parts;
  if (item.rateSource === "exchange" && item.currency === "VES") {
    if (plan) {
      rate = {
        id: null,
        value: plan.rate.toFixed(8),
        effectiveDate: businessDate,
        source: "exchange",
      };
    } else {
      // Los cambios se borraron mientras esperaba: a la BCV.
      const { rate: bcv } = await rateFor(tx, businessDate);
      rate = {
        id: bcv.id,
        value: bcv.value.toFixed(8),
        effectiveDate: asIsoDate(bcv.effectiveDate),
        source: "bcv",
      };
    }
  }
  const created = await createExpense(tx, {
    tenantId: ctx.tenantId,
    businessDate,
    amount: new Decimal(item.amount),
    currency: item.currency,
    categoryId: item.categoryId,
    description: item.description,
    sourceChannel: item.sourceChannel,
    actor: { phoneId: ctx.phoneId },
    sourceMessageId: item.sourceMessageId,
    attachmentId: item.attachmentId,
    accountId,
    rate,
  });
  if (parts.length) await saveAllocation(tx, ctx.tenantId, created.id, parts);
  return rate.source === "exchange";
}

/**
 * Al guardar, el mensaje dice cuánto queda: el saldo de cada cuenta tocada (0013) o, sin cuentas,
 * los Bs que quedan de los cambios si el gasto salió de ellos.
 */
async function withLeftLines(
  tx: Tx,
  ctx: RouteCtx,
  out: Outbound,
  opts: { accountIds: (string | null | undefined)[]; fromLots: boolean },
): Promise<Outbound> {
  const ids = [...new Set(opts.accountIds.filter((id): id is string => !!id))];
  const lines: string[] = [];
  if (ids.length) {
    const all = await accountBalances(tx, ctx.tenantId);
    for (const id of ids) {
      const a = all.find((x) => x.id === id);
      if (a) lines.push(es.accountLeft(a));
    }
  } else if (opts.fromLots) {
    lines.push(es.exchangeLeft(await lotBalance(tx, ctx.tenantId, null)));
  }
  if (!lines.length || ctx.role !== "owner") return out;
  const tail = lines.join("\n");
  return out.type === "text" || out.type === "buttons"
    ? { ...out, body: `${out.body}\n${tail}` }
    : out;
}

function ownerView(ctx: RouteCtx, out: Outbound, employeeText: string): Outbound {
  return ctx.role === "owner" ? out : { type: "text", body: employeeText };
}

/** "hoy" o "del lun 29/09": el total que acompaña al guardado es el del día del gasto. */
function dayWord(ctx: RouteCtx, date: string): string {
  return date === ctx.today ? "hoy" : `del ${formatShortDate(asIsoDate(date))}`;
}

async function totalsFor(
  tx: Tx,
  ctx: RouteCtx,
  type: "expense" | "income",
  date: ReturnType<typeof asIsoDate>,
): Promise<{ usd: Decimal; count: number }> {
  if (type === "expense") return expenseTotalForDay(tx, ctx.tenantId, date);
  const t = await dayTotals(tx, ctx.tenantId, date);
  return { usd: t.salesUsd, count: t.count };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type Keyword = "menu" | "rate" | "help" | "close" | "delete" | "dashboard" | null;

export function classifyKeyword(text: string): Keyword {
  const t = text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .trim()
    .replace(/\s+/g, " ");
  if (
    [
      "hola",
      "buenas",
      "buenos dias",
      "buenas tardes",
      "buenas noches",
      "menu",
      "inicio",
      "hey",
      "epale",
    ].includes(t)
  )
    return "menu";
  if (
    [
      "tasa",
      "dolar",
      "bcv",
      "tasa bcv",
      "tasa del dia",
      "tasa de hoy",
      "a como esta el dolar",
      "cuanto esta el dolar",
      "en cuanto esta el dolar",
      "euro",
      "tasa euro",
      "tasa del euro",
      "a como esta el euro",
      "cuanto esta el euro",
      "en cuanto esta el euro",
      "dolar euro",
      "en cuanto esta el dolar euro",
      "tasa dolar y euro",
    ].includes(t)
  )
    return "rate";
  // "¿Cuáles son tus funciones?", "qué sabes hacer", "cómo te uso": mensaje corto, sin cifras.
  if (HELP_WORDS.test(t) && !/\d/.test(t) && t.split(" ").length <= 8) return "help";
  if (["cierre", "cierre de hoy", "cierre del dia", "como fue hoy", "como vamos hoy"].includes(t))
    return "close";
  if (
    [
      "borralo",
      "borrala",
      "eliminalo",
      "eliminala",
      "borra eso",
      "elimina eso",
      "borra el ultimo",
      "elimina el ultimo",
      "quita el ultimo",
      "quitalo",
    ].includes(t)
  )
    return "delete";
  // "link del dashboard", "pásame el enlace", "cuál es la página": mensaje corto, sin cifras y sin
  // hablar de pagos ("el link de pago" es de la renovación).
  if (
    DASHBOARD_WORDS.test(t) &&
    !/\d/.test(t) &&
    !/\b(pago|pagar|pague|renovar|renuevo)\b/.test(t) &&
    t.split(" ").length <= 8
  )
    return "dashboard";
  return null;
}

const HELP_WORDS =
  /^(ayuda|help|comandos|opciones|instrucciones)$|\b(tus funciones|que funciones|que (puedes|sabes|haces|mas puedes) hacer|que haces|que mas haces|para que sirves|como funcionas|como te uso|como se usa|como funciona esto)\b/;

const DASHBOARD_WORDS = /\b(dashboard|dashbord|dasboard|panel|link|enlace|pagina|web)\b/;

/** Cuerpo dentro del límite de Meta para botones y listas (1024): se recorta en vez de fallar. */
function clip(body: string, max: number): string {
  return body.length <= max ? body : `${body.slice(0, max - 1)}…`;
}

export async function sendOutbound(
  meta: MetaClient,
  to: string,
  original: Outbound,
): Promise<{ waMessageId: string }> {
  const out =
    original.type === "buttons" || original.type === "list"
      ? { ...original, body: clip(original.body, LIMITS.interactiveBody) }
      : original.type === "text"
        ? { ...original, body: clip(original.body, LIMITS.textBody) }
        : original;
  switch (out.type) {
    case "text":
      return meta.sendText(to, out.body);
    case "buttons":
      return meta.sendButtons(to, out.body, out.buttons, out.footer ? { footer: out.footer } : {});
    case "list":
      return meta.sendList(
        to,
        out.body,
        out.buttonLabel,
        out.sections,
        out.header ? { header: out.header } : {},
      );
    case "reaction":
      return meta.sendReaction(to, out.waMessageId, out.body);
  }
}

function bodyOf(out: Outbound): string {
  return out.body;
}

/** Estado final de un evento del webhook. El worker lo usa cuando un job agota los reintentos. */
export async function markWebhookEvent(
  db: Db,
  id: string,
  status: "done" | "ignored" | "expired" | "failed",
  error: string | null,
): Promise<void> {
  return markEvent(db, id, status, error);
}

async function markEvent(
  db: Db,
  id: string,
  status: "done" | "ignored" | "expired" | "failed",
  error: string | null,
) {
  await db
    .update(schema.webhookEvent)
    .set({ status, processedAt: new Date(), error })
    .where(eq(schema.webhookEvent.id, id));
}

function reviveInbound(payload: unknown): InboundMessage {
  const p = payload as InboundMessage & { timestamp: string | Date };
  return { ...p, timestamp: new Date(p.timestamp) };
}

function errMsg(err: unknown): string {
  return errorText(err);
}

type PendingRow = typeof schema.pendingAction.$inferSelect;

/** ¿Se puede guardar sin preguntar nada? Una tasa por elegir, un desglose sin cuadrar o un día ya cerrado, no. */
function readyToSave(p: PendingRow): boolean {
  if (p.kind === "create_expense") return !awaitsBsChoice([ExpenseDraft.parse(p.payload)]);
  if (p.kind === "create_expenses") return !awaitsBsChoice(ExpensesDraft.parse(p.payload).items);
  if (p.kind === "create_income_day_total") {
    const d = IncomeDayTotalDraft.parse(p.payload);
    return !d.mismatch && (d.existingUsd === null || Boolean(d.mode));
  }
  return true;
}

/** Ids de lo que este teléfono escribió en esta transacción (`created_at` es `now()`), según el tipo. */
async function writtenNow(tx: Tx, kind: string, phoneId: string): Promise<string[]> {
  const mine = <T extends typeof schema.movement | typeof schema.accountTransfer>(t: T) =>
    and(eq(t.createdByPhoneId, phoneId), isNull(t.deletedAt), sql`${t.createdAt} = now()`);
  if (kind === "create_transfer") {
    const t = schema.accountTransfer;
    return (await tx.select({ id: t.id }).from(t).where(mine(t))).map((r) => r.id);
  }
  if (kind === "create_exchange") {
    const l = schema.exchangeLot;
    const rows = await tx
      .select({ id: l.id })
      .from(l)
      .where(
        and(
          eq(l.createdByPhoneId, phoneId),
          eq(l.source, "exchange"),
          isNull(l.deletedAt),
          sql`${l.createdAt} = now()`,
        ),
      );
    return rows.map((r) => r.id);
  }
  const m = schema.movement;
  return (await tx.select({ id: m.id }).from(m).where(mine(m))).map((r) => r.id);
}

/**
 * Deshace lo que guardó una tarjeta (0023): borra sus movimientos (a la papelera), su
 * transferencia o su cambio. Devuelve false si no se puede porque un gasto ya tomó Bs de ese
 * cambio o transferencia: primero hay que borrar o mover ese gasto.
 */
async function undoSaved(tx: Tx, p: PendingRow, ctx: RouteCtx, now: Date): Promise<boolean> {
  const actor = { phoneId: ctx.phoneId };
  for (const id of p.savedIds ?? []) {
    try {
      if (p.kind === "create_transfer")
        await deleteTransfer(tx, { tenantId: ctx.tenantId, transferId: id, actor, now });
      else if (p.kind === "create_exchange")
        await deleteExchangeLot(tx, { tenantId: ctx.tenantId, lotId: id, actor, now });
      else await deleteMovement(tx, { tenantId: ctx.tenantId, movementId: id, actor, now });
    } catch (err) {
      if ((err instanceof TransferError || err instanceof ExchangeError) && err.code === "in_use")
        return false;
      // Ya no estaba (borrado desde el dashboard o con "bórralo"): no hay nada que deshacer.
      if ((err instanceof TransferError || err instanceof ExchangeError) && err.code === "missing")
        continue;
      throw err;
    }
  }
  return true;
}

const CARD_REF = /^(fix|cancel):/;

/** El id del borrador de una tarjeta de crear: tiene Corregir o Cancelar y ninguna decisión. */
function cardPendingId(o: Outbound): string | null {
  if (o.type !== "buttons") return null;
  if (o.buttons.some((b) => /^(confirm|choice):/.test(b.id))) return null;
  const ref = o.buttons.find((b) => CARD_REF.test(b.id));
  return ref ? ref.id.slice(ref.id.indexOf(":") + 1) : null;
}

/**
 * Guardado al instante (0023), al final de cada turno:
 * - lo que una corrección reemplazó (cancelado con `saved_ids`) se borra;
 * - cada borrador de crear que no espera una decisión se guarda ya, y queda abierto 15 minutos
 *   para corregirlo o deshacerlo; su tarjeta pasa a "guardado" con los totales del día.
 */
/** Lo que puede cumplir un recordatorio: un gasto o un ingreso suelto (US-307). */
const LINKABLE: readonly string[] = ["create_expense", "create_income_single"];

/** Cumple el recordatorio con el movimiento guardado; su texto para H24, o null si ya no aplica. */
async function closeReminderByRecord(
  tx: Tx,
  ctx: RouteCtx,
  id: string,
  movementId: string | undefined,
  now: Date,
): Promise<string | null> {
  if (!movementId || ctx.role !== "owner") return null;
  const row = await getReminder(tx, ctx.tenantId, id);
  if (!row?.text || row.status === "cancelled" || row.status === "expired") return null;
  if (row.status === "done" && row.linkedMovementId) return null;
  await markReminderDone(tx, row, { phoneId: ctx.phoneId }, now, movementId);
  return row.text;
}

async function settleTurnDrafts(
  tx: Tx,
  ctx: RouteCtx,
  outbound: Outbound[],
  now: Date,
  /** Marcas del hábito que deja este turno (`habit_streak_line`). */
  marks: { name: string; args: unknown }[] = [],
  /** Las marcas de la IA en este turno: `reminder_link` dice qué recordatorio cumple un borrador. */
  turnCalls: { name: string; args: unknown }[] = [],
): Promise<Outbound[]> {
  const pa = schema.pendingAction;
  const replaced = await tx
    .select()
    .from(pa)
    .where(
      and(eq(pa.phoneId, ctx.phoneId), eq(pa.status, "cancelled"), sql`${pa.savedIds} is not null`),
    );
  // Recordatorios que cumplía lo que esta corrección reemplaza (US-307): pasan al registro nuevo.
  const carried: string[] = [];
  for (const r of replaced) {
    if (r.savedIds?.length)
      for (const rem of await tx
        .select({ id: schema.reminder.id })
        .from(schema.reminder)
        .where(inArray(schema.reminder.linkedMovementId, r.savedIds)))
        carried.push(rem.id);
    await undoSaved(tx, r, ctx, now);
    await tx.update(pa).set({ savedIds: null }).where(eq(pa.id, r.id));
  }
  const fresh = await tx
    .select()
    .from(pa)
    .where(
      and(
        eq(pa.phoneId, ctx.phoneId),
        eq(pa.status, "pending"),
        eq(pa.autoSave, true),
        isNull(pa.savedIds),
      ),
    )
    .orderBy(pa.createdAt);
  let out = outbound;
  // Racha (hábitos US-102): una vez al día, en la primera tarjeta guardada del dueño; no en una
  // corrección (este turno reemplazó una tarjeta guardada).
  let streakDone = ctx.role !== "owner" || replaced.length > 0;
  // Oferta del aviso de las 8 pm (US-206): una vez en la vida, en una tarjeta del dueño.
  let offerDone = ctx.role !== "owner";
  // Retención E3: la pregunta, en una sola tarjeta por turno.
  let askDone = ctx.role !== "owner";
  for (const p of fresh) {
    // Solo el borrador cuya tarjeta sale en este turno: "Guardar mi parte" de una cuenta dividida
    // o lo que espera una decisión siguen esperando su botón.
    const card = out.findIndex((o) => cardPendingId(o) === p.id);
    if (card < 0 || !readyToSave(p)) continue;
    const before = new Set(await writtenNow(tx, p.kind, ctx.phoneId));
    const result = await executePending(tx, p, ctx, now);
    const [after] = await tx.select({ status: pa.status }).from(pa).where(eq(pa.id, p.id));
    if (after?.status !== "confirmed") {
      // No se guardó (la venta del día se encontró con otra, o una cuenta archivada): va lo que
      // dijo el guardado en lugar de la tarjeta.
      out = [...out.slice(0, card), ...result.outbound, ...out.slice(card + 1)];
      continue;
    }
    const savedIds = (await writtenNow(tx, p.kind, ctx.phoneId)).filter((id) => !before.has(id));
    await tx
      .update(pa)
      .set({ status: "pending", resolvedAt: null, savedIds })
      .where(eq(pa.id, p.id));
    const saved = result.outbound[0];
    // Lo que quedó sin cuenta: la tarjeta pregunta (cash-in-drawer US-004). Si lo guardado ya trae
    // sus botones (la primera pregunta de la tasa de un cambio), esos mandan.
    const ask =
      saved && saved.type !== "buttons" ? await accountAskFor(tx, ctx, p, savedIds) : null;
    if (saved) {
      let next = es.savedCard(out[card] as Outbound, saved, p.id, p.kind, ask);
      // El recordatorio que este registro cumple (US-307): cumplido y enlazado, con H24.
      const link = turnCalls.find(
        (c) => c.name === REMINDER_LINK && (c.args as { pendingId?: string }).pendingId === p.id,
      );
      const reminderIds = link
        ? [(link.args as { id: string }).id]
        : LINKABLE.includes(p.kind)
          ? carried.splice(0)
          : [];
      for (const id of reminderIds) {
        const closed = await closeReminderByRecord(tx, ctx, id, savedIds[0], now);
        if (closed) {
          next = es.withStreakLine(next, es.reminderClosedLine(closed));
          marks.push({ name: "reminder_done_by_record", args: { id } });
        }
      }
      if (!streakDone) {
        streakDone = true;
        const line = await streakLineFor(tx, ctx, now);
        if (line) {
          const withLine = es.withStreakLine(next, line.text);
          if (withLine !== next) {
            next = withLine;
            marks.push({ name: "habit_streak_line", args: line.args });
          }
        }
      }
      if (!askDone) {
        const id = await reengageAskFor(tx, ctx, now);
        if (id === null) askDone = true;
        else {
          // Sin lugar para los dos botones: la próxima tarjeta que quepa (hasta 48 h, o E3-r).
          const asked = es.withReengageAsk(next, id);
          if (asked) {
            askDone = true;
            // Con la pregunta, la tarjeta ya tiene 3 botones: la oferta H7 no cabe.
            offerDone = true;
            next = asked;
            marks.push({ name: REENGAGE_ASK_MARK, args: { v: id } });
          }
        }
      }
      if (!offerDone) {
        const n = await nudgeOfferFor(tx, ctx, now);
        if (n === null) offerDone = true;
        else {
          const offered = es.withNudgeOffer(next);
          // Sin lugar para el botón: la próxima tarjeta (hasta el día 7 de la racha).
          if (offered) {
            offerDone = true;
            next = offered;
            marks.push({ name: NUDGE_OFFER, args: { n } });
          }
        }
      }
      out = [...out.slice(0, card), next, ...out.slice(card + 1)];
    }
  }
  return out;
}

const PRIVACY_NOTICE = "privacy_notice_v2";
const PRIVACY_NOTICE_P4 = "privacy_notice_p4";
const PRIVACY_NOTICE_P4B = "privacy_notice_p4b";

/** Las líneas de hábitos y puntos de la ayuda: H51 «Avisos», luego RW-help (dueño, con `xp`). */
async function helpExtra(tx: Tx, ctx: RouteCtx): Promise<string[]> {
  const flags = await habitSettings(tx);
  return [
    ...(flags.prefs ? [es.PREFS_HELP_LINE] : []),
    ...(flags.xp && ctx.role === "owner" ? [es.pointsHelpLine] : []),
  ];
}

const pointsCtx = (deps: ProcessDeps, ctx: RouteCtx) => ({
  tenantId: ctx.tenantId,
  role: ctx.role,
  personal: ctx.personal === true,
  inTrial: ctx.inTrial === true,
  dashboardUrl: deps.config.dashboardUrl,
  privacyContact: deps.config.privacyContact ?? DEFAULT_PRIVACY_CONTACT,
  now: (deps.now ?? (() => new Date()))(),
});

/** ¿Este teléfono ya recibió esa línea de la política (H53, o PR-R4 de P4)? */
async function sentPrivacyNotice(
  tx: Tx,
  phoneId: string,
  marker: string = PRIVACY_NOTICE,
): Promise<boolean> {
  const [hit] = await tx
    .select({ id: schema.message.id })
    .from(schema.message)
    .where(
      and(
        eq(schema.message.phoneId, phoneId),
        eq(schema.message.direction, "out"),
        sql`${schema.message.toolCalls} @> ${JSON.stringify([{ name: marker }])}::jsonb`,
      ),
    )
    .limit(1);
  return Boolean(hit);
}
