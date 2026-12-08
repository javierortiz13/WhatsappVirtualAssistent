"use client";

import { useEffect, useState } from "react";
import { markAppInstalledAction } from "./install-actions";

const ONCE_KEY = "rocco_app_installed_checked";

/**
 * A-0059: en cualquier página del panel, si está abierto como app instalada, avisa al servidor
 * una vez por pestaña. Si esta vez se ganaron los puntos, el aviso «¡Listo, ya me tienes en tu
 * pantalla! +20 puntos 🐾».
 */
export function InstallMark({ points }: { points: number }) {
  const [toast, setToast] = useState(false);
  useEffect(() => {
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (!standalone) return;
    try {
      if (sessionStorage.getItem(ONCE_KEY)) return;
      sessionStorage.setItem(ONCE_KEY, "1");
    } catch {
      // Sin sessionStorage: igual se llama; el servidor no da dos veces.
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    markAppInstalledAction(true)
      .then((r) => {
        if (!r.awarded) return;
        setToast(true);
        timer = setTimeout(() => setToast(false), 6000);
      })
      .catch(() => {});
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, []);
  if (!toast) return null;
  return (
    <div className="notice ok install-toast" role="status">
      ¡Listo, ya me tienes en tu pantalla! +{points} puntos 🐾
    </div>
  );
}
