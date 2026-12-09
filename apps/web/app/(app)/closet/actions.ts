"use server";

import {
  buyClosetItem,
  buyStreakShield,
  CLOSET_SLOTS,
  type ClosetSlot,
  habitSettings,
  syncPoints,
  takeOffClosetSlot,
  wearClosetItem,
} from "@caja/core";
import { type Tx, withTenant } from "@caja/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { closetAllowed } from "@/lib/closet";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { currentSession } from "@/lib/session";

const BACK = "/closet";

/**
 * Su closet (casita v4): comprar, ponérselo, quitárselo y el protector de racha. Solo el dueño, con
 * la casita y `xp`. Cada acción corre en una sola transacción del negocio: primero pone los puntos
 * al día y luego hace lo suyo (las funciones de `@caja/core` bloquean el closet del negocio).
 */
async function run<T>(fn: (tx: Tx, tenantId: string, now: Date) => Promise<T>): Promise<T> {
  const session = await currentSession();
  const tenant = session?.tenant;
  const flags = await habitSettings(db());
  const e = env();
  if (
    !tenant ||
    !closetAllowed({
      flag: flags.casita,
      preview: e.CASITA_PREVIEW,
      vercelEnv: e.VERCEL_ENV,
      role: tenant.role,
      xp: flags.xp,
    })
  )
    redirect("/inicio");
  const now = new Date();
  return withTenant(db(), tenant.id, async (tx) => {
    await syncPoints(tx, tenant.id, now, { flags });
    return fn(tx, tenant.id, now);
  });
}

const field = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v.slice(0, 64) : "";
};

export async function buyItemAction(formData: FormData): Promise<void> {
  const item = field(formData, "item");
  const r = await run((tx, id, now) => buyClosetItem(tx, id, item, now));
  revalidatePath(BACK);
  revalidatePath("/inicio");
  redirect(r.ok ? `${BACK}?ok=comprado` : `${BACK}?error=${r.error}`);
}

export async function buyShieldAction(formData: FormData): Promise<void> {
  const token = field(formData, "token");
  const r = await run((tx, id, now) => buyStreakShield(tx, id, token, now));
  revalidatePath(BACK);
  revalidatePath("/inicio");
  redirect(
    r.ok ? `${BACK}?ok=protector` : `${BACK}?error=${r.error === "token" ? "error" : r.error}`,
  );
}

export async function wearItemAction(formData: FormData): Promise<void> {
  const item = field(formData, "item");
  const ok = await run((tx, id, now) => wearClosetItem(tx, id, item, now));
  revalidatePath(BACK);
  redirect(ok ? `${BACK}?ok=puesto` : `${BACK}?error=error`);
}

export async function takeOffAction(formData: FormData): Promise<void> {
  const slot = field(formData, "slot");
  if (!(CLOSET_SLOTS as readonly string[]).includes(slot)) redirect(`${BACK}?error=error`);
  await run((tx, id) => takeOffClosetSlot(tx, id, slot as ClosetSlot));
  revalidatePath(BACK);
  redirect(`${BACK}?ok=quitado`);
}
