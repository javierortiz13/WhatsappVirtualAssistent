"use server";

import { habitSettings, markNoSpend, tenantPhones } from "@caja/core";
import { withTenant } from "@caja/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { casitaMode } from "@/lib/casita-mode";
import { db } from "@/lib/db";
import { currentSession } from "@/lib/session";

/**
 * C7 «Hoy no gasté» (A-0060): el mismo mecanismo del chat (`markNoSpend`): guarda el día sin
 * gastos una vez, a nombre del número del dueño, sin puntos (v1). Solo el dueño con la casita y
 * `noSpend` encendido; si hoy ya hay registros, no guarda nada (el día ya cuenta para la racha).
 */
export async function markNoSpendAction(): Promise<void> {
  const session = await currentSession();
  const tenantId = session?.tenant?.id;
  if (!session || !tenantId || !(await casitaMode(session))) redirect("/inicio");
  if ((await habitSettings(db())).noSpend)
    await withTenant(db(), tenantId, async (tx) => {
      const owner = (await tenantPhones(tx, tenantId)).find(
        (p) => p.role === "owner" && p.status === "active",
      );
      if (!owner) return;
      await markNoSpend(tx, { tenantId, phoneId: owner.id, now: new Date() });
    });
  revalidatePath("/inicio");
  redirect("/inicio");
}
