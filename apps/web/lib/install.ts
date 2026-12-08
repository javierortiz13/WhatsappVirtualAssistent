/**
 * /instalar (A-0059): qué le toca ver a este teléfono. Pura, para probarla sin navegador.
 * - `installed`: ya abierto como app (`display-mode: standalone` o `navigator.standalone`).
 * - `android_prompt`: Android con `beforeinstallprompt` (botón «Instalar Rocco»).
 * - `android_steps`: Android sin ese evento (menú ⋮ → «Instalar app»).
 * - `ios_safari`: iPhone o iPad en Safari (≡ → «Compartir» → «Agregar a pantalla de inicio»).
 * - `ios_inapp`: iPhone dentro de WhatsApp, Instagram u otro navegador que no es Safari.
 * - `desktop`: computadora («Esto se hace desde tu teléfono»).
 */
export type InstallMode =
  | "installed"
  | "android_prompt"
  | "android_steps"
  | "ios_safari"
  | "ios_inapp"
  | "desktop";

export function installMode(v: {
  ua: string;
  standalone: boolean;
  hasPrompt: boolean;
  /** `navigator.maxTouchPoints > 1`: un iPad que se presenta como Mac. */
  touch?: boolean;
}): InstallMode {
  if (v.standalone) return "installed";
  const ua = v.ua;
  if (/Android/i.test(ua)) return v.hasPrompt ? "android_prompt" : "android_steps";
  const ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && v.touch === true);
  if (ios) {
    const inApp = /WhatsApp|Instagram|FBAN|FBAV|FB_IAB|Line\/|CriOS|FxiOS|EdgiOS|GSA\//i.test(ua);
    const safari = /Safari\//i.test(ua) && /Version\//i.test(ua);
    return inApp || !safari ? "ios_inapp" : "ios_safari";
  }
  return "desktop";
}

/** La tarjeta de /inicio cerrada con ×: 30 días. */
export const INSTALL_CARD_COOKIE = "rocco_install_card";
export const INSTALL_CARD_DAYS = 30;

/** F02 de Contenido (sha256 en public/instalar/README.md): 1080×1350, mudos, con su póster. */
export type InstallVideo = { src: string; poster: string };
export const INSTALL_VIDEOS: { android: InstallVideo; ios: InstallVideo } = {
  android: {
    src: "/instalar/rocco-f02-instalar-android.mp4",
    poster: "/instalar/rocco-f02-instalar-android-poster.png",
  },
  ios: {
    src: "/instalar/rocco-f02-instalar-iphone.mp4",
    poster: "/instalar/rocco-f02-instalar-iphone-poster.png",
  },
};

/** El enlace de «Mandármelo por WhatsApp» (computadora): sin número, elige el chat quien lo abre. */
export const INSTALL_WA_SHARE = "https://wa.me/?text=holarocco.com%2Finstalar";

/**
 * La línea de puntos de /instalar: solo con `installInvite` y `xp` encendidos; si no, null y la
 * línea no sale.
 */
export function installPointsLine(
  flags: { installInvite: boolean; xp: boolean },
  points: number,
): string | null {
  return flags.installInvite && flags.xp
    ? `La primera vez que me abras desde el ícono te sumo +${points} puntos.`
    : null;
}
