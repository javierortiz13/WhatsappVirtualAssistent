"use server";

import { markAppInstalled } from "@caja/core";
import { withTenant } from "@caja/db";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { INSTALL_CARD_COOKIE, INSTALL_CARD_DAYS } from "@/lib/install";
import { currentSession } from "@/lib/session";

/**
 * A-0059: el panel abierto como app instalada (modo standalone, con sesión). Idempotente: la
 * fecha se guarda una sola vez por negocio y da los +20 puntos. Fuera del modo app, o sin sesión
 * ni negocio, no hace nada. Aceptado: alguien puede falsearlo desde el navegador (20 puntos, una
 * vez).
 */
export async function markAppInstalledAction(standalone: boolean): Promise<{ awarded: boolean }> {
  if (standalone !== true) return { awarded: false };
  const session = await currentSession();
  const tenantId = session?.tenant?.id;
  if (!tenantId) return { awarded: false };
  return withTenant(db(), tenantId, (tx) => markAppInstalled(tx, tenantId, new Date()));
}

/** × de la tarjeta «Instálame en tu teléfono»: no vuelve a salir en 30 días. */
export async function dismissInstallCard(): Promise<void> {
  (await cookies()).set(INSTALL_CARD_COOKIE, "1", {
    maxAge: INSTALL_CARD_DAYS * 86_400,
    path: "/",
    sameSite: "lax",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
  });
}
