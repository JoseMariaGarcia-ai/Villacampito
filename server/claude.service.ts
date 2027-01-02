// server/claude.service.ts
// FlavIA, la asistente virtual de Villa Campito por WhatsApp (Claude con
// herramientas: precio y disponibilidad reales y reserva con enlace de pago).
//
// Caché de Anthropic: las herramientas, el prompt, la base de conocimiento y las
// instrucciones de reserva van marcadas como cacheables (son fijas); la fecha
// de hoy, la disponibilidad y la conversación no.
import { textoPuente, listaDeDias, fechaLarga, obligatoriosDelPuente } from "../shared/tarifas";

import Anthropic from "@anthropic-ai/sdk";
import {
  getVillaPrompt,
  getVillaKnowledge,
  getMessagesForClaude,
  getConversationById,
  iaContestoHacePoco,
  textoDelClienteParaIA,
} from "./whatsapp.db";
import { fechasOcupadasFuturas, hoyEnMadrid, prepararHistorialClaude, type MensajeClaude } from "./whatsappUtil";
import {
  HERRAMIENTAS,
  INSTRUCCIONES_AGENTE,
  conPresentacion,
  consultarFechas,
  textoCalendario,
  faltaEnElResumen,
  PREFIJO_PROPIETARIO,
  seccionReservasCliente,
  datosCrearReserva,
  lineaEnlacePago,
  quitarEnlacesDePago,
  type Entrada,
} from "./agenteReservas";
import { contextoCalendario, cotizarEnServidor, diasOcupadosFijos, crearReservaYPago, cancelarReservaPendiente, reservasDelTelefono, reservasDeLaConversacion, ErrorReserva, type ReservaDelCliente } from "./reservas";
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
const MAX_TOKENS = 2048;
/** How many recent messages to include as context for Claude */
const CONTEXT_MESSAGES = 20;
/** Vueltas de herramientas como mucho en un mismo mensaje. */
const MAX_VUELTAS = 8;
/** Solicitudes ya avisadas al dueño sin pago online (teléfono y fechas → hora), para no repetir. */
const solicitudesAvisadas = new Map<string, number>();

/** Reserva preparada en este turno (para mandar el enlace o soltarla si no sale). */
/** `nueva`: creada en este turno (si su mensaje no sale, se suelta); si no, es un pago abierto que se reenvía. */
export type ReservaDelTurno = { codigo: string; url: string; importe: number; nueva: boolean };

export type RespuestaIA = { texto: string; reserva: ReservaDelTurno | null };

/**
 * Build the availability section dynamically so Claude always has
 * up-to-date occupied dates when answering booking questions.
 */
/**
 * Puentes y eventos con su precio (del panel): FlavIA los conoce sin tener que
 * consultar; para unas fechas concretas, igualmente usa las herramientas.
 */
export async function seccionEventos(): Promise<string> {
  const hoy = hoyEnMadrid().iso;
  const { listarPuentes, listarFechasEspeciales, listarAjustes } = await import("./reservas");
  const [puentes, especiales, ajustes] = await Promise.all([listarPuentes(hoy), listarFechasEspeciales(), listarAjustes(hoy)]);
  const precio = new Map(ajustes.map((a) => [a.fecha, a]));
  const mapa = new Map(ajustes.map((a) => [a.fecha, { precio: a.precio, minimo: a.minimo, incluir: a.incluir ?? null }]));
  const lineas: string[] = puentes.map(
    (p) => `- ${textoPuente(p, obligatoriosDelPuente(p, mapa))} Fuera del puente, cada noche a su precio normal.`
  );
  // Fechas especiales con precio puesto a mano (p. ej. MotoGP), agrupadas por motivo.
  const porMotivo = new Map<string, string[]>();
  for (const e of especiales) {
    if (e.fecha < hoy || puentes.some((p) => e.fecha >= p.desde && e.fecha <= p.hasta)) continue;
    const a = precio.get(e.fecha);
    const txt = a?.precio != null ? `${fechaLarga(e.fecha).replace(/ de \d{4}$/, "")} ${a.precio} €` : `${fechaLarga(e.fecha).replace(/ de \d{4}$/, "")} (precio a consultar)`;
    const motivo = e.motivo || "Fecha especial";
    porMotivo.set(motivo, [...(porMotivo.get(motivo) ?? []), txt]);
    const inc = a?.incluir?.filter((d) => d !== e.fecha);
    if (inc?.length && !porMotivo.get(motivo)!.some((t) => t.startsWith("obligatorio"))) {
      porMotivo.get(motivo)!.push(`obligatorio incluir ${listaDeDias(a!.incluir!)}`);
    }
  }
  porMotivo.forEach((dias, motivo) => lineas.push(`- ${motivo}: ${dias.join("; ")}.`));
  if (!lineas.length) return "";
  return `\n\n## Puentes, eventos y fechas especiales (precios del panel)\n${lineas.join("\n")}\nPara dar el precio de unas fechas concretas usa igualmente consultar_fechas.`;
}

async function buildAvailabilitySection(): Promise<string> {
  const hoy = hoyEnMadrid();
  const cabecera = `## Fecha de hoy\nHoy es ${hoy.texto} (${hoy.iso}), hora de España.`;
  const dates = fechasOcupadasFuturas(await diasOcupadosFijos(), hoy.iso);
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
  reservasCliente: ReservaDelCliente[];
  /** Herramientas de precios o calendario usadas en este turno. */
  consultas: number;
  /** Texto de lo que han devuelto las herramientas en este turno (importes ya respaldados). */
  resultados: string;
};

/** Ejecuta una herramienta y devuelve el texto para la IA (con is_error si falla). */
async function ejecutarHerramienta(nombre: string, input: Entrada, turno: Turno): Promise<{ texto: string; error: boolean }> {
  try {
    switch (nombre) {
      case "consultar_fechas":
        turno.consultas++;
        return { texto: consultarFechas(input, await contextoCalendario(turno.telefono)), error: false };
      case "ver_calendario":
        turno.consultas++;
        return { texto: textoCalendario(input.desde, input.hasta, await contextoCalendario(turno.telefono)), error: false };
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
  const d = datosCrearReserva(input, turno.telefono);
  if ("error" in d) return { texto: d.error, error: true };
  const salida = sumarDias(d.ultimoDia, 1);

  // Pide otra vez el enlace de un pago que sigue abierto: se reenvía el mismo.
  const abierta = turno.reservasCliente.find(
    (r) => r.estado === "pendiente" && r.urlPago && r.entrada === d.primerDia && r.salida === salida && Math.round(r.importe * 100) === Math.round(d.importeVisto * 100)
  );
  if (abierta?.urlPago) {
    turno.reserva = { codigo: "", url: abierta.urlPago, importe: abierta.importe, nueva: false };
    return {
      texto: `Ese pago (${abierta.localizador}) sigue abierto: se le reenvía el mismo enlace, que el sistema añade al final de tu mensaje. NO lo escribas.`,
      error: false,
    };
  }

  const falta = faltaEnElResumen(turno.historial, { primerDia: d.primerDia, ultimoDia: d.ultimoDia, importe: d.importeVisto, personas: d.personas });
  if (falta) {
    return {
      texto: `Todavía no puedes crear la reserva: ${falta}. Tu ÚLTIMO mensaje tiene que ser el resumen de ESTA reserva (día y mes de entrada y de salida con sus horas, personas, el importe exacto, que la reserva es firme y no hay devolución y el enlace a las normas) y el cliente tiene que contestar que lo confirma. Mándale ahora ese resumen completo.`,
      error: true,
    };
  }
  // El teléfono que dicta el cliente es solo un dato de la reserva: nunca pasa a ser
  // el de la conversación (podría ser de otra persona y daría acceso a sus reservas).

  if (!stripeConfigurado()) {
    // Se comprueba antes, para no avisar al dueño de fechas ocupadas o de un precio que no es.
    const cot = await cotizarEnServidor(d.primerDia, d.ultimoDia, d.telefono);
    if (cot.tipo !== "precio") return { texto: `No se puede reservar así: ${cot.motivo}`, error: true };
    if (Math.round(cot.importe * 100) !== Math.round(d.importeVisto * 100)) {
      return { texto: `El precio real de esas fechas es ${cot.importe} €: corrige el resumen y vuelve a pedir confirmación.`, error: true };
    }
    const clave = `${d.telefono}|${d.primerDia}|${d.ultimoDia}`;
    const ahora = Date.now();
    solicitudesAvisadas.forEach((t, k) => {
      if (ahora - t > 60 * 60_000) solicitudesAvisadas.delete(k);
    });
    if (!solicitudesAvisadas.has(clave)) {
      const avisado = await avisarSolicitudReservaWhatsapp({
        nombre: d.nombre,
        telefono: d.telefono,
        email: d.email,
        personas: d.personas,
        entrada: d.primerDia,
        salida,
        importe: d.importeVisto,
        motivo: "El pago online aún no está activo: escríbele para cerrar la reserva.",
      }).catch((err) => {
        console.error("[FlavIA] No se ha podido avisar al dueño:", err);
        return false;
      });
      if (!avisado) {
        return {
          texto:
            "El pago online aún no está activo y ahora mismo no se ha podido avisar al propietario. Dile que has tomado nota y que el propietario le escribirá para cerrar la reserva; los días NO quedan bloqueados hasta entonces.",
          error: true,
        };
      }
      solicitudesAvisadas.set(clave, ahora);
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
      // El teléfono del propio WhatsApp: puede cerrar sus pagos abiertos anteriores.
      telefonoVerificado: !!turno.telefono && turno.telefono === d.telefono,
      // Así FlavIA ve en esta conversación las reservas que ha preparado en ella.
      conversacionWa: turno.conversationId,
    });
    turno.reserva = { codigo: r.codigo, url: r.url, importe: d.importeVisto, nueva: true };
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

/** Importes en euros del texto («1.500 €», «480 euros»). */
function importesEnTexto(t: string): number[] {
  const out: number[] = [];
  const re = /(?<!\d)(\d{1,3}(?:[.\u00a0]\d{3}|\s\d{3}(?!\d))+|\d+)(?:,(\d{1,2}))?\s*(?:€|euros?)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    // La fianza no es un precio de estancia (sale de la información de la casa).
    const alrededor = t.slice(Math.max(0, m.index - 25), m.index + m[0].length + 15).toLowerCase();
    if (alrededor.includes("fianza")) continue;
    out.push(Number(m[1].replace(/[.\s\u00a0]/g, "")) + (m[2] ? Number(`0.${m[2]}`) : 0));
  }
  return out;
}

/** ¿El texto da algún importe que no salía ya en la conversación? */
export function precioSinRespaldo(texto: string, historial: Array<{ role: string; content: string }>, respaldo = ""): boolean {
  const nuevos = importesEnTexto(texto);
  if (!nuevos.length) return false;
  const yaDichos = new Set([
    ...historial.filter((m) => m.role === "assistant").flatMap((m) => importesEnTexto(m.content)),
    ...importesEnTexto(respaldo),
  ]);
  return nuevos.some((n) => !yaDichos.has(n));
}

/**
 * Genera la respuesta de FlavIA a un mensaje de WhatsApp. Si en el turno se ha
 * preparado una reserva, el enlace de pago va al final del texto y la reserva
 * se devuelve para que quien envía pueda soltarla si el mensaje no sale.
 */
export async function generateReply(conversationId: number, incomingText: string): Promise<RespuestaIA> {
  const conversacion = await getConversationById(conversationId);
  const telefono = conversacion?.phone ?? null;
  const [systemPrompt, knowledge, availability, history, yaSePresento, reservasCliente, eventos] = await Promise.all([
    getVillaPrompt(),
    getVillaKnowledge(),
    buildAvailabilitySection(),
    getMessagesForClaude(conversationId, CONTEXT_MESSAGES),
    iaContestoHacePoco(conversationId),
    // Las del teléfono del propio WhatsApp o, si el chat no lo da, las preparadas en
    // esta conversación. Si Stripe tarda, se contesta sin esa sección.
    Promise.race([
      telefono ? reservasDelTelefono(telefono) : reservasDeLaConversacion(conversationId),
      new Promise<ReservaDelCliente[]>((r) => setTimeout(() => r([]), 6000)),
    ]).catch((err) => {
      console.error("[FlavIA] No se han podido leer las reservas del cliente:", err);
      return [] as ReservaDelCliente[];
    }),
    seccionEventos().catch((err) => {
      console.error("[FlavIA] No se han podido leer los puentes y eventos:", err);
      return "";
    }),
  ]);

  // Últimos mensajes de la conversación; el que se contesta ya suele estar
  // guardado como último mensaje del cliente y no se repite.
  const historial = prepararHistorialClaude(history, textoDelClienteParaIA(incomingText));
  const messages: Anthropic.MessageParam[] = historial.map((m) => ({ role: m.role, content: m.content }));

  // cache_control lo admite la API aunque los tipos de esta versión del SDK
  // no lo recojan. Un bloque vacío lo rechaza la API: se quitan.
  const system = [
    { type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } },
    { type: "text", text: knowledge, cache_control: { type: "ephemeral" } },
    { type: "text", text: INSTRUCCIONES_AGENTE, cache_control: { type: "ephemeral" } },
    // La fecha, la disponibilidad y las reservas del cliente cambian: sin caché.
    { type: "text", text: availability + eventos + seccionReservasCliente(reservasCliente) },
  ].filter((b) => b.text && b.text.trim()) as unknown as Anthropic.TextBlockParam[];
  const tools = HERRAMIENTAS.map((t, i) =>
    i === HERRAMIENTAS.length - 1 ? ({ ...t, cache_control: { type: "ephemeral" } } as unknown as Anthropic.Tool) : t
  );

  const turno: Turno = { conversationId, telefono, historial, reserva: null, reservasCliente, consultas: 0, resultados: "" };
  const soltarSiNueva = async () => {
    if (turno.reserva?.nueva) await cancelarReservaPendiente(turno.reserva.codigo).catch(() => undefined);
  };

  try {
    let textoFinal = "";
    let forzarTexto = false;
    let avisoPrecio = false;
    for (let vuelta = 0; vuelta < MAX_VUELTAS; vuelta++) {
      // En la última vuelta (o tras cortarse a mitad de una herramienta) se le obliga a contestar con texto.
      const ultima = forzarTexto || vuelta === MAX_VUELTAS - 1;
      const response = await client.messages.create({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        system,
        tools,
        messages,
        ...(ultima ? { tool_choice: { type: "none" } as unknown as Anthropic.MessageCreateParams["tool_choice"] } : {}),
      });

      const llamadas = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      if (response.stop_reason === "max_tokens" && llamadas.length) {
        // Herramienta cortada: no se ejecuta; se repite pidiendo solo texto.
        if (ultima) throw new Error("Respuesta cortada a mitad de una herramienta");
        forzarTexto = true;
        continue;
      }
      if (response.stop_reason === "tool_use" && llamadas.length) {
        messages.push({ role: "assistant", content: response.content });
        const resultados: Anthropic.ToolResultBlockParam[] = [];
        for (const b of llamadas) {
          const r = await ejecutarHerramienta(b.name, (b.input ?? {}) as Entrada, turno);
          turno.resultados += `\n${r.texto}`;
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
      // Un precio sin haber consultado nada en este turno (ni dicho antes en la
      // conversación) puede ser inventado o viejo: se le pide que lo consulte, una vez.
      // Importes que ya están respaldados: los de sus reservas, la información de la casa
      // (fianza, limpieza…) y lo que devolvieron las herramientas en este turno.
      // De la información de la casa solo los importes que no son precios de estancia
      // (las tablas de precios pueden estar desfasadas frente a los del panel).
      const extrasCasa = knowledge
        .split("\n")
        .filter((l) => /fianza|limpieza|mascota|perro|cuna|toalla|s[aá]bana|suplemento|extra/i.test(l))
        .join("\n");
      const respaldo = [extrasCasa, eventos, turno.resultados, ...reservasCliente.map((r) => `${r.importe} €`)].join("\n");
      if (!avisoPrecio && !ultima && !turno.reserva && turno.consultas === 0 && precioSinRespaldo(textoFinal, historial, respaldo)) {
        avisoPrecio = true;
        messages.push({ role: "assistant", content: response.content });
        messages.push({
          role: "user",
          content:
            "[Aviso interno del sistema, no lo ha escrito el cliente] Has dado un precio sin consultarlo. Antes de dar cualquier importe usa consultar_fechas (o ver_calendario) con las fechas concretas y contesta de nuevo al cliente solo con precios que te devuelva la herramienta. Si no hay fechas concretas, pregúntale las fechas sin dar importes.",
        });
        textoFinal = "";
        continue;
      }
      break;
    }

    // Los enlaces de pago los pone SIEMPRE el servidor: el modelo podría
    // recortarlos o copiar uno caducado del historial.
    let texto = quitarEnlacesDePago(textoFinal);
    // Por si copia la marca de los mensajes del propietario.
    while (texto.startsWith(PREFIJO_PROPIETARIO.trim())) texto = texto.slice(PREFIJO_PROPIETARIO.trim().length).trim();
    if (turno.reserva) {
      if (!texto) texto = "Te he preparado la reserva. Tienes 30 minutos para pagar con tarjeta; al pagar, los días quedan bloqueados a tu nombre y te llega la confirmación por WhatsApp y por correo.";
      texto = `${texto}\n\n${lineaEnlacePago(turno.reserva.url, turno.reserva.importe, turno.reserva.nueva)}`;
    }
    if (!texto) throw new Error("Claude no ha devuelto texto");
    if (!yaSePresento) texto = conPresentacion(texto);
    return { texto, reserva: turno.reserva };
  } catch (err) {
    // Si se llegó a preparar una reserva y el mensaje no va a salir, se sueltan sus días.
    await soltarSiNueva();
    throw err;
  }
}
