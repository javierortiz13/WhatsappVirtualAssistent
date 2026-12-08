import { describe, expect, it } from "vitest";
import { clientIp, LOGIN_CODE_MAX, verifyLoginCode } from "../lib/login-code";

/** Entrar con el código de 6 dígitos (agencia 08/12): bueno, malo, vencido y el límite. */
function fake(valid: Record<string, string>) {
  const hits = new Map<string, number>();
  const keys: string[] = [];
  let verifies = 0;
  return {
    keys,
    verifies: () => verifies,
    deps: {
      hit: async (k: string) => {
        keys.push(k);
        const n = (hits.get(k) ?? 0) + 1;
        hits.set(k, n);
        return n;
      },
      verify: async (email: string, token: string) => {
        verifies += 1;
        return valid[email] === token;
      },
    },
  };
}

describe("código de 6 dígitos", () => {
  it("código bueno → entra", async () => {
    const f = fake({ "ana@x.com": "123456" });
    expect(
      await verifyLoginCode({ email: "ana@x.com", token: "123 456", ip: "1.2.3.4" }, f.deps),
    ).toBe("ok");
  });

  it("código malo o vencido → el mismo error genérico", async () => {
    const f = fake({ "ana@x.com": "123456" });
    expect(await verifyLoginCode({ email: "ana@x.com", token: "654321", ip: null }, f.deps)).toBe(
      "bad",
    );
    // Vencido: Supabase lo rechaza igual que uno malo.
    const expired = fake({});
    expect(
      await verifyLoginCode({ email: "ana@x.com", token: "123456", ip: null }, expired.deps),
    ).toBe("bad");
    expect(await verifyLoginCode({ email: "ana@x.com", token: "12ab", ip: null }, f.deps)).toBe(
      "format",
    );
  });

  it("límite: 5 intentos por correo cada 15 min; el 6.º ni se prueba", async () => {
    const f = fake({ "ana@x.com": "123456" });
    for (let i = 0; i < LOGIN_CODE_MAX; i++)
      expect(await verifyLoginCode({ email: "ana@x.com", token: "000000", ip: null }, f.deps)).toBe(
        "bad",
      );
    expect(await verifyLoginCode({ email: "ana@x.com", token: "123456", ip: null }, f.deps)).toBe(
      "limited",
    );
    expect(f.verifies()).toBe(LOGIN_CODE_MAX);
  });

  it("límite: 5 intentos por IP cada 15 min, aunque cambie el correo", async () => {
    const f = fake({});
    for (let i = 0; i < LOGIN_CODE_MAX; i++)
      await verifyLoginCode({ email: `p${i}@x.com`, token: "000000", ip: "9.9.9.9" }, f.deps);
    expect(
      await verifyLoginCode({ email: "otra@x.com", token: "000000", ip: "9.9.9.9" }, f.deps),
    ).toBe("limited");
  });

  it("las claves del contador no llevan el correo ni la IP", async () => {
    const f = fake({});
    await verifyLoginCode({ email: "ana@x.com", token: "000000", ip: "1.2.3.4" }, f.deps);
    expect(f.keys.join(" ")).not.toMatch(/ana|x\.com|1\.2\.3\.4/);
  });

  it("la IP es la que pone Vercel; un x-forwarded-for falso adelante no cuenta", () => {
    const h = (v: Record<string, string>) => ({ get: (n: string) => v[n] ?? null });
    // El cliente manda «6.6.6.6» y Vercel agrega la IP real.
    expect(
      clientIp(
        h({
          "x-forwarded-for": "6.6.6.6, 5.6.7.8",
          "x-vercel-forwarded-for": "5.6.7.8",
          "x-real-ip": "5.6.7.8",
        }),
      ),
    ).toBe("5.6.7.8");
    // Sin los headers de Vercel: el último salto, nunca el primero.
    expect(clientIp(h({ "x-forwarded-for": "6.6.6.6, 5.6.7.8" }))).toBe("5.6.7.8");
    expect(clientIp(h({ "x-real-ip": "5.6.7.9" }))).toBe("5.6.7.9");
    expect(clientIp(h({}))).toBeNull();
  });

  it("el límite por IP no se esquiva cambiando el x-forwarded-for de adelante", async () => {
    const f = fake({});
    for (let i = 0; i < LOGIN_CODE_MAX; i++) {
      const ip = clientIp({
        get: (n: string) =>
          ({ "x-forwarded-for": `6.6.6.${i}, 9.9.9.9`, "x-vercel-forwarded-for": "9.9.9.9" })[n] ??
          null,
      });
      await verifyLoginCode({ email: `p${i}@x.com`, token: "000000", ip }, f.deps);
    }
    expect(
      await verifyLoginCode({ email: "otra@x.com", token: "000000", ip: "9.9.9.9" }, f.deps),
    ).toBe("limited");
  });
});
