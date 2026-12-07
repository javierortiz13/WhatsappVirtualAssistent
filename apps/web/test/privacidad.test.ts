import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** /privacidad (A-0055, revisión de 9fafce5): el texto del fuente, con los espacios normalizados. */
const page = readFileSync(new URL("../app/privacidad/page.tsx", import.meta.url), "utf8")
  .replace(/\s+/g, " ")
  .trim();

describe("/privacidad", () => {
  it("fecha del deploy", () => {
    expect(page).toContain("última actualización: 7 de diciembre de 2026");
  });
  it("la viñeta de la noche ya no dice «una vez al día como máximo»", () => {
    expect(page).not.toContain("una vez al día como máximo");
    expect(page).toContain(
      "un aviso para que no se te pase. No llega los días que marcas «sin gastos». Si después de 3 avisos seguidos no anotas nada, los pausamos 14 días.",
    );
  });
  it("P-2c v3 y Resend", () => {
    expect(page).toContain(
      "Mientras le escribas a Rocco, te puede escribir hasta 3 veces al día (mañana, almuerzo y noche). Si aceptas sus recordatorios, cuando dejes de escribirle te manda uno al día, máximo 3 días, y para. Lo bajas con «menos mensajes» y lo apagas con «no me recuerdes», «no me escribas» o el botón de esos mensajes.",
    );
    expect(page).toContain(
      "Resend para los correos de acceso al panel y para los avisos de pagos al fundador de Rocco (esos avisos no llevan datos de los clientes).",
    );
  });
});
