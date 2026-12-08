/**
 * Los botones de la casita (A-0060) abren WhatsApp con el texto ya puesto: C5 «Darle de comer» →
 * `Anotar: ` y C6 «Cobré» → `Cobré: `. Sin parser nuevo (Producto, 08/12): el prefijo se quita y lo
 * demás sigue su camino de siempre (la IA); con «Cobré:», la IA sabe que es plata que entró. Solo el
 * prefijo, sin nada más: Rocco pregunta, sin registrar. El prefijo nunca llega a la descripción.
 */
export type PanelPrefix = "anotar" | "cobre";

const PREFIX_RE = /^\s*(anotar|cobr[eé])\s*:\s*/i;

export function parsePanelPrefix(text: string): { kind: PanelPrefix; rest: string } | null {
  const m = PREFIX_RE.exec(text);
  if (!m?.[1]) return null;
  return {
    kind: m[1].toLowerCase() === "anotar" ? "anotar" : "cobre",
    rest: text.slice(m[0].length).trim(),
  };
}
