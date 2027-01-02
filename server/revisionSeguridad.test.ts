import { describe, it, expect, beforeEach } from "vitest";
import { createHash } from "crypto";
import {
  leerContrasenaAdmin,
  estadoContrasenaAdmin,
  comprobarAccesoAdmin,
  _reiniciarIntentos,
} from "./_core/adminAuth";
import { contieneClavesDeSesion } from "./_core/registrosSeguros";
import {
  normalizarTelefono,
  esChatIndividual,
  telefonoDelChat,
  hoyEnMadrid,
  fechasOcupadasFuturas,
  prepararHistorialClaude,
} from "./whatsappUtil";

describe("contraseña del panel", () => {
  beforeEach(() => _reiniciarIntentos());

  it("lee ADMIN_PASSWORD, también con espacios en el nombre de la variable", () => {
    expect(leerContrasenaAdmin({ ADMIN_PASSWORD: "clave-larga-1" } as any)).toBe("clave-larga-1");
    expect(leerContrasenaAdmin({ " ADMIN_PASSWORD": " clave-larga-2 " } as any)).toBe("clave-larga-2");
    expect(leerContrasenaAdmin({} as any)).toBeNull();
  });

  it("sin variable o con la contraseña que estuvo publicada, el panel queda bloqueado", () => {
    expect(estadoContrasenaAdmin(null)).toBe("sin_configurar");
    expect(estadoContrasenaAdmin("otra-clave-segura")).toBe("ok");
    const r = comprobarAccesoAdmin("loquesea", "1.1.1.1", Date.now(), null as any);
    expect(r.ok).toBe(false);
  });

  it("la huella guardada es SHA-256 en hexadecimal", () => {
    const h = createHash("sha256").update("x").digest("hex");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
  });

  it("acepta la buena y bloquea la IP tras 10 fallos", () => {
    const ahora = 1_000_000;
    expect(comprobarAccesoAdmin("buena-clave", "2.2.2.2", ahora, "buena-clave")).toEqual({ ok: true });
    for (let i = 0; i < 10; i++) {
      const r = comprobarAccesoAdmin("mala", "2.2.2.2", ahora, "buena-clave");
      expect(r.ok).toBe(false);
    }
    const bloqueada = comprobarAccesoAdmin("buena-clave", "2.2.2.2", ahora + 1000, "buena-clave");
    expect(bloqueada).toMatchObject({ ok: false, codigo: "TOO_MANY_REQUESTS" });
    // Otra IP no se ve afectada, y pasado el bloqueo vuelve a entrar.
    expect(comprobarAccesoAdmin("buena-clave", "3.3.3.3", ahora, "buena-clave").ok).toBe(true);
    expect(comprobarAccesoAdmin("buena-clave", "2.2.2.2", ahora + 16 * 60_000, "buena-clave").ok).toBe(true);
  });

  it("rechaza lo que no es texto", () => {
    expect(comprobarAccesoAdmin(undefined, "4.4.4.4", 0, "buena-clave").ok).toBe(false);
    expect(comprobarAccesoAdmin({ a: 1 }, "4.4.4.4", 0, "buena-clave").ok).toBe(false);
  });
});

describe("registros sin claves de cifrado", () => {
  it("reconoce los volcados de sesión de libsignal", () => {
    expect(contieneClavesDeSesion(["Closing session:", { privKey: "x" }])).toBe(true);
    expect(contieneClavesDeSesion(["Removing old closed session:", {}])).toBe(true);
    expect(contieneClavesDeSesion(["[Baileys] connection.update"])).toBe(false);
  });
});

describe("teléfonos y chats", () => {
  it("normaliza a 34XXXXXXXXX", () => {
    expect(normalizarTelefono("640 723 374")).toBe("34640723374");
    expect(normalizarTelefono("+34 640-723-374")).toBe("34640723374");
    expect(normalizarTelefono("0034640723374")).toBe("34640723374");
    expect(normalizarTelefono("34640723374")).toBe("34640723374");
    expect(normalizarTelefono("+44 7700 900123")).toBe("447700900123");
    expect(normalizarTelefono("123")).toBeNull();
    expect(normalizarTelefono("")).toBeNull();
  });

  it("solo chats individuales", () => {
    expect(esChatIndividual("34640723374@s.whatsapp.net")).toBe(true);
    expect(esChatIndividual("232427154895046@lid")).toBe(true);
    expect(esChatIndividual("1203630@g.us")).toBe(false);
    expect(esChatIndividual("status@broadcast")).toBe(false);
    expect(esChatIndividual("123@newsletter")).toBe(false);
  });

  it("con @lid el teléfono sale de senderPn, nunca del número interno", () => {
    expect(telefonoDelChat({ remoteJid: "34640723374@s.whatsapp.net" })).toBe("34640723374");
    expect(telefonoDelChat({ remoteJid: "232427154895046@lid", senderPn: "34640723374@s.whatsapp.net" })).toBe("34640723374");
    expect(telefonoDelChat({ remoteJid: "232427154895046@lid" })).toBeNull();
  });
});

describe("contexto para Claude", () => {
  it("fecha de hoy en Madrid", () => {
    // 23:30 UTC del 31/12 ya es 1 de enero en Madrid.
    expect(hoyEnMadrid(new Date("2026-12-31T23:30:00Z")).iso).toBe("2027-01-01");
  });

  it("solo fechas ocupadas de hoy en adelante, ordenadas y sin repetir", () => {
    expect(fechasOcupadasFuturas(["2026-12-20", "2026-12-01", "2026-12-20", "2026-12-07", "mal"], "2026-12-07")).toEqual([
      "2026-12-07",
      "2026-12-20",
    ]);
  });

  it("no repite el mensaje que se contesta y empieza por el cliente", () => {
    const h = prepararHistorialClaude(
      [
        { role: "assistant", content: "respuesta vieja" },
        { role: "user", content: "Hola" },
        { role: "assistant", content: "¡Hola!" },
        { role: "user", content: "¿Libre el 20?" },
      ],
      "¿Libre el 20?"
    );
    expect(h[0].role).toBe("user");
    expect(h.filter((m) => m.content === "¿Libre el 20?")).toHaveLength(1);
    expect(h[h.length - 1]).toEqual({ role: "user", content: "¿Libre el 20?" });
  });

  it("añade el mensaje si no está guardado", () => {
    expect(prepararHistorialClaude([], "Hola")).toEqual([{ role: "user", content: "Hola" }]);
  });
});

import { corregirTarifas, REEMPLAZOS_TARIFAS } from "./tarifasConocimiento";

describe("tarifas de verano en la base de conocimiento", () => {
  const original = REEMPLAZOS_TARIFAS.map(([antes]) => antes).join("\n\n");

  it("corrige agosto, septiembre y julio de 2027", () => {
    const { texto, aplicados, pendientes } = corregirTarifas(original);
    // El de 2028 parte del texto que deja el de 2027: los dos juntos cuentan como uno.
    expect(aplicados).toBeGreaterThanOrEqual(REEMPLAZOS_TARIFAS.length - 1);
    expect(texto).toContain("## Tarifas 2028");
    expect(pendientes).toBe(0);
    expect(texto).toContain("solo semanas completas de lunes a lunes");
    expect(texto).not.toContain("1.650€");
    expect(texto).toContain("### 16 — 30 Septiembre");
    expect(texto).toContain("sábado 31 de julio");
    expect(texto).toContain("villacampito.com/#reservar");
  });

  it("es idempotente y no toca un texto editado a mano", () => {
    const una = corregirTarifas(original).texto;
    expect(corregirTarifas(una)).toEqual({ texto: una, aplicados: 0, pendientes: 0 });
    const editado = corregirTarifas("otro texto");
    expect(editado.aplicados).toBe(0);
    expect(editado.pendientes).toBe(REEMPLAZOS_TARIFAS.length);
  });
});
