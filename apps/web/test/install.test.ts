import { existsSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ANDROID_STEPS, InstallView, IOS_STEPS } from "../app/instalar/install-view";
import { INSTALL_VIDEOS, INSTALL_WA_SHARE, installMode, installPointsLine } from "../lib/install";

/** /instalar (A-0059): la detección, y la acción del modo app (con sesión y en standalone). */
const UA = {
  android:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Mobile Safari/537.36",
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iphoneWhatsApp:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WhatsApp/24.21.82",
  iphoneInstagram:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0",
  ipadAsMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  desktop:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36",
};

describe("installMode: los 6 casos", () => {
  const m = (ua: string, o: { standalone?: boolean; hasPrompt?: boolean; touch?: boolean } = {}) =>
    installMode({ ua, standalone: false, hasPrompt: false, ...o });
  it("Android con beforeinstallprompt → botón", () => {
    expect(m(UA.android, { hasPrompt: true })).toBe("android_prompt");
  });
  it("Android sin prompt → pasos del menú ⋮", () => {
    expect(m(UA.android)).toBe("android_steps");
  });
  it("iPhone en Safari → pasos de Compartir (también un iPad que se presenta como Mac)", () => {
    expect(m(UA.iphoneSafari)).toBe("ios_safari");
    expect(m(UA.ipadAsMac, { touch: true })).toBe("ios_safari");
  });
  it("iPhone dentro de WhatsApp o Instagram → abrir en Safari", () => {
    expect(m(UA.iphoneWhatsApp)).toBe("ios_inapp");
    expect(m(UA.iphoneInstagram)).toBe("ios_inapp");
  });
  it("ya abierto como app → instalado (en cualquier teléfono)", () => {
    expect(m(UA.iphoneSafari, { standalone: true })).toBe("installed");
    expect(m(UA.android, { standalone: true, hasPrompt: true })).toBe("installed");
  });
  it("computadora → ábrelo desde tu teléfono", () => {
    expect(m(UA.desktop)).toBe("desktop");
    expect(m(UA.ipadAsMac)).toBe("desktop");
  });
});

describe("/instalar: textos finales y la línea de puntos", () => {
  const view = (pointsLine: string | null) =>
    renderToStaticMarkup(createElement(InstallView, { loggedIn: false, pointsLine }));

  it("la línea de puntos solo con installInvite y xp encendidos", () => {
    const line = "La primera vez que me abras desde el ícono te sumo +20 puntos.";
    expect(installPointsLine({ installInvite: true, xp: true }, 20)).toBe(line);
    expect(installPointsLine({ installInvite: false, xp: true }, 20)).toBeNull();
    expect(installPointsLine({ installInvite: true, xp: false }, 20)).toBeNull();
    expect(installPointsLine({ installInvite: false, xp: false }, 20)).toBeNull();
    expect(view(line)).toContain(line);
    expect(view(null)).not.toContain("te sumo");
  });

  it("arriba y abajo, siempre", () => {
    const html = view(null);
    expect(html).toContain("<h1>Ponme en tu pantalla de inicio</h1>");
    expect(html).toContain(
      "Así entras a tu panel con un toque, como una app. No hace falta ninguna tienda de apps.",
    );
    expect(html).toContain(
      "Si te pide entrar, escribe el código de 6 dígitos que te llega por correo.",
    );
  });

  it("los pasos, palabra por palabra", () => {
    expect(ANDROID_STEPS).toEqual([
      "Toca ⋮ arriba a la derecha.",
      "Toca «Instalar app» (en algunos teléfonos dice «Agregar a la pantalla principal»).",
      "Toca «Instalar».",
      "Ábreme desde el ícono.",
    ]);
    expect(IOS_STEPS).toEqual([
      "Toca ≡ junto a la dirección.",
      "Toca «Compartir».",
      "Desliza hacia arriba.",
      "Toca «Agregar a pantalla de inicio».",
      "Toca «Agregar».",
      "Ábreme desde el ícono.",
    ]);
    expect(INSTALL_WA_SHARE).toBe("https://wa.me/?text=holarocco.com%2Finstalar");
  });

  it("los 2 videos y sus pósters están en public/instalar", () => {
    for (const v of [INSTALL_VIDEOS.android, INSTALL_VIDEOS.ios])
      for (const f of [v.src, v.poster])
        expect(existsSync(new URL(`../public${f}`, import.meta.url))).toBe(true);
  });

  it("título y descripción de la página", () => {
    const page = readFileSync(new URL("../app/instalar/page.tsx", import.meta.url), "utf8").replace(
      /\s+/g,
      " ",
    );
    expect(page).toContain('title: { absolute: "Instala Rocco en tu teléfono" }');
    expect(page).toContain(
      '"Pon a Rocco en la pantalla de inicio de tu teléfono y entra a tu panel con un toque."',
    );
  });
});

const state = vi.hoisted(() => ({
  session: null as null | { tenant: { id: string } | null },
  calls: 0,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: () => {} }) }));
vi.mock("../lib/db", () => ({ db: () => ({}) }));
vi.mock("../lib/session", () => ({ currentSession: async () => state.session }));
vi.mock("@caja/db", () => ({
  withTenant: async (_db: unknown, _t: string, fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock("@caja/core", () => ({
  markAppInstalled: async () => {
    state.calls += 1;
    return { awarded: state.calls === 1 };
  },
}));

describe("markAppInstalledAction", () => {
  afterEach(() => {
    state.session = null;
    state.calls = 0;
  });
  it("sin sesión (o sin negocio): nada", async () => {
    const { markAppInstalledAction } = await import("../app/(app)/install-actions");
    expect(await markAppInstalledAction(true)).toEqual({ awarded: false });
    state.session = { tenant: null };
    expect(await markAppInstalledAction(true)).toEqual({ awarded: false });
    expect(state.calls).toBe(0);
  });
  it("fuera del modo app: nada", async () => {
    const { markAppInstalledAction } = await import("../app/(app)/install-actions");
    state.session = { tenant: { id: "t1" } };
    expect(await markAppInstalledAction(false)).toEqual({ awarded: false });
    expect(state.calls).toBe(0);
  });
  it("con sesión y en modo app: la primera vez da los puntos; la segunda, no", async () => {
    const { markAppInstalledAction } = await import("../app/(app)/install-actions");
    state.session = { tenant: { id: "t1" } };
    expect(await markAppInstalledAction(true)).toEqual({ awarded: true });
    expect(await markAppInstalledAction(true)).toEqual({ awarded: false });
  });
});
