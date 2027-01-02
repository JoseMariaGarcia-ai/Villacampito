// server/whatsapp.service.ts
// WhatsApp por la API oficial de Meta (Cloud API, coexistencia con la app del móvil).
// Baileys (conexión por código QR) se quitó el 02/01/2027 por decisión del dueño.
// Cuando llega un mensaje (aviso de Meta, server/_core/index.ts):
//   1. Se guarda en la base de datos
//   2. Si la IA está activada (general y en esa conversación) y nadie ha
//      contestado a mano en los últimos 30 minutos, contesta Claude (FlavIA)
//   3. La respuesta sale por la API oficial y se guarda
// Mientras la API oficial no esté activada, no sale nada por WhatsApp (los
// avisos al dueño siguen yendo por correo).

import {
  getOrCreateConversation,
  saveMessage,
  updateConversationPreview,
  getAiGlobalEnabled,
  pauseConversationAi,
  getConversationByJid,
  getLastInboundMessageId,
  existsMessageWithWaId,
  getConversationByPhone,
  respuestasIAHoy,
  mensajesSinRespuesta,
  pausarIAPorTelefono,
} from "./whatsapp.db";
import { avisarDueno } from "./avisosReserva";
import { MINUTOS_PAUSA_HUMANA, iaEnPausa } from "./pausaHumana";
import { generateReply, type RespuestaIA } from "./claude.service";
import { cancelarReservaPendiente } from "./reservas";
import { createClientIfNotExists } from "./db";
import { usarMeta, usarMetaCache, enviarTextoMeta, esFueraDeVentana, dentroDeVentana, avisarSiTokenMalo } from "./whatsappMeta";

/** Mensajes recibidos durante un corte: se contestan si tienen menos de esto. */
const RESPONDER_RECIBIDOS_SIN_CONEXION_MS = 30 * 60_000;
/** Espera antes de contestar, por si el cliente manda varios mensajes seguidos. */
const ESPERA_AGRUPAR_MS = 4_000;
/** Si Claude falla, un segundo intento pasado este tiempo. */
const REINTENTO_CLAUDE_MS = 20_000;

const ETIQUETA_ADJUNTO = /^\[(imagen|vídeo|audio|documento|sticker|ubicación|contacto)\]$/;

function esperar(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function esDuplicado(err: any): boolean {
  return err?.code === "ER_DUP_ENTRY" || err?.cause?.code === "ER_DUP_ENTRY";
}

/**
 * Mensaje de un cliente (llega por la API oficial): se guarda,
 * se apunta el cliente y, si toca, contesta la IA.
 */
export async function atenderMensajeCliente(m: { jid: string; telefono: string | null; nombre: string; body: string; waId?: string }) {
  const { jid, telefono, nombre, body } = m;
  const conversation = await getOrCreateConversation(jid, nombre, telefono ?? undefined);
  let mensajeId: number | null;
  try {
    mensajeId = await saveMessage(conversation.id, "inbound", body, m.waId);
  } catch (err) {
    if (esDuplicado(err)) return; // ya recibido y atendido antes
    throw err;
  }
  await updateConversationPreview(conversation.id, body, true);

  // Al directorio de clientes solo con un teléfono de verdad (no el número
  // interno «@lid» de WhatsApp, que no sirve para las campañas).
  if (telefono) await createClientIfNotExists({ name: nombre, phone: telefono });

  // Un audio, una foto sin texto…: lo atiende una persona desde el panel.
  if (ETIQUETA_ADJUNTO.test(body)) return;

  encolarRespuesta(conversation.jid ?? jid, conversation.id, mensajeId, body);
}

/* ── Canal de envío: API oficial de Meta ── */

/** ¿Hay por dónde enviar ahora mismo? (solo la API oficial, activada). */
function canalConectado(): boolean {
  return usarMetaCache();
}

/** Teléfono al que escribir por la API oficial para un chat (los «@lid» no son teléfonos). */
async function telefonoParaEnviar(jid: string): Promise<string> {
  if (jid.endsWith("@s.whatsapp.net")) return jid.split("@")[0];
  const conv = await getConversationByJid(jid);
  if (conv?.phone) return conv.phone;
  throw new Error("Este chat no tiene teléfono: no se le puede escribir por la API oficial");
}

/**
 * Envía un texto por el canal activo. Devuelve el identificador del mensaje.
 * Con la API oficial y `comprobarVentana`, falla si el cliente no ha escrito en
 * las últimas 24 h (Meta aceptaría el envío pero no lo entregaría).
 */
async function enviarTextoCanal(jid: string, texto: string, opciones: { comprobarVentana?: boolean } = {}): Promise<string> {
  if (!(await usarMeta())) throw new Error("WhatsApp no está conectado: falta activar la API oficial de Meta");
  const telefono = await telefonoParaEnviar(jid);
  if (opciones.comprobarVentana && !(await dentroDeVentana(telefono))) {
    const err: any = new Error("fuera de las 24 horas");
    err.codigo = 131047;
    throw err;
  }
  try {
    return await enviarTextoMeta(telefono, texto);
  } catch (err) {
    await avisarSiTokenMalo(err).catch(() => undefined);
    throw err;
  }
}

/* Una respuesta de la IA a la vez por conversación. */
const colaPorChat = new Map<string, Promise<void>>();
/** Intentos de contestar a cada mensaje del cliente (para el repaso de respuestas perdidas). */
const intentosPorMensaje = new Map<number, number>();
/** Tope de respuestas de la IA por conversación y día (evita un gasto sin límite). */
const MAX_RESPUESTAS_IA_DIA = 40;
const topeAvisado = new Set<string>();

function encolarRespuesta(jid: string, conversationId: number, mensajeId: number | null, body: string) {
  if (mensajeId != null) intentosPorMensaje.set(mensajeId, (intentosPorMensaje.get(mensajeId) ?? 0) + 1);
  const anterior = colaPorChat.get(jid) ?? Promise.resolve();
  const siguiente: Promise<void> = anterior
    .then(() => responderConIA(jid, conversationId, mensajeId, body))
    .catch((err) => console.error(`[WhatsApp] La IA no ha podido contestar en ${jid}:`, err))
    .finally(() => {
      if (colaPorChat.get(jid) === siguiente) colaPorChat.delete(jid);
    });
  colaPorChat.set(jid, siguiente);
}

/**
 * Repaso de respuestas perdidas (un despliegue durante la espera, Claude caído,
 * WhatsApp desconectado al enviar): los mensajes de los últimos 30 minutos que
 * siguen sin respuesta se vuelven a poner en cola, como mucho 2 veces cada uno;
 * si aun así no salen, se avisa al dueño.
 */
const avisadosSinRespuesta = new Set<number>();
export async function repasarMensajesSinRespuesta(): Promise<void> {
  await usarMeta().catch(() => false);
  if (!canalConectado()) return;
  const pendientes = await mensajesSinRespuesta(60_000, RESPONDER_RECIBIDOS_SIN_CONEXION_MS);
  for (const p of pendientes) {
    if (colaPorChat.has(p.jid)) continue;
    const intentos = intentosPorMensaje.get(p.mensajeId) ?? 0;
    if (intentos < 2) {
      encolarRespuesta(p.jid, p.conversationId, p.mensajeId, p.body);
      continue;
    }
    if (avisadosSinRespuesta.has(p.mensajeId)) continue;
    // Si la IA está en pausa o apagada, no es un fallo: lo lleva una persona.
    const conv = await getConversationByJid(p.jid);
    if (!conv || !conv.aiEnabled || !(await getAiGlobalEnabled()) || iaEnPausa(conv.aiPausedUntil)) continue;
    if ((await respuestasIAHoy(p.conversationId)) >= MAX_RESPUESTAS_IA_DIA) continue;
    avisadosSinRespuesta.add(p.mensajeId);
    await avisarDueno("Un mensaje de WhatsApp se ha quedado sin respuesta", [
      `FlavIA no ha podido contestar a ${conv.phone ?? p.jid.split("@")[0]}: «${p.body.slice(0, 200)}».`,
      "Contesta tú desde el panel → WhatsApp o desde el móvil.",
    ]).catch(() => false);
  }
}

/** ¿Sigue siendo este el último mensaje del cliente y puede contestar la IA? */
async function puedeContestar(jid: string, conversationId: number, mensajeId: number | null): Promise<boolean> {
  // Si el cliente ha escrito algo después, contesta el turno de ese último
  // mensaje (Claude ve todos juntos en el historial): una sola respuesta.
  if (mensajeId != null) {
    const ultimo = await getLastInboundMessageId(conversationId);
    if (ultimo != null && ultimo !== mensajeId) return false;
  }
  const conv = await getConversationByJid(jid);
  if (!conv || !conv.aiEnabled || !(await getAiGlobalEnabled())) return false;
  if (iaEnPausa(conv.aiPausedUntil)) {
    console.log(`[WhatsApp] IA en pausa en ${conv.phone ?? jid}: ha contestado una persona hace menos de ${MINUTOS_PAUSA_HUMANA} min`);
    return false;
  }
  return true;
}

async function responderConIA(jid: string, conversationId: number, mensajeId: number | null, body: string) {
  await esperar(ESPERA_AGRUPAR_MS);
  if (!(await puedeContestar(jid, conversationId, mensajeId))) return;
  if ((await respuestasIAHoy(conversationId)) >= MAX_RESPUESTAS_IA_DIA) {
    console.warn(`[WhatsApp] Tope de ${MAX_RESPUESTAS_IA_DIA} respuestas de la IA hoy en ${jid}: contesta una persona`);
    const claveTope = `${conversationId}|${new Date().toISOString().slice(0, 10)}`;
    if (!topeAvisado.has(claveTope)) {
      if (topeAvisado.size > 500) topeAvisado.clear();
      topeAvisado.add(claveTope);
      await avisarDueno("FlavIA ha dejado de contestar en un chat", [
        `La conversación ${jid.split("@")[0]} ha llegado hoy a ${MAX_RESPUESTAS_IA_DIA} respuestas de la IA y FlavIA deja de contestar ahí hasta mañana.`,
        "Míralo en el panel → WhatsApp y contesta tú si hace falta.",
      ]).catch(() => false);
    }
    return;
  }

  let respuesta: RespuestaIA;
  try {
    respuesta = await generateReply(conversationId, body);
  } catch (err) {
    console.error(`[WhatsApp] Claude ha fallado en ${jid}, se reintenta en ${REINTENTO_CLAUDE_MS / 1000} s:`, err);
    await esperar(REINTENTO_CLAUDE_MS);
    if (!(await puedeContestar(jid, conversationId, mensajeId))) return;
    respuesta = await generateReply(conversationId, body);
  }
  const reply = respuesta.texto;
  // Reserva preparada en ESTE turno: si el mensaje con su enlace no llega a
  // salir (por lo que sea, también un error), sus días se sueltan.
  const reservaNueva = respuesta.reserva?.nueva ? respuesta.reserva : null;
  let enviado = false;
  try {
    // Mientras Claude pensaba pudo contestar una persona o escribir otra vez el cliente.
    // Con una reserva preparada el enlace se manda igual si el cliente ha seguido
    // escribiendo (lo ve el turno siguiente), pero no si ha intervenido una persona.
    if (!(await puedeContestar(jid, conversationId, respuesta.reserva ? null : mensajeId))) {
      console.log(`[WhatsApp] Respuesta de la IA descartada en ${jid}: la conversación ha seguido`);
      return;
    }
    // Se envía con la conexión ACTUAL (puede haberse reconectado mientras tanto).
    let messageId: string;
    try {
      messageId = await enviarTextoCanal(jid, reply);
    } catch (err: any) {
      console.warn(`[WhatsApp] Respuesta de la IA sin enviar en ${jid}:`, err?.message ?? err);
      return;
    }
    enviado = true;
    await saveMessage(conversationId, "outbound_ai", reply, messageId);
    await updateConversationPreview(conversationId, reply, false);
  } finally {
    if (reservaNueva && !enviado) await cancelarReservaPendiente(reservaNueva.codigo).catch(() => undefined);
  }
}

/**
 * Mensaje escrito por una persona desde la app del móvil: se guarda como «manual» y la IA se calla en ese chat.
 */
export async function registrarMensajeHumano(m: { jid: string; telefono: string | null; texto: string; waId?: string }) {
  if (m.waId && (await existsMessageWithWaId(m.waId))) return;
  const conversation = await getOrCreateConversation(m.jid, undefined, m.telefono ?? undefined);
  await pauseConversationAi(conversation.id, MINUTOS_PAUSA_HUMANA);
  if (conversation.phone) await pausarIAPorTelefono(conversation.phone, MINUTOS_PAUSA_HUMANA).catch(() => undefined);
  try {
    await saveMessage(conversation.id, "outbound_manual", m.texto, m.waId);
  } catch (err) {
    if (!esDuplicado(err)) throw err;
  }
  await updateConversationPreview(conversation.id, m.texto, false);
  console.log(`[WhatsApp] Respuesta manual desde el móvil en ${conversation.phone ?? m.jid}: IA en pausa ${MINUTOS_PAUSA_HUMANA} min`);
}

/** Send a manual message from the /admin panel */
export async function sendManualMessage(jid: string, text: string): Promise<string> {
  try {
    return await enviarTextoCanal(jid, text, { comprobarVentana: true });
  } catch (err: any) {
    if (esFueraDeVentana(err)) {
      throw new Error("Han pasado más de 24 horas desde el último mensaje del cliente: WhatsApp solo deja escribirle con una plantilla aprobada.");
    }
    throw err;
  }
}

/**
 * Envía un WhatsApp desde el número de la villa (avisos internos, p. ej. una
 * reserva nueva al dueño). Devuelve false si WhatsApp no está conectado o
 * falla el envío; nunca lanza.
 */
export async function enviarAvisoWhatsapp(
  telefono: string,
  texto: string,
  opciones: { guardarEnChat?: boolean } = {}
): Promise<boolean> {
  const tel = telefono.replace(/\D/g, "");
  let messageId: string;
  try {
    messageId = await enviarTextoCanal(`${tel}@s.whatsapp.net`, texto, { comprobarVentana: true });
  } catch (err: any) {
    // Fuera de las 24 h: hasta tener plantillas aprobadas, ese aviso va solo por correo.
    console.error("[Avisos] No se ha podido enviar el WhatsApp:", err?.message ?? err);
    return false;
  }
  // El vale de la reserva queda en la conversación del cliente: así FlavIA y
  // el panel ven que ya se le ha confirmado.
  if (opciones.guardarEnChat) {
    try {
      const conv = (await getConversationByPhone(tel)) ?? (await getOrCreateConversation(`${tel}@s.whatsapp.net`, undefined, tel));
      if (conv) {
        await saveMessage(conv.id, "outbound_ai", texto, messageId);
        await updateConversationPreview(conv.id, texto, false);
      }
    } catch (err) {
      console.error("[Avisos] WhatsApp enviado pero no guardado en la conversación:", err);
    }
  }
  return true;
}

/**
 * Mensaje de prueba de una campaña. Con la API oficial, los mensajes a quien no ha
 * escrito en 24 horas necesitan plantillas aprobadas por Meta (aún no montadas).
 */
export async function sendTestMessage(_phone: string, _text: string, _imageUrl?: string): Promise<void> {
  throw new Error("Las campañas saldrán con plantillas aprobadas por Meta (aún no están listas).");
}

/**
 * Campañas: con la API oficial tienen que salir con plantillas aprobadas por Meta
 * (aún no montadas). Mientras tanto se quedan en espera, sin perder nada.
 */
export function startCampaignProcessor() {
  console.log("[Campaign] En espera: las campañas saldrán con plantillas aprobadas por Meta");
}

/** Estado para el panel (sustituye al de la conexión por QR). */
export async function estadoCanal() {
  const activo = await usarMeta().catch(() => false);
  return { status: activo ? ("open" as const) : ("disconnected" as const), canal: "meta" as const };
}
