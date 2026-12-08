"use server";

import { countHit } from "@caja/core";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import {
  clientIp,
  LOGIN_CODE_WINDOW_MS,
  LOGIN_EMAIL_COOKIE,
  verifyLoginCode,
} from "@/lib/login-code";
import { supabaseServer } from "@/lib/supabase/server";

const Email = z.string().trim().toLowerCase().email();

/**
 * Entrar con Google (OAuth de Supabase, flujo PKCE): el verificador queda en una cookie y
 * /auth/callback lo canjea por la sesión. La misma cuenta sirve con magic link o con Google si el
 * correo es el mismo (Supabase vincula identidades con correo verificado).
 */
export async function signInWithGoogle(): Promise<void> {
  if (!env().GOOGLE_AUTH_ENABLED) redirect("/login");
  // Seguridad F5: nunca el Origin de la petición, siempre el del panel.
  const origin = new URL(env().DASHBOARD_URL).origin;
  const supabase = await supabaseServer();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${origin}/auth/callback`, queryParams: { prompt: "select_account" } },
  });
  if (error || !data.url) {
    console.error(
      JSON.stringify({
        level: "error",
        msg: "google oauth",
        status: error?.status ?? null,
        code: error?.code ?? null,
        detail: error?.message ?? "sin url",
      }),
    );
    redirect("/login?error=google");
  }
  redirect(data.url);
}

/** Envía el magic link. Nunca revela si el correo existe: la respuesta es la misma. */
export async function sendMagicLink(formData: FormData): Promise<void> {
  const parsed = Email.safeParse(formData.get("email"));
  if (!parsed.success) redirect("/login?error=correo");
  const origin = new URL(env().DASHBOARD_URL).origin;
  const supabase = await supabaseServer();
  const { error } = await supabase.auth.signInWithOtp({
    email: parsed.data,
    options: { emailRedirectTo: `${origin}/auth/confirm`, shouldCreateUser: true },
  });
  if (error) {
    console.error(
      JSON.stringify({
        level: "error",
        msg: "magic link",
        status: error.status ?? null,
        code: error.code ?? null,
        detail: error.message,
      }),
    );
    redirect(error.status === 429 ? "/login?error=espera" : "/login?error=envio");
  }
  // Para el código de 6 dígitos (la app instalada en iPhone): el correo, 15 min, solo en el servidor.
  (await cookies()).set(LOGIN_EMAIL_COOKIE, parsed.data, {
    maxAge: LOGIN_CODE_WINDOW_MS / 1000,
    path: "/login",
    sameSite: "lax",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
  });
  redirect("/login?enviado=1");
}

/**
 * «¿Estás en la app? Escribe el código del correo»: `verifyOtp` con el código de 6 dígitos del
 * mismo correo del enlace. El código nunca va a un log; el error es uno solo.
 */
export async function verifyLoginCodeAction(formData: FormData): Promise<void> {
  const jar = await cookies();
  const email = Email.safeParse(jar.get(LOGIN_EMAIL_COOKIE)?.value ?? "");
  if (!email.success) redirect("/login?error=enlace");
  const supabase = await supabaseServer();
  const now = new Date();
  const result = await verifyLoginCode(
    {
      email: email.data,
      token: String(formData.get("code") ?? ""),
      ip: clientIp(await headers()),
    },
    {
      hit: (key) => countHit(db(), key, { windowMs: LOGIN_CODE_WINDOW_MS, now }),
      verify: async (address, token) => {
        const { error } = await supabase.auth.verifyOtp({
          email: address,
          token,
          type: "email",
        });
        return !error;
      },
    },
  );
  if (result === "ok") {
    jar.delete(LOGIN_EMAIL_COOKIE);
    redirect("/inicio");
  }
  redirect(`/login?enviado=1&error=${result === "limited" ? "intentos" : "codigo"}`);
}
