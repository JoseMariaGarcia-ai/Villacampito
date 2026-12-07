import { describe, it, expect } from "vitest";
import {
  MINUTOS_PAUSA_HUMANA,
  iaEnPausa,
  nuevoIdPropio,
  esIdPropio,
  esMensajeHumanoDesdeMovil,
  textoDelMensaje,
} from "./pausaHumana";

const ahora = Date.UTC(2026, 11, 7, 12, 0, 0);
const base = {
  fromMe: true,
  tipo: "notify",
  id: "ABC123DEF",
  jid: "34600111222@s.whatsapp.net",
  timestampSeg: ahora / 1000 - 5,
  message: { conversation: "Hola, te confirmo la reserva" },
};

describe("pausa de la IA cuando contesta una persona", () => {
  it("dura 30 minutos", () => {
    expect(MINUTOS_PAUSA_HUMANA).toBe(30);
  });

  it("está en pausa hasta la hora guardada", () => {
    expect(iaEnPausa(new Date(ahora + 60_000), ahora)).toBe(true);
    expect(iaEnPausa(new Date(ahora - 1), ahora)).toBe(false);
    expect(iaEnPausa(null, ahora)).toBe(false);
    expect(iaEnPausa("no es fecha", ahora)).toBe(false);
  });

  it("un mensaje escrito desde el móvil pausa la IA", () => {
    expect(esMensajeHumanoDesdeMovil(base, ahora)).toBe(true);
    expect(esMensajeHumanoDesdeMovil({ ...base, tipo: "append" }, ahora)).toBe(true);
    expect(esMensajeHumanoDesdeMovil({ ...base, message: { imageMessage: {} } }, ahora)).toBe(true);
  });

  it("los mensajes que envía el propio programa no pausan", () => {
    const id = nuevoIdPropio(ahora);
    expect(esIdPropio(id)).toBe(true);
    expect(id.startsWith("3EB0")).toBe(true);
    expect(esMensajeHumanoDesdeMovil({ ...base, id }, ahora)).toBe(false);
  });

  it("no pausan los mensajes del cliente, los antiguos, los grupos ni los vacíos", () => {
    expect(esMensajeHumanoDesdeMovil({ ...base, fromMe: false }, ahora)).toBe(false);
    expect(esMensajeHumanoDesdeMovil({ ...base, timestampSeg: ahora / 1000 - 3600 }, ahora)).toBe(false);
    expect(esMensajeHumanoDesdeMovil({ ...base, jid: "123@g.us" }, ahora)).toBe(false);
    expect(esMensajeHumanoDesdeMovil({ ...base, jid: "status@broadcast" }, ahora)).toBe(false);
    expect(esMensajeHumanoDesdeMovil({ ...base, message: { protocolMessage: {} } }, ahora)).toBe(false);
    expect(esMensajeHumanoDesdeMovil({ ...base, message: { reactionMessage: { text: "👍" } } }, ahora)).toBe(false);
  });

  it("saca el texto o una etiqueta del adjunto", () => {
    expect(textoDelMensaje({ extendedTextMessage: { text: "Vale" } })).toBe("Vale");
    expect(textoDelMensaje({ imageMessage: { caption: "La piscina" } })).toBe("La piscina");
    expect(textoDelMensaje({ audioMessage: {} })).toBe("[audio]");
    expect(textoDelMensaje(null)).toBe("");
  });
});
