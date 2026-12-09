import { and, eq, rows, schema, sql, type Tx } from "@caja/db";
import { CLOSET_RULE, LEVEL_NAMES, type Level, levelForTotal } from "../billing/rewards";
import { businessDateOf } from "../domain/dates";
import { lockCloset } from "./habits";
import { pointsBalance } from "./points";

/**
 * Su closet (casita v4, agencia 09/12; economía aprobada por el fundador). Dos saldos: los puntos
 * (ganados de por vida: nivel y regalos, nunca bajan) y los huesitos (ganados − canjeados, lo que se
 * gasta aquí). Cada compra es una fila `closet_redeem` con puntos negativos en `points_event`; al
 * lanzar, sin canjes, los huesitos de cada cuenta son sus puntos. El catálogo vive en código: los
 * precios cambian sin migración. Los huesitos nunca se presentan con valor en dinero.
 */

export const CLOSET_SLOTS = ["cuello", "cabeza", "cara", "casita", "fondo"] as const;
export type ClosetSlot = (typeof CLOSET_SLOTS)[number];

/** Cómo se consigue: comprado con huesitos, gratis al llegar al nivel, o gratis en su temporada. */
export type ClosetKind = "buy" | "level" | "season";

export type ClosetItem = {
  /** Fijo: se guarda en la base. */
  id: string;
  name: string;
  slot: ClosetSlot;
  kind: ClosetKind;
  /** En huesitos (0 si es gratis). */
  price: number;
  /** El nivel en que se abre (o en que se regala). */
  level: Level;
  /** Solo de temporada: el mes (1–12, Caracas) en que se puede tomar. */
  month?: number;
  /** Relleno hasta que Contenido mande el arte. */
  art: string;
};

/** Los grupos de precio (en huesitos) y el nivel en que se abren. */
export const CLOSET_TIERS = [
  { key: "basico", name: "Básico", price: 40, level: 1 },
  { key: "chevere", name: "Chévere", price: 120, level: 2 },
  { key: "pana", name: "Pana", price: 250, level: 3 },
  { key: "oro", name: "Oro", price: 500, level: 4 },
  { key: "leyenda", name: "Leyenda", price: 900, level: 5 },
] as const;

/** Relleno: la imagen de Rocco de cada nivel (Contenido manda el arte de cada artículo). */
const ART: Record<Level, string> = {
  1: "/casita/rocco/1-cachorro.webp",
  2: "/casita/rocco/2-guardian.webp",
  3: "/casita/rocco/3-pana-fiel.webp",
  4: "/casita/rocco/4-oro.webp",
  5: "/casita/rocco/5-leyenda.webp",
};

const buy = (id: string, name: string, slot: ClosetSlot, tier: number): ClosetItem => {
  const t = CLOSET_TIERS[tier] as (typeof CLOSET_TIERS)[number];
  return {
    id,
    name,
    slot,
    kind: "buy",
    price: t.price,
    level: t.level as Level,
    art: ART[t.level as Level],
  };
};
const free = (id: string, name: string, slot: ClosetSlot, level: Level): ClosetItem => ({
  id,
  name,
  slot,
  kind: "level",
  price: 0,
  level,
  art: ART[level],
});

export const CLOSET_CATALOG: readonly ClosetItem[] = [
  // Básico · 40 · Cachorro
  buy("bufanda-roja", "Bufanda roja", "cuello", 0),
  buy("bufanda-azul", "Bufanda azul", "cuello", 0),
  buy("collar-cuero", "Collar de cuero", "cuello", 0),
  buy("gorra-verde", "Gorra verde", "cabeza", 0),
  // Chévere · 120 · Guardián
  buy("bufanda-rayas", "Bufanda a rayas", "cuello", 1),
  buy("sombrero-paja", "Sombrero de paja", "cabeza", 1),
  buy("collar-placa-r", "Collar con placa «R»", "cuello", 1),
  buy("lentes-sol", "Lentes de sol", "cara", 1),
  buy("planta", "Planta para la casita", "casita", 1),
  // Pana · 250 · Pana Fiel
  buy("sombrero-vaquero", "Sombrero vaquero", "cabeza", 2),
  buy("boina", "Boina", "cabeza", 2),
  buy("collar-pelotas", "Collar de pelotas de colores", "cuello", 2),
  buy("cojin", "Cojín", "casita", 2),
  buy("cuadro", "Cuadro para la casita", "casita", 2),
  // Oro · 500 · Oro
  buy("collar-dorado", "Collar dorado", "cuello", 3),
  buy("sombrero-copa", "Sombrero de copa", "cabeza", 3),
  buy("alfombra-dorada", "Alfombra dorada", "casita", 3),
  // Leyenda · 900 · Leyenda
  buy("bufanda-lana-inicial", "Bufanda de lana gruesa con su inicial", "cuello", 4),
  buy("casita-dos-pisos", "Casita de dos pisos", "fondo", 4),
  // Gratis al llegar a cada nivel
  free("panuelo-verde", "Pañuelo verde", "cuello", 1),
  free("casita-basica", "Casita básica", "fondo", 1),
  free("panuelo-azul", "Pañuelo azul", "cuello", 2),
  free("mantita", "Mantita", "casita", 2),
  free("libreta", "Libreta", "casita", 3),
  free("lamparita", "Lamparita", "casita", 3),
  free("medalla-collar", "Medalla en el collar", "cuello", 4),
  free("panuelo-dorado", "Pañuelo dorado", "cuello", 4),
  free("capa-corta", "Capa corta", "cuello", 5),
  free("trofeo", "Trofeo", "casita", 5),
  // De temporada: gratis para todos, solo en su mes; tomado, se queda.
  {
    id: "gorro-navidad",
    name: "Gorro de Navidad",
    slot: "cabeza",
    kind: "season",
    price: 0,
    level: 1,
    month: 12,
    art: "/casita/rocco/5-celebrando.webp",
  },
];

/** Lo que tiene puesto si no eligió nada en ese tipo. */
export const CLOSET_DEFAULT_WORN: Partial<Record<ClosetSlot, string>> = {
  cuello: "panuelo-verde",
  fondo: "casita-basica",
};

export const SHIELD_PRICE = 50;
export const SHIELD_MAX = 2;

export const closetItem = (id: string): ClosetItem | undefined =>
  CLOSET_CATALOG.find((i) => i.id === id);

/** El mes de Caracas (1–12). */
const caracasMonthNum = (now: Date) => Number(businessDateOf(now).slice(5, 7));

export type ClosetState = {
  /** Puntos ganados de por vida (nivel y premios). */
  points: number;
  /** Huesitos: ganados − canjeados. */
  huesitos: number;
  level: Level;
  /** Comprados, de temporada y los gratis de su nivel. */
  owned: Set<string>;
  /** Puesto por tipo (con los de siempre si no eligió). */
  worn: Partial<Record<ClosetSlot, string>>;
  /** Protectores sin usar. */
  shields: number;
};

/** El nivel guardado (nunca baja) o el de los puntos, el mayor. */
async function levelOf(tx: Tx, tenantId: string, total: number): Promise<Level> {
  const [t] = await tx
    .select({ level: schema.tenant.pointsLevel })
    .from(schema.tenant)
    .where(eq(schema.tenant.id, tenantId));
  return Math.max((t?.level ?? 1) as Level, levelForTotal(total)) as Level;
}

export async function closetState(tx: Tx, tenantId: string, now: Date): Promise<ClosetState> {
  const bal = await pointsBalance(tx, tenantId, now);
  const level = await levelOf(tx, tenantId, bal.earned);
  const items = await tx
    .select({ itemId: schema.closetItem.itemId })
    .from(schema.closetItem)
    .where(eq(schema.closetItem.tenantId, tenantId));
  const owned = new Set<string>(items.map((i) => i.itemId));
  for (const i of CLOSET_CATALOG) if (i.kind === "level" && i.level <= level) owned.add(i.id);
  const wornRows = await tx
    .select({ slot: schema.closetWorn.slot, itemId: schema.closetWorn.itemId })
    .from(schema.closetWorn)
    .where(eq(schema.closetWorn.tenantId, tenantId));
  const worn: Partial<Record<ClosetSlot, string>> = { ...CLOSET_DEFAULT_WORN };
  for (const w of wornRows) if (owned.has(w.itemId)) worn[w.slot as ClosetSlot] = w.itemId;
  const [s] = rows<{ n: number }>(
    await tx.execute(sql`
      select count(*)::int as n from app.streak_shield
      where tenant_id = ${tenantId} and used_on is null
    `),
  );
  return { points: bal.earned, huesitos: bal.available, level, owned, worn, shields: s?.n ?? 0 };
}

export type BuyResult =
  | { ok: true; item: ClosetItem; charged: number }
  | { ok: false; error: "unknown" | "owned" | "locked" | "balance" | "season" | "free" };

/**
 * Compra (o toma, si es de temporada) un artículo. Una transacción: bloquea el closet del negocio,
 * revisa nivel, saldo y que no lo tenga, guarda el artículo y cobra. Un segundo toque encuentra el
 * artículo ya guardado y no cobra (además, `closet_item` y `points_event` son únicos).
 */
export async function buyClosetItem(
  tx: Tx,
  tenantId: string,
  itemId: string,
  now: Date,
): Promise<BuyResult> {
  const item = closetItem(itemId);
  if (!item) return { ok: false, error: "unknown" };
  if (item.kind === "level") return { ok: false, error: "free" };
  await lockCloset(tx, tenantId);
  const st = await closetState(tx, tenantId, now);
  if (st.owned.has(item.id)) return { ok: false, error: "owned" };
  if (item.kind === "season" && caracasMonthNum(now) !== item.month)
    return { ok: false, error: "season" };
  if (item.level > st.level) return { ok: false, error: "locked" };
  if (item.price > st.huesitos) return { ok: false, error: "balance" };
  const saved = await tx
    .insert(schema.closetItem)
    .values({
      tenantId,
      itemId: item.id,
      source: item.kind === "season" ? "season" : "buy",
      price: item.price,
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: schema.closetItem.id });
  if (!saved.length) return { ok: false, error: "owned" };
  if (item.price > 0)
    await tx.insert(schema.pointsEvent).values({
      tenantId,
      rule: CLOSET_RULE,
      refKey: `item:${item.id}`,
      points: -item.price,
      businessDate: businessDateOf(now),
      createdAt: now,
    });
  return { ok: true, item, charged: item.price };
}

export type ShieldResult =
  | { ok: true; charged: number; held: number }
  | { ok: false; error: "max" | "balance" | "token" };

/**
 * Compra un protector de racha (50 huesitos, máximo 2 sin usar). `token` viene del formulario: el
 * mismo toque enviado dos veces no cobra dos veces.
 */
export async function buyStreakShield(
  tx: Tx,
  tenantId: string,
  token: string,
  now: Date,
): Promise<ShieldResult> {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(token)) return { ok: false, error: "token" };
  await lockCloset(tx, tenantId);
  const st = await closetState(tx, tenantId, now);
  const [dup] = await tx
    .select({ id: schema.streakShield.id })
    .from(schema.streakShield)
    .where(and(eq(schema.streakShield.tenantId, tenantId), eq(schema.streakShield.token, token)));
  if (dup) return { ok: true, charged: 0, held: st.shields };
  if (st.shields >= SHIELD_MAX) return { ok: false, error: "max" };
  if (SHIELD_PRICE > st.huesitos) return { ok: false, error: "balance" };
  await tx.insert(schema.streakShield).values({ tenantId, token, createdAt: now });
  await tx.insert(schema.pointsEvent).values({
    tenantId,
    rule: CLOSET_RULE,
    refKey: `shield:${token}`,
    points: -SHIELD_PRICE,
    businessDate: businessDateOf(now),
    createdAt: now,
  });
  return { ok: true, charged: SHIELD_PRICE, held: st.shields + 1 };
}

/** Ponerle un artículo que tiene (uno por tipo). */
export async function wearClosetItem(
  tx: Tx,
  tenantId: string,
  itemId: string,
  now: Date,
): Promise<boolean> {
  const item = closetItem(itemId);
  if (!item) return false;
  const st = await closetState(tx, tenantId, now);
  if (!st.owned.has(item.id)) return false;
  await tx
    .insert(schema.closetWorn)
    .values({ tenantId, slot: item.slot, itemId: item.id, createdAt: now })
    .onConflictDoUpdate({
      target: [schema.closetWorn.tenantId, schema.closetWorn.slot],
      set: { itemId: item.id, createdAt: now },
    });
  return true;
}

/** Quitarle lo de un tipo (vuelve el de siempre, si lo hay). */
export async function takeOffClosetSlot(tx: Tx, tenantId: string, slot: ClosetSlot): Promise<void> {
  await tx
    .delete(schema.closetWorn)
    .where(and(eq(schema.closetWorn.tenantId, tenantId), eq(schema.closetWorn.slot, slot)));
}

/** «Se abre en el nivel {nivel}». */
export const closetLockedText = (level: Level) => `Se abre en el nivel ${LEVEL_NAMES[level]}`;
