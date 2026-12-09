import type { ClosetItem, ClosetSlot, Level } from "@caja/core";
import { casitaEnabled } from "./casita";

/**
 * Su closet (casita v4): lo que se puede hacer con cada artículo y los textos de la pantalla.
 * BORRADORES: Contenido manda los finales con «huesitos». Los huesitos nunca llevan valor en
 * dinero.
 */

/** Comprar, ponérselo o el protector: solo el dueño, con la casita y con `xp`. */
export function closetAllowed(v: Parameters<typeof casitaEnabled>[0] & { xp: boolean }): boolean {
  return v.xp && casitaEnabled(v);
}

export type ItemStatus =
  | { kind: "worn" }
  | { kind: "owned" }
  | { kind: "buy" }
  | { kind: "short"; missing: number }
  | { kind: "locked"; level: Level }
  | { kind: "season" }
  | { kind: "season_closed" };

/** El estado de un artículo para este negocio. */
export function itemStatus(
  item: ClosetItem,
  s: {
    level: Level;
    huesitos: number;
    owned: Set<string>;
    worn: Partial<Record<ClosetSlot, string>>;
  },
  month: number,
): ItemStatus {
  if (s.owned.has(item.id))
    return s.worn[item.slot] === item.id ? { kind: "worn" } : { kind: "owned" };
  if (item.kind === "season")
    return month === item.month ? { kind: "season" } : { kind: "season_closed" };
  if (item.level > s.level) return { kind: "locked", level: item.level };
  if (item.kind === "level") return { kind: "locked", level: item.level };
  if (item.price > s.huesitos) return { kind: "short", missing: item.price - s.huesitos };
  return { kind: "buy" };
}

/** «Te queda {p} de 2» (K4). */
export const shieldLine = (held: number, max: number) => `Te queda ${held} de ${max}`;

/** Avisos después de una acción (`?ok=` / `?error=`). */
export const CLOSET_MSG: Record<string, { ok: boolean; text: string }> = {
  comprado: { ok: true, text: "¡Listo! Ya es de Rocco." },
  puesto: { ok: true, text: "Listo, ya lo tiene puesto." },
  quitado: { ok: true, text: "Listo, se lo quitamos." },
  protector: { ok: true, text: "Listo: tienes un protector de racha más." },
  balance: { ok: false, text: "Te faltan huesitos para eso." },
  locked: { ok: false, text: "Eso todavía no se abre en tu nivel." },
  owned: { ok: false, text: "Rocco ya lo tiene." },
  season: { ok: false, text: "Eso solo se puede tomar en su temporada." },
  max: { ok: false, text: "Ya tienes 2 protectores: es el máximo." },
  error: { ok: false, text: "No pudimos hacerlo. Inténtalo de nuevo." },
};
