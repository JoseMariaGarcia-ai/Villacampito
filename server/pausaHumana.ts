// server/pausaHumana.ts
// Cuando una persona contesta a mano en una conversación (desde el panel o
// desde el propio móvil de WhatsApp), la IA se calla durante 30 minutos en esa
// conversación para no pisarle la respuesta. Cada mensaje manual nuevo vuelve a
// empezar los 30 minutos.

import { randomBytes } from "crypto";

/** Minutos que la IA deja de contestar tras un mensaje escrito por una persona. */
export const MINUTOS_PAUSA_HUMANA = 30;

/** Un mensaje propio con más antigüedad que esto no pausa (sincronización de historial). */
const ANTIGUEDAD_MAXIMA_MS = 5 * 60_000;

/** ¿Sigue en pausa la IA en esta conversación? */
export function iaEnPausa(pausadaHasta: Date | string | null | undefined, ahora = Date.now()): boolean {
  if (!pausadaHasta) return false;
  const hasta = new Date(pausadaHasta).getTime();
  return Number.isFinite(hasta) && hasta > ahora;
}

/* ── Mensajes que envía el propio programa ─────────────────────────────────
 * Baileys también nos devuelve como «fromMe» los mensajes que manda el
 * programa (IA, panel, campañas). Para no confundirlos con los que escribe
 * una persona desde el móvil, el id se genera antes de enviar y se apunta. */

const idsPropios = new Map<string, number>();
const VIDA_ID_PROPIO_MS = 60 * 60_000;

/** Genera un id de mensaje con el formato de Baileys y lo apunta como propio. */
export function nuevoIdPropio(ahora = Date.now()): string {
  for (const [id, t] of Array.from(idsPropios)) {
    if (ahora - t > VIDA_ID_PROPIO_MS) idsPropios.delete(id);
    else break; // el Map conserva el orden de inserción
  }
  const id = "3EB0" + randomBytes(18).toString("hex").toUpperCase();
  idsPropios.set(id, ahora);
  return id;
}

export function esIdPropio(id: string | null | undefined): boolean {
  return !!id && idsPropios.has(id);
}

/** Texto del mensaje (o una etiqueta si es un adjunto); vacío si no es un mensaje de verdad. */
export function textoDelMensaje(message: Record<string, any> | null | undefined): string {
  // Mensajes envueltos: temporales, «ver una vez», documento con pie…
  for (let i = 0; i < 4 && message; i++) {
    const dentro =
      message.ephemeralMessage?.message ||
      message.viewOnceMessage?.message ||
      message.viewOnceMessageV2?.message ||
      message.viewOnceMessageV2Extension?.message ||
      message.documentWithCaptionMessage?.message;
    if (!dentro) break;
    message = dentro;
  }
  if (!message) return "";
  const texto =
    message.conversation ||
    message.extendedTextMessage?.text ||
    message.imageMessage?.caption ||
    message.videoMessage?.caption ||
    message.documentMessage?.caption ||
    message.buttonsResponseMessage?.selectedDisplayText ||
    message.listResponseMessage?.title ||
    "";
  if (texto) return texto;
  if (message.imageMessage) return "[imagen]";
  if (message.videoMessage) return "[vídeo]";
  if (message.audioMessage) return "[audio]";
  if (message.documentMessage) return "[documento]";
  if (message.stickerMessage) return "[sticker]";
  if (message.locationMessage) return "[ubicación]";
  if (message.contactMessage || message.contactsArrayMessage) return "[contacto]";
  return "";
}

/**
 * ¿Es un mensaje escrito por una persona desde el móvil (o WhatsApp Web)?
 * Baileys entrega así esos mensajes: `fromMe`, un id que no es de los que ha
 * generado el programa, reciente y con contenido real (no confirmaciones,
 * ediciones ni reacciones).
 */
export function esMensajeHumanoDesdeMovil(
  m: {
    fromMe: boolean | null | undefined;
    tipo: string;
    id: string | null | undefined;
    jid: string | null | undefined;
    timestampSeg?: number | null;
    message: Record<string, any> | null | undefined;
  },
  ahora = Date.now()
): boolean {
  // «append» = mensajes del móvil que llegan al reconectar (los que manda el
  // programa también llegan así, pero su id está apuntado como propio).
  if (!m.fromMe || (m.tipo !== "notify" && m.tipo !== "append")) return false;
  if (!m.jid || m.jid === "status@broadcast" || m.jid.endsWith("@g.us")) return false;
  if (esIdPropio(m.id)) return false;
  if (m.timestampSeg && ahora - m.timestampSeg * 1000 > ANTIGUEDAD_MAXIMA_MS) return false;
  return textoDelMensaje(m.message) !== "";
}
