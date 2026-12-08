"use client";

import { useEffect, useState } from "react";
import { INSTALL_VIDEOS, type InstallMode, installMode } from "@/lib/install";

type PromptEvent = Event & { prompt: () => Promise<void> };

/** El video (o su póster mientras Contenido lo entrega): siempre mudo, en línea y en bucle. */
function Video({ src }: { src: string | null }) {
  return (
    <video
      className="install-video"
      playsInline
      muted
      loop
      autoPlay
      poster="/instalar/poster.svg"
      width={360}
      height={640}
      {...(src ? { src } : {})}
    />
  );
}

/** Lo que le toca a este teléfono (`installMode`): botón, pasos o el aviso de abrirlo en Safari. */
export function InstallView({ loggedIn }: { loggedIn: boolean }) {
  const [mode, setMode] = useState<InstallMode | null>(null);
  const [prompt, setPrompt] = useState<PromptEvent | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    const detect = (hasPrompt: boolean) =>
      setMode(
        installMode({
          ua: navigator.userAgent,
          standalone,
          hasPrompt,
          touch: navigator.maxTouchPoints > 1,
        }),
      );
    detect(false);
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setPrompt(e as PromptEvent);
      detect(true);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  if (!mode) return <p className="muted">Un momento…</p>;

  if (mode === "installed")
    return (
      <>
        <h1>Ya me tienes instalado 🐾</h1>
        {loggedIn ? null : (
          <a className="btn" href="/login">
            Entrar
          </a>
        )}
      </>
    );

  if (mode === "desktop")
    return (
      <>
        <h1>Ábrelo desde tu teléfono</h1>
        <p className="muted">
          Abre <strong>holarocco.com/instalar</strong> en tu teléfono y te digo cómo ponerme en tu
          pantalla de inicio.
        </p>
      </>
    );

  if (mode === "ios_inapp")
    return (
      <>
        <h1>Abre este enlace en Safari para instalarme</h1>
        <p className="muted">Desde aquí no se puede. Copia el enlace y pégalo en Safari.</p>
        <button
          type="button"
          className="btn"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(window.location.href);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          {copied ? "Enlace copiado" : "Copiar enlace"}
        </button>
      </>
    );

  if (mode === "ios_safari")
    return (
      <>
        <h1>Instálame en tu iPhone</h1>
        <ol className="stack-sm">
          <li>
            Toca <strong>Compartir</strong> (el cuadro con la flecha hacia arriba).
          </li>
          <li>
            Toca <strong>Agregar a inicio</strong>.
          </li>
          <li>
            Toca <strong>Agregar</strong>.
          </li>
        </ol>
        <Video src={INSTALL_VIDEOS.ios} />
      </>
    );

  if (mode === "android_prompt" && prompt)
    return (
      <>
        <h1>Instálame en tu teléfono</h1>
        <button
          type="button"
          className="btn"
          onClick={async () => {
            await prompt.prompt().catch(() => {});
            setPrompt(null);
          }}
        >
          Instalar Rocco
        </button>
        <Video src={INSTALL_VIDEOS.android} />
      </>
    );

  return (
    <>
      <h1>Instálame en tu teléfono</h1>
      <ol className="stack-sm">
        <li>
          Toca el menú <strong>⋮</strong> de tu navegador.
        </li>
        <li>
          Toca <strong>Instalar app</strong> o <strong>Agregar a la pantalla principal</strong>.
        </li>
      </ol>
      <Video src={INSTALL_VIDEOS.android} />
    </>
  );
}
