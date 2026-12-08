"use client";

import { useEffect, useState } from "react";
import { dismissInstallCard } from "./install-actions";

/**
 * /inicio (A-0059): «Instálame en tu teléfono», con los puntos de `app_installed`. El servidor ya revisó el
 * interruptor, los puntos y la cookie de 30 días; aquí se esconde si ya está abierto como app.
 */
export function InstallCard({ points }: { points: number }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    setShow(!standalone);
  }, []);
  if (!show) return null;
  return (
    <section className="card stack-sm install-card">
      <strong>Instálame en tu teléfono</strong>
      <p className="muted">
        Entra con un toque, sin buscar el enlace. La primera vez suma +{points} puntos.
      </p>
      <div>
        <a className="btn" href="/instalar">
          Ver cómo
        </a>
      </div>
      <button
        type="button"
        className="iconbtn"
        aria-label="Cerrar"
        onClick={() => {
          setShow(false);
          void dismissInstallCard().catch(() => {});
        }}
      >
        ×
      </button>
    </section>
  );
}
