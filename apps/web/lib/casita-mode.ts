import "server-only";
import { habitSettings } from "@caja/core";
import { cache } from "react";
import { casitaEnabled } from "./casita";
import { db } from "./db";
import { env } from "./env";
import type { Session } from "./session";

/**
 * ¿Esta sesión ve la casita (A-0060)? El dueño, con el interruptor `casita` o con
 * `CASITA_PREVIEW=1` en el preview. Los empleados siguen con el panel de hoy. Una vez por petición.
 */
export const casitaMode = cache(async (session: Session): Promise<boolean> => {
  if (!session.tenant) return false;
  const e = env();
  return casitaEnabled({
    flag: (await habitSettings(db())).casita,
    preview: e.CASITA_PREVIEW,
    vercelEnv: e.VERCEL_ENV,
    role: session.tenant.role,
  });
});
