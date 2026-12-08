import { createHash } from "node:crypto";

/**
 * Entrar con el código de 6 dígitos del correo (agencia 08/12): en iPhone la app instalada no
 * comparte la sesión con Safari y el enlace abre Safari. El mismo correo trae el enlace y el
 * código ({{ .Token }}), con el mismo vencimiento.
 *
 * - Máximo 5 intentos por correo y 5 por IP cada 15 minutos (además del límite de Supabase).
 * - El código nunca va a un log; el error es uno solo: «Código incorrecto o vencido».
 * - Las claves del contador llevan un hash, nunca el correo ni la IP.
 */
export const LOGIN_CODE_MAX = 5;
export const LOGIN_CODE_WINDOW_MS = 15 * 60_000;
/** El correo al que se mandó el enlace, para validar el código (httpOnly, 15 min). */
export const LOGIN_EMAIL_COOKIE = "rocco_login_email";

export type LoginCodeResult = "ok" | "bad" | "limited" | "format";

const key = (kind: "e" | "ip", value: string) =>
  `otp:${kind}:${createHash("sha256").update(value).digest("hex").slice(0, 32)}`;

export async function verifyLoginCode(
  input: { email: string; token: string; ip: string | null },
  deps: {
    /** Cuenta un intento y devuelve los de la ventana (`countHit`). */
    hit: (key: string) => Promise<number>;
    /** `verifyOtp({ email, token, type: "email" })`: true si entró. */
    verify: (email: string, token: string) => Promise<boolean>;
  },
): Promise<LoginCodeResult> {
  const token = input.token.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(token) || !input.email) return "format";
  const byEmail = await deps.hit(key("e", input.email.toLowerCase()));
  const byIp = input.ip ? await deps.hit(key("ip", input.ip)) : 0;
  if (byEmail > LOGIN_CODE_MAX || byIp > LOGIN_CODE_MAX) return "limited";
  return (await deps.verify(input.email, token)) ? "ok" : "bad";
}

/**
 * La IP de quien entra, la que pone Vercel (la web corre ahí), nunca la que manda el cliente:
 * - `x-vercel-forwarded-for`: la escribe el borde de Vercel con la IP pública de quien conecta y no
 *   deja pasar la que traiga la petición. Es el header propio de la plataforma y sigue igual aunque
 *   algún proxy delante reescriba `x-forwarded-for`.
 * - `x-real-ip`: la misma IP, también escrita por Vercel.
 * - Si no hay ninguna (fuera de Vercel), el último salto de `x-forwarded-for`, que lo agrega el
 *   proxy más cercano; el primero lo puede inventar el propio cliente.
 * De cualquier lista se toma el último valor: el que agregó la plataforma.
 */
export function clientIp(h: { get(name: string): string | null }): string | null {
  const last = (v: string | null) => v?.split(",").at(-1)?.trim() || null;
  return (
    last(h.get("x-vercel-forwarded-for")) ??
    last(h.get("x-real-ip")) ??
    last(h.get("x-forwarded-for"))
  );
}
