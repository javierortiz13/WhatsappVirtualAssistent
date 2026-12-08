import { habitSettings, POINT_RULES } from "@caja/core";
import type { Metadata } from "next";
import { db } from "@/lib/db";
import { installPointsLine } from "@/lib/install";
import { currentSession } from "@/lib/session";
import { InstallView } from "./install-view";

export const metadata: Metadata = {
  title: { absolute: "Instala Rocco en tu teléfono" },
  description:
    "Pon a Rocco en la pantalla de inicio de tu teléfono y entra a tu panel con un toque.",
};
export const dynamic = "force-dynamic";

/**
 * /instalar (A-0059): pública. Muestra solo lo que le toca a este teléfono (la detección es del
 * navegador). Con sesión no hace falta el botón «Entrar» en el modo app. La línea de los puntos,
 * solo con `installInvite` y `xp` encendidos.
 */
export default async function Instalar() {
  const session = await currentSession().catch(() => null);
  const flags = await habitSettings(db()).catch(() => ({ installInvite: false, xp: false }));
  const pointsLine = installPointsLine(flags, POINT_RULES.app_installed);
  return (
    <main className="auth">
      <section className="auth-panel">
        <div className="card auth-card stack">
          <InstallView loggedIn={Boolean(session)} pointsLine={pointsLine} />
        </div>
      </section>
    </main>
  );
}
