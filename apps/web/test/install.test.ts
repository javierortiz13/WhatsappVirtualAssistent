import { afterEach, describe, expect, it, vi } from "vitest";
import { installMode } from "../lib/install";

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
