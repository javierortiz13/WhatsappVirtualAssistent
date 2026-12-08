import { POINT_RULES } from "@caja/core";
import type { ReactNode } from "react";
import { requireTenant } from "@/lib/session";
import { shellProps } from "@/lib/shell";
import { InstallMark } from "./install-mark";
import { Shell } from "./sidebar";

/** Layout privado: exige sesión con negocio y monta el menú lateral con la tasa del día. */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await requireTenant();
  return (
    <Shell {...(await shellProps(session))}>
      {children}
      <InstallMark points={POINT_RULES.app_installed} />
    </Shell>
  );
}
