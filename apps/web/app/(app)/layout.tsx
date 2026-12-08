import { POINT_RULES } from "@caja/core";
import type { ReactNode } from "react";
import { casitaMode } from "@/lib/casita-mode";
import { requireTenant } from "@/lib/session";
import { shellProps } from "@/lib/shell";
import { CasitaShell } from "./casita/casita-shell";
import { InstallMark } from "./install-mark";
import { Shell } from "./sidebar";

/**
 * Layout privado: exige sesión con negocio y monta el menú lateral con la tasa del día. Con la
 * casita (A-0060, solo el dueño), las pestañas de abajo en vez del menú.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await requireTenant();
  if (await casitaMode(session))
    return (
      <CasitaShell>
        {children}
        <InstallMark points={POINT_RULES.app_installed} />
      </CasitaShell>
    );
  return (
    <Shell {...(await shellProps(session))}>
      {children}
      <InstallMark points={POINT_RULES.app_installed} />
    </Shell>
  );
}
