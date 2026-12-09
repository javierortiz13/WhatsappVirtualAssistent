import { GRACE_DAYS, TRIAL_DAYS, TRIAL_MESSAGES } from "../billing/plans";
import { POINT_RULES } from "../billing/rewards";
import {
  addDays,
  asIsoDate,
  businessDateOf,
  formatShortDate,
  type IsoDate,
  lastDayOfMonth,
  monthNameEs,
  weekday,
} from "../domain/dates";
import { Decimal, formatMoney, parseVenezuelanAmount, type RateOrigin } from "../domain/money";
import { type PagoMovilData, splitPagoMovilDest } from "../domain/pago-movil";
import { IDS, type Outbound, type RenewMethod } from "./outbound";
import { INVITEE_NOTICE, leyendaQuoteLine } from "./points-es";

/**
 * Todo texto que ve el usuario vive aquí (Fase 4). Habla Rocco, "tu amigo fiel con tus finanzas"
 * (guía de voz: `docs/marca/rocco.md`): español venezolano, tuteo, corto, cercano como un hermano.
 * La chispa va solo en saludos, ayuda y momentos buenos; en pagos, errores, límites y borrados habla
 * claro y serio. Un emoji funcional como máximo; 🐾 solo cuando Rocco se presenta.
 * Las cifras llegan ya calculadas por el backend; aquí solo se formatean.
 */

/** `eur`: euro oficial del BCV de la misma fecha (null si la fila no lo trae). */
type RateDay = { value: Decimal; eur?: Decimal | null | undefined; effectiveDate: IsoDate };
export type RateInfo = {
  current: RateDay | null;
  next: RateDay | null;
  /** La vigente tiene más de 3 días hábiles: puede estar desactualizada. */
  stale: boolean;
};

const MENU_BUTTONS = [
  { id: IDS.menuExpense, title: "Registrar gasto" },
  { id: IDS.menuIncome, title: "Registrar venta" },
  { id: IDS.menuClose, title: "Ver cierre" },
];
/** Una persona no vende: registra ingresos (19/10). */
const PERSONAL_MENU_BUTTONS = [
  { id: IDS.menuExpense, title: "Registrar gasto" },
  { id: IDS.menuIncome, title: "Registrar ingreso" },
  { id: IDS.menuClose, title: "Ver cierre" },
];

export function rateLine(r: RateInfo): string {
  if (!r.current) return "Tasa BCV: no disponible por ahora";
  const eur = r.current.eur ? ` · euro *${formatMoney(r.current.eur, "VES")}*` : "";
  const base = `Tasa BCV hoy: dólar *${formatMoney(r.current.value, "VES")}*${eur} (vigente ${formatShortDate(r.current.effectiveDate)})`;
  return r.stale ? `${base} ⚠️ puede estar desactualizada` : base;
}

export function menu(r: RateInfo, personal = false, note: string | null = null): Outbound {
  return {
    type: "buttons",
    body: `${rateLine(r)}\n${note ? `${note}\n` : ""}¿Qué quieres hacer?`,
    buttons: personal ? PERSONAL_MENU_BUTTONS : MENU_BUTTONS,
  };
}

export function welcomeOwner(
  tenantName: string,
  assistantName: string,
  r: RateInfo,
  personal = false,
): Outbound {
  return {
    type: "buttons",
    body:
      `✅ Listo, tu número quedó vinculado a *${tenantName}*.\n\n` +
      `¡Epa! Soy *${assistantName}* 🐾, tu pana con las finanzas. Soy un asistente automático: me escribes como a un amigo y yo te llevo la cuenta, pendiente de la tasa por ti:\n` +
      "• _gasté 15$ en champú_\n" +
      (personal
        ? "• _me pagaron el sueldo, 300$_\n"
        : "• _hoy vendí 350$: 200 efectivo, 100 pago móvil, 50 punto_\n") +
      "• _cómo va el mes_\n\n" +
      "También me puedes mandar una nota de voz o la factura en foto o PDF.\n\n" +
      rateLine(r),
    buttons: personal ? PERSONAL_MENU_BUTTONS : MENU_BUTTONS,
  };
}

export function welcomeEmployee(displayName: string | null, tenantName: string): Outbound {
  const hi = displayName ? `¡Epa, ${displayName}! Soy Rocco 🐾.` : "¡Epa! Soy Rocco 🐾.";
  return {
    type: "text",
    body:
      `${hi} Quedaste registrado como empleado de *${tenantName}*. Me puedes pasar gastos y ventas; los cierres los ve el dueño.\n` +
      "Ejemplo: _gasté 5$ en hielo_",
  };
}

export function rate(r: RateInfo): Outbound {
  if (!r.current) {
    return {
      type: "text",
      body: "No tengo la tasa BCV cargada todavía. Inténtalo más tarde o revisa bcv.org.ve.",
    };
  }
  // Todas las tasas de una vez (11/10): dólar y euro, la vigente y la próxima.
  const rows = (d: RateDay, bold: boolean) => {
    const b = (v: Decimal) => (bold ? `*${formatMoney(v, "VES")}*` : formatMoney(v, "VES"));
    return [`Dólar: ${b(d.value)}`, ...(d.eur ? [`Euro: ${b(d.eur)}`] : [])];
  };
  const lines = [
    `💵 *Tasa BCV* · vigente hoy (${formatShortDate(r.current.effectiveDate)})`,
    ...rows(r.current, true),
  ];
  if (r.next)
    lines.push("", `Próxima (${formatShortDate(r.next.effectiveDate)}):`, ...rows(r.next, false));
  if (r.stale) {
    lines.push(
      `⚠️ Esta tasa es del ${formatShortDate(r.current.effectiveDate)}; no he podido actualizarla. Verifica en bcv.org.ve antes de usarla.`,
    );
  }
  return { type: "text", body: lines.join("\n") };
}

export function help(
  dashboardUrl: string,
  supportHint: string | null,
  personal = false,
  /** Negocio con cuenta de efectivo (cash-in-drawer C17): dice que pregunta cuando no sabe. */
  asksAccount = false,
  /** Líneas de hábitos (H51…), después de "Corregir o borrar lo último". */
  extra: string[] = [],
): Outbound {
  const lines = [
    "Soy Rocco 🐾. Esto es todo lo que puedo hacer por ti:",
    "• Registrar gastos: _gasté 15$ en champú_, o nota de voz, o la factura en foto o PDF",
    personal
      ? "• Registrar ingresos: _me pagaron el sueldo, 300$_, _cobré 80$ de un freelance_, _me llegó una remesa de 50$_"
      : "• Registrar ventas: _hoy vendí 350$: 200 efectivo, 150 pago móvil_",
    "• Cierre: _cierre de hoy_, _cómo va el mes_, _cuánto gasté en insumos esta semana_",
    "• Tasa: _tasa_ (igual yo estoy pendiente de ella en cada movimiento)",
    "• Calculadora: _cuánto es 8000 bs en $_, _17€ en bs_, _suma 12.030,30 + 26.171,78 + 56.706_, _divide 120$ entre 4_",
    "• Dividir la cuenta: manda la foto de la factura con _dividir: yo la pizza, Pedro la hamburguesa_ y te digo cuánto paga cada quien",
    "• Pago móvil: mándame la foto de los datos y te los paso listos para copiar en el banco",
    "• Cambios USDT: _cambié 100 usdt a 970_ y tus gastos en Bs salen a esa tasa",
    "• Presupuestos: _cuánto me queda en insumos_",
    asksAccount
      ? "• Cuentas: _crea la cuenta Banesco en bolívares con 5.000_, _mis cuentas_, _cómo va Banesco_, y al gastar _con Banesco_ o _en efectivo_. Si no me lo dices y no sé de qué cuenta fue, te pregunto."
      : "• Cuentas: _crea la cuenta Banesco en bolívares con 5.000_, _mis cuentas_, _cómo va Banesco_, y al gastar _con Banesco_ o _en efectivo_",
    "• Transferencias: _pasé 100$ de Zelle a Binance_, _compré 50 usdt con 49.000 bs_",
    "• Corregir o borrar lo último: _no, eran 25_, _bórralo_",
    ...extra,
    `Para ver, corregir o exportar todo: ${dashboardUrl}`,
  ];
  if (supportHint)
    lines.push(`Si algo no funciona, escríbele a una persona del equipo: ${supportHint}`);
  return { type: "text", body: lines.join("\n") };
}

/** "link del dashboard" (03/10): el enlace y cómo entrar. El empleado no tiene dashboard. */
export function dashboardLink(
  dashboardUrl: string,
  role: "owner" | "employee",
  /** false: se registró por WhatsApp y todavía no conectó el panel a un correo (0018). */
  panelLinked = true,
): Outbound {
  if (role === "owner" && !panelLinked)
    return {
      type: "text",
      body: [
        `📊 Tu dashboard: ${dashboardUrl}/login`,
        "Ahí ves, corriges y exportas todos tus movimientos, y pones presupuestos por categoría.",
        "Entra con tu correo, toca *Ya me registré con Rocco* y mándame aquí el código de 6 dígitos que te aparezca. Así queda conectado a tu número.",
      ].join("\n"),
    };
  if (role === "employee")
    return {
      type: "text",
      body: "El dashboard lo ve el dueño del negocio. Tú puedes registrar gastos y ventas por aquí.",
    };
  return {
    type: "text",
    body: [
      `📊 Tu dashboard: ${dashboardUrl}`,
      "Ahí ves, corriges y exportas todos tus movimientos, y pones presupuestos por categoría.",
      "Para entrar escribe tu correo: te mandamos un enlace y entras con un toque.",
    ].join("\n"),
  };
}

export function unknownNumber(registerUrl: string): Outbound {
  return {
    type: "text",
    body: `¡Epa! Soy Rocco 🐾, tu pana con las finanzas. Todavía no nos conocemos: crea tu cuenta aquí y arrancamos: ${registerUrl}`,
  };
}

/** Conocido que pasó el límite de mensajes: un solo aviso, luego silencio hasta que venza la ventana. */
export function tooFast(): Outbound {
  return {
    type: "text",
    body: "Epa, me llegaron muchos mensajes seguidos. Dame unos minutos y seguimos.",
  };
}

/** Número del dueño todavía sin verificar: solo acepta el código del dashboard. */
/** Negocio suspendido por plan vencido: sin LLM, con el contacto para renovar. Los datos siguen. */
export function planExpired(supportHint: string | null): Outbound {
  const contact = supportHint ? ` Si necesitas ayuda: ${supportHint}` : "";
  return {
    type: "text",
    body: `Tu plan venció y por ahora no puedo registrar nada. Tus datos siguen guardados. Para renovarlo escribe *renovar* y te digo cómo pagar.${contact}`,
  };
}

// ---------------------------------------------------------------- eliminar la cuenta (0017)

/** Día en Caracas de un instante, como "lun 21/10". */
const dayEs = (d: Date) => formatShortDate(businessDateOf(d));

/** Confirmación de "eliminar mi cuenta": qué se borra, la papelera de 15 días y el Excel antes. */
export function eraseConfirm(tenantName: string, dashboardUrl: string): Outbound {
  return {
    type: "buttons",
    body: `⚠️ Vas a eliminar *${tenantName}*: movimientos, cuentas, fotos, mensajes, números y el acceso al panel.\n\nQueda 15 días en la papelera por si te equivocaste; después se borra para siempre.\n\nSi quieres guardar tus datos, descarga antes el Excel en ${dashboardUrl}/ajustes/exportar\n\n¿Eliminamos la cuenta?`,
    buttons: [
      { id: IDS.erase("yes"), title: "Sí, eliminar" },
      { id: IDS.erase("no"), title: "No, cancelar" },
    ],
  };
}

export function eraseCancelled(): Outbound {
  return {
    type: "text",
    body: "Listo, no borré nada. Tus datos siguen como estaban y yo sigo aquí.",
  };
}

/** La confirmación venció (más de 10 minutos) o no la pidió este número. */
export function eraseExpired(): Outbound {
  return {
    type: "text",
    body: "Esa confirmación ya venció. Si quieres eliminar tu cuenta, escribe *eliminar mi cuenta* otra vez.",
  };
}

/** Quedó en la papelera: hasta cuándo y cómo recuperarla. */
export function deletionScheduled(tenantName: string, purgeAfter: Date): Outbound {
  return {
    type: "text",
    body: `Listo. *${tenantName}* quedó en la papelera y se borra para siempre el *${dayEs(purgeAfter)}*. Si fue un error, escribe *recuperar mi cuenta* antes de esa fecha.`,
  };
}

/** Lo que responde el bot a un negocio en la papelera (una vez al día). */
export function deletionPending(tenantName: string, purgeAfter: Date | null): Outbound {
  const when = purgeAfter ? ` el *${dayEs(purgeAfter)}*` : " pronto";
  return {
    type: "text",
    body: `La cuenta *${tenantName}* está en la papelera y se borra para siempre${when}. Para recuperarla escribe *recuperar mi cuenta*.`,
  };
}

export function deletionPendingEmployee(): Outbound {
  return {
    type: "text",
    body: "La cuenta de este negocio está en proceso de eliminación y por ahora no puedo registrar nada.",
  };
}

/** Recuperada. Si había entrado por impago, sigue suspendida: cómo renovar. */
export function tenantRestored(tenantName: string, stillSuspended: boolean): Outbound {
  return {
    type: "text",
    body: stillSuspended
      ? `Recuperamos *${tenantName}* con todos sus datos. Tu plan sigue vencido: escribe *renovar* para activarlo.`
      : `Recuperamos *${tenantName}* con todos sus datos. Todo sigue como estaba. ¡Qué bueno tenerte de vuelta!`,
  };
}

export function eraseOwnerOnly(): Outbound {
  return {
    type: "text",
    body: "Solo el dueño puede eliminar el negocio. Si quieres que quiten tu número, pídeselo al dueño: lo hace en el panel, en Ajustes → Números.",
  };
}

/** Aviso de impago (0017) a los 60 y 83 días suspendido, dentro de la ventana de 24 h. */
export function retentionNotice(tenantName: string, trashOn: Date, dashboardUrl: string): Outbound {
  return {
    type: "text",
    body: `Tu plan de *${tenantName}* sigue vencido. Guardamos tus datos hasta el *${dayEs(trashOn)}*; después pasan a la papelera y a los 15 días se borran. Para conservarlos escribe *renovar*, o descarga tu Excel en ${dashboardUrl}/ajustes/exportar`,
  };
}

/** Prueba gratis que llegó a su límite (mensajes o red de seguridad): sin LLM, activar el plan. */
export function trialLimit(supportHint: string | null, messages: number | null = null): Outbound {
  const contact = supportHint ? ` Si necesitas ayuda: ${supportHint}` : "";
  const what = messages
    ? `los *${messages} mensajes* de tu prueba gratis`
    : "el límite de uso de tu prueba gratis";
  return {
    type: "text",
    body: `Usaste ${what}, así que por ahora no puedo registrar nada. Tus datos siguen guardados. Para seguir, activa tu plan: escribe *renovar* y te digo cómo pagar.${contact}`,
  };
}

/** Aviso único al 80 % de los mensajes de la prueba. */
export function trialWarning(v: { left: number; cap: number }): Outbound {
  return {
    type: "text",
    body: `Ojo: te quedan *${v.left} de ${v.cap} mensajes* de tu prueba gratis. Para rendirlos, mándame varios gastos en un solo mensaje: _pan 3$, queso 8$, refresco 2$_.`,
  };
}

/** Lo mismo para un empleado: el que activa el plan es el dueño. */
export function trialLimitEmployee(tenantName: string): Outbound {
  return {
    type: "text",
    body: `La prueba gratis de *${tenantName}* llegó a su límite de uso y por ahora no puedo registrar nada. Avísale al dueño para que active el plan; lo registrado sigue guardado.`,
  };
}

// ---------------------------------------------------------------- renovar el plan (03/10)

const RENEW_METHOD_LABELS: Record<RenewMethod, string> = {
  pago_movil: "Pago móvil",
  zelle: "Zelle",
  binance: "Binance",
};

export type RenewQuoteView = {
  method: RenewMethod;
  currency: "VES" | "USD" | "USDT";
  amount: Decimal.Value;
  rateKind: "bcv_usd" | "bcv_eur" | null;
  rateValue: Decimal.Value | null;
};

/** "*Bs 19.468,72* (tasa euro 973,93)", "*$19,99*", "*19,99 USDT*". */
function renewAmount(q: RenewQuoteView): string {
  if (q.currency === "USDT") return `*${formatMoney(q.amount, "USD").replace("$", "")} USDT*`;
  if (q.currency === "USD") return `*${formatMoney(q.amount, "USD")}*`;
  const rate = q.rateValue
    ? ` (tasa ${q.rateKind === "bcv_eur" ? "euro" : "BCV"} ${formatMoney(q.rateValue, "VES").replace("Bs ", "")})`
    : "";
  return `*${formatMoney(q.amount, "VES")}*${rate}`;
}

const monthsText = (n: number) => (n === 1 ? "1 mes" : `${n} meses`);

export type RenewOfferView = {
  planName: string;
  planId: string;
  /** Si pidió cambiarse de plan, el nombre del actual. */
  fromPlanName: string | null;
  stateKind: "trial" | "active" | "grace" | "expired" | "suspended";
  endsAt: IsoDate | null;
  daysLeft: number | null;
  months: number;
  quotes: RenewQuoteView[];
  supportHint: string | null;
  /** Precio fundador (0019): ya va descontado en los montos. */
  founder?: { pct: number; until: string } | null | undefined;
  /** Nivel Leyenda (P4, US-417): el 10 %, ya descontado (RW-quote). */
  leyendaPct?: number | undefined;
  /** Mensajes usados y el tope (de la prueba o del mes). */
  usage?: { used: number; cap: number; trial: boolean } | null | undefined;
};

function renewStateLine(v: RenewOfferView): string {
  const when = v.endsAt ? formatShortDate(v.endsAt) : null;
  const left =
    v.daysLeft !== null && v.daysLeft > 0
      ? ` (${v.daysLeft === 1 ? "falta 1 día" : `faltan ${v.daysLeft} días`})`
      : "";
  switch (v.stateKind) {
    case "trial":
      return when ? `Tu prueba gratis termina el ${when}${left}.` : "Estás en la prueba gratis.";
    case "active":
      return when ? `Vence el ${when}${left}.` : "Tu plan está activo.";
    case "grace":
      // R1 (dev-handoff 2026-10-19, cumplimiento verbatim): la fecha en que vence la gracia (E+3).
      if (v.usage?.trial)
        return when && v.endsAt
          ? `Tu prueba terminó el ${when}. Si activas tu plan antes del ${formatShortDate(addDays(v.endsAt, GRACE_DAYS))}, sigo registrando sin parar.`
          : "Tu prueba terminó.";
      return when
        ? `Venció el ${when}; tienes 3 días de gracia antes de que se suspenda.`
        : "Tu plan venció.";
    default:
      return when ? `Venció el ${when} y está suspendido.` : "Tu plan está suspendido.";
  }
}

/**
 * Beta (0021): durante la prueba Rocco no habla de precios. A "renovar", "recargar", "mi plan" o
 * "¿cuántos mensajes me quedan?" responde lo que queda.
 */
export function betaTrial(v: {
  endsAt: IsoDate | null;
  daysLeft: number | null;
  used: number;
  cap: number;
}): Outbound {
  const left = Math.max(0, v.cap - v.used);
  const msgs = `*${left} de ${v.cap} mensajes*`;
  const until = v.endsAt ? ` (hasta el ${formatShortDate(v.endsAt)})` : "";
  const line =
    v.daysLeft !== null && v.daysLeft > 1
      ? `Te quedan *${v.daysLeft} días*${until} y ${msgs}.`
      : v.daysLeft === 1
        ? `Te queda *1 día*${until} y ${msgs}.`
        : `Hoy es el último día de tu prueba y te quedan ${msgs}.`;
  return {
    type: "text",
    body: [
      "*Tu prueba gratis* · beta de Rocco",
      line,
      "Durante la prueba no pagas nada. Cuando termine te cuento cómo seguir conmigo.",
    ].join("\n"),
  };
}

/** Plan, vencimiento y cuánto cuesta renovar por cada método, con un botón por método. */
export function renewOffer(v: RenewOfferView): Outbound {
  const head = v.fromPlanName
    ? `*Cambiar a ${v.planName}* (hoy tienes ${v.fromPlanName})`
    : `*Tu plan: ${v.planName}*`;
  const lines = [head, renewStateLine(v)];
  if (v.usage && (v.stateKind === "trial" || v.stateKind === "active"))
    lines.push(
      `Llevas *${v.usage.used} de ${v.usage.cap} mensajes* ${v.usage.trial ? "de tu prueba" : "este mes"}.`,
    );
  if (v.founder)
    lines.push(
      `🎁 Precio de fundador: ${v.founder.pct} % menos hasta el ${formatShortDate(asIsoDate(v.founder.until))}. Ya va descontado.`,
    );
  if (v.leyendaPct) lines.push(leyendaQuoteLine(Boolean(v.founder)));
  if (v.quotes.length === 0) {
    lines.push(
      v.supportHint
        ? `Para renovar escríbenos: ${v.supportHint}`
        : "Para renovar escríbele a quien te dio de alta.",
    );
    return { type: "text", body: lines.join("\n") };
  }
  lines.push(`Renovar ${monthsText(v.months)}:`);
  for (const q of v.quotes) lines.push(`• ${RENEW_METHOD_LABELS[q.method]}: ${renewAmount(q)}`);
  lines.push("¿Cómo vas a pagar?");
  return {
    type: "buttons",
    body: lines.join("\n"),
    buttons: v.quotes.map((q) => ({
      id: IDS.renew(q.method, v.planId, v.months),
      title: RENEW_METHOD_LABELS[q.method],
    })),
  };
}

/**
 * Pago móvil (04/12): los datos uno por línea, para copiarlos con el dedo, y el monto de hoy sin
 * separador de miles («Bs 19468,72»), como se escribe en la app del banco. null si los datos de
 * cobro no vienen en tres partes («banco | teléfono | cédula») o el monto no es en Bs.
 */
function pagoMovilPayLines(q: RenewQuoteView, dest: string, today: IsoDate): string[] | null {
  if (q.method !== "pago_movil" || q.currency !== "VES") return null;
  const d = splitPagoMovilDest(dest);
  if (!d) return null;
  const [, mm, dd] = today.split("-");
  const amount = new Decimal(q.amount).toFixed(2).replace(".", ",");
  return [d.bank, d.phone, d.id, `Monto de hoy, ${dd}/${mm}: Bs ${amount}`];
}

/** Datos para pagar por el método elegido y qué mandar después. */
export function renewPayTo(v: {
  quote: RenewQuoteView;
  dest: string;
  planName: string;
  months: number;
  today: IsoDate;
}): Outbound {
  const pm = pagoMovilPayLines(v.quote, v.dest, v.today);
  return {
    type: "text",
    body: [
      `*${RENEW_METHOD_LABELS[v.quote.method]}* · Plan ${v.planName}, ${monthsText(v.months)}`,
      ...(pm ?? [`Monto: ${renewAmount(v.quote)}`, `Datos: ${v.dest}`]),
      "Cuando pagues, mándame la referencia o la captura del comprobante. Ejemplo: _ref 123456_",
    ].join("\n"),
  };
}

/**
 * 04/12: la captura del comprobante del pago del plan, con la intención abierta y el monto que
 * coincide. Con la referencia leída, un botón la reporta igual que «ref Y».
 */
export function renewProofRead(v: {
  currency: "VES" | "USD" | "USDT";
  total: string;
  reference: string;
}): Outbound {
  const money =
    v.currency === "VES"
      ? formatMoney(v.total, "VES")
      : `${formatMoney(v.total, "USD")}${v.currency === "USDT" ? " USDT" : ""}`;
  return {
    type: "buttons",
    body: `Vi tu comprobante de ${v.currency === "VES" ? "Pago Móvil" : "pago"}: ${money}, ref ${v.reference}. ¿Es el pago de tu plan?`,
    buttons: [{ id: IDS.renewProof, title: "Sí, es mi pago" }],
  };
}

/** 04/12: el comprobante coincide pero no se lee la referencia. */
export function renewProofNoReference(): Outbound {
  return {
    type: "text",
    body: "Vi tu comprobante, pero no leo la referencia. Escríbemela así: ref 123456",
  };
}

export function renewReported(v: {
  quote: RenewQuoteView;
  planName: string;
  months: number;
  reference: string;
}): Outbound {
  return {
    type: "text",
    body: `✅ Recibí tu pago: Plan ${v.planName}, ${monthsText(v.months)}, ${renewAmount(v.quote)}, ref ${v.reference}. Lo verificamos y te aviso por aquí.`,
  };
}

/** Mandó la referencia sin haber elegido método: un botón por método reporta de una vez. */
export function renewWhichMethod(reference: string, methods: RenewMethod[]): Outbound {
  return {
    type: "buttons",
    body: `Recibí la referencia ${reference}. ¿Por dónde pagaste?`,
    buttons: methods.map((m) => ({
      id: IDS.renewRef(m, reference),
      title: RENEW_METHOD_LABELS[m],
    })),
  };
}

export function renewTooMany(supportHint: string | null): Outbound {
  return {
    type: "text",
    body: `Ya tienes 3 pagos por verificar. Espera a que los revisemos${supportHint ? ` o escríbenos: ${supportHint}` : "."}`,
  };
}

export function replaceOwnerOnly(): Outbound {
  return {
    type: "text",
    body: "Reemplazar la venta del día lo hace el dueño. Puedes tocar *Agregar* o *Cancelar*.",
  };
}

export function renewOwnerOnly(): Outbound {
  return { type: "text", body: "El plan lo renueva el dueño del negocio." };
}

export function renewUnavailable(supportHint: string | null): Outbound {
  return {
    type: "text",
    body: `No pude calcular el monto ahora mismo. Inténtalo en unos minutos${supportHint ? ` o escríbenos: ${supportHint}` : "."}`,
  };
}

export function paymentVerified(planName: string, paidUntil: IsoDate | null): Outbound {
  return {
    type: "text",
    body: `✅ Pago verificado. Tu plan ${planName} quedó activo${paidUntil ? ` hasta el ${formatShortDate(paidUntil)}` : ""}. ¡Gracias por la confianza!`,
  };
}

export function paymentRejected(v: {
  reference: string | null;
  reason: string | null;
  supportHint: string | null;
}): Outbound {
  const ref = v.reference ? ` con referencia ${v.reference}` : "";
  const why = v.reason ? ` Motivo: ${v.reason}.` : "";
  const help = v.supportHint ? ` Si crees que es un error, escríbenos: ${v.supportHint}` : "";
  return {
    type: "text",
    body: `No pudimos verificar tu pago${ref}.${why} Revisa los datos y vuelve a mandarme la referencia.${help}`,
  };
}

export function askCode(registerUrl: string): Outbound {
  return {
    type: "text",
    body: `Para activar este número, envíame el código de 6 dígitos que ves en ${registerUrl}`,
  };
}

/** Código incorrecto. No dice a qué negocio pertenece el número. */
export function codeMismatch(): Outbound {
  return {
    type: "text",
    body: "Ese código no coincide. Revisa el que muestra la pantalla de vinculación y envíamelo de nuevo.",
  };
}

export function codeExpired(registerUrl: string): Outbound {
  return {
    type: "text",
    body: `Ese código ya venció o se agotaron los intentos. Genera otro en ${registerUrl} y envíamelo.`,
  };
}

export function outOfScope(): Outbound {
  return {
    type: "buttons",
    body: "Eso se me escapa, pana: lo mío es tu plata. Gastos, ventas, cierres, tasa, calculadora, cambios USDT y cuentas. Escribe *ayuda* y te enseño todo lo que sé hacer. ¿Qué hacemos?",
    buttons: MENU_BUTTONS,
  };
}

/** Ventas, cierres y consultas existen en el menú pero llegan en S3: se dice claro y se ofrece el gasto. */
export function comingSoon(): Outbound {
  return {
    type: "text",
    body: "Eso todavía no lo sé hacer por chat. Lo que sí: _gasté 15$ en champú_ · _hoy vendí 350$: 200 efectivo, 150 pago móvil_ · _cierre_ · _cómo va el mes_ · _mis cuentas_ · _no, eran 25_ · _bórralo_. Escribe *ayuda* para ver todo.",
  };
}

export function ownerOnly(): Outbound {
  return { type: "text", body: "El cierre lo ve el dueño. Tú puedes registrar gastos y ventas." };
}

export function promptExpense(): Outbound {
  return {
    type: "text",
    body: "Dime el gasto. Ejemplo: _gasté 15$ en champú_ o mándame la factura en foto o PDF.",
  };
}

export function promptIncome(personal = false): Outbound {
  return {
    type: "text",
    body: personal
      ? "Dime qué te entró. Ejemplo: _me pagaron el sueldo, 300$_ o _cobré 80$ de un freelance_"
      : "Dime la venta del día. Ejemplo: _hoy vendí 350$: 200 efectivo, 100 pago móvil, 50 punto_",
  };
}

export function promptFix(): Outbound {
  return {
    type: "text",
    body: "Dime qué cambio. Ejemplo: _eran 25_, _es mantenimiento_, _fue el sábado_.",
  };
}

export function confirmationExpired(): Outbound {
  return { type: "text", body: "Esa confirmación ya venció. Mándame el gasto de nuevo." };
}

/** Guardar sobre una tarjeta que ya se guardó (0023), o una que el barrido de 0022 guardó. */
export function draftAlreadySaved(): Outbound {
  return {
    type: "text",
    body: "Ese ya quedó guardado ✅. Si quieres cambiarlo, dime _corrige el último_ o _borra el último_.",
  };
}

/** Deshacer o Corregir sobre una tarjeta que ya se deshizo o que una corrección reemplazó. */
export function alreadyUndone(): Outbound {
  return {
    type: "text",
    body: "Ese ya no está: lo corregiste o lo deshiciste antes. Si fue un error, mándamelo de nuevo.",
  };
}

/** Deshacer un cambio o una transferencia cuyos Bs ya usó un gasto. */
export function undoBlocked(kind: string): Outbound {
  const what = kind === "create_transfer" ? "esa transferencia" : "ese cambio";
  return {
    type: "text",
    body: `No puedo deshacer ${what}: ya hay gastos que usaron esos Bs. Bórralos o muévelos primero desde el dashboard.`,
  };
}

/** Título de la tarjeta de crear → el de la tarjeta guardada (0023). */
const SAVED_TITLES: [RegExp, string][] = [
  [/\*Gasto anotado\*/, "✅ *Gasto guardado*"],
  [/\*(\d+) gastos anotados\*/, "✅ *$1 gastos guardados*"],
  [/\*Venta del día anotada\*/, "✅ *Venta del día guardada*"],
  [/\*Ingreso anotado\*/, "✅ *Ingreso guardado*"],
  [/\*Transferencia anotada\*/, "✅ *Transferencia guardada*"],
  [/\*Compra de USDT anotada\*/, "✅ *Compra de USDT guardada*"],
  [/\*Cambio anotado\*/, "✅ *Cambio guardado*"],
  [/Descarté el borrador anterior sin guardar\./, "✏️ Corregido: reemplacé el anterior."],
];

/**
 * Tarjeta ya guardada (0023): el borrador con su título de "guardado", debajo lo que dijo el
 * guardado (totales del día, presupuesto, saldo de la cuenta) sin repetir el "✅ Guardado", y
 * los botones Corregir y Deshacer. Transferencias y cambios no se corrigen: solo Deshacer.
 */
/** Una cuenta en la pregunta de la tarjeta. `balance` solo en la tarjeta del dueño. */
export type AskAccount = {
  id: string;
  name: string;
  currency: string;
  kind: string;
  balance?: Decimal.Value | null;
};

/**
 * "¿Cómo lo pagaste?" en la tarjeta guardada (PRD cash-in-drawer US-004…US-006, textos C5–C13).
 * Las candidatas primero, luego las demás cuentas, la de arranque que falta y "Varios métodos".
 */
export type AccountAskView = {
  candidates: AskAccount[];
  others: AskAccount[];
  starter: { id: string; name: string } | null;
  /** Venta del día con un renglón sin método (C8). */
  varios: boolean;
  /** Tarjeta del dueño: las filas muestran el saldo (C7). */
  owner: boolean;
  /** Para C13: el nombre a sugerir entre las candidatas que no cupieron, si alguna pasa las guardas. */
  hintFor?: (leftOut: AskAccount[]) => string | null;
};

/** Título cortado: el límite menos uno y "…", para que no parezca otra cuenta (C7). */
function cut(name: string, max: number): string {
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

/** C7: el saldo para el dueño; para los demás, solo la moneda. */
function askRowDescription(a: AskAccount, owner: boolean): string {
  if (owner && a.balance !== undefined && a.balance !== null)
    return `Saldo: ${accountMoney(a, a.balance)}`;
  if (a.currency === "VES") return "En bolívares";
  return a.kind === "crypto" ? "En USDT" : "En dólares";
}

/** C5: la pregunta, según lo que se guardó. */
function askQuestion(kind: string, several: boolean): string {
  if (kind === "create_income_day_total" || kind === "create_income_single")
    return "¿Cómo te pagaron?";
  return several ? "¿Cómo los pagaste?" : "¿Cómo lo pagaste?";
}

const LIST_ROWS = 10;

/** La tarjeta con la pregunta: botones con 2 o menos candidatas; si no, una lista (US-004). */
function askCard(
  body: string,
  pendingId: string,
  kind: string,
  several: boolean,
  ask: AccountAskView,
): Outbound {
  const question = `${body}\n\n${askQuestion(kind, several)}`;
  const [a, b] = ask.candidates;
  const sameStart =
    a && b && a.name.slice(0, LIMIT_BUTTON - 1) === b.name.slice(0, LIMIT_BUTTON - 1);
  if (
    ask.candidates.length <= 2 &&
    ask.candidates.length &&
    !ask.starter &&
    !ask.varios &&
    !sameStart
  )
    return {
      type: "buttons",
      body: question,
      buttons: [
        ...ask.candidates.map((c) => ({
          id: IDS.pay(pendingId, c.id),
          title: cut(c.name, LIMIT_BUTTON),
        })),
        { id: IDS.cancel(pendingId), title: "Deshacer" },
      ],
    };
  const fixed = [
    ...(ask.varios
      ? [
          {
            id: IDS.paySplit(pendingId),
            title: "Varios métodos",
            description: "Me escribes cuánto fue por cada uno",
          },
        ]
      : []),
    { id: IDS.fix(pendingId), title: "Corregir" },
    { id: IDS.cancel(pendingId), title: "Deshacer" },
  ];
  const starter = ask.starter
    ? [
        {
          id: IDS.payNew(pendingId, ask.starter.id),
          title: cut(ask.starter.name, LIMIT_ROW),
          description: "Cuenta nueva: la creo al tocarla",
        },
      ]
    : [];
  const room = LIST_ROWS - fixed.length - starter.length;
  // Si no caben, salen primero las otras cuentas y después las candidatas, desde el final.
  const shownCandidates = ask.candidates.slice(0, Math.max(0, room));
  const shownOthers = ask.others.slice(0, Math.max(0, room - shownCandidates.length));
  const leftOut = ask.candidates.slice(shownCandidates.length);
  const hint = leftOut.length && ask.hintFor ? ask.hintFor(leftOut) : null;
  const row = (c: AskAccount) => ({
    id: IDS.pay(pendingId, c.id),
    title: cut(c.name, LIMIT_ROW),
    description: askRowDescription(c, ask.owner),
  });
  return {
    type: "list",
    body:
      hint && question.length + hint.length + 50 <= LIMIT_BODY
        ? `${question}\n\n¿No ves la cuenta? Escríbela: _fue de ${hint}_`
        : question,
    buttonLabel: "Elegir cuenta",
    sections: [
      { rows: [...starter, ...shownCandidates.map(row), ...shownOthers.map(row), ...fixed] },
    ],
  };
}

const LIMIT_BUTTON = 20;
const LIMIT_BODY = 1024;
const LIMIT_ROW = 24;

export function savedCard(
  draft: Outbound,
  saved: Outbound,
  pendingId: string,
  kind: string,
  ask?: AccountAskView | null,
): Outbound {
  let body = draft.body;
  for (const [re, title] of SAVED_TITLES) body = body.replace(re, title);
  const plain = kind === "create_transfer" || kind === "create_exchange";
  // El primer renglón de lo guardado repite lo de la tarjeta: en transferencias y cambios es la
  // línea entera; en gastos y ventas, la primera oración.
  const rest = plain
    ? saved.body.split("\n").slice(1).join("\n")
    : saved.body.replace(
        /^✅ (Guardados? ?(\d+ gastos)?|Venta guardada|Ingreso guardado|Corregido|Eliminado)\.\s*/,
        "",
      );
  if (rest.trim()) body = `${body}\n\n${rest.trim()}`;
  // El primer cambio con la tasa BCV pregunta de dónde salen los Bs: esos botones mandan.
  if (saved.type === "buttons") return { type: "buttons", body, buttons: saved.buttons };
  // Una tarjeta muy larga no cabe con la pregunta (1.024): va la de siempre y el cierre lo muestra.
  if (ask && body.length + 80 <= LIMIT_BODY)
    return askCard(body, pendingId, kind, kind === "create_expenses", ask);
  return {
    type: "buttons",
    body,
    buttons: plain
      ? [{ id: IDS.cancel(pendingId), title: "Deshacer" }]
      : [
          { id: IDS.fix(pendingId), title: "Corregir" },
          { id: IDS.cancel(pendingId), title: "Deshacer" },
        ],
  };
}

/** La cuenta quedó puesta (US-005, US-007): ✅ sobre el toque o la respuesta, sin texto. */
export function accountSet(inboundId: string): Outbound {
  return { type: "reaction", body: "✅", waMessageId: inboundId };
}

/** C12: después de tocar "Varios métodos". */
export function promptSplitMethods(): Outbound {
  return {
    type: "text",
    body: "Dime cuánto fue por cada método. Ejemplo: _200 efectivo, 150 pago móvil_",
  };
}

/** C10: la cuenta de arranque se creó al tocarla y lo de la tarjeta quedó ahí. */
export function starterCreated(v: {
  name: string;
  several: boolean;
  owner: boolean;
  dashboardUrl: string;
}): Outbound {
  const lo = v.several ? "los" : "lo";
  return {
    type: "text",
    body: v.owner
      ? `✅ Creé la cuenta *${v.name}* y ${lo} anoté ahí. Si ya tenías plata en ella, ponle el saldo inicial en el panel: ${v.dashboardUrl}/ajustes/cuentas`
      : `✅ Creé la cuenta *${v.name}* y ${lo} anoté ahí. Si ya tenía plata, el dueño le pone el saldo inicial en el panel.`,
  };
}

/** Descartar un borrador: reacción sobre el toque de "Cancelar". Gratis y suficiente como acuse. */
export function cancelled(inboundId: string): Outbound {
  return { type: "reaction", body: "🗑️", waMessageId: inboundId };
}

export function llmDown(): Outbound {
  return {
    type: "text",
    body: "Se me enredó algo y ahora mismo no puedo procesar esto. Inténtalo en unos minutos.",
  };
}

export function mediaNotYet(kind: "audio" | "image"): Outbound {
  return {
    type: "text",
    body:
      kind === "audio"
        ? "Las notas de voz llegan pronto. Por ahora escríbeme el gasto: _gasté 15$ en champú_"
        : "Las fotos de facturas llegan pronto. Por ahora escríbeme el gasto: _gasté 15$ en champú_",
  };
}

// ---------------------------------------------------------------- notas de voz (US-B5)

/** Acuse inmediato de la nota de voz: una reacción, gratis (ADR-014), mientras se transcribe. */
export function audioAck(inboundId: string): Outbound {
  return { type: "reaction", body: "🎧", waMessageId: inboundId };
}

/** La transcripción entre comillas; va en el mismo envío que el borrador o la pregunta. */
export function transcript(text: string): Outbound {
  return { type: "text", body: `🎤 "${text.length > 300 ? `${text.slice(0, 297)}…` : text}"` };
}

export function audioTooLong(): Outbound {
  return {
    type: "text",
    body: "Solo proceso notas de voz cortas, de menos de 2 minutos. ¿Me la repites más corta?",
  };
}

export function audioUnclear(): Outbound {
  return { type: "text", body: "No pude escuchar bien la nota de voz. ¿Me lo escribes, porfa?" };
}

// ---------------------------------------------------------------- fotos de facturas (US-B6)

export function imageAck(inboundId: string): Outbound {
  return { type: "reaction", body: "🧾", waMessageId: inboundId };
}

/** Qué leyó el sistema en la foto o el PDF; va en el mismo envío que el borrador. */
export function receiptRead(r: {
  vendor: string;
  date: string;
  total: string;
  currency: string;
  document_type?: "expense" | "sales" | "pago_movil" | "usdt_exchange" | "unknown";
  isPdf?: boolean;
}): Outbound {
  const parts = [r.vendor || "proveedor no legible"];
  if (r.total) parts.push(`${r.total} ${r.currency === "unknown" ? "" : r.currency}`.trim());
  if (r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date)) parts.push(formatShortDate(asIsoDate(r.date)));
  const what = r.document_type === "sales" ? "el reporte de ventas" : "la factura";
  return { type: "text", body: `🧾 Leí ${what}: ${parts.join(" · ")}` };
}

/**
 * Factura que no se pudo leer (03/10): en un solo mensaje se pide todo lo que falta (gasto o
 * venta, monto con moneda y en qué fue) para que la respuesta siguiente ya sea el borrador. Con
 * `keptPhoto`, el borrador de esa respuesta lleva la foto. `guess` es el total que se alcanzó a
 * ver, para que el usuario lo confirme.
 */
export function receiptUnclear(
  opts: { keptPhoto?: boolean; guess?: { total: string; currency: string } | null } = {},
): Outbound {
  let seen = "";
  const total = opts.guess ? parseLooseAmount(opts.guess.total) : null;
  if (total && opts.guess) {
    const c = opts.guess.currency;
    seen =
      c === "USD" || c === "VES"
        ? ` Me pareció ver un total de *${formatMoney(total, c)}*, pero no estoy seguro.`
        : ` Me pareció ver un total de *${total.toFixed(2).replace(".", ",")}*, pero no estoy seguro.`;
  }
  const keep = opts.keptPhoto ? " y la guardo con la foto" : "";
  return {
    type: "text",
    body: [
      `🧾 No pude leer bien la factura.${seen}`,
      `Escríbeme en *un solo mensaje*: si fue *gasto* o *venta*, el *monto con la moneda* y *en qué fue*${keep}.`,
      "Ejemplo: _gasto 12.955 Bs en comida_",
    ].join("\n"),
  };
}

/** Total leído por el lector ("12955.10" o "12.955,10"); null si no es un monto positivo. */
function parseLooseAmount(s: string): Decimal | null {
  const t = s.trim();
  const d = /^\d+(\.\d+)?$/.test(t) ? new Decimal(t) : parseVenezuelanAmount(t);
  return d?.gt(0) ? d : null;
}

/**
 * Datos de pago móvil de una foto (03/10) en UN mensaje (19/10, antes eran 4): el teléfono y la
 * cédula van en dígitos corridos para que WhatsApp los subraye y se copien con un toque. El monto
 * va también como se escribe en el banco (sin puntos de mil). Sin monto, la misma burbuja pregunta
 * si es un gasto; con monto, el borrador de gasto va aparte (lleva botones).
 */
export function pagoMovil(
  d: PagoMovilData,
  amount: { ves: Decimal; usd: Decimal | null; rate: Decimal | null } | null,
): Outbound {
  const lines = ["📲 *Pago móvil*"];
  const bank = [d.bankCode, d.bankName].filter(Boolean).join(" · ");
  if (bank) lines.push(`Banco: ${bank}`);
  if (d.phone) lines.push(`Teléfono: ${d.phone}`);
  if (d.idNumber) lines.push(`Cédula: ${d.idNumber} (${d.idLetter ?? "V"})`);
  if (d.holder) lines.push(`Titular: ${d.holder}`);
  if (amount) {
    const usd =
      amount.usd && amount.rate
        ? ` (${formatMoney(amount.usd, "USD")} a tasa BCV ${formatMoney(amount.rate, "VES").replace("Bs ", "")})`
        : "";
    lines.push(`Monto: *${formatMoney(amount.ves, "VES")}*${usd}`);
    lines.push(`En el banco: ${amount.ves.toFixed(2).replace(".", ",")}`);
  }
  if (d.phone || d.idNumber)
    lines.push(
      "",
      `_Toca ${d.phone && d.idNumber ? "el teléfono o la cédula" : d.phone ? "el teléfono" : "la cédula"} y elige Copiar._`,
    );
  if (!amount)
    lines.push(
      "",
      "💸 ¿Es un gasto? Escríbeme el *monto* y *en qué es* y te lo dejo listo para guardar.",
      "Ejemplo: _1.250 Bs del gas_",
    );
  return { type: "text", body: lines.join("\n") };
}

/** Va arriba del borrador de gasto que sigue a los datos de pago móvil. */
export function pagoMovilDraftLead(): Outbound {
  return { type: "text", body: "💸 ¿Es un gasto? Si lo es, toca *Guardar* cuando hagas el pago." };
}

export function pagoMovilUnclear(): Outbound {
  return {
    type: "text",
    body: "📲 Parecen datos de pago móvil, pero no pude leer bien el teléfono ni la cédula. Mándame una foto más clara o escríbemelos.",
  };
}

export function notAReceipt(): Outbound {
  return {
    type: "text",
    body: "Solo proceso facturas y recibos, en foto o PDF. Si es un gasto, escríbemelo: _gasté 15$ en champú_",
  };
}

export function imageTooBig(): Outbound {
  return {
    type: "text",
    body: "La foto es muy pesada (más de 5 MB). Mándala de nuevo con menos resolución.",
  };
}

export function unsupported(): Outbound {
  return { type: "text", body: "Solo entiendo texto, notas de voz y facturas en foto o PDF." };
}

export function documentNotSupported(filename: string | null): Outbound {
  const name = filename ? `"${filename}"` : "ese archivo";
  return {
    type: "text",
    body: `No puedo leer ${name}. De archivos solo leo facturas en PDF o en foto. Si es un gasto, escríbemelo: _gasté 15$ en champú_`,
  };
}

export function pdfTooBig(): Outbound {
  return {
    type: "text",
    body: "El PDF es muy pesado (más de 5 MB). Mándame solo la factura o una foto de ella.",
  };
}

export function pdfTooManyPages(pages: number, max: number): Outbound {
  return {
    type: "text",
    body: `Ese PDF tiene ${pages} páginas y leo facturas de hasta ${max}. Mándame solo la factura o una foto del total.`,
  };
}

export function tooLong(): Outbound {
  return { type: "text", body: "Ese mensaje es muy largo. Mándame un gasto o una venta a la vez." };
}

/** Datos ya calculados de un borrador de gasto (payload de `pending_action`). */
export type ExpenseDraftView = {
  pendingId: string;
  amount: Decimal.Value;
  currency: "USD" | "VES";
  currencyInferred: boolean;
  amountUsd: Decimal.Value;
  amountVes: Decimal.Value;
  rateValue: Decimal.Value;
  rateEffectiveDate: string;
  rateSource?: RateOrigin;
  businessDate: string;
  today: IsoDate;
  categoryName: string | null;
  description: string | null;
  transcript: string | null;
  replacedPrevious: boolean;
  /** De los lotes de cambio (0012): saldo después y Bs que no cubrieron. */
  exchange?:
    | {
        remainingAfter: string;
        uncoveredVes: string;
        lastRate: string;
        parts?: LotPartView[] | undefined;
      }
    | null
    | undefined;
  /** Cuenta de donde sale (0013). */
  accountName?: string | null | undefined;
  /** El dueño ve cuánto quedará en la cuenta o en sus cambios; el empleado no. */
  showBalance?: boolean | undefined;
};

type LotPartView = {
  ves: string;
  rate: string;
  usd: string;
  source?: "exchange" | "income" | "opening" | "transfer" | undefined;
  date?: string | undefined;
};

/** "(cambio 03/10)", "(venta 02/10)", "(saldo inicial)": de dónde vinieron esos Bs. */
function partOrigin(p: LotPartView): string {
  if (!p.source) return "";
  if (p.source === "opening") return " (saldo inicial)";
  const day = p.date ? ` ${formatShortDate(asIsoDate(p.date)).replace(/^\S+ /, "")}` : "";
  if (p.source === "transfer") return ` (transferencia${day})`;
  return p.source === "income" ? ` (venta${day})` : ` (cambio${day})`;
}

/** "tasa BCV 866,56", "tasa euro 973,93", "tasa manual 850,00" o "tasa de tu cambio 970,00". */
export function rateLabel(value: Decimal.Value, source?: RateOrigin): string {
  const n = formatMoney(value, "VES").replace("Bs ", "");
  if (source === "bcv_eur") return `tasa euro ${n}`;
  if (source === "manual") return `tasa manual ${n}`;
  if (source === "exchange") return `tasa de tu cambio ${n}`;
  return `tasa BCV ${n}`;
}

const rateNum = (v: Decimal.Value) => formatMoney(v, "VES").replace("Bs ", "");
/** "Bs 87.300" sin ",00" si es entero; "970" igual para la tasa. */
const shortBs = (v: Decimal.Value) => formatMoney(v, "VES").replace(/,00$/, "");
const shortRate = (v: Decimal.Value) => rateNum(v).replace(/,00$/, "");

/**
 * Debajo de un borrador de los lotes: cuánto quedará, o qué no alcanzó. El saldo que quedará es un
 * saldo: solo para el dueño (la landing promete que el empleado no ve totales, jpsoftwaredev#18).
 */
function exchangeNote(
  x: { remainingAfter: string; uncoveredVes: string; lastRate: string },
  accountName?: string | null,
  showBalance = true,
): string | null {
  if (new Decimal(x.uncoveredVes).gt(0))
    return accountName
      ? `⚠️ No alcanza lo que hay en ${accountName}: ${formatMoney(x.uncoveredVes, "VES")} van a la tasa de tu último cambio (${rateNum(x.lastRate)}).`
      : `⚠️ Tus cambios no alcanzan: ${formatMoney(x.uncoveredVes, "VES")} van a la tasa de tu último cambio (${rateNum(x.lastRate)}). Si cambiaste de nuevo, dímelo: _cambié 100 usdt a 980_`;
  if (!showBalance) return null;
  return accountName
    ? `Quedarán ${formatMoney(x.remainingAfter, "VES")} en ${accountName}.`
    : `Quedarán ${formatMoney(x.remainingAfter, "VES")} de tus cambios.`;
}

/** "Bs 12.300,00", "$40,00" o "85,00 USDT" según la cuenta. */
export function accountMoney(a: { currency: string; kind: string }, v: Decimal.Value): string {
  if (a.currency === "VES") return formatMoney(v, "VES");
  if (a.kind === "crypto") return `${rateNum(v)} USDT`;
  return formatMoney(v, "USD");
}

export type AccountBalanceView = {
  name: string;
  currency: string;
  kind: string;
  balance: Decimal.Value;
};

/** Saldo de una cuenta tras guardar: "💳 Banco de Venezuela: *Bs 12.300,00*". */
export function accountLeft(a: AccountBalanceView): string {
  return `💳 ${a.name}: *${accountMoney(a, a.balance)}*`;
}

/**
 * "Mis cuentas": saldo de cada una y el total, con los Bs a lo que valen hoy a la BCV.
 */
export function accountsSummary(v: {
  accounts: AccountBalanceView[];
  totalUsd: Decimal.Value | null;
  ves: Decimal.Value;
  rate: Decimal.Value | null;
  dashboardUrl: string;
}): Outbound {
  if (!v.accounts.length)
    return {
      type: "text",
      body: [
        "💳 Aún no tienes cuentas.",
        "Con cuentas sé de dónde sale cada pago y cuánto te queda en cada una (Banco, Binance, Zelle, efectivo).",
        "Créalas aquí: _crea la cuenta Banesco en bolívares con 5.000_, o en el panel:",
        `${v.dashboardUrl}/ajustes/cuentas`,
      ].join("\n"),
    };
  const lines = ["💳 *Tus cuentas*"];
  for (const a of v.accounts) lines.push(`• ${a.name}: *${accountMoney(a, a.balance)}*`);
  if (v.totalUsd !== null) {
    const bs =
      v.rate && !new Decimal(v.ves).isZero() ? ` (los Bs a la BCV de hoy, ${rateNum(v.rate)})` : "";
    lines.push("", `Total: *${formatMoney(v.totalUsd, "USD")}*${bs}`);
  }
  return { type: "text", body: lines.join("\n") };
}

export type TransferView = {
  from: { name: string; currency: string; kind: string };
  to: { name: string; currency: string; kind: string };
  fromAmount: Decimal.Value;
  toAmount: Decimal.Value;
  fee: Decimal.Value | null;
  businessDate: string;
};

/** "Zelle → Binance: *$99,00*" o, comprando USDT, "Bs 49.000,00 → 50,00 USDT (a 980,00)". */
function transferLine(v: TransferView): string {
  if (v.from.currency === v.to.currency) {
    const sent = new Decimal(v.fromAmount);
    const got = new Decimal(v.toAmount);
    if (sent.eq(got))
      return `${v.from.name} → ${v.to.name}: *${accountMoney(v.from, v.fromAmount)}*`;
    // Salió un monto y llegó otro (USDT ↔ $ por P2P): los dos, y la diferencia.
    const diff = got.minus(sent);
    return `${v.from.name} → ${v.to.name}: *${accountMoney(v.from, v.fromAmount)}* → *${accountMoney(v.to, v.toAmount)}* (${diff.gt(0) ? "llegaron" : "se fueron"} ${accountMoney(v.to, diff.abs())} ${diff.gt(0) ? "de más" : "en el cambio"})`;
  }
  return `${v.from.name} → ${v.to.name}: *${accountMoney(v.from, v.fromAmount)}* → *${accountMoney(v.to, v.toAmount)}* (a ${rateNum(new Decimal(v.fromAmount).div(v.toAmount))})`;
}

/** Borrador de una transferencia entre cuentas (0014). */
export function transferDraft(v: TransferView & { pendingId: string; today: IsoDate }): Outbound {
  const lines = [
    v.from.currency === v.to.currency ? "*Transferencia anotada*" : "*Compra de USDT anotada*",
    transferLine(v),
  ];
  if (v.fee && new Decimal(v.fee).gt(0))
    lines.push(`Comisión: ${accountMoney(v.from, v.fee)} (queda como gasto de ${v.from.name})`);
  lines.push(dateLine(v.businessDate, v.today));
  return {
    type: "buttons",
    body: lines.join("\n"),
    buttons: [{ id: IDS.cancel(v.pendingId), title: "Cancelar" }],
  };
}

export function transferSaved(v: TransferView, accounts: AccountBalanceView[]): Outbound {
  return {
    type: "text",
    body: [
      `✅ ${v.from.currency === v.to.currency ? "Transferencia guardada" : "Compra de USDT guardada"}: ${transferLine(v).replace(/\*/g, "")}.`,
      ...accounts.map(accountLeft),
    ].join("\n"),
  };
}

/** No se entendió la transferencia: de qué cuenta, a cuál o cuánto. */
export function transferUnclear(
  what: "from" | "to" | "amount" | "same" | "rate",
  accountNames: string[],
): Outbound {
  const list = accountNames.length ? ` Tus cuentas: ${accountNames.join(", ")}.` : "";
  const body =
    what === "from"
      ? `¿De qué cuenta salió el dinero?${list}`
      : what === "to"
        ? `¿A qué cuenta llegó?${list}`
        : what === "same"
          ? "Es la misma cuenta. ¿De cuál a cuál fue?"
          : what === "rate"
            ? "¿Seguro? Esa tasa está muy lejos de la BCV. Escríbelo de nuevo: _compré 50 usdt con 49.000 bs_"
            : "¿Cuánto pasaste? Si compraste USDT con Bs, dime los dos: _compré 50 usdt con 49.000 bs_";
  return { type: "text", body };
}

export type StatementEntryView = {
  kind: string;
  date: string;
  amount: Decimal.Value;
  label: string | null;
};

/** Qué fue una línea del estado de cuenta, en pocas palabras. */
export function statementLabel(e: StatementEntryView): string {
  switch (e.kind) {
    case "opening":
      return "Saldo inicial";
    case "exchange_in":
      return e.label ? `Cambio desde ${e.label}` : "Cambio";
    case "exchange_out":
      return e.label ? `Cambio a ${e.label}` : "Cambio a Bs";
    case "transfer_in":
      return `Desde ${e.label ?? "otra cuenta"}`;
    case "transfer_out":
      return `A ${e.label ?? "otra cuenta"}`;
    case "income":
      return e.label ?? "Venta";
    default:
      return e.label ?? "Gasto";
  }
}

/** "Cómo va Banesco": saldo, lo que entró y salió en el mes y las últimas líneas. */
export function accountDetail(v: {
  account: AccountBalanceView;
  monthIn: Decimal.Value;
  monthOut: Decimal.Value;
  entries: StatementEntryView[];
  dashboardUrl: string;
  accountId: string;
}): Outbound {
  const a = v.account;
  const lines = [
    `💳 *${a.name}*: ${accountMoney(a, a.balance)}`,
    `Este mes: entró ${accountMoney(a, v.monthIn)} · salió ${accountMoney(a, v.monthOut)}`,
  ];
  const recent = v.entries.filter((e) => e.kind !== "opening").slice(0, 5);
  if (recent.length) {
    lines.push("", "Últimos:");
    for (const e of recent) {
      const amt = new Decimal(e.amount);
      const sign = amt.isNegative() ? "−" : "+";
      lines.push(
        `• ${formatShortDate(asIsoDate(e.date)).replace(/^\S+ /, "")} ${statementLabel(e)}: ${sign}${accountMoney(a, amt.abs())}`,
      );
    }
  }
  lines.push("", `Todo el detalle: ${v.dashboardUrl}/ajustes/cuentas/${v.accountId}`);
  return { type: "text", body: lines.join("\n") };
}

/** No se pudo crear la cuenta por chat. */
export function accountError(
  code: "invalid" | "duplicate" | "missing" | "too_many" | "in_use",
  name: string,
  dashboardUrl: string,
): Outbound {
  const body =
    code === "duplicate"
      ? `Ya tienes una cuenta llamada *${name}*. Si quieres cambiarle el saldo, hazlo en el panel: ${dashboardUrl}/ajustes/cuentas`
      : code === "too_many"
        ? `Ya tienes el máximo de cuentas. Archiva alguna en el panel: ${dashboardUrl}/ajustes/cuentas`
        : "No pude crear la cuenta. Escríbela así: _crea la cuenta Banesco en bolívares con 5.000_";
  return { type: "text", body };
}

/** Cuenta creada por chat. */
export function accountCreated(a: AccountBalanceView): Outbound {
  return {
    type: "text",
    body: `✅ Creé la cuenta *${a.name}* con ${accountMoney(a, a.balance)}. Cuando pagues o cobres por ahí, dímelo: _pagué 500 Bs de luz con ${a.name}_`,
  };
}

/**
 * Modo "preguntar" (0012): antes del borrador, de dónde salieron los Bs, con los dos cálculos.
 *   💱 ¿De dónde salieron estos *Bs 9.700,00*?
 *   • Mi cambio USDT: *$10,00* (a 970,00)
 *   • Tasa BCV: *$11,19* (866,56)
 */
export function bsRateQuestion(v: {
  pendingId: string;
  description: string | null;
  ves: Decimal.Value;
  exchangeUsd: Decimal.Value;
  exchangeRate: Decimal.Value;
  bcvUsd: Decimal.Value;
  bcvRate: Decimal.Value;
}): Outbound {
  const what = v.description ? ` (${v.description})` : "";
  return {
    type: "buttons",
    body: [
      `💱 ¿De dónde salieron estos *${formatMoney(v.ves, "VES")}*${what}?`,
      `• Mi cambio USDT: *${formatMoney(v.exchangeUsd, "USD")}* (a ${rateNum(v.exchangeRate)})`,
      `• Tasa BCV: *${formatMoney(v.bcvUsd, "USD")}* (${rateNum(v.bcvRate)})`,
    ].join("\n"),
    buttons: [
      { id: IDS.choice(v.pendingId, "usdt"), title: "Mi cambio USDT" },
      { id: IDS.choice(v.pendingId, "bcv"), title: "Tasa BCV" },
      { id: IDS.cancel(v.pendingId), title: "Cancelar" },
    ],
  };
}

/** Borrador de un cambio USDT → Bs. */
export function exchangeDraft(v: {
  pendingId: string;
  usd: Decimal.Value;
  ves: Decimal.Value;
  rate: Decimal.Value;
  businessDate: string;
  today: IsoDate;
  fromAccountName?: string | null | undefined;
  accountName?: string | null | undefined;
}): Outbound {
  const accounts =
    v.fromAccountName || v.accountName
      ? [`De ${v.fromAccountName ?? "—"} → a ${v.accountName ?? "—"}`]
      : [];
  return {
    type: "buttons",
    body: [
      "*Cambio anotado*",
      `${rateNum(v.usd)} USDT → *${formatMoney(v.ves, "VES")}*`,
      `Tasa: ${rateNum(v.rate)}`,
      ...accounts,
      dateLine(v.businessDate, v.today),
    ].join("\n"),
    buttons: [{ id: IDS.cancel(v.pendingId), title: "Cancelar" }],
  };
}

/** Cambio guardado; con `askMode`, pregunta si sus gastos en Bs salen de los cambios. */
export function exchangeSaved(v: {
  usd: Decimal.Value;
  ves: Decimal.Value;
  rate: Decimal.Value;
  left: Decimal.Value;
  askMode: boolean;
  /** Las cuentas tocadas (0013): su saldo reemplaza al de los cambios. */
  accounts?: AccountBalanceView[];
}): Outbound {
  const body = [
    `✅ Cambio guardado: ${rateNum(v.usd)} USDT → ${formatMoney(v.ves, "VES")} a ${rateNum(v.rate)}.`,
    ...(v.accounts?.length
      ? v.accounts.map(accountLeft)
      : [`💱 Saldo de tus cambios: *${formatMoney(v.left, "VES")}*.`]),
  ];
  if (!v.askMode) return { type: "text", body: body.join("\n") };
  body.push("", "¿Tus gastos en Bs salen de estos cambios?");
  return {
    type: "buttons",
    body: body.join("\n"),
    buttons: [
      { id: IDS.bsMode("usdt"), title: "Siempre" },
      { id: IDS.bsMode("ask"), title: "Preguntarme" },
      { id: IDS.bsMode("bcv"), title: "No, tasa BCV" },
    ],
  };
}

const BS_MODE_TEXT: Record<"bcv" | "usdt" | "ask", string> = {
  usdt: "siempre salen de tus cambios",
  ask: "te pregunto cada vez de dónde salieron",
  bcv: "van a la tasa BCV",
};

/** Saldo de los cambios: total y cada lote con saldo. */
export function exchangeBalance(v: {
  lots: { vesRemaining: Decimal.Value; rate: Decimal.Value; businessDate: string }[];
  mode: "bcv" | "usdt" | "ask";
}): Outbound {
  const modeLine = `Tus gastos en Bs ${BS_MODE_TEXT[v.mode]}.`;
  if (v.lots.length === 0)
    return {
      type: "text",
      body: `💱 No te quedan Bs de cambios. Cuando cambies, dímelo: _cambié 100 usdt a 970_\n${modeLine}`,
    };
  const total = v.lots.reduce((s, l) => s.plus(l.vesRemaining), new Decimal(0));
  const lines = [`💱 Te quedan *${formatMoney(total, "VES")}* de tus cambios:`];
  for (const l of v.lots.slice(0, 6))
    lines.push(
      `• ${formatMoney(l.vesRemaining, "VES")} a ${rateNum(l.rate)} (${formatShortDate(asIsoDate(l.businessDate))})`,
    );
  if (v.lots.length > 6) lines.push(`… y ${v.lots.length - 6} más.`);
  lines.push(modeLine);
  return { type: "text", body: lines.join("\n") };
}

export function bsModeSet(mode: "bcv" | "usdt" | "ask"): Outbound {
  return {
    type: "text",
    body: `Listo: tus gastos en Bs ${BS_MODE_TEXT[mode]}. Lo cambias en Ajustes cuando quieras.`,
  };
}

export function bsModeOwnerOnly(): Outbound {
  return { type: "text", body: "De dónde sale la tasa de los Bs lo decide el dueño del negocio." };
}

/** Va arriba del borrador que sale de una captura de Binance. */
export function exchangeShotRead(kind: "sell" | "buy" = "sell"): Outbound {
  return {
    type: "text",
    body: kind === "buy" ? "🧾 Leí tu compra de USDT en Binance:" : "🧾 Leí tu cambio de Binance:",
  };
}

export function exchangeShotUnclear(): Outbound {
  return {
    type: "text",
    body: "Parece un cambio de USDT, pero no pude leer bien los montos. Escríbemelo: _cambié 30,88 usdt por 30.000 bs_",
  };
}

export function exchangeBuyShot(): Outbound {
  return {
    type: "text",
    body: "Es una compra de USDT (pagaste bolívares). Para registrarla necesito tus cuentas: una en Bs y una de Binance. Créalas así: _crea la cuenta Banesco en bolívares con 5.000_ y _agrega mi Binance con 200 usdt_.",
  };
}

export function exchangeInvalid(): Outbound {
  return {
    type: "text",
    body: "No entendí el cambio. Dime cuántos USDT cambiaste y a qué tasa o cuántos Bs te dieron: _cambié 100 usdt a 970_",
  };
}

/** Línea del equivalente: "Bs 9.739,28 · tasa euro 973,93" (con el día si la tasa es de otro). */
function equivalentLine(d: {
  currency: "USD" | "VES";
  amountUsd: Decimal.Value;
  amountVes: Decimal.Value;
  rateValue: Decimal.Value;
  rateSource?: RateOrigin | undefined;
  rateEffectiveDate?: string;
  businessDate?: string;
}): string {
  const other =
    d.currency === "USD" ? formatMoney(d.amountVes, "VES") : formatMoney(d.amountUsd, "USD");
  const otherDay =
    d.rateSource !== "manual" &&
    d.rateSource !== "exchange" &&
    d.rateEffectiveDate &&
    d.businessDate &&
    d.rateEffectiveDate !== d.businessDate
      ? ` del ${formatShortDate(asIsoDate(d.rateEffectiveDate))}`
      : "";
  return `${other} · ${rateLabel(d.rateValue, d.rateSource)}${otherDay}`;
}

/** Nota cuando la moneda no la dijo el usuario. */
function inferredNote(currency: "USD" | "VES"): string {
  return `_No dijiste la moneda: lo tomé en ${currency === "USD" ? "dólares" : "bolívares"}._`;
}

/** "Fecha: hoy, vie 02/10". */
function dateLine(businessDate: string, today: string): string {
  const r = relativeDay(businessDate, asIsoDate(today));
  return `Fecha: ${r.charAt(0).toLowerCase()}${r.slice(1)}`;
}

function relativeDay(businessDate: string, today: IsoDate): string {
  const d = asIsoDate(businessDate);
  const label = formatShortDate(d);
  if (d === today) return `Hoy, ${label}`;
  const [y, m, day] = today.split("-").map(Number);
  const yesterday = new Date(Date.UTC(y ?? 2000, (m ?? 1) - 1, (day ?? 1) - 1))
    .toISOString()
    .slice(0, 10);
  return d === yesterday ? `Ayer, ${label}` : label.charAt(0).toUpperCase() + label.slice(1);
}

/**
 * Borrador de gasto, un dato por línea:
 *   *Gasto anotado*
 *   Productos de limpieza: *$10,00*
 *   Bs 9.739,28 · tasa euro 973,93
 *   Categoría: Insumos
 *   Fecha: hoy, vie 02/10
 */
export function expenseDraft(d: ExpenseDraftView): Outbound {
  const main = formatMoney(d.amount, d.currency);
  const lines: string[] = [];
  if (d.replacedPrevious) lines.push("Descarté el borrador anterior sin guardar.");
  if (d.transcript) lines.push(`Entendí: _"${d.transcript}"_`);
  lines.push("*Gasto anotado*");
  lines.push(d.description ? `${d.description}: *${main}*` : `*${main}*`);
  // Un gasto que toma de dos o más cambios muestra de dónde sale cada parte: la tasa ponderada
  // sola (971,48) no se entiende.
  const parts = d.exchange?.parts ?? [];
  if (parts.length >= 2) {
    lines.push(
      `${formatMoney(d.amountUsd, "USD")} · ${d.accountName ? `de ${d.accountName}` : "de tus cambios"}:`,
    );
    for (const p of parts)
      lines.push(
        `• ${shortBs(p.ves)} a ${shortRate(p.rate)}${partOrigin(p)} → ${formatMoney(p.usd, "USD")}`,
      );
  } else lines.push(equivalentLine(d));
  lines.push(`Categoría: ${d.categoryName ?? "Otros"}`);
  if (d.accountName) lines.push(`Cuenta: ${d.accountName}`);
  lines.push(dateLine(d.businessDate, d.today));
  if (d.currencyInferred) lines.push(inferredNote(d.currency));
  const note = d.exchange ? exchangeNote(d.exchange, d.accountName, d.showBalance ?? true) : null;
  if (note) lines.push(note);
  return {
    type: "buttons",
    body: lines.join("\n"),
    buttons: [
      { id: IDS.fix(d.pendingId), title: "Corregir" },
      { id: IDS.cancel(d.pendingId), title: "Cancelar" },
    ],
  };
}

export type ExpensesDraftView = {
  pendingId: string;
  items: Omit<ExpenseDraftView, "pendingId" | "today" | "transcript" | "replacedPrevious">[];
  today: IsoDate;
  transcript: string | null;
  replacedPrevious: boolean;
  /** El dueño ve cuánto quedará en la cuenta o en sus cambios; el empleado no. */
  showBalance?: boolean | undefined;
};

/** Varios gastos de un mensaje: un renglón por gasto, el total en dólares y una sola confirmación. */
export function expensesDraft(v: ExpensesDraftView): Outbound {
  const lines: string[] = [];
  if (v.replacedPrevious) lines.push("Descarté el borrador anterior sin guardar.");
  if (v.transcript) lines.push(`Entendí: _"${v.transcript}"_`);
  lines.push(`*${v.items.length} gastos anotados*`);
  const sameDay = v.items.every((i) => i.businessDate === v.items[0]?.businessDate);
  // Una sola cuenta para todos va en su línea; si son varias, cada renglón dice la suya.
  const accountNames = [...new Set(v.items.map((i) => i.accountName ?? null))];
  const oneAccount = accountNames.length === 1 ? accountNames[0] : undefined;
  let totalUsd = new Decimal(0);
  let totalVes = new Decimal(0);
  v.items.forEach((d, i) => {
    totalUsd = totalUsd.plus(d.amountUsd);
    totalVes = totalVes.plus(d.amountVes);
    const main = formatMoney(d.amount, d.currency);
    const day = sameDay ? "" : ` · ${relativeDay(d.businessDate, v.today).toLowerCase()}`;
    const acct = oneAccount === undefined && d.accountName ? ` · ${d.accountName}` : "";
    lines.push(
      `${i + 1}. ${d.description ?? "Sin descripción"}: *${main}* · ${d.categoryName ?? "Otros"}${acct}${day}`,
    );
  });
  const first = v.items[0];
  // Renglones de los lotes de cambio llevan cada uno su tasa: el total no muestra una sola.
  const fromLots = v.items.filter((i) => i.exchange);
  const rateText = fromLots.length
    ? " · de tus cambios"
    : first
      ? ` · ${rateLabel(first.rateValue, first.rateSource)}`
      : "";
  lines.push(
    `Total: *${formatMoney(totalUsd, "USD")}* · ${formatMoney(totalVes, "VES")}${rateText}`,
  );
  if (oneAccount) lines.push(`Cuenta: ${oneAccount}`);
  if (sameDay && first) lines.push(dateLine(first.businessDate, v.today));
  const inferred = v.items.find((i) => i.currencyInferred);
  if (inferred) lines.push(inferredNote(inferred.currency));
  const lastLot = fromLots[fromLots.length - 1]?.exchange;
  if (lastLot) {
    const uncovered = fromLots.reduce(
      (s, i) => s.plus(i.exchange?.uncoveredVes ?? 0),
      new Decimal(0),
    );
    const note = exchangeNote(
      { ...lastLot, uncoveredVes: uncovered.toFixed(2) },
      oneAccount ?? null,
      v.showBalance ?? true,
    );
    if (note) lines.push(note);
  }
  return {
    type: "buttons",
    body: lines.join("\n"),
    buttons: [
      { id: IDS.fix(v.pendingId), title: "Corregir" },
      { id: IDS.cancel(v.pendingId), title: "Cancelar" },
    ],
  };
}

/** `budgetLines`: una línea por presupuesto tocado (solo al dueño), de `budgetLine`. */
export function expensesSaved(
  saved: number,
  dayTotalUsd: Decimal.Value,
  count: number,
  budgetLines: string[] = [],
  day = "hoy",
): Outbound {
  const n = count === 1 ? "1 registro" : `${count} registros`;
  return {
    type: "text",
    body: [
      `✅ Guardados ${saved} gastos. Gastos ${day === "hoy" ? "de hoy" : day}: *${formatMoney(dayTotalUsd, "USD")}* (${n}).`,
      ...budgetLines,
    ].join("\n"),
  };
}

export function expenseSaved(
  dayTotalUsd: Decimal.Value,
  count: number,
  budgetLines: string[] = [],
  day = "hoy",
): Outbound {
  const n = count === 1 ? "1 registro" : `${count} registros`;
  return {
    type: "text",
    body: [
      `✅ Guardado. Gastos ${day === "hoy" ? "de hoy" : day}: *${formatMoney(dayTotalUsd, "USD")}* (${n}).`,
      ...budgetLines,
    ].join("\n"),
  };
}

// ---------------------------------------------------------------- presupuestos (0009)

export type BudgetView = {
  name: string;
  period: "monthly" | "biweekly";
  amountUsd: Decimal;
  remainingUsd: Decimal;
  pct: number;
  from: IsoDate;
  to: IsoDate;
  daysLeft: number;
};

const BUDGET_WARN_PCT = 80;

/** "este mes", "esta quincena", "en septiembre", "en la 2ª quincena de septiembre". */
function budgetWhen(b: BudgetView, today: IsoDate): string {
  const current = b.from <= today && today <= b.to;
  if (b.period === "monthly")
    return current ? "este mes" : `en ${monthNameEs(b.from).toLowerCase()}`;
  if (current) return "esta quincena";
  const half = b.from.endsWith("-01") ? "1ª" : "2ª";
  return `en la ${half} quincena de ${monthNameEs(b.from).toLowerCase()}`;
}

/**
 * Cómo va un presupuesto en una línea: lo que queda, ⚠️ desde el 80 %, 🔴 en el tope o pasado.
 * "Insumos: te quedan *$45,00* de $200,00 este mes."
 */
/** Un presupuesto pasado, en el tope o del 80 % para arriba: merece aviso aunque no haya "Guardado". */
export function budgetAlert(b: BudgetView): boolean {
  return b.remainingUsd.lte(0) || b.pct >= BUDGET_WARN_PCT;
}

export function budgetLine(b: BudgetView, today: IsoDate): string {
  const when = budgetWhen(b, today);
  const cap = formatMoney(b.amountUsd, "USD");
  if (b.remainingUsd.isNegative())
    return `🔴 ${b.name}: te pasaste por *${formatMoney(b.remainingUsd.abs(), "USD")}* del presupuesto de ${cap} ${when}.`;
  if (b.remainingUsd.isZero()) return `🔴 ${b.name}: llegaste al tope de ${cap} ${when}.`;
  const rest = `*${formatMoney(b.remainingUsd, "USD")}* de ${cap} ${when}.`;
  if (b.pct >= BUDGET_WARN_PCT) return `⚠️ ${b.name}: vas por el ${b.pct} %. Te quedan ${rest}`;
  return `${b.name}: te quedan ${rest}`;
}

const daysText = (n: number) => (n <= 1 ? "hoy es el último día" : `faltan ${n} días`);

/** Respuesta a "¿cuánto me queda en X?" o "¿cómo voy con los presupuestos?". */
export function budgetsSummary(list: BudgetView[], today: IsoDate): Outbound {
  if (list.length === 1) {
    const b = list[0] as BudgetView;
    const reset = b.period === "monthly" ? "el mes" : "la quincena";
    return {
      type: "text",
      body: `${budgetLine(b, today)}\n_${daysText(b.daysLeft).replace(/^./, (c) => c.toUpperCase())} para que se reinicie ${reset}._`,
    };
  }
  const lines = list.map((b) => {
    const cap = formatMoney(b.amountUsd, "USD");
    const tag = b.period === "biweekly" ? " · quincenal" : "";
    if (b.remainingUsd.isNegative())
      return `🔴 ${b.name}: pasado por *${formatMoney(b.remainingUsd.abs(), "USD")}* (tope ${cap}${tag})`;
    const icon = b.remainingUsd.isZero() || b.pct >= BUDGET_WARN_PCT ? "⚠️ " : "• ";
    return `${icon}${b.name}: quedan *${formatMoney(b.remainingUsd, "USD")}* de ${cap} (${b.pct} %${tag})`;
  });
  const foot: string[] = [];
  const monthly = list.find((b) => b.period === "monthly");
  const biweekly = list.find((b) => b.period === "biweekly");
  if (monthly) foot.push(`Mes: ${daysText(monthly.daysLeft)}.`);
  if (biweekly) foot.push(`Quincena: ${daysText(biweekly.daysLeft)}.`);
  return {
    type: "text",
    body: `*Presupuestos* · ${formatShortDate(today)}\n${lines.join("\n")}\n_${foot.join(" ")}_`,
  };
}

/** Seguridad F11: el saldo de los cambios USDT es del negocio; un empleado no lo ve. */
export function exchangeOwnerOnly(): Outbound {
  return {
    type: "text",
    body: "El saldo de los cambios lo ve el dueño. Tú puedes registrar gastos y ventas.",
  };
}

export function budgetsOwnerOnly(): Outbound {
  return {
    type: "text",
    body: "Los presupuestos los ve el dueño. Tú puedes registrar gastos y ventas.",
  };
}

export function noBudgets(dashboardUrl: string): Outbound {
  return {
    type: "text",
    body: `Todavía no tienes presupuestos. Ponlos en ${dashboardUrl}/ajustes/categorias: a cada categoría le das un tope en dólares, mensual o quincenal.`,
  };
}

export function categoryWithoutBudget(name: string, dashboardUrl: string): Outbound {
  return {
    type: "text",
    body: `${name} no tiene presupuesto. Ponlo en ${dashboardUrl}/ajustes/categorias.`,
  };
}

export function setBudgetInDashboard(dashboardUrl: string): Outbound {
  return {
    type: "text",
    body: `Los presupuestos se ponen en el dashboard: ${dashboardUrl}/ajustes/categorias. Ahí le das a cada categoría un tope en dólares, mensual o quincenal, y yo te aviso cuánto te queda cada vez que guardes un gasto.`,
  };
}

/** Moneda ambigua (sin moneda por defecto y monto bajo el umbral): dos botones, sin LLM al responder. */
export function currencyQuestion(amountText: string): Outbound {
  return {
    type: "buttons",
    body: `¿${amountText} en qué moneda?`,
    buttons: [
      { id: IDS.currency("USD"), title: "Dólares" },
      { id: IDS.currency("VES"), title: "Bolívares" },
    ],
  };
}

export function clarification(question: string, options: string[]): Outbound {
  if (options.length === 0) return { type: "text", body: question };
  return { type: "text", body: `${question}\n${options.map((o) => `• ${o}`).join("\n")}` };
}

// ---------------------------------------------------------------- ingresos (Fase 4, "registrar venta")

export type IncomeLineView = {
  method: string;
  amount: Decimal.Value;
  currency: "USD" | "VES";
  amountUsd: Decimal.Value;
  amountVes: Decimal.Value;
  accountName?: string | null | undefined;
};

export type IncomeDayTotalView = {
  pendingId: string;
  rateSource?: RateOrigin;
  businessDate: string;
  today: string;
  lines: IncomeLineView[];
  totalUsd: Decimal.Value;
  totalVes: Decimal.Value;
  rateValue: Decimal.Value;
  rateEffectiveDate: string;
  mismatch: { statedUsd: Decimal.Value; breakdownUsd: Decimal.Value } | null;
  existingUsd: Decimal.Value | null;
  transcript: string | null;
  replacedPrevious: boolean;
  methodLabel: (method: string) => string;
};

function lineText(l: IncomeLineView, label: string): string {
  const main = formatMoney(l.amount, l.currency);
  const acct = l.accountName ? ` → ${l.accountName}` : "";
  return l.currency === "VES"
    ? `${label}: *${main}* (${formatMoney(l.amountUsd, "USD")})${acct}`
    : `${label}: *${main}*${acct}`;
}

export function incomeDayTotalDraft(v: IncomeDayTotalView): Outbound {
  const lines: string[] = [];
  if (v.replacedPrevious) lines.push("Descarté el borrador anterior sin guardar.");
  if (v.transcript) lines.push(`Entendí: _"${v.transcript}"_`);
  if (v.mismatch) {
    lines.push(
      `El desglose suma *${formatMoney(v.mismatch.breakdownUsd, "USD")}* y el total es *${formatMoney(v.mismatch.statedUsd, "USD")}*.`,
    );
    const diff = new Decimal(v.mismatch.statedUsd).minus(v.mismatch.breakdownUsd);
    lines.push(
      diff.gt(0)
        ? `Faltan *${formatMoney(diff, "USD")}*. ¿Cómo lo dejo?`
        : `Sobran *${formatMoney(diff.abs(), "USD")}*. ¿Cómo lo dejo?`,
    );
    const buttons = [];
    if (diff.gt(0))
      buttons.push({
        id: IDS.choice(v.pendingId, "stated"),
        title: shortTotal(v.mismatch.statedUsd),
      });
    buttons.push({
      id: IDS.choice(v.pendingId, "breakdown"),
      title: shortTotal(v.mismatch.breakdownUsd),
    });
    buttons.push({ id: IDS.fix(v.pendingId), title: "Corregir" });
    return { type: "buttons", body: lines.join("\n"), buttons };
  }
  lines.push("*Venta del día anotada*");
  for (const l of v.lines) lines.push(lineText(l, v.methodLabel(l.method)));
  lines.push(
    `Total: *${formatMoney(v.totalUsd, "USD")}* · ${formatMoney(v.totalVes, "VES")} · ${rateLabel(v.rateValue, v.rateSource)}`,
  );
  lines.push(dateLine(v.businessDate, v.today));
  if (v.lines.length === 1 && v.lines[0]?.method === "unspecified")
    lines.push("Si quieres, dime el desglose: _200 efectivo, 80 pago móvil_");
  if (v.existingUsd !== null) {
    lines.push(
      `Ya tienes una venta del día registrada ese día por *${formatMoney(v.existingUsd, "USD")}*.`,
    );
    return {
      type: "buttons",
      body: lines.join("\n"),
      buttons: [
        { id: IDS.choice(v.pendingId, "replace"), title: "Reemplazar" },
        { id: IDS.choice(v.pendingId, "append"), title: "Agregar" },
        { id: IDS.cancel(v.pendingId), title: "Cancelar" },
      ],
    };
  }
  return {
    type: "buttons",
    body: lines.join("\n"),
    buttons: [
      { id: IDS.fix(v.pendingId), title: "Corregir" },
      { id: IDS.cancel(v.pendingId), title: "Cancelar" },
    ],
  };
}

/** Título de botón (máximo 20 caracteres): "Total $350" o "Total $1,2 MM". */
function shortTotal(usd: Decimal.Value): string {
  const d = new Decimal(usd);
  const body = d.gte(1_000_000)
    ? `${d.div(1_000_000).toDecimalPlaces(1).toString().replace(".", ",")} MM`
    : d.eq(d.toDecimalPlaces(0))
      ? d.toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ".")
      : formatMoney(d, "USD").slice(1);
  return `Total $${body}`.slice(0, 20);
}

export type IncomeSingleView = {
  pendingId: string;
  rateSource?: RateOrigin;
  amount: Decimal.Value;
  currency: "USD" | "VES";
  currencyInferred: boolean;
  amountUsd: Decimal.Value;
  amountVes: Decimal.Value;
  rateValue: Decimal.Value;
  rateEffectiveDate: string;
  businessDate: string;
  today: string;
  methodLabel: string;
  /** "unspecified" omite el "por …": no se dijo cómo pagaron. */
  method?: string;
  description: string | null;
  transcript: string | null;
  replacedPrevious: boolean;
  accountName?: string | null | undefined;
  /** Fuente del ingreso en cuentas personales: "Salario", "Freelance"… */
  categoryName?: string | null | undefined;
};

export function incomeSingleDraft(v: IncomeSingleView): Outbound {
  const main = formatMoney(v.amount, v.currency);
  const lines: string[] = [];
  if (v.replacedPrevious) lines.push("Descarté el borrador anterior sin guardar.");
  if (v.transcript) lines.push(`Entendí: _"${v.transcript}"_`);
  lines.push("*Ingreso anotado*");
  const how = v.method === "unspecified" ? "" : ` por ${v.methodLabel}`;
  lines.push(v.description ? `${v.description}: *${main}*${how}` : `*${main}*${how}`);
  lines.push(equivalentLine(v));
  if (v.categoryName) lines.push(`Fuente: ${v.categoryName}`);
  if (v.accountName) lines.push(`Cuenta: ${v.accountName}`);
  lines.push(dateLine(v.businessDate, v.today));
  if (v.currencyInferred) lines.push(inferredNote(v.currency));
  return {
    type: "buttons",
    body: lines.join("\n"),
    buttons: [
      { id: IDS.fix(v.pendingId), title: "Corregir" },
      { id: IDS.cancel(v.pendingId), title: "Cancelar" },
    ],
  };
}

export function incomeSaved(
  salesUsd: Decimal.Value,
  expensesUsd: Decimal.Value,
  opts: { replaced: number; isToday: boolean; dateLabel: string; personal?: boolean },
): Outbound {
  const when = opts.isToday ? "Hoy" : opts.dateLabel;
  if (opts.personal)
    return {
      type: "text",
      body: `✅ Ingreso guardado. ${when}: te entraron *${formatMoney(salesUsd, "USD")}*, gastaste *${formatMoney(expensesUsd, "USD")}*.`,
    };
  const note = opts.replaced > 0 ? " Reemplacé la venta anterior de ese día." : "";
  return {
    type: "text",
    body: `✅ Venta guardada.${note} ${when}: vendiste *${formatMoney(salesUsd, "USD")}*, gastaste *${formatMoney(expensesUsd, "USD")}*.`,
  };
}

// ---------------------------------------------------------------- cierre y consultas (Épica D)

export type DailyCloseView = {
  date: string;
  today: string;
  salesUsd: Decimal.Value;
  salesByMethod: { label: string; usd: Decimal.Value; originalVes: Decimal.Value }[];
  expensesUsd: Decimal.Value;
  expensesByCategory: { name: string; usd: Decimal.Value }[];
  /** Cuentas personales: "Ingresos" por fuente en vez de "Ventas" por método. */
  personal?: boolean;
  incomeBySource?: { name: string; usd: Decimal.Value }[];
  netUsd: Decimal.Value;
  netVes: Decimal.Value | null;
  rateValue: Decimal.Value | null;
  cashSalesUsd: Decimal.Value;
  cashSalesVes: Decimal.Value;
  /** Cuentas de efectivo por moneda (null si no hay en esa moneda); null sin cuentas de efectivo. */
  cash: { usd: CashView | null; ves: CashView | null } | null;
  unassigned: UnassignedView | null;
  count: number;
  dashboardUrl: string;
};

export type CashView = { net: Decimal.Value; balanceEnd: Decimal.Value };
export type UnassignedView = {
  sales: { count: number; usd: Decimal.Value };
  expenses: { count: number; usd: Decimal.Value };
};

/** "+$55,00", "−$20,00" (el menos lo pone `formatMoney`), "$0,00" sin signo. */
export function signedMoney(v: Decimal.Value, currency: "USD" | "VES"): string {
  const d = new Decimal(v);
  return d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).gt(0)
    ? `+${formatMoney(d, currency)}`
    : formatMoney(d, currency);
}

/** Saldos o netos de caja por moneda, solo las monedas con cuenta de efectivo: "$105,00 · Bs 18.000,00". */
export function cashPair(
  cash: { usd: CashView | null; ves: CashView | null },
  pick: (c: CashView, currency: "USD" | "VES") => string,
): string {
  const parts: string[] = [];
  if (cash.usd) parts.push(pick(cash.usd, "USD"));
  if (cash.ves) parts.push(pick(cash.ves, "VES"));
  return parts.join(" · ");
}

/**
 * Ventas y gastos sin cuenta, cada monto junto a su tipo y nunca sumados: "1 venta ($30,00) y 2
 * gastos ($45,00)". `one` dice si el total es 1 (para "entra"/"Ponle"). Null si no hay ninguno.
 */
export function unassignedParts(u: UnassignedView | null): { text: string; one: boolean } | null {
  if (!u || u.sales.count + u.expenses.count === 0) return null;
  const part = (n: number, one: string, many: string, usd: Decimal.Value) =>
    `${n} ${n === 1 ? one : many} (${formatMoney(usd, "USD")})`;
  const parts: string[] = [];
  if (u.sales.count) parts.push(part(u.sales.count, "venta", "ventas", u.sales.usd));
  if (u.expenses.count) parts.push(part(u.expenses.count, "gasto", "gastos", u.expenses.usd));
  return { text: parts.join(" y "), one: u.sales.count + u.expenses.count === 1 };
}

const MAX_LINES_PER_BLOCK = 6;

function signedUsd(v: Decimal.Value): string {
  const d = new Decimal(v);
  return d.isNegative() ? `−${formatMoney(d.abs(), "USD")}` : formatMoney(d, "USD");
}

function capped<T>(
  items: T[],
  line: (t: T) => string,
  rest: (n: number, items: T[]) => string,
): string[] {
  if (items.length <= MAX_LINES_PER_BLOCK) return items.map(line);
  const head = items.slice(0, MAX_LINES_PER_BLOCK - 1);
  const tail = items.slice(MAX_LINES_PER_BLOCK - 1);
  return [...head.map(line), rest(tail.length, tail)];
}

const sumUsd = (items: { usd: Decimal.Value }[]) =>
  items.reduce((acc, i) => acc.plus(i.usd), new Decimal(0));

export function dailyClose(v: DailyCloseView): Outbound {
  const title =
    v.date === v.today
      ? `📊 Cierre diario · hoy, ${formatShortDate(asIsoDate(v.date))}`
      : `📊 Cierre diario · ${formatShortDate(asIsoDate(v.date))}`;
  const lines = [title, ""];
  if (v.personal) {
    lines.push(`*Ingresos: ${formatMoney(v.salesUsd, "USD")}*`);
    lines.push(
      ...capped(
        v.incomeBySource ?? [],
        (c) => `${c.name} ${formatMoney(c.usd, "USD")}`,
        (n, items) => `Otros ${n} · ${formatMoney(sumUsd(items), "USD")}`,
      ),
    );
  } else lines.push(`*Ventas: ${formatMoney(v.salesUsd, "USD")}*`);
  lines.push(
    ...capped(
      v.personal ? [] : v.salesByMethod,
      (m) =>
        new Decimal(m.originalVes).gt(0)
          ? `${m.label} ${formatMoney(m.usd, "USD")} (${formatMoney(m.originalVes, "VES")})`
          : `${m.label} ${formatMoney(m.usd, "USD")}`,
      (n, items) => `Otros ${n} · ${formatMoney(sumUsd(items), "USD")}`,
    ),
  );
  lines.push("");
  lines.push(`*Gastos: ${formatMoney(v.expensesUsd, "USD")}*`);
  lines.push(
    ...capped(
      v.expensesByCategory,
      (c) => `${c.name} ${formatMoney(c.usd, "USD")}`,
      (n, items) => `Otros ${n} · ${formatMoney(sumUsd(items), "USD")}`,
    ),
  );
  lines.push("");
  const net = `*${v.personal ? "Ingresos" : "Ventas"} menos gastos: ${signedUsd(v.netUsd)}*`;
  lines.push(
    v.netVes !== null && v.rateValue !== null
      ? `${net} (${formatMoney(v.netVes, "VES")} a tasa ${formatMoney(v.rateValue, "VES").replace("Bs ", "")})`
      : net,
  );
  lines.push("");
  if (v.cash) {
    // Lo que debería haber según lo anotado, no un conteo (PRD cash-in-drawer, C2 a C4a).
    lines.push(
      `*Debería haber en caja: ${cashPair(v.cash, (c, cur) => formatMoney(c.balanceEnd, cur))}*`,
    );
    lines.push(
      `${v.date === v.today ? "Hoy" : "Ese día"}: ${cashPair(v.cash, (c, cur) => signedMoney(c.net, cur))}`,
    );
    const missing = unassignedParts(v.unassigned);
    if (missing)
      lines.push(
        `Ojo: ${missing.text} sin cuenta ${missing.one ? "no entra" : "no entran"} en lo que debería haber en caja. ${missing.one ? "Ponle" : "Ponles"} la cuenta en el panel, en Movimientos.`,
      );
  } else if (!v.personal) {
    lines.push(
      // Solo las ventas cobradas en efectivo: no resta lo que salió de la gaveta (C1).
      `Ventas en efectivo: ${formatMoney(v.cashSalesUsd, "USD")} · ${formatMoney(v.cashSalesVes, "VES")}`,
    );
  }
  lines.push(
    `${v.count === 1 ? "1 movimiento" : `${v.count} movimientos`} · Dashboard: ${v.dashboardUrl}`,
  );
  // La chispa de Rocco solo en un día bueno: vendió más de lo que gastó.
  if (new Decimal(v.netUsd).gt(0) && new Decimal(v.salesUsd).gt(0))
    lines.push("", "Buen día. ¡Sigue así!");
  return { type: "text", body: lines.join("\n") };
}

export function noMovements(label: string, personal = false): Outbound {
  return {
    type: "text",
    body: `No tengo movimientos registrados ${label}. Si ${personal ? "te entró" : "vendiste"} o gastaste algo, dímelo y lo anoto al toque.`,
  };
}

export type PeriodSummaryView = {
  title: string;
  salesUsd: Decimal.Value;
  expensesUsd: Decimal.Value;
  netUsd: Decimal.Value;
  topExpenses: { name: string; usd: Decimal.Value }[];
  /** Cuentas personales: "Ingresos" y de dónde entraron. */
  personal?: boolean;
  incomeBySource?: { name: string; usd: Decimal.Value }[];
  daysWithMovements: number;
  dashboardUrl: string;
};

export function periodSummary(v: PeriodSummaryView): Outbound {
  const lines = [`📊 ${v.title}`, ""];
  const sales = v.personal ? "Ingresos" : "Ventas";
  lines.push(`*${sales}: ${formatMoney(v.salesUsd, "USD")}*`);
  lines.push(`*Gastos: ${formatMoney(v.expensesUsd, "USD")}*`);
  lines.push(`*${sales} menos gastos: ${signedUsd(v.netUsd)}*`);
  if (v.personal && v.incomeBySource?.length) {
    lines.push("");
    lines.push("De dónde entró:");
    for (const c of v.incomeBySource.slice(0, 5))
      lines.push(`${c.name} ${formatMoney(c.usd, "USD")}`);
  }
  if (v.topExpenses.length) {
    lines.push("");
    lines.push("Gastos más grandes:");
    for (const c of v.topExpenses.slice(0, 5)) lines.push(`${c.name} ${formatMoney(c.usd, "USD")}`);
  }
  lines.push("");
  lines.push(
    `${v.daysWithMovements === 1 ? "1 día" : `${v.daysWithMovements} días`} con movimientos · Dashboard: ${v.dashboardUrl}`,
  );
  if (new Decimal(v.netUsd).gt(0) && new Decimal(v.salesUsd).gt(0))
    lines.push("", "Vas bien. ¡Sigue así!");
  return { type: "text", body: lines.join("\n") };
}

export function categoryTotal(v: {
  /** Fuente de ingreso (cuentas personales) en vez de categoría de gasto. */
  kind?: "expense" | "income";
  name: string;
  periodLabel: string;
  usd: Decimal.Value;
  ves: Decimal.Value;
  count: number;
  /** Los gastos más recientes, en la moneda en que se anotaron. */
  items?: {
    date: IsoDate;
    description: string | null;
    amount: Decimal.Value;
    currency: "USD" | "VES";
  }[];
  /** Movimientos del panel filtrados por esta categoría. */
  link?: string;
}): Outbound {
  const [one, many] = v.kind === "income" ? ["ingreso", "ingresos"] : ["gasto", "gastos"];
  if (v.count === 0)
    return { type: "text", body: `${v.name}, ${v.periodLabel}: sin ${many} registrados.` };
  const lines = [
    `${v.name}, ${v.periodLabel}: *${formatMoney(v.usd, "USD")}* (${formatMoney(v.ves, "VES")}) en ${v.count === 1 ? `1 ${one}` : `${v.count} ${many}`}.`,
  ];
  const items = v.items ?? [];
  if (items.length) {
    lines.push("");
    for (const i of items)
      lines.push(
        `${formatShortDate(i.date)} · ${i.description?.trim() || "Sin descripción"} · ${formatMoney(i.amount, i.currency)}`,
      );
    const rest = v.count - items.length;
    if (rest > 0) lines.push(rest === 1 ? "…y 1 más." : `…y ${rest} más.`);
  }
  if (v.link) lines.push("", `Todos en el panel: ${v.link}`);
  return { type: "text", body: lines.join("\n") };
}

export function categoryNotFound(name: string, suggestions: string[]): Outbound {
  return {
    type: "text",
    body: `No tengo una categoría "${name}". ${suggestions.length ? `¿Te refieres a alguna de estas? ${suggestions.join(", ")}` : ""}`.trim(),
  };
}

/**
 * 11/11: al corregir a una categoría que no existe, el dueño la crea con un toque y el gasto pasa
 * ahí (con la confirmación de siempre).
 */
export function categoryCreateOffer(movementId: string, name: string): Outbound {
  return {
    type: "buttons",
    body: `No tengo la categoría *${name}*. ¿La creo y paso ahí este gasto?`,
    buttons: [
      { id: IDS.categoryNew(movementId, name), title: "Sí, créala" },
      { id: IDS.categoryNewNo(), title: "No" },
    ],
  };
}

/** Qué pasó al crear por chat: nueva, vuelta a encender (CAT-1) o ya estaba. */
type CategoryResult = "created" | "reactivated" | "exists";

/** «crea la categoría X» (11/11). En una cuenta personal, «income» es una fuente de ingreso (CAT-2). */
export function categoryCreated(
  name: string,
  kind: "expense" | "income",
  result: CategoryResult,
): Outbound {
  const what = kind === "income" ? "la fuente de ingreso" : "la categoría";
  if (result === "reactivated")
    return { type: "text", body: `Listo, volví a encender ${what} *${name}*.` };
  if (result === "exists")
    return { type: "text", body: `Ya tenías ${what} *${name}*. La uso cuando la nombres.` };
  return {
    type: "text",
    body:
      kind === "income"
        ? `Listo, creé la fuente de ingreso *${name}*. La uso cuando me digas que te entró plata de ahí.`
        : `Listo, creé la categoría *${name}*. Para usarla: _gasté 20$ en ${name.toLowerCase()}_, o al corregir un gasto: _es ${name.toLowerCase()}_.`,
  };
}

/** La primera línea cuando se crea para el gasto que se está corrigiendo. */
export function categoryCreatedShort(name: string, result: CategoryResult): Outbound {
  return {
    type: "text",
    body:
      result === "created"
        ? `Listo, creé la categoría *${name}*.`
        : result === "reactivated"
          ? `Listo, volví a encender la categoría *${name}*.`
          : `Ya tenías la categoría *${name}*.`,
  };
}

/** «No» a la oferta de crearla. */
export function categoryCreateDeclined(): Outbound {
  return {
    type: "text",
    body: "Listo, no la creé. Dime a qué categoría lo paso, o escribe *ayuda*.",
  };
}

/** «Sí, créala» cuando ese gasto ya no es el último o pasaron más de 30 minutos. */
export function categoryCreatedOnly(
  name: string,
  dashboardUrl: string,
  result: CategoryResult = "created",
): Outbound {
  const first =
    result === "created"
      ? `Listo, creé la categoría *${name}*.`
      : result === "reactivated"
        ? `Listo, volví a encender la categoría *${name}*.`
        : `Ya tenías la categoría *${name}*.`;
  return {
    type: "text",
    body: `${first} Ese gasto ya no lo puedo cambiar por aquí; lo corriges en ${dashboardUrl}/movimientos`,
  };
}

export function periodTooLong(dashboardUrl: string): Outbound {
  return {
    type: "text",
    body: `Por chat consulto hasta 12 meses. Para más, usa el dashboard: ${dashboardUrl}`,
  };
}

/** "hoy", "ayer", "esta semana (lun 22 al 29/09)", "septiembre (1 al 29)", "del 01/09 al 15/09". */
export function periodLabel(key: string, from: IsoDate, to: IsoDate, today: IsoDate): string {
  const d = (x: IsoDate) => x.slice(8, 10).replace(/^0/, "");
  switch (key) {
    case "today":
      return "hoy";
    case "yesterday":
      return "ayer";
    case "this_week":
      return `esta semana (${formatShortDate(from)} al ${formatShortDate(to)})`;
    case "last_week":
      return `la semana pasada (${formatShortDate(from)} al ${formatShortDate(to)})`;
    case "this_month":
      return `${monthNameEs(from).toLowerCase()} (1 al ${d(to)})`;
    case "last_month":
      return `${monthNameEs(from).toLowerCase()} completo`;
    default:
      return from === to
        ? formatShortDate(from)
        : `del ${from.slice(8, 10)}/${from.slice(5, 7)} al ${to.slice(8, 10)}/${to.slice(5, 7)}${to === today ? "" : ""}`;
  }
}

// ---------------------------------------------------------------- corregir y borrar el último (US-B8)

export type Snapshot = {
  amount: Decimal.Value;
  currency: "USD" | "VES";
  amountUsd: Decimal.Value;
  amountVes: Decimal.Value;
  rateValue: Decimal.Value;
  rateSource: RateOrigin;
  businessDate: string;
  categoryName: string | null;
  description: string | null;
  paymentMethod: string;
  accountName?: string | null | undefined;
};

function shortMovement(
  s: Snapshot,
  type: "expense" | "income",
  methodLabel: (m: string) => string,
) {
  const what =
    type === "expense"
      ? (s.description ?? s.categoryName ?? "Gasto")
      : (s.description ?? methodLabel(s.paymentMethod));
  return `${what} · ${formatMoney(s.amount, s.currency)}`;
}

export function amendDraft(v: {
  pendingId: string;
  type: "expense" | "income";
  before: Snapshot;
  after: Snapshot;
  changed: string[];
  methodLabel: (m: string) => string;
}): Outbound {
  const kind = v.type === "expense" ? "gasto" : "ingreso";
  const lines = [`Cambio el último ${kind}:`];
  const b = v.before;
  const a = v.after;
  const has = (k: string) => v.changed.includes(k);
  const what =
    v.type === "expense"
      ? (b.description ?? b.categoryName ?? "Gasto")
      : (b.description ?? v.methodLabel(b.paymentMethod));
  if (has("amount") || has("currency") || has("rateValue"))
    lines.push(
      `${what} · ${formatMoney(b.amount, b.currency)} → *${formatMoney(a.amount, a.currency)}*${a.rateSource !== "bcv" ? ` (${rateLabel(a.rateValue, a.rateSource)})` : ""}`,
    );
  else lines.push(`${what} · ${formatMoney(b.amount, b.currency)}`);
  if (has("description"))
    lines.push(`Descripción: ${b.description ?? "—"} → *${a.description ?? "—"}*`);
  if (has("categoryName"))
    lines.push(`Categoría: ${b.categoryName ?? "Otros"} → *${a.categoryName ?? "Otros"}*`);
  if (has("paymentMethod"))
    lines.push(`Método: ${v.methodLabel(b.paymentMethod)} → *${v.methodLabel(a.paymentMethod)}*`);
  if (has("businessDate"))
    lines.push(
      `Fecha: ${formatShortDate(asIsoDate(b.businessDate))} → *${formatShortDate(asIsoDate(a.businessDate))}*`,
    );
  if (has("accountId")) lines.push(`Cuenta: ${b.accountName ?? "—"} → *${a.accountName ?? "—"}*`);
  return {
    type: "buttons",
    body: lines.join("\n"),
    buttons: [
      { id: IDS.confirm(v.pendingId), title: "Guardar" },
      { id: IDS.cancel(v.pendingId), title: "Cancelar" },
    ],
  };
}

export function deleteDraft(v: {
  pendingId: string;
  type: "expense" | "income";
  snapshot: Snapshot;
  today: string;
  methodLabel: (m: string) => string;
  /** false cuando se eligió por nombre ("borra el de la arepa") y no es el último. */
  latest?: boolean;
}): Outbound {
  const kind = v.type === "expense" ? "gasto" : "ingreso";
  return {
    type: "buttons",
    body: `Elimino ${v.latest === false ? "este" : "el último"} ${kind}: ${shortMovement(v.snapshot, v.type, v.methodLabel)} · ${relativeDay(v.snapshot.businessDate, asIsoDate(v.today)).toLowerCase()}.`,
    buttons: [
      { id: IDS.confirm(v.pendingId), title: "Eliminar" },
      { id: IDS.cancel(v.pendingId), title: "Cancelar" },
    ],
  };
}

export function deleteManyDraft(v: {
  pendingId: string;
  items: { type: "expense" | "income"; snapshot: Snapshot }[];
  today: string;
  methodLabel: (m: string) => string;
  /** Si pidió más de los que caben en 30 minutos, el enlace para borrar los demás. */
  dashboardUrl: string | null;
}): Outbound {
  const sameType = v.items.every((i) => i.type === v.items[0]?.type);
  const noun = !sameType ? "movimientos" : v.items[0]?.type === "expense" ? "gastos" : "ingresos";
  const lines = [`Elimino ${v.items.length} ${noun}:`];
  v.items.forEach((i, n) => {
    const kind = sameType ? "" : i.type === "expense" ? "Gasto · " : "Ingreso · ";
    const day = relativeDay(i.snapshot.businessDate, asIsoDate(v.today)).toLowerCase();
    lines.push(`${n + 1}. ${kind}${shortMovement(i.snapshot, i.type, v.methodLabel)} · ${day}`);
  });
  if (v.dashboardUrl)
    lines.push(`Los anteriores tienen más de 30 minutos: esos se borran en ${v.dashboardUrl}`);
  return {
    type: "buttons",
    body: lines.join("\n"),
    buttons: [
      { id: IDS.confirm(v.pendingId), title: "Eliminar" },
      { id: IDS.cancel(v.pendingId), title: "Cancelar" },
    ],
  };
}

export function tooOld(dashboardUrl: string): Outbound {
  return {
    type: "text",
    body: `Ese movimiento ya tiene más de 30 minutos. Lo puedes corregir aquí: ${dashboardUrl}/movimientos`,
  };
}

export function nothingToAmend(): Outbound {
  return { type: "text", body: "No tengo ningún movimiento tuyo reciente para corregir." };
}

export function amended(
  type: "expense" | "income",
  totals: { usd: Decimal.Value; count: number },
): Outbound {
  const label = type === "expense" ? "Gastos" : "Ventas";
  return {
    type: "text",
    body: `✅ Corregido. ${label} de ese día: *${formatMoney(totals.usd, "USD")}* (${totals.count === 1 ? "1 registro" : `${totals.count} registros`}).`,
  };
}

export function deleted(
  type: "expense" | "income",
  totals: { usd: Decimal.Value; count: number },
): Outbound {
  const label = type === "expense" ? "Gastos" : "Ventas";
  return {
    type: "text",
    body: `✅ Eliminado. ${label} de ese día: *${formatMoney(totals.usd, "USD")}* (${totals.count === 1 ? "1 registro" : `${totals.count} registros`}).`,
  };
}

export function deletedMany(
  removed: number,
  requested: number,
  type: "expense" | "income" | null,
  totals: { usd: Decimal.Value; count: number } | null,
): Outbound {
  const head =
    removed === requested
      ? `✅ Eliminados ${removed} movimientos.`
      : `✅ Eliminados ${removed} de ${requested}; los demás ya no existían.`;
  const tail =
    type && totals
      ? ` ${type === "expense" ? "Gastos" : "Ventas"} de ese día: *${formatMoney(totals.usd, "USD")}* (${totals.count === 1 ? "1 registro" : `${totals.count} registros`}).`
      : "";
  return { type: "text", body: `${head}${tail}` };
}

export function alreadyGone(): Outbound {
  return {
    type: "text",
    body: "Ese movimiento ya no existe o ya fue corregido. Revisa el dashboard si tienes dudas.",
  };
}

type ConvCurrency = "USD" | "VES" | "EUR";

/** Monto en cualquiera de las tres monedas: "$15,00", "Bs 12.870,00", "17,00 €". */
function money3(v: Decimal, c: ConvCurrency): string {
  return c === "EUR" ? `${formatMoney(v, "VES").replace("Bs ", "")} €` : formatMoney(v, c);
}

/** Calculadora (03/10): "🧮 8.000,00 Bs son *$9,32*" con la tasa usada debajo. */
export function conversion(c: {
  amount: Decimal;
  from: ConvCurrency;
  result: Decimal;
  to: ConvCurrency;
  extra: { amount: Decimal; currency: ConvCurrency } | null;
  rates: { value: Decimal; kind: "bcv" | "euro" | "manual"; effectiveDate: string }[];
}): Outbound {
  const main = `🧮 ${money3(c.amount, c.from)} son *${money3(c.result, c.to)}*`;
  const lines = [c.extra ? `${main} (≈ ${money3(c.extra.amount, c.extra.currency)})` : main];
  for (const r of c.rates) {
    const v = formatMoney(r.value, "VES");
    if (r.kind === "manual") lines.push(`A tasa ${v.replace("Bs ", "")}.`);
    else
      lines.push(
        `${r.kind === "euro" ? "Tasa euro BCV" : "Tasa BCV"}: ${v} (vigente ${formatShortDate(asIsoDate(r.effectiveDate))}).`,
      );
  }
  return { type: "text", body: lines.join("\n") };
}

/**
 * Resultado de la calculadora de sumas (06/10): cada monto con su signo, el total y, si aplica, el
 * total en la otra moneda, en USDT a la tasa del último cambio y dividido entre varias personas.
 */
export function sumResult(r: {
  items: { amount: Decimal; subtract: boolean }[];
  total: Decimal;
  currency: ConvCurrency;
  assumedCurrency: boolean;
  converted: {
    amount: Decimal;
    currency: ConvCurrency;
    rate: { value: Decimal; kind: "bcv" | "euro" | "manual"; effectiveDate: string };
  } | null;
  usdt: { amount: Decimal; rate: Decimal } | null;
  /** Cada monto ya convertido (mismo orden que `items`), si hubo conversión. */
  lines?: Decimal[] | null;
  divideBy: number;
}): Outbound {
  const assumed = r.assumedCurrency
    ? ` _(asumí ${r.currency === "VES" ? "bolívares" : "dólares"})_`
    : "";
  const sign = (i: { subtract: boolean }, n: number) => (i.subtract ? "−" : n === 0 ? " " : "+");
  // Con conversión, cada monto en las dos monedas y el total como suma de esas líneas.
  if (r.converted && r.lines && r.items.length <= 12) {
    const c = r.converted;
    const v = formatMoney(c.rate.value, "VES").replace("Bs ", "");
    const how =
      c.rate.kind === "manual"
        ? `tasa ${v}`
        : `${c.rate.kind === "euro" ? "tasa euro BCV" : "tasa BCV"} ${v}`;
    const out = [`🧮 *Suma* · ${how}`];
    r.items.forEach((i, n) => {
      out.push(
        `${sign(i, n)} ${money3(i.amount, r.currency)} = ${money3(r.lines?.[n] ?? new Decimal(0), c.currency)}`,
      );
    });
    out.push(`*Total: ${money3(r.total, r.currency)} = ${money3(c.amount, c.currency)}*${assumed}`);
    if (r.usdt)
      out.push(
        `🪙 ${r.usdt.amount.toFixed(2).replace(".", ",")} USDT a tu último cambio (${formatMoney(r.usdt.rate, "VES").replace("Bs ", "")})`,
      );
    if (r.divideBy >= 2)
      out.push(
        `👥 Entre ${r.divideBy}: *${money3(r.total.div(r.divideBy), r.currency)}* c/u (${money3(c.amount.div(r.divideBy), c.currency)})`,
      );
    return { type: "text", body: out.join("\n") };
  }
  const lines = ["🧮 *Suma*"];
  // Con muchos montos no se repiten todos: el total basta.
  if (r.items.length <= 12)
    r.items.forEach((i, n) => {
      lines.push(`${sign(i, n)} ${money3(i.amount, r.currency)}`);
    });
  lines.push(`= *${money3(r.total, r.currency)}*${assumed}`);
  if (r.converted) {
    const v = formatMoney(r.converted.rate.value, "VES").replace("Bs ", "");
    const how =
      r.converted.rate.kind === "manual"
        ? `a tasa ${v}`
        : `${r.converted.rate.kind === "euro" ? "a la tasa euro BCV" : "a la BCV"} (${v})`;
    lines.push(`💵 ${money3(r.converted.amount, r.converted.currency)} ${how}`);
  }
  if (r.usdt)
    lines.push(
      `🪙 ${r.usdt.amount.toFixed(2).replace(".", ",")} USDT a tu último cambio (${formatMoney(r.usdt.rate, "VES").replace("Bs ", "")})`,
    );
  if (r.divideBy >= 2) {
    const each = r.total.div(r.divideBy);
    const eachConv = r.converted ? r.converted.amount.div(r.divideBy) : null;
    lines.push(
      `👥 Entre ${r.divideBy}: *${money3(each, r.currency)}* c/u${eachConv && r.converted ? ` (${money3(eachConv, r.converted.currency)})` : ""}`,
    );
  }
  return { type: "text", body: lines.join("\n") };
}

// ---------------------------------------------------------------- dividir la cuenta (06/10)

type SplitBillView = {
  vendor: string;
  currency: "USD" | "VES";
  items: { name: string; quantity: number; amount: Decimal }[];
  total: Decimal;
};

const billHead = (vendor: string, title: string) => `🧾 *${title}*${vendor ? ` · ${vendor}` : ""}`;

/** Renglones leídos y cómo decir quién consumió qué. */
export function splitAskWho(b: SplitBillView): Outbound {
  const lines = [billHead(b.vendor, "Dividir la cuenta")];
  b.items.forEach((i, k) => {
    lines.push(
      `${k + 1}. ${i.name}${i.quantity > 1 ? ` ×${i.quantity}` : ""} — ${formatMoney(i.amount, b.currency)}`,
    );
  });
  lines.push(`Total: *${formatMoney(b.total, b.currency)}*`);
  lines.push("");
  lines.push(
    "¿Quién consumió qué? Escríbeme por ejemplo: _yo 1 y 2, Pedro 3, el 4 a medias_ o _entre 3 partes iguales_.",
  );
  return { type: "text", body: lines.join("\n") };
}

export function splitUnreadable(): Outbound {
  return {
    type: "text",
    body: "No pude leer los renglones de esa cuenta. Mándame una foto más cerca y derecha, con la leyenda *dividir* y quién consumió qué.",
  };
}

/** Cuánto paga cada quien; con `saveId`, botones para guardar la parte de quien escribe. */
export function splitResult(r: {
  vendor: string;
  currency: "USD" | "VES";
  /** Bs por dólar para mostrar el equivalente si la cuenta es en Bs. */
  usdRate: Decimal | null;
  result:
    | { mode: "equal"; parts: number; each: Decimal; total: Decimal }
    | {
        mode: "items";
        people: {
          name: string;
          isMe: boolean;
          items: { name: string; amount: Decimal; shared: boolean }[];
          total: Decimal;
        }[];
        unassigned: { index: number; name: string; amount: Decimal }[];
        extras: Decimal;
        total: Decimal;
      };
  saveId: string | null;
  myShare: Decimal | null;
}): Outbound {
  const m = (v: Decimal) =>
    r.currency === "VES" && r.usdRate
      ? `${formatMoney(v, "VES")} (≈ ${formatMoney(v.div(r.usdRate), "USD")})`
      : formatMoney(v, r.currency);
  const lines = [billHead(r.vendor, "Cuenta dividida")];
  const res = r.result;
  if (res.mode === "equal") {
    lines.push(`👥 Entre ${res.parts}: *${m(res.each)}* cada uno`);
    lines.push(`Total: ${formatMoney(res.total, r.currency)}`);
  } else {
    for (const p of res.people) {
      lines.push(`👤 *${p.name}: ${m(p.total)}*`);
      lines.push(
        `    ${p.items.map((i) => (i.shared ? `${i.name} (compartido)` : i.name)).join(", ")}`,
      );
    }
    if (!res.extras.isZero())
      lines.push(
        res.extras.isPositive()
          ? `➕ IVA, servicio o propina (${formatMoney(res.extras, r.currency)}) repartido según lo que consumió cada uno.`
          : `➖ Descuento (${formatMoney(res.extras.abs(), r.currency)}) repartido según lo que consumió cada uno.`,
      );
    if (res.unassigned.length)
      lines.push(
        `⚠️ Sin asignar: ${res.unassigned.map((u) => `${u.index}. ${u.name} ${formatMoney(u.amount, r.currency)}`).join(", ")}. Dime de quién son.`,
      );
    lines.push(`Total: ${formatMoney(res.total, r.currency)}`);
  }
  if (!r.saveId || !r.myShare) return { type: "text", body: lines.join("\n") };
  lines.push("");
  lines.push(`¿Guardo tu parte (*${formatMoney(r.myShare, r.currency)}*) como gasto?`);
  return {
    type: "buttons",
    body: lines.join("\n"),
    buttons: [
      { id: IDS.confirm(r.saveId), title: "Guardar mi parte" },
      { id: IDS.cancel(r.saveId), title: "No, gracias" },
    ],
  };
}

/** Saldo de los lotes de cambio tras guardar un gasto en Bs. */
export function exchangeLeft(left: Decimal): string {
  return left.gte("0.01")
    ? `💱 Te quedan *${formatMoney(left, "VES")}* de tus cambios.`
    : "💱 Se acabaron los Bs de tus cambios. Cuando cambies de nuevo, dímelo: _cambié 100 usdt a 970_";
}

export function noRate(): Outbound {
  return {
    type: "text",
    body: "No tengo la tasa BCV para esa fecha, así que no puedo convertir. Inténtalo más tarde.",
  };
}

// ---------------------------------------------------------------- registro por WhatsApp (0018)

/** /instalar con las marcas de la campaña (A-0059). */
export const INSTALL_URL =
  "https://holarocco.com/instalar?utm_source=whatsapp&utm_medium=bot&utm_campaign=instalar";

/**
 * Invitación a instalar (A-0059), texto final de Contenido. El enlace va en su propia línea, con
 * las marcas de la campaña.
 */
export function installInviteLine(): string {
  return `¿Me quieres más a mano? Ponme en la pantalla de inicio de tu teléfono y entra a tu panel con un toque, como una app. La primera vez que me abras desde ahí te sumo *+${POINT_RULES.app_installed} puntos* 🐾\n${INSTALL_URL}`;
}

/** Respuesta a «instalar», «app» o «descargar» (texto final). No cuenta como la invitación. */
export function installAskReply(): Outbound {
  return {
    type: "text",
    body: `Te explico cómo ponerme en tu pantalla de inicio, paso a paso: ${INSTALL_URL}`,
  };
}

/**
 * «Anotar:» o «Cobré:» solos, desde los botones de la casita (A-0060): textos finales de Contenido.
 * No registra nada.
 */
export function panelPrefixAsk(kind: "anotar" | "cobre"): Outbound {
  return {
    type: "text",
    body:
      kind === "cobre"
        ? "¿Cuánto cobraste y de qué? Por ejemplo: cobré 20$ de un corte. También me lo puedes decir en un audio."
        : "¿Qué anotamos? Por ejemplo: 15$ de champú. También me puedes mandar un audio o la foto de la factura.",
  };
}

/** F01 «Fíjame» (A-0057): el texto del video (y de la imagen, si el video falla), exacto. */
export const PIN_VIDEO_CAPTION =
  "¿Me fijas arriba? Así me encuentras rápido cuando tengas algo que anotar 🐾";

/** Primer nombre de perfil, ya limpio, para el botón "Llámame Javier" (máximo 20 caracteres). */
function nameButton(profile: string | null): { id: string; title: string }[] {
  if (!profile) return [];
  const title = `Llámame ${profile}`;
  return title.length <= 20 ? [{ id: IDS.signup("name:profile"), title }] : [];
}

function askNameOutbound(body: string, profile: string | null): Outbound {
  const buttons = nameButton(profile);
  return buttons.length ? { type: "buttons", body, buttons } : { type: "text", body };
}

// ---------------------------------------------------------------- registro rápido (29/10)
/*
 * Registro en un minuto (pedido de Javier el 29/10). Textos de la agencia (07/12), voz de pana,
 * palabra por palabra. Van detrás del interruptor `signup_flow.fast` (o de los números de prueba),
 * bloqueado en /admin hasta el OK de la agencia.
 */
const KIND_BUTTONS = [
  { id: IDS.signup("kind:personal"), title: "Para mí" },
  { id: IDS.signup("kind:business"), title: "Para mi negocio" },
];

/**
 * Primer mensaje: qué es Rocco y la primera pregunta. Con nombre de perfil, ya pregunta para qué.
 * `invited` (C-1, RW6i): llegó con un código válido; el aviso de invitación va en cursiva debajo de
 * la privacidad, igual que en `signupIntro`. El «150» queda solo en el mensaje final.
 */
export function signupFastIntro(
  dashboardUrl: string,
  name: string | null,
  invited = false,
): Outbound {
  const who =
    "Soy *Rocco* 🐾, tu pana con las finanzas. Soy un asistente automático: me escribes lo que gastas, en bolívares o en dólares, y yo lo anoto.";
  const tail = [
    "",
    `_Al seguir aceptas la política de privacidad: ${dashboardUrl}/privacidad_`,
    ...(invited ? [`_${INVITEE_NOTICE}_`] : []),
  ];
  if (name)
    return {
      type: "buttons",
      body: [
        `¡Epa, ${name}! ${who}`,
        "Armamos tu cuenta aquí mismo, en un minuto. ¿Es para ti o para tu negocio?",
        ...tail,
      ].join("\n"),
      buttons: KIND_BUTTONS,
    };
  return {
    type: "text",
    body: [
      `¡Epa! ${who}`,
      "Armamos tu cuenta aquí mismo, en un minuto. Primero, ¿cómo te llamas?",
      ...tail,
    ].join("\n"),
  };
}

export function signupFastAskKind(name: string): Outbound {
  return {
    type: "buttons",
    body: `¡Mucho gusto, ${name}! ¿Es para ti o para tu negocio?`,
    buttons: KIND_BUTTONS,
  };
}

export function signupFastAskBusinessName(): Outbound {
  return { type: "text", body: "¡Dale! ¿Cómo se llama tu negocio?" };
}

export function signupFastAskCurrency(business: boolean): Outbound {
  return {
    type: "buttons",
    body: business
      ? "Última pregunta: ¿el negocio gasta más en dólares o en bolívares? Si no me dices la moneda, uso esa."
      : "Última pregunta: ¿gastas más en dólares o en bolívares? Si no me dices la moneda, uso esa.",
    buttons: [
      { id: IDS.signup("cur:USD"), title: "Dólares" },
      { id: IDS.signup("cur:VES"), title: "Bolívares" },
    ],
  };
}

/** Un solo mensaje al terminar: la prueba, el fundador si le tocó, y la primera acción. */
export function signupFastDone(v: {
  name: string;
  businessName: string | null;
  founderUntil?: string | null | undefined;
  trialMessages?: number | null | undefined;
  /** Pidió «no me escribas» durante el registro (US-SR-03). */
  stopped?: boolean;
  /** Ritmo diario v2 (A-0055): el aviso único y E3-reg después de «Arrancamos…», si caben. */
  v2?: { notice: boolean; ask: boolean };
}): SignupLast {
  const lines = [
    `✅ ¡Listo, ${v.name}! ${v.businessName ? `La cuenta de *${v.businessName}* está creada` : "Tu cuenta está creada"} y tienes *${TRIAL_DAYS} días o ${v.trialMessages ?? TRIAL_MESSAGES} mensajes gratis* para probarme, lo que llegue primero.`,
  ];
  if (v.founderUntil)
    lines.push(
      "🎁 Y como eres de los primeros, tienes *precio de fundador*: 40 % menos cuando actives tu plan.",
    );
  lines.push(
    "",
    "Arrancamos: escríbeme un gasto, por ejemplo _gasté 5$ en café_. Para ver todo lo que hago, escribe *ayuda*.",
  );
  if (v.stopped) lines.push("", SIGNUP_STOP_DONE_LINE);
  return withSignupV2(lines.join("\n"), Boolean(v.stopped), v.v2);
}

/** Lo primero que ve alguien sin cuenta: quién es Rocco, que es gratis, privacidad y su nombre. */
export function signupIntro(
  dashboardUrl: string,
  profile: string | null,
  /** P4-B (RW6i, PV-2): invitación válida; el total de la prueba ya con los +50. */
  invite?: { trialMessages: number; invited: true },
): Outbound {
  return askNameOutbound(
    [
      "¡Epa! Soy *Rocco* 🐾, tu pana con las finanzas. Soy un asistente automático.",
      "Me escribes lo que gastas, en bolívares o en dólares, y lo anoto con la tasa BCV de ese día.",
      "",
      // Verbatim de cumplimiento (jpsoftwaredev#7, qa/dev-handoff-2026-10-19-review.md).
      `Armamos tu cuenta aquí mismo y tienes *31 días o ${invite?.trialMessages ?? TRIAL_MESSAGES} mensajes gratis* para probarme, lo que llegue primero.`,
      `_Al seguir aceptas la política de privacidad: ${dashboardUrl}/privacidad_`,
      ...(invite ? [`_${INVITEE_NOTICE}_`] : []),
      "",
      "Son unas preguntas cortas. La primera: ¿cómo te llamas?",
    ].join("\n"),
    profile,
  );
}

export function signupAskName(profile: string | null): Outbound {
  return askNameOutbound("¿Cómo te llamas?", profile);
}

export function signupNameUnclear(profile: string | null): Outbound {
  return askNameOutbound(
    "No te entendí el nombre. Escríbeme solo cómo te llamo, por ejemplo: _María_",
    profile,
  );
}

export function signupAskKind(name: string): Outbound {
  return {
    type: "buttons",
    body: `¡Mucho gusto, ${name}! ¿Me quieres para *tus finanzas personales* o para *tu negocio*?`,
    buttons: [
      { id: IDS.signup("kind:personal"), title: "Para mí" },
      { id: IDS.signup("kind:business"), title: "Para mi negocio" },
    ],
  };
}

/**
 * Progreso del registro (auditoría del 26/10, F3): «*3 de 6* · » delante de cada pregunta desde la
 * tercera. Personal tiene 4 preguntas; negocio, 6. Nada en el nombre ni en personal/negocio.
 */
export type SignupProgress = { n: number; total: number } | null;
const progressPrefix = (p: SignupProgress | undefined) => (p ? `*${p.n} de ${p.total}* · ` : "");

export function signupAskBusinessName(progress?: SignupProgress): Outbound {
  return {
    type: "text",
    body: `${progressPrefix(progress)}¡Buenísimo! ¿Cómo se llama tu negocio?`,
  };
}

const SIGNUP_TYPES: { id: string; title: string; description: string }[] = [
  { id: "car_wash", title: "Autolavado", description: "Lavado de carros y motos" },
  { id: "food", title: "Comida y bebidas", description: "Restaurante, arepera, dulces, café" },
  { id: "retail", title: "Tienda o bodega", description: "Ropa, abasto, farmacia, ferretería" },
  { id: "services", title: "Servicios", description: "Taller, peluquería, clases, técnico" },
  { id: "other", title: "Otro", description: "Cualquier otro tipo de negocio" },
];

export function signupAskBusinessType(businessName: string, progress?: SignupProgress): Outbound {
  return {
    type: "list",
    body: `${progressPrefix(progress)}¿A qué se dedica *${businessName}*? Así te sugiero las categorías de gastos que más se usan.`,
    buttonLabel: "Elegir tipo",
    sections: [
      {
        rows: SIGNUP_TYPES.map((t) => ({
          id: IDS.signup(`type:${t.id}`),
          title: t.title,
          description: t.description,
        })),
      },
    ],
  };
}

export function signupAskCurrency(business: boolean, progress?: SignupProgress): Outbound {
  return {
    type: "buttons",
    body: `${progressPrefix(progress)}¿En qué moneda manejas más ${business ? "los gastos del negocio" : "tu plata"}? Cuando no me digas la moneda, uso esta. Igual te muestro todo en las dos.`,
    buttons: [
      { id: IDS.signup("cur:USD"), title: "Dólares" },
      { id: IDS.signup("cur:VES"), title: "Bolívares" },
    ],
  };
}

export function signupAskCategories(
  suggested: string[],
  business: boolean,
  progress?: SignupProgress,
): Outbound {
  return {
    type: "buttons",
    body: [
      `${progressPrefix(progress)}Ahora tus *categorías de gastos*: así sabrás en qué se va ${business ? "la plata del negocio" : "tu plata"}. Te sugiero estas:`,
      ...suggested.map((c) => `• ${c}`),
      "",
      "¿Te sirven? Si prefieres otras, escríbemelas separadas por coma. Para sumar a estas: _agrega Gimnasio, Mascotas_",
    ].join("\n"),
    buttons: [
      { id: IDS.signup("cat:ok"), title: "Usar estas" },
      { id: IDS.signup("cat:edit"), title: "Escribir las mías" },
    ],
  };
}

export function signupCategoriesWrite(): Outbound {
  return {
    type: "text",
    body: "Dale, escríbeme tus categorías separadas por coma. Ejemplo: _Mercado, Gasolina, Comida fuera, Gimnasio_",
  };
}

export function signupCategoriesSet(categories: string[]): Outbound {
  return { type: "text", body: `✅ Listo, tus categorías: ${categories.join(", ")}.` };
}

export function signupAskAccounts(business: boolean): Outbound {
  return {
    type: "buttons",
    body: [
      `Ahora tus *cuentas*: dónde tienes la plata${business ? " del negocio" : ""}. Así te digo cuánto te queda en cada una.`,
      "Escríbemelas con lo que tienes hoy, una por línea o separadas por coma:",
      "_Banesco 5.000 bs_",
      "_Binance 120 usdt_",
      "_Efectivo 40$_",
      "",
      "Si no quieres usar cuentas ahora, toca *Saltar*. Las puedes crear después.",
    ].join("\n"),
    buttons: [{ id: IDS.signup("acc:skip"), title: "Saltar" }],
  };
}

export function signupAccountsUnclear(): Outbound {
  return {
    type: "buttons",
    body: "No entendí las cuentas. Escríbelas así, una por línea: _Banesco 5.000 bs_ · _Binance 120 usdt_ · _Efectivo 40$_",
    buttons: [{ id: IDS.signup("acc:skip"), title: "Saltar" }],
  };
}

export function signupAccountsConfirm(
  accounts: { name: string; currency: string; kind: string; openingBalance: string }[],
): Outbound {
  return {
    type: "buttons",
    body: [
      "Entendí estas cuentas:",
      ...accounts.map((a) => `• ${a.name}: *${accountMoney(a, a.openingBalance)}*`),
      "",
      "¿Está bien? Si algo quedó mal, escríbelas de nuevo.",
    ].join("\n"),
    buttons: [
      { id: IDS.signup("acc:ok"), title: "Así está bien" },
      { id: IDS.signup("acc:edit"), title: "Corregir" },
    ],
  };
}

export function signupAskBudget(categories: string[], business: boolean): Outbound {
  const examples = categories.filter((c) => c !== "Otros").slice(0, 2);
  const sample =
    examples.length >= 2
      ? `_${examples[0]} 200, ${examples[1]} 80_`
      : examples.length === 1
        ? `_${examples[0]} 200_`
        : "_Mercado 200_";
  return {
    type: "buttons",
    body: [
      `Último paso, y es opcional: ¿en qué ${business ? "se va más la plata del negocio" : "se te va más la plata"}?`,
      "Ponle un *tope mensual en dólares* a una o varias categorías y te aviso cuánto te queda cada vez que anotes un gasto.",
      `Ejemplo: ${sample}`,
      "Si no quieres ponerlo ahora, toca *Ahora no* y tu cuenta queda lista.",
    ].join("\n"),
    buttons: [{ id: IDS.signup("bud:skip"), title: "Ahora no" }],
  };
}

export function signupBudgetUnclear(categories: string[]): Outbound {
  return {
    type: "buttons",
    body: `No encontré esa categoría o el monto. Escríbelo así: _categoría monto en $_. Tus categorías: ${categories.join(", ")}.`,
    buttons: [{ id: IDS.signup("bud:skip"), title: "Ahora no" }],
  };
}

export function signupDone(v: {
  name: string;
  businessName: string | null;
  currency: "USD" | "VES";
  categories: string[];
  accounts: { name: string; currency: string; kind: string; openingBalance: string }[];
  budgets: { category: string; amountUsd: string }[];
  /** Precio fundador (0019): hasta cuándo, si le tocó. */
  founderUntil?: string | null | undefined;
  /** Mensajes que incluye la prueba (07/10). */
  trialMessages?: number | null | undefined;
}): Outbound {
  const lines = [
    `✅ ¡Listo, ${v.name}! ${v.businessName ? `*${v.businessName}* ya está conmigo.` : "Tu cuenta quedó creada."}`,
    `• Moneda principal: ${v.currency === "USD" ? "dólares" : "bolívares"}`,
    `• ${v.categories.length} categorías de gastos`,
  ];
  if (v.accounts.length)
    lines.push(
      `• Cuentas: ${v.accounts.map((a) => `${a.name} ${accountMoney(a, a.openingBalance)}`).join(" · ")}`,
    );
  if (v.budgets.length)
    lines.push(
      `• Presupuesto: ${v.budgets.map((b) => `${b.category} ${formatMoney(b.amountUsd, "USD")} al mes`).join(" · ")}`,
    );
  lines.push(
    "",
    // Compliance O8 (#7): los dos topes de la prueba, y que vence el que llegue primero.
    `Tienes *31 días o ${v.trialMessages ?? TRIAL_MESSAGES} mensajes gratis* para probarme, lo que llegue primero.`,
  );
  if (v.founderUntil)
    lines.push(
      "🎁 Y como eres de los primeros, tienes *precio de fundador*: 40 % menos cuando actives tu plan.",
    );
  return { type: "text", body: lines.join("\n") };
}

/**
 * Recordatorios del registro (PRD signup-reminders v1.2; copy `signup-reminders-strings-es-VE.md`
 * v1.1, tal cual). SR-A1…A4 según el paso, con «Seguir» / «No me escribas».
 */
export type SignupRescueStep =
  | "name"
  | "kind"
  | "biz_name"
  | "biz_type"
  | "currency"
  | "categories"
  | "accounts"
  | "accounts_confirm"
  | "budget";

export const SIGNUP_RESCUE_BUTTONS = [
  { id: "signup:resume", title: "Seguir" },
  { id: "signup:stop", title: "No me escribas" },
];

export function signupRescue(
  step: SignupRescueStep,
  name: string | null,
  remaining: number,
): Outbound {
  const hi = name ? `Hola, ${name}.` : "Hola.";
  let body: string;
  if (step === "name")
    body =
      "Hola. Quedó a medias tu cuenta de Rocco. Son unas preguntas cortas, casi todas con botones, y después ya puedes anotar tus gastos.\n¿Seguimos?";
  // SR-A3 supone N ≥ 2; en el registro rápido puede faltar uno solo: SR-A2, sin número (pendiente
  // de redacción: una variante para un paso).
  else if (
    step === "kind" ||
    (remaining < 2 && step !== "budget" && step !== "accounts" && step !== "accounts_confirm")
  )
    body = `${hi} Quedó a medias tu cuenta de Rocco. Faltan unas preguntas cortas, casi todas con botones, y después ya puedes anotar tus gastos.\n¿Seguimos?`;
  else if (step === "budget" || step === "accounts" || step === "accounts_confirm")
    body = `${hi} Tu cuenta de Rocco está casi lista: solo falta un paso, y es opcional.\n¿La terminamos?`;
  else
    body = `${hi} Quedó a medias tu cuenta de Rocco: te faltan ${remaining} pasos para que puedas anotar tus gastos.\n¿Seguimos donde quedamos?`;
  return { type: "buttons", body, buttons: SIGNUP_RESCUE_BUTTONS };
}

/** SR-STOP: «No me escribas» o una palabra de apagado durante el registro. */
export function signupStopped(): Outbound {
  return {
    type: "text",
    body: "Listo, ya no te escribo por mi cuenta. Si más adelante quieres terminar tu cuenta, escríbeme y seguimos donde quedamos.",
  };
}

/** SR-STOP-DONE: al final del tour de quien pidió no recibir mensajes durante el registro. */
export const SIGNUP_STOP_DONE_LINE =
  "Como me pediste, no te escribo por mi cuenta, salvo avisos sobre un pago tuyo o el borrado de tus datos. Para volver: *ya puedes escribirme*.";

/** Recorrido corto de lo que sabe hacer, el dashboard y la invitación al primer gasto. */
export function signupTour(
  dashboardUrl: string,
  kind: "personal" | "business",
  /** Un registro viejo que creó cuentas («Así está bien») ve la línea de antes. */
  hasAccounts = false,
  /** Pidió «no me escribas» durante el registro (US-SR-03): se agrega SR-STOP-DONE. */
  stopped = false,
  /**
   * Ritmo diario v2 (A-0055), sin «no me escribas»: después de «Arranquemos…», el aviso único
   * (`notice`) y E3-reg (`ask`, con «Sí, dale» y «No, gracias»). Con E3-reg el mensaje lleva
   * botones y no pasa de 1.024: si no cabe con el aviso, el aviso queda para el primer toque; si
   * tampoco cabe E3-reg, sale como antes. `shown` dice lo que de verdad salió.
   */
  v2: { notice: boolean; ask: boolean } = { notice: false, ask: false },
): SignupLast {
  const lines = [
    "Así me usas, como si le escribieras a un pana:",
    "• *Gastos:* _gasté 15$ en champú_, una nota de voz o la foto de la factura",
  ];
  if (kind === "business") lines.push("• *Ventas:* _hoy vendí 350$: 200 efectivo, 150 pago móvil_");
  lines.push(
    "• *¿Cómo voy?:* _cierre de hoy_, _cómo va el mes_",
    "• *Tasa y calculadora:* _tasa_, _cuánto es 8000 bs en $_",
    hasAccounts
      ? "• *Cuentas:* _mis cuentas_, _pasé 100$ de Zelle a Binance_"
      : "• *Cuentas (opcional):* _crea la cuenta Banesco en bolívares con 5.000_, _mis cuentas_",
    "• *Dividir la cuenta:* la foto de la factura con _dividir: yo la pizza, Pedro la hamburguesa_",
    "• *Corregir:* _no, eran 25_ · _bórralo_",
    "Escribe *ayuda* cuando quieras ver todo.",
    "",
    `📊 *Tu dashboard* (ver, corregir y exportar a Excel): entra en ${dashboardUrl}/login con tu correo y mándame aquí el código que te aparezca.`,
    "",
    "Arranquemos: escríbeme tu primer gasto, por ejemplo _gasté 5$ en café_.",
  );
  if (stopped) lines.push("", SIGNUP_STOP_DONE_LINE);
  return withSignupV2(lines.join("\n"), stopped, v2);
}

/** El mensaje final de un registro y lo que de verdad llevó del ritmo diario v2. */
export type SignupLast = Outbound & { shown?: { notice: boolean; ask: boolean } };

/**
 * El final de los dos registros (A-0055): sin «no me escribas», el aviso único (`notice`) y E3-reg
 * (`ask`, con «Sí, dale» y «No, gracias»). Con E3-reg el mensaje lleva botones y no pasa de 1.024:
 * si no cabe con el aviso, el aviso queda para el primer toque; si tampoco cabe E3-reg, sale como
 * antes. `shown` dice lo que de verdad salió.
 */
function withSignupV2(
  base: string,
  stopped: boolean,
  v2: { notice: boolean; ask: boolean } = { notice: false, ask: false },
): SignupLast {
  if (stopped || (!v2.notice && !v2.ask)) return { type: "text", body: base };
  const ask = REENGAGE_ASK_LINES["E3-reg"];
  const buttons = [
    { id: IDS.pref("reengage_yes"), title: "Sí, dale" },
    { id: IDS.pref("reengage_no"), title: "No, gracias" },
  ];
  const tries: { notice: boolean; ask: boolean }[] = [
    { notice: v2.notice, ask: v2.ask },
    ...(v2.notice && v2.ask ? [{ notice: false, ask: true }] : []),
  ];
  for (const t of tries) {
    const body = [base, ...(t.notice ? [CADENCE_NOTICE] : []), ...(t.ask ? [ask] : [])].join(
      "\n\n",
    );
    if (!t.ask) return { type: "text", body, shown: t };
    if (body.length <= LIMIT_BODY) return { type: "buttons", body, buttons, shown: t };
  }
  return { type: "text", body: base, shown: { notice: false, ask: false } };
}

export function signupWeb(dashboardUrl: string): Outbound {
  return {
    type: "text",
    body: `Dale. Crea tu cuenta aquí: ${dashboardUrl}/registro\nSi prefieres seguir por el chat, respóndeme la última pregunta y seguimos donde quedamos.`,
  };
}

export function signupTextOnly(): Outbound {
  return {
    type: "text",
    body: "Para crear tu cuenta respóndeme con texto o con los botones. Cuando terminemos ya me puedes mandar notas de voz y fotos.",
  };
}

/** Volvió al registro después de 6 h o más (auditoría del 26/10, F2b): dónde quedamos y cuánto falta. */
export function signupWelcomeBack(name: string | null, remaining: number): Outbound {
  const steps = remaining === 1 ? "te falta 1 paso" : `te faltan ${remaining} pasos`;
  return {
    type: "text",
    body: [
      `${name ? `¡Epa, ${name}!` : "¡Epa!"} Qué bueno que volviste. Seguimos armando tu cuenta donde quedamos: ${steps} para que puedas anotar tus gastos.`,
      "Si prefieres empezar de cero, escribe *empezar de nuevo*.",
    ].join("\n"),
  };
}

export function signupHelp(): Outbound {
  return {
    type: "text",
    body: "Estamos creando tu cuenta: te hago unas preguntas cortas y listo. Si te equivocas, escribe *empezar de nuevo*. Si prefieres la web, escribe *web*.",
  };
}

export function signupTaken(dashboardUrl: string): Outbound {
  return {
    type: "text",
    body: `Este número ya tiene una cuenta. Entra al dashboard en ${dashboardUrl}/login o escríbeme *ayuda*.`,
  };
}

/** El dueño mandó el código del panel y quedó conectado. */
export function dashboardLinked(email: string): Outbound {
  return {
    type: "text",
    body: `✅ Listo, tu dashboard quedó conectado${email ? ` a *${email}*` : ""}. Ya puedes ver, corregir y exportar todo desde la web.`,
  };
}

// ---------------------------------------------------------------- límite del plan y recargas (0019)

/** Fin de mes en Caracas para "se reinicia el 1/11". */
function nextMonthStart(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const next = new Date(Date.UTC(y ?? 2000, m ?? 1, 1));
  return `${next.getUTCDate()}/${next.getUTCMonth() + 1}`;
}

/** Pasó los mensajes del mes: no registra; ofrece recarga o cambiar de plan. */
export function monthLimit(v: {
  planName: string;
  cap: number;
  month: string;
  recharges: readonly { messages: number; priceUsd: number }[];
}): Outbound {
  const options = v.recharges.map((r) => `+${r.messages} por $${r.priceUsd}`).join(" o ");
  return {
    type: "text",
    body: [
      `Llegaste a los *${v.cap} mensajes* de tu plan ${v.planName} este mes, así que por ahora no puedo registrar más. Tus datos siguen guardados.`,
      `Para seguir: escribe *recargar* (${options}) o *cambiar de plan*. Tu mes se reinicia el ${nextMonthStart(v.month)}.`,
    ].join("\n"),
  };
}

export function monthLimitEmployee(tenantName: string): Outbound {
  return {
    type: "text",
    body: `*${tenantName}* llegó al límite de mensajes de su plan este mes y por ahora no puedo registrar más. Avísale al dueño para que recargue.`,
  };
}

/** Aviso único al 80 % del mes. */
export function capWarning(v: { used: number; cap: number; month: string }): Outbound {
  return {
    type: "text",
    body: `Ojo: vas por *${v.used} de ${v.cap} mensajes* de tu plan este mes. Se reinicia el ${nextMonthStart(v.month)}. Si necesitas más, escribe *recargar*.`,
  };
}

type RechargeView = { id: string; messages: number; priceUsd: number };
const rechargeLabel = (r: RechargeView) => `+${r.messages} mensajes por $${r.priceUsd}`;

/** "recargar": primero cuál recarga (botones), después cómo pagar. */
export function rechargeOffer(v: {
  recharges: readonly RechargeView[];
  supportHint: string | null;
  hasMethods: boolean;
}): Outbound {
  const lines = [
    "*Recargas* · valen hasta fin de mes:",
    ...v.recharges.map((r) => `• ${rechargeLabel(r)}`),
  ];
  if (!v.hasMethods) {
    lines.push(
      v.supportHint
        ? `Para recargar escríbenos: ${v.supportHint}`
        : "Para recargar escríbele a quien te dio de alta.",
    );
    return { type: "text", body: lines.join("\n") };
  }
  lines.push("¿Cuál quieres?");
  return {
    type: "buttons",
    body: lines.join("\n"),
    buttons: v.recharges.map((r) => ({
      id: IDS.recharge(r.id),
      title: `+${r.messages} por $${r.priceUsd}`.slice(0, 20),
    })),
  };
}

/** Eligió la recarga: monto por método y un botón por método. */
export function rechargeMethods(v: { recharge: RechargeView; quotes: RenewQuoteView[] }): Outbound {
  const lines = [`*Recarga: ${rechargeLabel(v.recharge)}*`];
  for (const q of v.quotes) lines.push(`• ${RENEW_METHOD_LABELS[q.method]}: ${renewAmount(q)}`);
  lines.push("¿Cómo vas a pagar?");
  return {
    type: "buttons",
    body: lines.join("\n"),
    buttons: v.quotes.map((q) => ({
      id: IDS.renew(q.method, `recharge-${v.recharge.id}`, 1),
      title: RENEW_METHOD_LABELS[q.method],
    })),
  };
}

export function rechargePayTo(v: {
  quote: RenewQuoteView;
  dest: string;
  messages: number;
  today: IsoDate;
}): Outbound {
  const pm = pagoMovilPayLines(v.quote, v.dest, v.today);
  return {
    type: "text",
    body: [
      `*${RENEW_METHOD_LABELS[v.quote.method]}* · Recarga de ${v.messages} mensajes`,
      ...(pm ?? [`Monto: ${renewAmount(v.quote)}`, `Datos: ${v.dest}`]),
      "Cuando pagues, mándame la referencia o la captura del comprobante. Ejemplo: _ref 123456_",
    ].join("\n"),
  };
}

export function rechargeReported(v: {
  quote: RenewQuoteView;
  messages: number;
  reference: string;
}): Outbound {
  return {
    type: "text",
    body: `✅ Recibí tu pago: recarga de ${v.messages} mensajes, ${renewAmount(v.quote)}, ref ${v.reference}. Lo verificamos y te aviso por aquí.`,
  };
}

export function rechargeVerified(messages: number): Outbound {
  return {
    type: "text",
    body: `✅ Recarga verificada: tienes *${messages} mensajes más* este mes. ¡Seguimos!`,
  };
}

// ---------------------------------------------------------------- ciclo de la prueba (0019)

/** Rangos de precio al mes para la encuesta: id corto y texto de la fila. */
export const PRICE_BUCKETS: { id: string; title: string }[] = [
  { id: "lt3", title: "Menos de $3 al mes" },
  { id: "3-5", title: "Entre $3 y $5" },
  { id: "5-8", title: "Entre $5 y $8" },
  { id: "8-12", title: "Entre $8 y $12" },
  { id: "12-20", title: "Entre $12 y $20" },
  { id: "gt20", title: "Más de $20 al mes" },
];

function priceList(question: "fair" | "expensive", body: string): Outbound {
  return {
    type: "list",
    body,
    buttonLabel: "Elegir precio",
    sections: [
      {
        rows: PRICE_BUCKETS.map((b) => ({ id: IDS.survey(question, b.id), title: b.title })),
      },
    ],
  };
}

/** Día 10: la primera pregunta de la encuesta de precio. */
export function surveyFair(days = 10): Outbound {
  return priceList(
    "fair",
    `¡Epa! Ya llevamos ${days} días juntos. Una pregunta rápida para hacer a Rocco mejor (y a un precio justo): ¿cuánto te parecería *justo* pagar al mes por mí?`,
  );
}

export function surveyExpensive(): Outbound {
  return priceList("expensive", "¡Gracias! Y ¿a partir de qué precio al mes te parecería *caro*?");
}

export function surveyThanks(): Outbound {
  return {
    type: "text",
    body: "¡Gracias! Con esto armamos los precios. Seguimos: escríbeme tu próximo gasto cuando quieras.",
  };
}

/** Día 28 por defecto (valueDay): lo que Rocco anotó en la prueba y "¿seguimos?". Sin precios: eso va aparte. */
export function valueSummary(v: {
  movements: number;
  expensesUsd: Decimal.Value;
  salesUsd: Decimal.Value;
  days: number;
  business: boolean;
  trialEndsOn: IsoDate | null;
  cap: number;
  founder: boolean;
}): Outbound {
  const lines = [
    v.movements > 0
      ? `En estos ${v.days} días anoté *${v.movements} ${v.movements === 1 ? "movimiento" : "movimientos"}* contigo: *${formatMoney(v.expensesUsd, "USD")}* en gastos${v.business && new Decimal(v.salesUsd).gt(0) ? ` y *${formatMoney(v.salesUsd, "USD")}* en ventas` : ""}.`
      : `Llevamos ${v.days} días juntos y todavía no me has pasado ningún gasto. ¡Pruébame con el próximo!`,
  ];
  if (v.trialEndsOn)
    lines.push(
      `Tu prueba gratis termina el ${formatShortDate(v.trialEndsOn)} o al llegar a los ${v.cap} mensajes, lo que llegue primero.`,
    );
  if (v.founder) lines.push("Como eres de los primeros, tendrás *precio de fundador*.");
  lines.push("", "¿Seguimos juntos?");
  return {
    type: "buttons",
    body: lines.join("\n"),
    buttons: [
      { id: IDS.survey("continue", "yes"), title: "¡Sí, sigamos!" },
      { id: IDS.survey("continue", "doubts"), title: "Tengo dudas" },
    ],
  };
}

export function valueYes(): Outbound {
  return {
    type: "text",
    body: "¡Buenísimo! Cuando termine tu prueba te escribo con tu precio y cómo activarlo.",
  };
}

/** Encabezado del aviso de fin de la prueba; abajo va la oferta con precios y botones. */
export function trialEndedLead(): string {
  return "Se terminó tu prueba gratis. ¡Gracias por probarme en la beta! 🐶 Tus datos siguen guardados. Si quieres seguir conmigo, este es tu plan:";
}

/** La prueba se extendió (desde /admin o el ajuste a 31 días, beta): va una vez, encima de la respuesta siguiente. */
export function trialExtended(v: {
  days: number;
  endsOn: IsoDate;
  used: number;
  cap: number;
}): string {
  const more = v.days === 1 ? "1 día más" : `${v.days} días más`;
  return `🎁 Como parte de la beta de Rocco, renové tu prueba gratis por *${more}*: ahora termina el *${formatShortDate(v.endsOn)}* o al llegar a los *${v.cap} mensajes*, lo que llegue primero. Llevas *${v.used} de ${v.cap}*. Sigue anotando como siempre.`;
}

/** Escribió con la prueba terminada y nunca pagó: lo mismo, con la oferta debajo. */
export function trialOver(): string {
  return "Tu prueba gratis terminó y por ahora no puedo registrar nada. Tus datos siguen guardados. Para seguir conmigo, este es tu plan:";
}

export function valueDoubts(supportHint: string | null): Outbound {
  return {
    type: "text",
    body: supportHint
      ? `Cuéntame qué te frena y lo resolvemos. También puedes escribirle a una persona del equipo: ${supportHint}`
      : "Cuéntame qué te frena o qué te gustaría que hiciera, y lo resolvemos.",
  };
}

// ---------------------------------------------------------------- hábito: racha (PRD hábitos P1)

/** Textos de la racha, tal cual `copy/habits-strings-es-VE.md` v1.2.3 (H1–H3b, H52–H52d). */
const MILESTONES: Record<number, string> = {
  7: "Una semana completa.",
  30: "Ya es un mes.",
  100: "Eso sí es constancia.",
  365: "Un año entero conmigo.",
};

export type StreakLineView = {
  current: number;
  /** La racha más larga antes de la actual. */
  bestBefore: number;
  /** Primera vez que este negocio ve la línea (H1a). */
  firstTime: boolean;
  /** La racha que terminó antes de la actual (H4). */
  previous?: number;
};

/** ¿Hoy la racha pasa el récord anterior por primera vez? (H3: récord anterior de 3 o más.) */
function isNewRecord(v: { current: number; bestBefore: number }): boolean {
  return v.bestBefore >= 3 && v.current === v.bestBefore + 1;
}

/** La línea de racha bajo la primera tarjeta guardada del día (H1, H1a, H2, H3, H3b, H4). */
export function streakLine(v: StreakLineView): string | null {
  // H4 (ER-5, decisión 1A): el primer día después de cortarse una racha de 3 o más. Nunca se habla
  // de la racha perdida; el récord es la meta.
  if (v.current === 1 && (v.previous ?? 0) >= 3)
    return `🔥 Arrancamos una racha nueva. Tu récord: ${v.bestBefore} días.`;
  if (v.current < 2) return null;
  const record = isNewRecord(v);
  const milestone = MILESTONES[v.current];
  if (milestone)
    return `🔥 ¡${v.current} días seguidos! ${milestone}${record ? " Y es tu récord." : ""}`;
  if (v.firstTime && !record)
    return `🔥 Llevas ${v.current} días seguidos. Cada día que anotes algo, tu racha sigue.`;
  return `🔥 Llevas ${v.current} días seguidos${record ? ". ¡Nuevo récord!" : ""}`;
}

/** La tarjeta guardada con la línea de racha como último renglón del cuerpo (US-102). */
export function withStreakLine(card: Outbound, line: string): Outbound {
  if (card.type === "reaction") return card;
  const body = `${card.body}\n\n${line}`;
  return body.length <= (card.type === "text" ? 4096 : 1024) ? { ...card, body } : card;
}

export type NoSpendView =
  | { kind: "marked"; personal: boolean; current: number; bestBefore: number; previous: number }
  | { kind: "already_recorded" }
  | { kind: "already_marked"; current: number };

/** La respuesta a "hoy no gasté nada" (H52 personal, H52b negocio, H52c, H52d). */
export function noSpendReply(v: NoSpendView): Outbound {
  const text = (body: string): Outbound => ({ type: "text", body });
  if (v.kind === "already_recorded")
    return text("Hoy ya hay movimientos anotados, así que el día ya cuenta para tu racha.");
  if (v.kind === "already_marked")
    return text(
      v.current <= 1
        ? "Ya lo tenía anotado. Tu racha empieza hoy."
        : `Ya lo tenía anotado. Tu racha sigue: ${v.current} días.`,
    );
  if (!v.personal)
    return text(
      v.current <= 1
        ? "Listo, anoté que hoy no hubo nada que registrar. Tu racha empieza hoy."
        : `Listo, anoté que hoy no hubo nada que registrar. Tu racha sigue: ${v.current} días.`,
    );
  const close = "Hoy quedó anotado sin gastos.";
  if (v.current <= 1)
    return text(
      v.previous >= 3
        ? `¡Arrancamos una racha nueva! 🔥 Tu récord: ${v.bestBefore} días. ${close}`
        : `¡Arranca tu racha! 🔥 1 día. ${close}`,
    );
  const record = isNewRecord(v);
  const milestone = MILESTONES[v.current];
  const extra = milestone
    ? ` ${milestone}${record ? " Y es tu récord." : ""}`
    : record
      ? " Es tu nuevo récord."
      : "";
  return text(`¡Tu racha sigue viva! 🔥 ${v.current} días seguidos.${extra} ${close}`);
}

// ---------------------------------------------------------------- hábito: aviso de las 8 pm (P2)

/** H7 (US-206), tal cual copy v1.2.2: la oferta del aviso, una vez, dentro de la tarjeta. */
export const NUDGE_OFFER_LINE =
  "¿Te escribo en la noche los días que no anotes nada? Lo apagas cuando quieras.";

/**
 * La tarjeta guardada con la oferta del aviso (H7 como último renglón y H8 «Avísame a las 8» como
 * botón). null si no cabe: la tarjeta no tiene botones, ya tiene 3 o el cuerpo pasaría del límite.
 */
export function withNudgeOffer(card: Outbound): Outbound | null {
  if (card.type !== "buttons" || card.buttons.length > 2) return null;
  const body = `${card.body}\n\n${NUDGE_OFFER_LINE}`;
  if (body.length > 1024) return null;
  return {
    ...card,
    body,
    buttons: [...card.buttons, { id: IDS.pref("optin"), title: "Avísame en la noche" }],
  };
}

// ---------------------------------------------------------------- retención E3 (A-0051), v3 (A-0055)

/**
 * E3, E3-n, E3-r y E3-reg v3 (agencia 04/12, ritmo diario v2, A-0055): la pregunta del recordatorio
 * para cuando no escribe. Es el consentimiento para las plantillas E1 d1/d2/d3 (fuera de la ventana
 * de 24 h). E3-n = E3 (el ancla de las 19:00 ya no hace falta). E3-reg va en el mensaje final del
 * registro, con «Sí, dale» y «No, gracias».
 */
const REENGAGE_ASK_V3 =
  "¿Y si un día no me escribes? Te mando un recordatorio al día, máximo 3 días, y paro. Lo apagas cuando quieras.";
export const REENGAGE_ASK_LINES = {
  /** En la tarjeta del primer movimiento (5A: «Corregir» · «Deshacer» · «Sí, recuérdame»). */
  E3: REENGAGE_ASK_V3,
  /** El primer movimiento de noche: el mismo texto (v3). */
  "E3-n": REENGAGE_ASK_V3,
  /** Una vez, a quien ya anotó antes. */
  "E3-r": REENGAGE_ASK_V3,
  /** En el mensaje final del registro. */
  "E3-reg": REENGAGE_ASK_V3,
} as const;
export type ReengageAskId = keyof typeof REENGAGE_ASK_LINES;

/** Botones de E3 (y de la plantilla E3-t): 14 y 11 caracteres. */
export const REENGAGE_ASK_BUTTONS = [
  { id: IDS.pref("reengage_yes"), title: "Sí, recuérdame" },
  { id: IDS.pref("reengage_no"), title: "No, gracias" },
] as const;

/**
 * La tarjeta guardada con la pregunta E3 v3 (como `withNudgeOffer`). E3 y E3-n (5A, decisión del
 * 04/12): solo «Sí, recuérdame», sin «No»: si no toca nada, no se guarda nada. E3-r: también
 * «No, gracias» si cabe. Desde el 08/12 (agencia) «Sí, recuérdame» va primero: «Sí, recuérdame» ·
 * «Corregir» · «Deshacer» (y «No, gracias» al final en E3-r). El cuerpo queda en 1.024 o menos.
 * null si no cabe.
 */
export function withReengageAsk(card: Outbound, id: ReengageAskId): Outbound | null {
  if (card.type !== "buttons" || card.buttons.length > 2) return null;
  const body = `${card.body}\n\n${REENGAGE_ASK_LINES[id]}`;
  if (body.length > 1024) return null;
  const [yes, no] = REENGAGE_ASK_BUTTONS;
  const withNo = id === "E3-r" && card.buttons.length <= 1;
  return { ...card, body, buttons: [yes, ...card.buttons, ...(withNo ? [no] : [])] };
}

/**
 * E3-sí v3 (corrección de Crecimiento, 05/12): la respuesta a todo «Sí» (E3, E3-n, E3-r, E3-reg y
 * E3-t). Confirma el consentimiento: texto.
 */
export function reengageYes(): Outbound {
  return {
    type: "text",
    body: "Dale, quedamos así 🐾 Si un día no me escribes, te mando un recordatorio, máximo 3 días. Para apagarlo: *no me recuerdes*.",
  };
}

/** E3-no: la respuesta a «No, gracias». No se vuelve a preguntar. */
export function reengageNo(): Outbound {
  return {
    type: "text",
    body: "Dale, sin recordatorios. Aquí sigo cuando quieras anotar algo.",
  };
}

/** Pie de las plantillas de recordatorio v3 (MARKETING, sin variables). */
const REENGAGE_TEMPLATE_FOOTER = "Rocco · asistente automático · aceptaste recordatorios";

/**
 * Las plantillas E1 d1/d2/d3 y E3-t v3 (agencia 04/12, A-0055), tal cual se cargan en WhatsApp
 * Manager: MARKETING, sin variables. El código no las manda como texto: solo su nombre
 * (META_REENGAGE_TEMPLATE_D1…D3, META_REASK_TEMPLATE) y los payloads de los botones. Están aquí
 * para la revisión del copy y las pruebas.
 */
export const REENGAGE_TEMPLATE_TEXTS = {
  d1: {
    name: "rocco_recordatorio_d1",
    body: "Epa, ¿cómo va todo? En cortico: ¿hubo algún gasto hoy? Me lo dices en un audio y yo lo anoto. Si no hubo nada, toca *Hoy no gasté*.",
    footer: REENGAGE_TEMPLATE_FOOTER,
    buttons: ["Anotar gasto", "Hoy no gasté", "No me escribas"],
  },
  d2: {
    name: "rocco_recordatorio_d2",
    body: "Seguimiento rápido 🐾 ¿Quedaron gastos de estos días sin anotar? Mándamelos todos juntos y yo los ordeno. No tiene que ser hoy.",
    footer: REENGAGE_TEMPLATE_FOOTER,
    buttons: ["Te los mando", "Mañana lo vemos", "No me escribas"],
  },
  d3: {
    name: "rocco_recordatorio_d3",
    body: "Hasta aquí te escribo yo, no quiero ser intenso 😄 Cuando quieras retomar, me mandas un gasto y seguimos donde quedamos.",
    footer: REENGAGE_TEMPLATE_FOOTER,
    buttons: ["Retomar ahora", "No me escribas"],
  },
} as const;
export type ReengageDay = keyof typeof REENGAGE_TEMPLATE_TEXTS;
export const REASK_TEMPLATE_TEXT = {
  name: "rocco_pregunta_recordatorio",
  body: "Epa, soy Rocco 🐾 Si un día no me escribes, ¿te mando un recordatorio para anotar tus gastos? Uno al día, máximo 3 días, y paro. Lo apagas cuando quieras.",
  footer: REENGAGE_TEMPLATE_FOOTER,
  buttons: ["Sí, recuérdame", "No, gracias", "No me escribas"],
} as const;

/** «Mañana lo vemos» de la plantilla d2. Cuenta como mensaje suyo: la corrida vuelve a empezar. */
export function reengageLater(): Outbound {
  return { type: "text", body: "Dale, mañana te pregunto 🐾" };
}

// ---------------------------------------------------------------- ritmo diario v2 (A-0055)

/**
 * El ritual del día de M: lun «Lunes de arranque 💪» · mar–jue «¿Cómo va la semana?» · vie
 * «Viernes de cierre» · sáb «Sábado tranqui» · dom «Domingo de descanso». El 15 y el último día
 * del mes, «Día de quincena» (gana).
 */
export function cadenceRitual(date: IsoDate): string {
  if (date.slice(8) === "15" || date === lastDayOfMonth(date)) return "Día de quincena";
  switch (weekday(date)) {
    case 1:
      return "Lunes de arranque 💪";
    case 5:
      return "Viernes de cierre";
    case 6:
      return "Sábado tranqui";
    case 0:
      return "Domingo de descanso";
    default:
      return "¿Cómo va la semana?";
  }
}

/** «, {nombre}» si dio su nombre de pila; si no, nada (se omite junto con su coma). */
const withName = (name: string | null) => (name ? `, ${name}` : "");

/** «Menos mensajes» (pref:cadence_less): solo en el primer toque del día, al nivel completo. */
const CADENCE_LESS_BUTTON = { id: IDS.pref("cadence_less"), title: "Menos mensajes" };

/** M (08:00–08:30). */
export function cadenceMorning(v: {
  name: string | null;
  date: IsoDate;
  lessButton: boolean;
}): Outbound {
  return {
    type: "buttons",
    body: `¡Buenos días${withName(v.name)}! ${cadenceRitual(v.date)} 🐾 En cortico: si hoy gastas en algo, me lo mandas como te salga y yo lo anoto.`,
    buttons: [
      { id: IDS.menuExpense, title: "Anotar gasto" },
      { id: IDS.rateToday, title: "Tasa de hoy" },
      ...(v.lessButton ? [CADENCE_LESS_BUTTON] : []),
    ],
  };
}

/** A (12:30–13:30). */
export function cadenceLunch(v: { name: string | null; lessButton: boolean }): Outbound {
  return {
    type: "buttons",
    body: `¿Qué tal el día${withName(v.name)}? En cortico, 2 cosas: 1) ¿almorzaste en la calle? 2) ¿algún otro gasto en la mañana?`,
    buttons: [
      { id: IDS.menuExpense, title: "Te mando audio" },
      { id: IDS.cadence("nada"), title: "Nada por ahora" },
      ...(v.lessButton ? [CADENCE_LESS_BUTTON] : []),
    ],
  };
}

/** «Nada por ahora» de A: no marca el día. */
export function cadenceNothing(): Outbound {
  return { type: "text", body: "Tranqui. Si sale algo, aquí estoy 🐾" };
}

/** Una línea de N: descripción, monto y moneda, como en la tarjeta. */
export type CadenceMoveLine = { description: string; amount: string; currency: "USD" | "VES" };

/** Las líneas de N con movimientos: hasta 3, después «y {n} más». */
export const CADENCE_MAX_LINES = 3;
/**
 * Una descripción larguísima se corta (con «…») para que N, con el aviso único, quepa siempre en
 * 1.024: así ningún toque sale sin el aviso a quien no lo ha visto.
 */
export const CADENCE_DESC_MAX = 60;
const cutDesc = (d: string) =>
  d.length > CADENCE_DESC_MAX ? `${d.slice(0, CADENCE_DESC_MAX - 1).trimEnd()}…` : d;

/** N (20:00–20:25) con movimientos hoy. */
export function cadenceNightMoves(v: { moves: CadenceMoveLine[]; lessButton: boolean }): Outbound {
  const shown = v.moves
    .slice(0, CADENCE_MAX_LINES)
    .map((m) => `• ${cutDesc(m.description)} · ${formatMoney(m.amount, m.currency)}`);
  const more = v.moves.length - shown.length;
  return {
    type: "buttons",
    body: [
      "Fino, queda así hoy:",
      ...shown,
      ...(more > 0 ? [`y ${more} más`] : []),
      "¿Me faltó algo?",
    ].join("\n"),
    buttons: [
      { id: IDS.cadence("ya"), title: "Ya está" },
      { id: IDS.menuExpense, title: "Me faltó uno" },
      ...(v.lessButton ? [CADENCE_LESS_BUTTON] : []),
    ],
  };
}

/** N sin movimientos hoy. */
export function cadenceNightEmpty(v: {
  name: string | null;
  date: IsoDate;
  lessButton: boolean;
}): Outbound {
  return {
    type: "buttons",
    body: `¿Cómo cerró el día${withName(v.name)}? Si hubo gastos, me los dices al toque. Si no, tranqui: toca *Hoy no gasté* y la racha sigue 🔥`,
    buttons: [
      { id: IDS.habitNoSpend(v.date), title: "Hoy no gasté" },
      { id: IDS.menuExpense, title: "Te digo ahora" },
      ...(v.lessButton ? [CADENCE_LESS_BUTTON] : []),
    ],
  };
}

/**
 * El aviso único: una sola vez por teléfono, al final del primer toque después del deploy (dueños
 * que ya existen) o en el mensaje final del registro (nuevos).
 */
export const CADENCE_NOTICE =
  "Ahora te acompaño más: mientras me escribas, te escribo hasta 3 veces al día (mañana, almuerzo y noche). Si prefieres menos, toca *Menos mensajes*; para apagarlo, escribe *no me recuerdes*.";

/** El toque con el aviso único al final, si cabe (1.024 en un mensaje con botones). */
export function withCadenceNotice(out: Outbound): Outbound | null {
  if (out.type !== "text" && out.type !== "buttons") return null;
  const body = `${out.body}\n\n${CADENCE_NOTICE}`;
  if (body.length > (out.type === "buttons" ? LIMIT_BODY : 4096)) return null;
  return { ...out, body } as Outbound;
}

/** «menos mensajes»: pasa a ligero. */
export function cadenceLessDone(): Outbound {
  return {
    type: "text",
    body: "Listo, te escribo una sola vez al día, en la noche. Para volver a lo de antes: *más mensajes*.",
  };
}

/** «más mensajes»: vuelve a completo. */
export function cadenceMoreDone(): Outbound {
  return {
    type: "text",
    body: "Dale, vuelvo a acompañarte durante el día: hasta 3 mensajes mientras me escribas.",
  };
}

export type NudgeView = {
  /** La racha hasta ayer (hoy todavía no cuenta). Siempre 2 o más. */
  current: number;
  /** La racha más larga de todas. */
  best: number;
  personal: boolean;
  /** Fecha de Caracas del aviso para el botón sin gastos (US-212), o null sin ese interruptor. */
  noSpendDate: string | null;
  /** E2 (retención, A-0051): el arranque que toca. Sin él, N1 (el texto de siempre). */
  variant?: NightVariant;
};

/**
 * E2 (agencia, retencion-e1-e3-2026-11-19.md §2): los seis arranques del mensaje de la noche,
 * persona | negocio. N1 es el texto de siempre (D2). Solo rota el arranque; la cola de la racha
 * sigue igual, y `withEveningAsk` y `eveningClose` no rotan.
 */
export const NIGHT_OPENINGS = {
  N1: { personal: "¿Hubo algo hoy que anotar?", business: "¿Hubo ventas o gastos hoy?" },
  N2: {
    personal: "Epa, ¿algo que anotar de hoy?",
    business: "Epa, ¿hubo movimiento hoy en el negocio?",
  },
  N3: {
    personal: "¿Cómo te fue hoy? Si gastaste algo, dímelo y lo anoto.",
    business: "¿Cómo estuvo el día? Si hubo ventas o gastos, dímelo y lo anoto.",
  },
  N4: {
    personal: "Antes de cerrar el día: ¿algo que anotar?",
    business: "Antes de cerrar el día: ¿ventas o gastos que anotar?",
  },
  N5: {
    personal: "¿Gastaste algo hoy? Me lo puedes mandar por audio.",
    business: "¿Vendiste o gastaste algo hoy? Me lo puedes mandar por audio.",
  },
  N6: {
    personal: "Pana, ¿qué hubo hoy? Cuéntame y lo dejo anotado.",
    business: "Pana, ¿qué hubo hoy en el negocio? Cuéntame y lo dejo anotado.",
  },
} as const;
export type NightVariant = keyof typeof NIGHT_OPENINGS;
export const NIGHT_VARIANTS = Object.keys(NIGHT_OPENINGS) as NightVariant[];

/**
 * H9 (copy v1.2.2): el aviso de las 8 pm, con la víspera de un hito o del récord (gana el hito).
 * Botones: «Hoy no gasté nada» / «Hoy no hubo nada» (US-212) y H10 «No me recuerdes» (abre H45).
 */
export function habitNudge(v: NudgeView): Outbound {
  const opening = NIGHT_OPENINGS[v.variant ?? "N1"];
  const open = v.personal ? opening.personal : opening.business;
  // Sin racha (cierre del día para todos, decisión del 05/11): solo la pregunta.
  const goal =
    v.current < 2
      ? ""
      : MILESTONES[v.current + 1]
        ? `Así llegas a ${v.current + 1} días seguidos 🔥`
        : v.current === v.best && v.best >= 3
          ? `Así pasas tu récord de ${v.current} días 🔥`
          : `Así sigue tu racha de ${v.current} días 🔥`;
  return {
    type: "buttons",
    body: goal ? `${open} ${goal}` : open,
    buttons: [
      ...(v.noSpendDate
        ? [
            {
              id: IDS.habitNoSpend(v.noSpendDate),
              title: v.personal ? "Hoy no gasté nada" : "Hoy no hubo nada",
            },
          ]
        : []),
      { id: IDS.pref("nudges_off"), title: "No me recuerdes" },
    ],
  };
}

/**
 * 1B (decisión del fundador, 05/11): el primer mensaje de las 8 pm a quien nunca lo aceptó
 * pregunta (H7d), con «¡Sí, dale!» (acepta) y «No, gracias» (abre la tarjeta para apagar). Sin
 * el «Sí» no hay un segundo. Texto v2 (opción A del fundador, 06/11): más cercano, igual de
 * cierto: solo le escribe los días que hablaron (la ventana de 24 h de WhatsApp).
 */
export const EVENING_ASK =
  "Si quieres, te escribo cada noche, entre las 6 y las 8:30, los días que hablemos, para que no se te escape ningún gasto y tus cuentas queden al día. Lo apagas cuando quieras.";
/** Encabezado de la pregunta cuando el mensaje es el cierre del día. */
export const EVENING_ASK_CLOSE_LEAD = "¿Te sirvió este resumen?";

/**
 * DC-7: el primer mensaje sin registros hoy no lleva su propia pregunta («¿Hubo algo hoy que
 * anotar?»), solo esta línea, para que «¡Sí, dale!» responda a una sola pregunta.
 */
export const EVENING_ASK_NUDGE_LEAD = {
  personal: "Hoy todavía no has anotado nada.",
  business: "Hoy todavía no se ha anotado nada.",
} as const;

/**
 * El mensaje de las 8 pm convertido en la pregunta de 1B, con H7d y sus botones. DC-7: una sola
 * pregunta para los dos botones: el cierre sin «¿Falta algo por anotar?»; el aviso, solo la línea
 * de EVENING_ASK_NUDGE_LEAD.
 */
export function withEveningAsk(out: Outbound, close = false, personal = true): Outbound {
  if (out.type !== "buttons") throw new Error("withEveningAsk: sin botones");
  const ask = close ? `${EVENING_ASK_CLOSE_LEAD} ${EVENING_ASK}` : EVENING_ASK;
  const body = close
    ? out.body
        .split("\n")
        .filter((l) => l !== "¿Falta algo por anotar?")
        .join("\n")
    : personal
      ? EVENING_ASK_NUDGE_LEAD.personal
      : EVENING_ASK_NUDGE_LEAD.business;
  return {
    ...out,
    body: `${body}\n\n${ask}`,
    buttons: [
      { id: IDS.pref("optin"), title: "¡Sí, dale!" },
      { id: IDS.pref("nudges_off"), title: "No, gracias" },
    ],
  };
}

export type EveningCloseView = {
  personal: boolean;
  /** Registros de hoy (gastos e ingresos o ventas, sin borrar). Siempre 1 o más. */
  count: number;
  expensesUsd: Decimal;
  salesUsd: Decimal;
  /** Racha con hoy incluido; la línea sale con 2 o más. */
  streak: number;
  date: string;
};

/**
 * Cierre del día de las 8 pm (decisión del fundador, 05/11): lo anotado hoy y «¿Falta algo?».
 * Tocar un botón es un mensaje suyo: la ventana de 24 h sigue abierta hasta mañana a las 8 pm.
 * MF-2: ingresos (persona) o ventas (negocio) y gastos, lo que haya; en un negocio lo anota
 * también el empleado («se anotaron»).
 */
export function eveningClose(v: EveningCloseView): Outbound {
  const usd = (d: Decimal) => formatMoney(d, "USD");
  const n = `${v.count} ${v.count === 1 ? "registro" : "registros"}`;
  const label = v.personal ? "ingresos" : "ventas";
  const verb = v.personal ? "Hoy anotaste" : "Hoy se anotaron";
  const parts = [
    ...(v.salesUsd.gt(0) ? [`*${usd(v.salesUsd)}* en ${label}`] : []),
    ...(v.expensesUsd.gt(0) ? [`*${usd(v.expensesUsd)}* en gastos`] : []),
  ];
  const what = parts.length ? `${verb} ${parts.join(" y ")} (${n}).` : `${verb} ${n}.`;
  const lines = [what];
  if (v.streak >= 2) lines.push(`🔥 Llevas ${v.streak} días seguidos.`);
  lines.push("¿Falta algo por anotar?");
  return {
    type: "buttons",
    body: lines.join("\n"),
    buttons: [
      { id: IDS.habitClose("done", v.date), title: "Eso es todo" },
      { id: IDS.habitClose("more", v.date), title: "Anotar algo más" },
      { id: IDS.pref("nudges_off"), title: "No me recuerdes" },
    ],
  };
}

/** «Anotar algo más» del cierre del día. */
export function eveningCloseMore(personal: boolean): Outbound {
  return {
    type: "text",
    body: personal
      ? "Dime qué fue. Ejemplo: _gasté 5$ en pan_"
      : "Dime qué fue. Ejemplo: _gasté 5$ en hielo_ o _vendí 40$ en efectivo_",
  };
}

/** H52e (copy v1.2.2, M-2): el botón sin gastos de un aviso de otro día. No anota nada. */
export function noSpendStale(): Outbound {
  return { type: "text", body: "Ese botón era del aviso de otro día, así que no anoté nada." };
}

// ---------------------------------------------------------------- avisos: apagar y encender (hábitos P2)

/**
 * Versión de cada texto de consentimiento (US-201, R-3 a): lo que se guarda en `audit_log` junto
 * con el id del texto que la persona vio. Nunca un literal en el código que guarda: se lee de aquí.
 * Copy `habits-strings-es-VE.md` v1.2.1; cuando un texto cambie, su versión cambia aquí.
 */
export const consentTextVersion = {
  /** v1.4 (10/11): «el mensaje de la noche», entre las 6 y las 8:30 (d536ca5, decisión 1A). */
  H7: "v1.4",
  /** 1B (05/11), «entre las 6 y las 8:30» desde v1.4 (10/11). */
  H7d: "v3",
  H13: "v1.4",
  /** DC-13: «avísame en la noche» con el mensaje de la noche para todos (`habits.dailyClose`). */
  "H13-daily": "v1.4",
  H13b: "v1.1",
  H13c: "v1.4",
  "H13c-all": "v1.4",
  "H13d-tag": "v1.2",
  "H14-1": "v1.4",
  "H14-2": "v1.1",
  "H14e-1": "v1.4",
  "H14e-2": "v1.4",
  /**
   * v1.6 (ritmo diario v2, 04/12): «Los mensajes del día (mañana, almuerzo y noche)» antes de «El
   * recordatorio para anotar…». v1.5 (retención E1, 19/11): esa última viñeta.
   */
  H45: "v1.6",
  "H45-n": "v1.2.1",
  /** v1.6 (ritmo diario v2, 04/12): las mismas viñetas. */
  H46: "v1.6",
  /**
   * Retención E3 v3 (agencia 04/12, A-0055): la pregunta en la tarjeta, en el registro (E3-reg) y
   * la plantilla que la repite (E3-t).
   */
  E3: "v3",
  "E3-n": "v3",
  "E3-r": "v3",
  "E3-reg": "v3",
  "E3-t": "v3",
  /** El «No me escribas» de las plantillas E1 d1, d2 y d3 (v3). */
  "E1-d1": "v1",
  "E1-d2": "v1",
  "E1-d3": "v1",
  /** Ritmo diario v2: «menos mensajes» y «más mensajes» (el texto que confirma el cambio). */
  "RD-menos": "v1",
  "RD-mas": "v1",
  /** El aviso único (una vez por teléfono). */
  "RD-aviso": "v1",
  /** R-2 d: «ya puedes escribirme» desde un teléfono de empleado. */
  "R-2d": "v1.4",
  /** Recordatorios del registro: «no me escribas» durante el registro (signup-reminders v1.1). */
  "SR-STOP": "v1.1",
} as const;
export type ConsentTextId = keyof typeof consentTextVersion;

/**
 * Lo que H45 y H46 decían antes de E1 (v1.4): con `habits.reengageAsk` apagado se muestra ese
 * texto, y la auditoría guarda esa versión. Con E1 y sin el ritmo diario v2, v1.5.
 */
const CONSENT_BEFORE_E1: Partial<Record<ConsentTextId, string>> = { H45: "v1.4", H46: "v1.4" };
const CONSENT_BEFORE_CADENCE: Partial<Record<ConsentTextId, string>> = {
  H45: "v1.5",
  H46: "v1.5",
};

/** La versión del texto que se mostró, según `reengageAsk` y el ritmo diario v2 (`cadence`). */
export function consentVersionOf(id: ConsentTextId, reengage: boolean, cadence = false): string {
  if (!reengage) return CONSENT_BEFORE_E1[id] ?? consentTextVersion[id];
  if (!cadence) return CONSENT_BEFORE_CADENCE[id] ?? consentTextVersion[id];
  return consentTextVersion[id];
}

/** H45, H46 (v1.5): la viñeta nueva, después de «• El mensaje de la noche». */
const REENGAGE_BULLET = "• El recordatorio para anotar, aunque no me hayas escrito";
/** H45, H46 (v1.6): antes de la de E1. */
const CADENCE_BULLET = "• Los mensajes del día (mañana, almuerzo y noche)";

/** Línea R-2 a: cuenta suspendida o sin mensajes; el cambio se guarda, pero los avisos no salen. */
const PREFS_HELD_LINE =
  "Mientras tu cuenta esté suspendida o sin mensajes disponibles, estos avisos no te llegan.";
const withHeld = (body: string, held: boolean) => (held ? `${body}\n${PREFS_HELD_LINE}` : body);

const prefButtons = (target: "nudges_off" | "all_off") => [
  { id: IDS.pref(`yes:${target}`), title: "Sí, apágalos" },
  { id: IDS.pref(`keep:${target}`), title: "No, déjalos" },
];

/**
 * H45 (y H45-n, quien nunca aceptó el aviso de las 8 pm): «no me recuerdes». Desde que sale,
 * no se mandan hasta que conteste (D10).
 */
export function prefNudgesOffCard(
  neverOptedIn: boolean,
  reengage = false,
  cadence = false,
): Outbound {
  const tail =
    "Hasta que me contestes, no te los mando. Los recordatorios que pidas te siguen llegando a su hora o cuando me escribas.";
  return {
    type: "buttons",
    body: neverOptedIn
      ? `¿Apago los avisos adelantados de tus recordatorios?\n${tail}`
      : [
          "¿Apago estos avisos?",
          "• El mensaje de la noche",
          ...(reengage && cadence ? [CADENCE_BULLET] : []),
          ...(reengage ? [REENGAGE_BULLET] : []),
          "• Los avisos adelantados de tus recordatorios",
          tail,
        ].join("\n"),
    buttons: prefButtons("nudges_off"),
  };
}

/** H46: «no me escribas», «stop», «baja»… (v1.5 con `reengageAsk`: la viñeta de E1). */
export function prefAllOffCard(reengage = false, cadence = false): Outbound {
  return {
    type: "buttons",
    body: [
      "¿Apago los mensajes que te mando por mi cuenta?",
      "• El mensaje de la noche",
      ...(reengage && cadence ? [CADENCE_BULLET] : []),
      ...(reengage ? [REENGAGE_BULLET] : []),
      "• Los avisos de tus recordatorios",
      "• Los mensajes sobre tu prueba",
      "Hasta que me contestes, no te los mando. Los avisos de un pago tuyo o del borrado de tus datos llegan igual.",
    ].join("\n"),
    buttons: prefButtons("all_off"),
  };
}

/**
 * H11 (H11-n tras H45-n): «Sí, apágalos» en H45. Con `reengageAsk`, el H11 de E1 (agencia §3.3):
 * «actívame los avisos» vuelve a encender el mensaje de la noche, no E1 (eso pide otro «Sí»).
 */
export function prefNudgesOffDone(neverOptedIn: boolean, reengage = false): Outbound {
  return {
    type: "text",
    body: neverOptedIn
      ? "Listo, ya no te adelanto recordatorios. Los que me pidas te llegan a su hora o cuando me escribas. Para volver a recibir avisos: *actívame los avisos*."
      : reengage
        ? "Listo, ya no te escribo en la noche, ni te recuerdo anotar, ni te adelanto recordatorios. Los que me pidas te llegan a su hora o cuando me escribas. Para volver: *actívame los avisos*."
        : "Listo, ya no te escribo en la noche ni te adelanto recordatorios. Los que me pidas te llegan a su hora o cuando me escribas. Para volver: *actívame los avisos*.",
  };
}

/** H12 (F2-2, verbatim): «Sí, apágalos» en H46. */
export function prefAllOffDone(): Outbound {
  return {
    type: "text",
    body: "Listo, ya no te escribo por mi cuenta, salvo avisos sobre un pago tuyo o el borrado de tus datos. Tus recordatorios te los muestro cuando me escribas. Para volver: *ya puedes escribirme*.",
  };
}

/** H48: «No, déjalos». */
export function prefKept(): Outbound {
  return { type: "text", body: "Dale, no apago nada y todo queda como estaba." };
}

/** H49: ya estaba apagado (palabra repetida o segundo «Sí»). */
export function prefAlreadyOff(target: "nudges_off" | "all_off"): Outbound {
  return {
    type: "text",
    body:
      target === "nudges_off"
        ? "El mensaje de la noche y los avisos adelantados ya estaban apagados. Para volver: *actívame los avisos*."
        : "Los mensajes que te mando por mi cuenta ya estaban apagados. Para volver: *ya puedes escribirme*.",
  };
}

/** H13 / H13b / H13c / H13c-all: encender. Es el texto de consentimiento (US-201). */
export function prefTurnedOn(
  id: "H13" | "H13-daily" | "H13b" | "H13c" | "H13c-all",
  held: boolean,
): Outbound {
  const body = {
    H13: "Dale: los días que no anotes nada te escribo en la noche, entre las 6 y las 8:30, si me escribiste en las últimas 24 horas. Para apagarlo: *no me recuerdes*.",
    // DC-13: con el cierre del día, también le llega los días que anotó.
    "H13-daily":
      "Dale: te escribo en la noche, entre las 6 y las 8:30, si me escribiste en las últimas 24 horas: con lo que anotaste ese día o, si no anotaste nada, para que no se te pase. Para apagarlo: *no me recuerdes*.",
    H13b: "Listo, vuelvo a escribirte por mi cuenta: tus recordatorios y los avisos que tenías. Para apagarlo: *no me escribas*.",
    H13c: "Listo, encendí el mensaje de la noche y los avisos adelantados de tus recordatorios. El de la noche te llega entre las 6 y las 8:30 si me escribiste en las últimas 24 horas. Para apagarlos: *mis avisos*.",
    "H13c-all":
      "Listo, vuelvo a escribirte por mi cuenta y encendí el mensaje de la noche: te llega entre las 6 y las 8:30 si me escribiste en las últimas 24 horas. Para apagarlos: *mis avisos*.",
  }[id];
  return { type: "text", body: withHeld(body, held) };
}

/** H13d: no había nada que cambiar. */
export function prefAlreadyOn(): Outbound {
  return {
    type: "text",
    body: "Eso ya estaba encendido. Para ver tus avisos o cambiarlos: *mis avisos*.",
  };
}

/** H13d-tag: el equipo apagó los avisos (etiqueta `no-contactar`). Sin punto final: el enlace. */
export function prefTagged(contact: string): Outbound {
  return {
    type: "text",
    body: `Tus avisos los apagó el equipo de Rocco. Para volver a recibirlos, escríbenos a ${contact}`,
  };
}

/** R-2 d: el aviso de racha y los recordatorios son del dueño. */
export function prefEmployee(cleared: boolean): Outbound {
  const body = "El mensaje de la noche y los recordatorios son solo para el dueño de la cuenta.";
  return { type: "text", body: cleared ? `Listo. ${body}` : body };
}

/**
 * H50: «mis avisos». A = todo encendido; B = aviso de racha apagado o nunca aceptado; C = todo
 * apagado. «Apagar avisos» abre H45 mientras el aviso no está apagado, si no H46.
 */
export function prefStatus(v: {
  state: "A" | "B" | "C";
  nudgeOff: boolean;
  held: boolean;
  /** Con `reengageAsk`: H50 A con la línea de E1 (agencia §3.3). */
  reengage?: boolean;
}): Outbound {
  const body = {
    A: `Tus avisos están encendidos: el mensaje de la noche y los avisos adelantados de tus recordatorios. Para apagar también los demás mensajes que te mando por mi cuenta: *no me escribas*.${v.reengage ? " Y si aceptaste el recordatorio para anotar, te lo mando a tu hora aunque no me hayas escrito." : ""}`,
    B: "El mensaje de la noche está apagado. Tus recordatorios te llegan a su hora o cuando me escribas.",
    C: "No te escribo por mi cuenta: ni el mensaje de la noche ni recordatorios a su hora. Tus recordatorios te los muestro cuando me escribas. Los avisos sobre un pago tuyo o el borrado de tus datos llegan igual.",
  }[v.state];
  const on = { id: IDS.pref("on"), title: "Encender avisos" };
  const off = { id: IDS.pref(v.nudgeOff ? "all_off" : "nudges_off"), title: "Apagar avisos" };
  return {
    type: "buttons",
    body: v.state === "C" ? body : withHeld(body, v.held),
    buttons: v.state === "A" ? [off] : v.state === "B" ? [on, off] : [on],
  };
}

/** H51: línea de la ayuda. H51b: línea del menú si tiene avisos apagados. */
export const PREFS_HELP_LINE = "• Avisos: _mis avisos_ para verlos, encenderlos o apagarlos";
export const PREFS_MENU_LINE = "Tienes avisos apagados. Para verlos o encenderlos: *mis avisos*.";

// ---------------------------------------------------------------- recordatorios (hábitos P3, H15–H29)

export type ReminderView = {
  id: string;
  text: string | null;
  kind: "pay" | "collect" | "other_money";
  amount: string | null;
  currency: string | null;
  dueAt: Date;
};

/** {hora}: «9 am», «3 pm», «9:30 am», «mediodía», «12 am». */
export function hora(at: Date): string {
  const local = new Date(at.getTime() - 4 * 3_600_000);
  const h = local.getUTCHours();
  const m = local.getUTCMinutes();
  if (h === 12 && m === 0) return "mediodía";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "am" : "pm"}`;
}

/** «hoy», «mañana», «pasado mañana» o la fecha corta. */
function dayWord(at: Date, now: Date): { word: string; relative: boolean } {
  const day = businessDateOf(at);
  const today = businessDateOf(now);
  if (day === today) return { word: "hoy", relative: true };
  if (day === addDays(today, 1)) return { word: "mañana", relative: true };
  if (day === addDays(today, 2)) return { word: "pasado mañana", relative: true };
  return { word: formatShortDate(day), relative: false };
}

/** {cuándo}: «el *vie 13/11* a las *9 am*», «*mañana* a las *9 am*», «*hoy* a *mediodía*». */
export function cuando(at: Date, now: Date, bold = true): string {
  const d = dayWord(at, now);
  const b = (s: string) => (bold ? `*${s}*` : s);
  const h = hora(at);
  const time = h === "mediodía" ? `a ${b(h)}` : `a las ${b(h)}`;
  return `${d.relative ? "" : "el "}${b(d.word)} ${time}`;
}

/** Mayúscula inicial, saltando el `*` de una negrita. */
const cap = (s: string) => {
  const i = s.startsWith("*") ? 1 : 0;
  return s ? s.slice(0, i) + s.charAt(i).toUpperCase() + s.slice(i + 1) : s;
};

/** El monto de un recordatorio en la moneda que dijo, nunca convertido; "" sin monto. */
export function reminderAmount(amount: string | null, currency: string | null): string {
  if (!amount) return "";
  const v = new Decimal(amount);
  if (currency === "EUR") return `€${formatMoney(v, "USD").replace("$", "")}`;
  return formatMoney(v, currency === "VES" ? "VES" : "USD");
}

/** {monto} con su separador, para las líneas del chat. */
function reminderMoney(amount: string | null, currency: string | null): string {
  return amount ? ` · ${reminderAmount(amount, currency)}` : "";
}

/** «Pagar la luz · $20,00» (con mayúscula si abre la línea). */
function what(r: ReminderView, lineStart = true): string {
  const text = r.text ?? "";
  return `${lineStart ? cap(text) : text}${reminderMoney(r.amount, r.currency)}`;
}

/** H15–H16: recordatorio guardado, con Corregir y Borrar. */
export function reminderSaved(r: ReminderView, now: Date, timeWasDefault: boolean): Outbound {
  const lines = [`⏰ Listo, te lo recuerdo ${cuando(r.dueAt, now)}:`, what(r)];
  if (timeWasDefault) lines.push("Le puse las 9 am. Si es otra hora, toca *Corregir*.");
  return {
    type: "buttons",
    body: lines.join("\n"),
    buttons: [
      { id: IDS.reminder("fix", r.id), title: "Corregir" },
      { id: IDS.reminder("del", r.id), title: "Borrar" },
    ],
  };
}

/** H15b: después de tocar Corregir. */
export function reminderFixPrompt(): Outbound {
  return {
    type: "text",
    body: "Dime qué cambio. Ejemplo: _el lunes a las 3 pm_, _son 25$_, _pagar el agua_.",
  };
}

/** H17: 7 a 11 sin «am» ni «pm». */
export function reminderAskAmPm(hour: number, minute: number): Outbound {
  const h = `${hour}${minute ? `:${String(minute).padStart(2, "0")}` : ""}`;
  return {
    type: "buttons",
    body: `¿A las ${h} de la mañana o de la noche?`,
    buttons: [
      { id: IDS.reminderAmPm("am"), title: `${h} de la mañana` },
      { id: IDS.reminderAmPm("pm"), title: `${h} de la noche` },
    ],
  };
}

/** H18, H18b, H18c, H18d: la fecha. */
export function reminderAskDate(
  why: "no_date" | "past" | "hour_passed" | "too_far",
  at?: Date,
): Outbound {
  const q = "¿Para qué día te lo recuerdo?";
  const body = {
    no_date: q,
    past: `Esa fecha ya pasó. ${q}`,
    hour_passed: `Las ${at ? hora(at) : ""} de hoy ya pasaron. ${q}`,
    too_far: `Puedo recordarte algo hasta dentro de un año. ${q}`,
  }[why];
  return { type: "text", body };
}

/** H19 (F3-6, verbatim): no es de plata. */
export function reminderNotMoney(): Outbound {
  return {
    type: "text",
    body: "Solo te recuerdo cosas de plata: pagos y cobros. Ejemplo: _recuérdame pagar la luz el viernes a las 9 am_.",
  };
}

const MORE = (k: number) => `y ${k} más: escribe *mis recordatorios*`;

/** H20–H21 (camino a): a su hora. Uno con Ya lo hice / Recuérdame mañana; varios, la lista. */
export function reminderDue(rs: ReminderView[]): Outbound {
  const first = rs[0];
  if (rs.length === 1 && first) {
    const second =
      first.kind === "pay"
        ? "Si ya pagaste, dime cuánto y lo anoto."
        : first.kind === "collect"
          ? "Si ya cobraste, dime cuánto y lo anoto."
          : null;
    return {
      type: "buttons",
      body: [`⏰ ${what(first)}`, ...(second ? [second] : [])].join("\n"),
      buttons: [
        { id: IDS.reminder("done", first.id), title: "Ya lo hice" },
        { id: IDS.reminder("snooze", first.id), title: "Recuérdame mañana" },
      ],
    };
  }
  const lines = ["⏰ Te recuerdo:", ...rs.slice(0, 3).map((r) => `• ${what(r)}`)];
  if (rs.length > 3) lines.push(MORE(rs.length - 3));
  return {
    type: "buttons",
    body: lines.join("\n"),
    buttons: [{ id: IDS.reminderList(), title: "Ver recordatorios" }],
  };
}

/** H22 (camino b): se adelanta porque la ventana cierra antes. */
export function reminderEarly(rs: ReminderView[], now: Date): Outbound {
  const first = rs[0];
  const why = (one: boolean) =>
    `Te ${one ? "lo" : "los"} adelanto porque, si no me escribes antes, WhatsApp no me deja avisarte a esa hora.`;
  if (rs.length === 1 && first)
    return {
      type: "buttons",
      body: `⏰ ${cap(cuando(first.dueAt, now))}: ${what(first, false)}.\n${why(true)}`,
      buttons: [
        { id: IDS.reminder("done", first.id), title: "Ya lo hice" },
        { id: IDS.pref("nudges_off"), title: "No me recuerdes" },
      ],
    };
  const row = (r: ReminderView) => {
    const d = dayWord(r.dueAt, now);
    return `• *${d.word === "mañana" ? "Mañana" : d.word}, ${hora(r.dueAt)}*: ${what(r, false)}`;
  };
  const lines = ["⏰ Tus próximos recordatorios:", ...rs.slice(0, 3).map(row)];
  if (rs.length > 3) lines.push(MORE(rs.length - 3));
  lines.push(why(false));
  return {
    type: "buttons",
    body: lines.join("\n"),
    buttons: [{ id: IDS.pref("nudges_off"), title: "No me recuerdes" }],
  };
}

/** {cuándo corto} de H23: «hoy, 9 am», «ayer» o la fecha. */
function shortWhen(at: Date, now: Date): string {
  const day = businessDateOf(at);
  const today = businessDateOf(now);
  if (day === today) return `hoy, ${hora(at)}`;
  if (day === addDays(today, -1)) return "ayer";
  return formatShortDate(day);
}

/** H23 (camino c): arriba de la próxima respuesta. Sin botón. */
export function reminderPendingLines(rs: ReminderView[], now: Date): string {
  const first = rs[0];
  if (rs.length === 1 && first)
    return `⏰ Tenías pendiente: ${what(first, false)} (${shortWhen(first.dueAt, now)})`;
  const lines = [
    "⏰ Tenías pendiente:",
    ...rs.slice(0, 3).map((r) => `• ${what(r)} (${shortWhen(r.dueAt, now)})`),
  ];
  if (rs.length > 3) lines.push(MORE(rs.length - 3));
  return lines.join("\n");
}

/** H24: un registro cerró el recordatorio (línea de la tarjeta guardada). */
export function reminderClosedLine(text: string | null): string {
  return `Recordatorio cumplido: ${text ?? ""}.`;
}

/** H25: «mis recordatorios» (≤ 10 filas). H27 si no hay. */
export function reminderList(rs: ReminderView[], total: number, now: Date): Outbound {
  if (total === 0)
    return {
      type: "text",
      body: "No tienes recordatorios pendientes. Pídeme uno así: _recuérdame pagar la luz el viernes a las 9 am_",
    };
  const body =
    total === 1
      ? "Tienes 1 recordatorio pendiente. Tócalo para marcarlo como hecho o borrarlo."
      : total > 10
        ? `Tienes ${total} recordatorios pendientes. Aquí van los 10 más próximos; todos están en el panel, en Recordatorios.`
        : `Tienes ${total} recordatorios pendientes. Toca uno para marcarlo como hecho o borrarlo.`;
  return {
    type: "list",
    body,
    buttonLabel: "Ver recordatorios",
    sections: [
      {
        rows: rs.slice(0, 10).map((r) => {
          const t = cap(r.text ?? "");
          const d = dayWord(r.dueAt, now);
          return {
            id: IDS.reminder("open", r.id),
            title: t.length > 24 ? `${t.slice(0, 23)}…` : t,
            description: `${d.word} · ${hora(r.dueAt)}${reminderMoney(r.amount, r.currency)}`,
          };
        }),
      },
    ],
  };
}

/** H26: una fila tocada, con Ya lo hice y Borrar. */
export function reminderDetail(r: ReminderView, now: Date): Outbound {
  const d = dayWord(r.dueAt, now);
  const h = hora(r.dueAt);
  return {
    type: "buttons",
    body: `⏰ ${what(r)}\n${d.word} ${h === "mediodía" ? "a mediodía" : `a las ${h}`}`,
    buttons: [
      { id: IDS.reminder("done", r.id), title: "Ya lo hice" },
      { id: IDS.reminder("del", r.id), title: "Borrar" },
    ],
  };
}

/** H28: límite de pendientes del plan o de la prueba. */
export function reminderLimit(n: number, trial: boolean): Outbound {
  return {
    type: "text",
    body: `Tienes ${n} recordatorios pendientes, el máximo de ${trial ? "tu prueba gratis" : "tu plan"}. Marca uno como hecho o bórralo en *mis recordatorios*, y me pides el nuevo.`,
  };
}

/** H28b: tope de mensajes de recordatorio del mes (una vez al mes, arriba de la respuesta). */
export function reminderSendCapLine(n: number, trial: boolean): string {
  return `Este mes ya te mandé ${n} mensajes de recordatorios, el máximo de ${trial ? "tu prueba" : "tu plan"}. Los demás te los muestro cuando me escribas.`;
}

/** H29: empleado. */
export function reminderEmployee(): Outbound {
  return {
    type: "text",
    body: "Los recordatorios son para el dueño de la cuenta. Tú puedes registrar gastos y ventas.",
  };
}

/** Respuesta a «Ya lo hice» / «Recuérdame mañana» / «Borrar»: solo la reacción. */
export const REMINDER_REACTION = { done: "✅", snooze: "⏰", del: "🗑️" } as const;

/** H32: cómo llegó un recordatorio (`delivered_via`). */
export const REMINDER_VIA_LABEL: Record<string, string> = {
  a: "A su hora",
  b: "Aviso adelantado",
  c: "Al escribirle a Rocco",
  d: "Mensaje aparte",
};

/** H32: textos de la página Recordatorios y del bloque de Inicio. */
export const REMINDERS_PAGE = {
  title: "Recordatorios",
  pending: "Pendientes",
  history: "Hechos y vencidos",
  when: "Cuándo",
  what: "Qué",
  amount: "Monto",
  done: "Marcar como hecho",
  edit: "Editar",
  del: "Borrar",
  delConfirm: "¿Borrar este recordatorio?",
  cancel: "Cancelar",
  statusDone: "Hecho",
  statusDoneExpense: "Hecho · ver el gasto",
  statusDoneIncome: "Hecho · ver el ingreso",
  statusExpired: "Venció sin aviso",
  expiredHelp:
    "Rocco no pudo escribirte: WhatsApp solo lo deja si le escribiste en las últimas 24 horas.",
  empty:
    "No tienes recordatorios. Pídeselos a Rocco por WhatsApp: recuérdame pagar la luz el viernes a las 9 am",
  homeTitle: "Próximos recordatorios",
  homeLink: "Ver todos ›",
} as const;

/** H14, H14c y H14e (v1.2): los dos interruptores de Ajustes (US-205). Verbatim de copy. */
export const PREFS_SWITCHES = {
  nudge: {
    label: "Mensaje de la noche y avisos adelantados",
    help: "Rocco te escribe entre las 6 y las 8:30 pm si ese día no anotaste nada y le escribiste en las últimas 24 horas. Tras 3 avisos seguidos sin anotar, se pausa 14 días.",
    /** Con el mensaje de las 8 pm para todos (decisión del fundador, 05/11). */
    helpDaily:
      "Si le escribiste a Rocco en las últimas 24 horas, te escribe entre las 6 y las 8:30 pm: con lo que anotaste ese día o, si no anotaste nada, para mantener tu racha. Tras 3 avisos seguidos sin anotar, se pausa 14 días.",
    disabledHelp: "Para encenderlo, primero enciende «Mensajes de Rocco por su cuenta».",
    toastOn: "Mensaje de la noche encendido.",
    toastOff: "Mensaje de la noche y avisos adelantados apagados.",
    confirmTitle: "¿Apagar el mensaje de la noche?",
    confirmBody:
      "Rocco deja de escribirte en la noche y de adelantarte avisos de tus recordatorios. Los que pidas siguen llegando a su hora o cuando le escribas.",
  },
  unsolicited: {
    label: "Mensajes de Rocco por su cuenta",
    help: "Si lo apagas, Rocco solo te responde y tus recordatorios salen cuando le escribas. Los avisos de pagos y de borrado de datos llegan igual.",
    toastOn: "Rocco ya puede escribirte por su cuenta.",
    toastOff: "Rocco solo te va a responder.",
    confirmTitle: "¿Apagar los mensajes de Rocco por su cuenta?",
    confirmBody:
      "Rocco solo te va a responder: se apagan el mensaje de la noche y los mensajes sobre tu prueba, y tus recordatorios salen cuando le escribas. Los avisos de pagos y de borrado de datos llegan igual.",
  },
  /** H13d-tag en tercera persona del panel, con el contacto configurado. */
  taggedHelp: (contact: string) =>
    `Tus avisos los apagó el equipo de Rocco. Para volver a recibirlos, escríbenos a ${contact}`,
  confirm: "Apagar",
  cancel: "Cancelar",
} as const;

/**
 * H53 (US-200): una vez, arriba de la próxima respuesta del dueño, con la marca
 * `privacy_notice_v2`. El enlace como en `signupIntro`.
 */
export function privacyNoticeLine(dashboardUrl: string): string {
  return `_Actualizamos la política de privacidad por los recordatorios, los avisos y la racha. Léela en ${dashboardUrl}/privacidad_`;
}

/** H53b: aviso del panel hasta que el dueño lo cierre. */
export const PRIVACY_BANNER = {
  text: "Actualizamos la política de privacidad: ahora explica los recordatorios, los avisos de Rocco, la racha y cuándo el equipo de Rocco puede ver tus datos.",
  link: "Leer la política",
  dismiss: "Entendido",
  dismissLabel: "Cerrar aviso de privacidad",
} as const;

/**
 * Ajustes → Plan en la prueba (PM-P4-1 b): con los días y los mensajes reales de la cuenta (un
 * regalo de nivel o el +50 del invitado los cambian), no los 31 y 100 de todos.
 */
export const PLAN_TRIAL = {
  bar: (v: { used: number; cap: number; days: number; reached: boolean }) =>
    v.reached
      ? `Usaste los ${v.cap} mensajes de tu prueba gratis y Rocco dejó de registrar. Tus datos siguen guardados: activa tu plan para seguir.`
      : `Prueba gratis: llevas ${Math.min(v.used, v.cap)} de ${v.cap} mensajes. Al terminarlos o al pasar los ${v.days} días, Rocco deja de registrar hasta que actives el plan.`,
  free: (days: number, cap: number) =>
    `durante tu prueba de ${days} días o ${cap} mensajes, lo que llegue primero`,
} as const;

export * from "./points-es";
