// server/claude.service.ts
// FlavIA, la asistente virtual de Villa Campito por WhatsApp (Claude con
// herramientas: precio y disponibilidad reales y reserva con enlace de pago).
//
// Caché de Anthropic: las herramientas, el prompt, la base de conocimiento y las
// instrucciones de reserva van marcadas como cacheables (son fijas); la fecha
// de hoy, la disponibilidad y la conversación no.

import Anthropic from "@anthropic-ai/sdk";
import {
  getVillaPrompt,
  getVillaKnowledge,
  getMessagesForClaude,
  getConversationById,
  iaContestoHacePoco,
} from "./whatsapp.db";
import { getAllOccupiedDates } from "./db";
import { fechasOcupadasFuturas, hoyEnMadrid, prepararHistorialClaude, type MensajeClaude } from "./whatsappUtil";
import {
  HERRAMIENTAS,
  INSTRUCCIONES_AGENTE,
  conPresentacion,
  consultarFechas,
  textoCalendario,
  condicionesAceptadasEnHistorial,
  datosCrearReserva,
  lineaEnlacePago,
  type Entrada,
} from "./agenteReservas";
import { contextoCalendario, crearReservaYPago, cancelarReservaPendiente, ErrorReserva } from "./reservas";
import { stripeConfigurado } from "./stripe";
import { sumarDias } from "../shared/tarifas";
import { avisarSolicitudReservaWhatsapp } from "./avisosReserva";

const client = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
  // Por WhatsApp una respuesta que tarda minutos ya no sirve.
  timeout: 45_000,
  maxRetries: 2,
});

const MODEL = "claude-sonnet-4-6";
const MAX_TOKENS = 1024;
/** How many recent messages to include as context for Claude */
const CONTEXT_MESSAGES = 20;
/** Vueltas de herramientas como mucho en un mismo mensaje. */
const MAX_VUELTAS = 6;

/** Reserva preparada en este turno (para mandar el enlace o soltarla si no sale). */
export type ReservaDelTurno = { codigo: string; url: string; importe: number };

export type RespuestaIA = { texto: string; reserva: ReservaDelTurno | null };

/**
 * Build the availability section dynamically so Claude always has
 * up-to-date occupied dates when answering booking questions.
 */
async function buildAvailabilitySection(): Promise<string> {
  const hoy = hoyEnMadrid();
  const cabecera = `## Fecha de hoy\nHoy es ${hoy.texto} (${hoy.iso}), hora de España.`;
  const dates = fechasOcupadasFuturas(await getAllOccupiedDates(), hoy.iso);
  const nota = "Para el precio y la disponibilidad de unas fechas usa siempre las herramientas (cuentan también los días apartados por pagos en curso).";
  if (!dates.length) {
    return `\n\n${cabecera}\n\n## Disponibilidad\nNo hay fechas bloqueadas a mano. ${nota}`;
  }
  const list = dates.map((d) => `- ${d}`).join("\n");
  return `\n\n${cabecera}\n\n## Fechas ocupadas (no disponibles)\n${list}\n${nota}`;
}

type Turno = {
  conversationId: number;
  telefono: string | null;
  historial: MensajeClaude[];
  reserva: ReservaDelTurno | null;
  avisoEnviado: boolean;
};

/** Ejecuta una herramienta y devuelve el texto para la IA (con is_error si falla). */
async function ejecutarHerramienta(nombre: string, input: Entrada, turno: Turno): Promise<{ texto: string; error: boolean }> {
  try {
    switch (nombre) {
      case "consultar_fechas":
        return { texto: consultarFechas(input, await contextoCalendario()), error: false };
      case "ver_calendario":
        return { texto: textoCalendario(input.desde, input.hasta, await contextoCalendario()), error: false };
      case "crear_reserva":
        return await crearReserva(input, turno);
      default:
        return { texto: `Herramienta desconocida: ${nombre}`, error: true };
    }
  } catch (err) {
    console.error(`[FlavIA] Error en la herramienta ${nombre}:`, err);
    return { texto: "No se ha podido consultar ahora mismo. Ofrece la web o que le escriba el propietario.", error: true };
  }
}

async function crearReserva(input: Entrada, turno: Turno): Promise<{ texto: string; error: boolean }> {
  if (turno.reserva) return { texto: "Ya has preparado una reserva en este mensaje: no prepares otra.", error: true };
  if (!condicionesAceptadasEnHistorial(turno.historial)) {
    return {
      texto:
        "Todavía no puedes crear la reserva: antes manda al cliente el resumen (fechas con horas, personas, importe, que la reserva es firme y sin devolución y el enlace a las normas) y espera a que conteste que lo confirma.",
      error: true,
    };
  }
  const d = datosCrearReserva(input, turno.telefono);
  if ("error" in d) return { texto: d.error, error: true };

  if (!stripeConfigurado()) {
    if (!turno.avisoEnviado) {
      turno.avisoEnviado = true;
      await avisarSolicitudReservaWhatsapp({
        nombre: d.nombre,
        telefono: d.telefono,
        email: d.email,
        personas: d.personas,
        entrada: d.primerDia,
        salida: sumarDias(d.ultimoDia, 1),
        importe: d.importeVisto,
        motivo: "El pago online aún no está activo: escríbele para cerrar la reserva.",
      }).catch((err) => console.error("[FlavIA] No se ha podido avisar al dueño:", err));
    }
    return {
      texto:
        "El pago online aún no está activo. Ya he avisado al propietario con todos sus datos: dile que le escribirá en breve para cerrar la reserva y el pago. Los días NO quedan bloqueados hasta entonces.",
      error: false,
    };
  }

  try {
    const r = await crearReservaYPago({
      primerDia: d.primerDia,
      ultimoDia: d.ultimoDia,
      nombre: d.nombre,
      telefono: d.telefono,
      email: d.email,
      personas: d.personas,
      aceptaNormas: true,
      importeVisto: d.importeVisto,
    });
    turno.reserva = { codigo: r.codigo, url: r.url, importe: d.importeVisto };
    console.log(`[FlavIA] Reserva preparada por WhatsApp para +${d.telefono}: ${d.primerDia} a ${d.ultimoDia}, ${d.importeVisto} €`);
    return {
      texto:
        "Reserva preparada y enlace de pago creado. El enlace se añade solo al final de tu mensaje: NO lo escribas. Dile que tiene 30 minutos para pagar con tarjeta, que al pagar los días quedan bloqueados a su nombre y le llega la confirmación por WhatsApp y correo, y que aún no está reservada hasta que pague.",
      error: false,
    };
  } catch (err) {
    if (err instanceof ErrorReserva) return { texto: `No se ha podido preparar la reserva: ${err.message}`, error: true };
    throw err;
  }
}

/**
 * Genera la respuesta de FlavIA a un mensaje de WhatsApp. Si en el turno se ha
 * preparado una reserva, el enlace de pago va al final del texto y la reserva
 * se devuelve para que quien envía pueda soltarla si el mensaje no sale.
 */
export async function generateReply(conversationId: number, incomingText: string): Promise<RespuestaIA> {
  const [systemPrompt, knowledge, availability, history, conversacion, yaSePresento] = await Promise.all([
    getVillaPrompt(),
    getVillaKnowledge(),
    buildAvailabilitySection(),
    getMessagesForClaude(conversationId, CONTEXT_MESSAGES),
    getConversationById(conversationId),
    iaContestoHacePoco(conversationId),
  ]);

  // Últimos mensajes de la conversación; el que se contesta ya suele estar
  // guardado como último mensaje del cliente y no se repite.
  const historial = prepararHistorialClaude(history, incomingText);
  const messages: Anthropic.MessageParam[] = historial.map((m) => ({ role: m.role, content: m.content }));

  // cache_control lo admite la API aunque los tipos de esta versión del SDK
  // no lo recojan. Un bloque vacío lo rechaza la API: se quitan.
  const system = [
    { type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } },
    { type: "text", text: knowledge, cache_control: { type: "ephemeral" } },
    { type: "text", text: INSTRUCCIONES_AGENTE, cache_control: { type: "ephemeral" } },
    // La fecha y la disponibilidad cambian: sin caché.
    { type: "text", text: availability },
  ].filter((b) => b.text && b.text.trim()) as unknown as Anthropic.TextBlockParam[];
  const tools = HERRAMIENTAS.map((t, i) =>
    i === HERRAMIENTAS.length - 1 ? ({ ...t, cache_control: { type: "ephemeral" } } as unknown as Anthropic.Tool) : t
  );

  const turno: Turno = {
    conversationId,
    telefono: conversacion?.phone ?? null,
    historial,
    reserva: null,
    avisoEnviado: false,
  };

  try {
    let textoFinal = "";
    for (let vuelta = 0; ; vuelta++) {
      if (vuelta >= MAX_VUELTAS) throw new Error("FlavIA ha usado demasiadas herramientas en un mensaje");
      const response = await client.messages.create({ model: MODEL, max_tokens: MAX_TOKENS, system, tools, messages });

      if (response.stop_reason === "tool_use") {
        messages.push({ role: "assistant", content: response.content });
        const resultados: Anthropic.ToolResultBlockParam[] = [];
        for (const b of response.content) {
          if (b.type !== "tool_use") continue;
          const r = await ejecutarHerramienta(b.name, (b.input ?? {}) as Entrada, turno);
          resultados.push({ type: "tool_result", tool_use_id: b.id, content: r.texto, ...(r.error ? { is_error: true } : {}) });
        }
        messages.push({ role: "user", content: resultados });
        continue;
      }

      textoFinal = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      if (response.stop_reason === "max_tokens") console.warn("[Claude] La respuesta se ha cortado por longitud");
      if (!textoFinal && !turno.reserva) {
        throw new Error(`Claude no ha devuelto texto (stop_reason: ${response.stop_reason})`);
      }
      break;
    }

    let texto = textoFinal;
    if (turno.reserva) {
      // El enlace lo pone el servidor: el modelo podría recortarlo o inventarlo.
      texto = texto.replace(/https?:\/\/checkout\.stripe\.com\S*/g, "").trim();
      if (!texto) texto = "Te he preparado la reserva. Tienes 30 minutos para pagar con tarjeta; al pagar, los días quedan bloqueados a tu nombre y te llega la confirmación por WhatsApp y por correo.";
      texto = `${texto}\n\n${lineaEnlacePago(turno.reserva.url, turno.reserva.importe)}`;
    }
    if (!yaSePresento) texto = conPresentacion(texto);
    return { texto, reserva: turno.reserva };
  } catch (err) {
    // Si se llegó a preparar una reserva y el mensaje no va a salir, se sueltan sus días.
    if (turno.reserva) await cancelarReservaPendiente(turno.reserva.codigo).catch(() => undefined);
    throw err;
  }
}
