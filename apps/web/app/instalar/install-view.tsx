"use client";

import { type ReactNode, useEffect, useState } from "react";
import {
  INSTALL_VIDEOS,
  INSTALL_WA_SHARE,
  type InstallMode,
  type InstallVideo,
  installMode,
} from "@/lib/install";

type PromptEvent = Event & { prompt: () => Promise<void> };

/**
 * El video de F02: mudo, en línea y en bucle. Con `prefers-reduced-motion: reduce`, solo el póster.
 * Es decorativo (los pasos van debajo como texto), por eso `aria-hidden`.
 */
function Video({ video, still }: { video: InstallVideo; still: boolean }) {
  if (still)
    // biome-ignore lint/performance/noImgElement: el póster estático, sin optimizar.
    return <img className="install-video" src={video.poster} alt="" aria-hidden="true" />;
  return (
    <video
      className="install-video"
      src={video.src}
      poster={video.poster}
      playsInline
      muted
      loop
      autoPlay
      preload="metadata"
      aria-hidden="true"
      tabIndex={-1}
      width={360}
      height={450}
    />
  );
}

function Steps({ items }: { items: string[] }) {
  return (
    <ol className="stack-sm">
      {items.map((it) => (
        <li key={it}>{it}</li>
      ))}
    </ol>
  );
}

export const ANDROID_STEPS = [
  "Toca ⋮ arriba a la derecha.",
  "Toca «Instalar app» (en algunos teléfonos dice «Agregar a la pantalla principal»).",
  "Toca «Instalar».",
  "Ábreme desde el ícono.",
];

/** Los 6 pasos del video F02 de iPhone (Safari nuevo), como los muestra el video. */
export const IOS_STEPS = [
  "Toca ≡ junto a la dirección.",
  "Toca «Compartir».",
  "Desliza hacia arriba.",
  "Toca «Agregar a pantalla de inicio».",
  "Toca «Agregar».",
  "Ábreme desde el ícono.",
];

/** Lo que le toca a este teléfono (`installMode`): botón, pasos o el aviso de abrirlo en Safari. */
function ModeBody({
  mode,
  prompt,
  onInstall,
  loggedIn,
  still,
}: {
  mode: InstallMode | null;
  prompt: PromptEvent | null;
  onInstall: () => void;
  loggedIn: boolean;
  still: boolean;
}): ReactNode {
  const [copied, setCopied] = useState(false);

  if (!mode) return <p className="muted">Un momento…</p>;

  if (mode === "installed")
    return (
      <>
        <h2>Ya me tienes instalado 🐾</h2>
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
        <h2>Esto se hace desde tu teléfono</h2>
        <p className="muted">
          Abre <strong>holarocco.com/instalar</strong> en el teléfono donde usas WhatsApp.
        </p>
        <a className="btn" href={INSTALL_WA_SHARE} target="_blank" rel="noopener noreferrer">
          Mandármelo por WhatsApp
        </a>
      </>
    );

  if (mode === "ios_inapp")
    return (
      <>
        <h2>Ábreme en Safari para instalarme</h2>
        <p className="muted">Copia el enlace, abre Safari y pégalo arriba.</p>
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
        <Video video={INSTALL_VIDEOS.ios} still={still} />
        <Steps items={IOS_STEPS} />
      </>
    );

  if (mode === "android_prompt" && prompt)
    return (
      <>
        <button type="button" className="btn" onClick={onInstall}>
          Instalar Rocco
        </button>
        <p className="muted">¿No te sale el botón? Sigue estos pasos:</p>
        <Video video={INSTALL_VIDEOS.android} still={still} />
        <Steps items={ANDROID_STEPS} />
      </>
    );

  return (
    <>
      <Video video={INSTALL_VIDEOS.android} still={still} />
      <Steps items={ANDROID_STEPS} />
    </>
  );
}

/**
 * /instalar (A-0059): arriba y abajo lo mismo para todos; en el medio, lo de este teléfono.
 * `pointsLine` llega null con `installInvite` o `xp` apagados, y entonces no sale.
 */
export function InstallView({
  loggedIn,
  pointsLine,
}: {
  loggedIn: boolean;
  pointsLine: string | null;
}) {
  const [mode, setMode] = useState<InstallMode | null>(null);
  const [prompt, setPrompt] = useState<PromptEvent | null>(null);
  const [still, setStill] = useState(false);

  useEffect(() => {
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    setStill(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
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

  return (
    <>
      <h1>Ponme en tu pantalla de inicio</h1>
      <p className="muted">
        Así entras a tu panel con un toque, como una app. No hace falta ninguna tienda de apps.
      </p>
      <ModeBody
        mode={mode}
        prompt={prompt}
        loggedIn={loggedIn}
        still={still}
        onInstall={async () => {
          await prompt?.prompt().catch(() => {});
          setPrompt(null);
        }}
      />
      {pointsLine ? <p>{pointsLine}</p> : null}
      <p className="muted">
        Si te pide entrar, escribe el código de 6 dígitos que te llega por correo.
      </p>
    </>
  );
}
