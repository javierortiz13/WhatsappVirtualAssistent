import type { Button, ListSection } from "../whatsapp/client";

/** Mensaje saliente ya decidido, independiente del transporte. Lo envía el worker con MetaClient. */
export type Outbound =
  | { type: "text"; body: string }
  | { type: "buttons"; body: string; buttons: Button[]; footer?: string }
  | { type: "list"; body: string; buttonLabel: string; sections: ListSection[]; header?: string }
  /** Reacción sobre un mensaje del usuario: gratis y no gasta el cupo de servicio (ADR-014). `body` es el emoji. */
  | { type: "reaction"; body: string; waMessageId: string };

/**
 * Junta dos mensajes en uno (ADR-014: una respuesta = un mensaje). El cuerpo del primero va
 * arriba; los botones o la lista del segundo mandan. Una reacción no se fusiona.
 */
export function mergeOutbound(first: Outbound, second: Outbound): Outbound[] {
  if (first.type === "reaction" || second.type === "reaction") return [first, second];
  const body = `${first.body}\n\n${second.body}`;
  if (second.type === "text" && first.type !== "text") return [{ ...first, body }];
  return [{ ...second, body }];
}

/** Ids de botones y filas. El handler determinista enruta por prefijo, nunca por el título. */
export const IDS = {
  menuExpense: "menu:expense",
  menuIncome: "menu:income",
  menuClose: "menu:close",
  confirm: (pendingId: string) => `confirm:${pendingId}`,
  fix: (pendingId: string) => `fix:${pendingId}`,
  cancel: (pendingId: string) => `cancel:${pendingId}`,
  /** Decisiones sobre un borrador que no son Guardar/Corregir/Cancelar (desglose, día ya cerrado). */
  choice: (pendingId: string, key: ChoiceKey) => `choice:${key}:${pendingId}`,
  currency: (c: "USD" | "VES") => `currency:${c}`,
  category: (categoryId: string) => `cat:${categoryId}`,
  /** «Sí, créala» (11/11): crea la categoría y pasa ahí el gasto `movementId`; «No»: `catnew:no`. */
  categoryNew: (movementId: string, name: string) => `catnew:${movementId}:${name}`,
  categoryNewNo: () => "catnew:no",
  /** Renovar el plan: método elegido para un plan y meses (03/10). */
  renew: (method: RenewMethod, plan: string, months: number) => `renew:${method}:${plan}:${months}`,
  /** Ya pagó y mandó la referencia sin haber elegido método: un toque y queda reportado. */
  renewRef: (method: RenewMethod, reference: string) => `renewref:${method}:${reference}`,
  /** 04/12: «Sí, es mi pago» bajo la captura del comprobante (la referencia va en la intención). */
  renewProof: "renewproof:yes",
  /** De dónde sale la tasa de los gastos en Bs (0012): BCV, los cambios USDT o preguntar. */
  bsMode: (mode: BsMode) => `bsmode:${mode}`,
  /** Confirmar o no "eliminar mi cuenta" (0017). */
  erase: (answer: "yes" | "no") => `erase:${answer}`,
  /** Registro por WhatsApp (0018): "signup:kind:personal", "signup:cur:USD", "signup:type:food"… */
  signup: (value: string) => `signup:${value}`,
  /** Encuesta del día 10 y resumen del día 12 (0019): "survey:fair:5-8", "survey:continue:yes". */
  survey: (question: string, answer: string) => `survey:${question}:${answer}`,
  /** Recarga elegida (07/10): "recharge:s" (+20 por $1) o "recharge:m" (+100 por $4). */
  recharge: (id: string) => `recharge:${id}`,
  /** De qué cuenta fue lo de la tarjeta (PRD cash-in-drawer US-005). */
  pay: (pendingId: string, accountId: string) => `pay:${pendingId}:${accountId}`,
  /** "Varios métodos": la venta se cobró de varias formas (US-005, C8). */
  paySplit: (pendingId: string) => `paysplit:${pendingId}`,
  /** Una cuenta de arranque que todavía no tiene: se crea al tocarla (US-006). */
  payNew: (pendingId: string, starterId: string) => `paynew:${pendingId}:${starterId}`,
  /** Apagar o encender avisos (hábitos US-204, US-211): "pref:nudges_off", "pref:keep:all_off"… */
  pref: (value: PrefValue) => `pref:${value}`,
  /** Recordatorios (hábitos P3): "rem:done:<id>", "rem:snooze:<id>", "rem:del:<id>"… */
  reminder: (action: ReminderAction, id: string) => `rem:${action}:${id}`,
  /** H17: «9 de la mañana» / «9 de la noche». */
  reminderAmPm: (half: "am" | "pm") => `rem:ampm:${half}`,
  /** «Ver recordatorios» de un paquete (H20). */
  reminderList: () => "rem:list",
  /** «Hoy no gasté nada» del aviso de las 8 pm (hábitos US-212), con la fecha de Caracas del aviso. */
  habitNoSpend: (date: string) => `habit:nospend:${date}`,
  /** Botones del cierre del día de las 8 pm: «Eso es todo» y «Anotar algo más». */
  habitClose: (action: "done" | "more", date: string) => `habit:close:${action}:${date}`,
  /** Ritmo diario v2 (A-0055): «Tasa de hoy» de M (la misma respuesta que «tasa»). */
  rateToday: "rate:today",
  /**
   * Ritmo diario v2: «Nada por ahora» de A, «Ya está» de N y «Mañana lo vemos» de la plantilla d2.
   */
  cadence: (action: CadenceAction) => `cad:${action}`,
} as const;

export const CADENCE_ACTIONS = ["nada", "ya", "later"] as const;
export type CadenceAction = (typeof CADENCE_ACTIONS)[number];

export const REMINDER_ACTIONS = ["done", "snooze", "del", "fix", "open"] as const;
export type ReminderAction = (typeof REMINDER_ACTIONS)[number];

/**
 * `nudges_off` / `all_off` abren la tarjeta de confirmación (botones «Apagar avisos» y «No me
 * recuerdes»); `yes:*` es su «Sí, apágalos», que vale en cualquier momento; `keep:*`, su «No».
 */
export const PREF_VALUES = [
  "nudges_off",
  "all_off",
  "yes:nudges_off",
  "yes:all_off",
  "keep:nudges_off",
  "keep:all_off",
  "on",
  /** H8 «Avísame a las 8» de la oferta en la tarjeta (US-206): enciende solo el aviso de racha. */
  "optin",
  /**
   * Retención E3 (A-0051): «Sí, recuérdame» y «No, gracias» de la pregunta en la tarjeta (E3,
   * E3-n, E3-r) y de la plantilla E3-t.
   */
  "reengage_yes",
  "reengage_no",
  /** Ritmo diario v2 (A-0055): «Menos mensajes» (pasa a ligero). */
  "cadence_less",
] as const;
export type PrefValue = (typeof PREF_VALUES)[number];

export const BS_MODES = ["bcv", "usdt", "ask"] as const;
export type BsMode = (typeof BS_MODES)[number];

export const RENEW_METHODS = ["pago_movil", "zelle", "binance"] as const;
export type RenewMethod = (typeof RENEW_METHODS)[number];
const isRenewMethod = (v: string | undefined): v is RenewMethod =>
  (RENEW_METHODS as readonly string[]).includes(v ?? "");

/** usdt / bcv: respuesta a "¿De dónde salieron estos Bs?" sobre un borrador de gasto (0012). */
export const CHOICE_KEYS = ["stated", "breakdown", "replace", "append", "usdt", "bcv"] as const;
export type ChoiceKey = (typeof CHOICE_KEYS)[number];

export type ParsedReplyId =
  | { kind: "menu"; action: "expense" | "income" | "close" }
  | { kind: "confirm" | "fix" | "cancel"; pendingId: string }
  | { kind: "choice"; key: ChoiceKey; pendingId: string }
  | { kind: "currency"; currency: "USD" | "VES" }
  | { kind: "category"; categoryId: string }
  | { kind: "category_new"; movementId: string; name: string }
  | { kind: "category_new_no" }
  | { kind: "renew"; method: RenewMethod; plan: string; months: number }
  | { kind: "renew_ref"; method: RenewMethod; reference: string }
  | { kind: "renew_proof" }
  | { kind: "bs_mode"; mode: BsMode }
  | { kind: "erase"; answer: "yes" | "no" }
  | { kind: "signup"; value: string }
  | { kind: "survey"; question: "fair" | "expensive" | "continue"; answer: string }
  | { kind: "recharge"; id: string }
  | { kind: "pay"; pendingId: string; accountId: string }
  | { kind: "pay_split"; pendingId: string }
  | { kind: "pay_new"; pendingId: string; starterId: string }
  | { kind: "pref"; value: PrefValue }
  | { kind: "reminder"; action: ReminderAction; id: string }
  | { kind: "reminder_ampm"; half: "am" | "pm" }
  | { kind: "reminder_list" }
  | { kind: "habit_nospend"; date: string }
  | { kind: "habit_close"; action: "done" | "more"; date: string }
  | { kind: "rate_today" }
  | { kind: "cadence"; action: CadenceAction }
  /** P4 (US-424): botones de «mis puntos». */
  | { kind: "points"; action: "how" | "levels" | "invite" }
  | { kind: "unknown"; raw: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseReplyId(raw: string): ParsedReplyId {
  const [prefix, ...rest] = raw.split(":");
  const value = rest.join(":");
  switch (prefix) {
    case "menu":
      if (value === "expense" || value === "income" || value === "close")
        return { kind: "menu", action: value };
      break;
    case "confirm":
    case "fix":
    case "cancel":
      if (value) return { kind: prefix, pendingId: value };
      break;
    case "choice": {
      const [key, ...idParts] = rest;
      const pendingId = idParts.join(":");
      if ((CHOICE_KEYS as readonly string[]).includes(key ?? "") && pendingId)
        return { kind: "choice", key: key as ChoiceKey, pendingId };
      break;
    }
    case "currency":
      if (value === "USD" || value === "VES") return { kind: "currency", currency: value };
      break;
    case "cat":
      // Un id que no es UUID haría fallar la consulta en Postgres (y el job dos veces).
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))
        return { kind: "category", categoryId: value };
      break;
    case "catnew": {
      if (value === "no") return { kind: "category_new_no" };
      const [movementId, ...nameParts] = rest;
      const name = nameParts.join(":").trim();
      if (UUID.test(movementId ?? "") && name.length >= 2 && name.length <= 40)
        return { kind: "category_new", movementId: movementId as string, name };
      break;
    }
    case "renew": {
      const [method, plan, months] = rest;
      const n = Number(months);
      if (isRenewMethod(method) && plan && Number.isInteger(n) && n >= 1 && n <= 12)
        return { kind: "renew", method, plan, months: n };
      break;
    }
    case "renewref": {
      const [method, ...refParts] = rest;
      const reference = refParts.join(":");
      if (isRenewMethod(method) && /^[A-Z0-9-]{4,30}$/i.test(reference))
        return { kind: "renew_ref", method, reference };
      break;
    }
    case "renewproof":
      if (value === "yes") return { kind: "renew_proof" };
      break;
    case "erase":
      if (value === "yes" || value === "no") return { kind: "erase", answer: value };
      break;
    case "rem": {
      const [action, id] = rest;
      if (action === "ampm" && (id === "am" || id === "pm"))
        return { kind: "reminder_ampm", half: id };
      if (action === "list" && rest.length === 1) return { kind: "reminder_list" };
      if ((REMINDER_ACTIONS as readonly string[]).includes(action ?? "") && UUID.test(id ?? ""))
        return { kind: "reminder", action: action as ReminderAction, id: id as string };
      break;
    }
    case "habit": {
      const [what, date] = rest;
      if (what === "nospend" && rest.length === 2 && /^\d{4}-\d{2}-\d{2}$/.test(date ?? ""))
        return { kind: "habit_nospend", date: date as string };
      const [, action, day] = rest;
      if (
        what === "close" &&
        rest.length === 3 &&
        (action === "done" || action === "more") &&
        /^\d{4}-\d{2}-\d{2}$/.test(day ?? "")
      )
        return { kind: "habit_close", action, date: day as string };
      break;
    }
    case "pts":
      if (value === "how" || value === "levels" || value === "invite")
        return { kind: "points", action: value };
      break;
    case "rate":
      if (value === "today") return { kind: "rate_today" };
      break;
    case "cad":
      if ((CADENCE_ACTIONS as readonly string[]).includes(value))
        return { kind: "cadence", action: value as CadenceAction };
      break;
    case "pref":
      if ((PREF_VALUES as readonly string[]).includes(value))
        return { kind: "pref", value: value as PrefValue };
      break;
    case "signup":
      if (value) return { kind: "signup", value };
      break;
    case "pay": {
      const [pendingId, accountId] = rest;
      if (UUID.test(pendingId ?? "") && UUID.test(accountId ?? "") && rest.length === 2)
        return { kind: "pay", pendingId: pendingId as string, accountId: accountId as string };
      break;
    }
    case "paysplit":
      if (UUID.test(value)) return { kind: "pay_split", pendingId: value };
      break;
    case "paynew": {
      const [pendingId, starterId] = rest;
      if (UUID.test(pendingId ?? "") && /^[a-z_]{1,12}$/.test(starterId ?? "") && rest.length === 2)
        return { kind: "pay_new", pendingId: pendingId as string, starterId: starterId as string };
      break;
    }
    case "recharge":
      if (/^[a-z]{1,4}$/.test(value)) return { kind: "recharge", id: value };
      break;
    case "survey": {
      const [question, answer] = rest;
      if (
        (question === "fair" || question === "expensive" || question === "continue") &&
        answer &&
        /^[a-z0-9-]{1,12}$/.test(answer)
      )
        return { kind: "survey", question, answer };
      break;
    }
    case "bsmode":
      if ((BS_MODES as readonly string[]).includes(value))
        return { kind: "bs_mode", mode: value as BsMode };
      break;
    default:
      break;
  }
  return { kind: "unknown", raw };
}
