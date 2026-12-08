import type { Metadata } from "next";
import { currentSession } from "@/lib/session";
import { InstallView } from "./install-view";

export const metadata: Metadata = {
  title: "Instálame en tu teléfono",
  description: "Pon a Rocco en tu pantalla de inicio y entra a tu panel con un toque.",
};
export const dynamic = "force-dynamic";

/**
 * /instalar (A-0059): pública. Muestra solo lo que le toca a este teléfono (la detección es del
 * navegador). Con sesión no hace falta el botón «Entrar» en el modo app.
 */
export default async function Instalar() {
  const session = await currentSession().catch(() => null);
  return (
    <main className="auth">
      <section className="auth-panel">
        <div className="card auth-card stack">
          <InstallView loggedIn={Boolean(session)} />
        </div>
      </section>
    </main>
  );
}
