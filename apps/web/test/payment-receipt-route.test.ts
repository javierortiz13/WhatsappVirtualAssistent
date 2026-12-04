import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * /admin/pagos/comprobante/[id] (agencia, 04/12, punto c): la captura solo se entrega después de
 * comprobar que es el administrador, y el enlace firmado vence en 10 minutos o menos.
 */
const state = vi.hoisted(() => ({
  admin: true,
  lookups: 0,
  signed: [] as { key: string; seconds: number }[],
  row: { key: "t1/2026-12/captura.jpg" } as { key: string } | null,
}));

vi.mock("server-only", () => ({}));
vi.mock("../lib/admin", () => ({
  requireAdmin: async () => {
    if (!state.admin) throw new Error("NEXT_NOT_FOUND");
    return { userId: "u1", email: "admin@x.com" };
  },
}));
vi.mock("../lib/db", () => ({ db: () => ({}) }));
vi.mock("../lib/env", () => ({
  env: () => ({
    SUPABASE_SERVICE_ROLE_KEY: "service",
    NEXT_PUBLIC_SUPABASE_URL: "https://supabase.test",
    STORAGE_BUCKET: "facturas",
  }),
}));
vi.mock("@caja/db", async (orig) => ({
  ...(await orig<typeof import("@caja/db")>()),
  withTenant: async () => {
    state.lookups += 1;
    return state.row ? [state.row] : [];
  },
}));
vi.mock("@caja/core", () => ({
  SupabaseStorage: class {
    async signedUrl(key: string, seconds: number) {
      state.signed.push({ key, seconds });
      return `https://supabase.test/signed/${key}?exp=${seconds}`;
    }
  },
}));

const { GET } = await import("../app/admin/pagos/comprobante/[id]/route");

const PAY = "11111111-1111-4111-8111-111111111111";
const TENANT = "22222222-2222-4222-8222-222222222222";
const get = (id = PAY, t = TENANT) =>
  GET(new Request(`https://holarocco.com/admin/pagos/comprobante/${id}?t=${t}`), {
    params: Promise.resolve({ id }),
  });

describe("captura del comprobante en /admin", () => {
  afterEach(() => {
    state.admin = true;
    state.lookups = 0;
    state.signed = [];
    state.row = { key: "t1/2026-12/captura.jpg" };
  });

  it("sin administrador no busca el pago ni firma nada", async () => {
    state.admin = false;
    await expect(get()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(state.lookups).toBe(0);
    expect(state.signed).toEqual([]);
  });

  it("administrador: redirige a una URL firmada de 10 minutos o menos, sin caché", async () => {
    const res = await get();
    expect(res.status).toBe(302);
    expect(state.signed).toHaveLength(1);
    expect(state.signed[0]?.seconds).toBeLessThanOrEqual(600);
    expect(res.headers.get("location")).toContain("t1/2026-12/captura.jpg");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("pago sin captura, o ids mal formados: 404 sin firmar", async () => {
    state.row = null;
    expect((await get()).status).toBe(404);
    expect((await get("x", TENANT)).status).toBe(404);
    expect(state.signed).toEqual([]);
  });
});
