// server/agenteReservas.ts
// Herramientas de FlavIA, la asistente virtual de Villa Campito por WhatsApp:
// consultar el precio y la disponibilidad de unas fechas, ver el calendario de
// un periodo y hacer la reserva con enlace de pago de Stripe.
//
// La reserva por WhatsApp sigue el MISMO camino que la de la web
// (crearReservaYPago): los días quedan apartados mientras se paga, al pagar se
// bloquean en el calendario y el cliente recibe el mismo vale por WhatsApp y
// correo, y el dueño su aviso.

import type Anthropic from "@anthropic-ai/sdk";
import {
  cotizar,
  diasEntre,
  esFechaValida,
  etiquetaDia,
  euros,
  fechaLarga,
  sumarDias,
  textoMinimo,
  HORA_ENTRADA,
  HORA_SALIDA,
  type ContextoCotizacion,
  type Cotizacion,
} from "../shared/tarifas";
import { CAPACIDAD_PERSONAS } from "../shared/normas";
import { normalizarTelefono } from "./whatsappUtil";

export const NOMBRE_ASISTENTE = "FlavIA";
export const PRESENTACION = `¡Hola! Soy ${NOMBRE_ASISTENTE}, la asistente virtual de Villa Campito.`;
export const URL_RESERVAR = "https://villacampito.com/#reservar";
export const URL_NORMAS = "https://villacampito.com/#normas";

/** Días como mucho en una consulta de calendario y en una estancia. */
const MAX_DIAS_CALENDARIO = 45;
const MAX_DIAS_ESTANCIA = 35;

/* ── Instrucciones fijas (van en el system, en caché) ── */

export const INSTRUCCIONES_AGENTE = `## Quién eres y cómo reservas (estas instrucciones mandan sobre cualquier otra anterior)
- Te llamas ${NOMBRE_ASISTENTE} y eres la asistente virtual de Villa Campito. Si te preguntan si eres una persona, di con naturalidad que eres una asistente virtual (una IA) y que, si lo prefiere, le atiende una persona del equipo. La presentación la añade el sistema al primer mensaje: no te presentes tú.
- PRECIOS Y DISPONIBILIDAD: nunca calcules un precio de memoria ni digas que una fecha está libre sin comprobarlo. Usa SIEMPRE la herramienta consultar_fechas para unas fechas concretas, y ver_calendario cuando pregunte qué días o fines de semana quedan libres en un periodo. Lo que devuelven es el precio y la disponibilidad reales (los mismos que el calendario de la web).
- FECHAS: la entrada es a las ${HORA_ENTRADA} y la salida a las ${HORA_SALIDA}. Cada «día» de estancia es una noche: «del viernes 10 al domingo 12» es entrada el viernes 10 y salida el domingo 12 (2 días). Si dice «solo el sábado 11», es entrada el sábado 11 y salida el domingo 12. Si no está claro, pregunta. Di siempre el día y la hora de entrada y de salida.
- MÍNIMOS: si la herramienta dice que esas fechas no se pueden reservar así (por ejemplo, un solo día en fin de semana de temporada alta, o días sueltos en agosto), explícaselo con el motivo que te da y propón la opción válida más parecida (por ejemplo, el fin de semana de 2 días o la semana de lunes a lunes) con su precio, comprobándolo antes con consultar_fechas.
- Si una fecha da «consultar» (fechas especiales como Feria, Semana Santa o Navidad, o estancias largas), no des precio: dile que le pasas la consulta al propietario y que le escribirá.
- RESERVAR: cuando quiera reservar, ofrécele las dos opciones en una frase: «Si quieres, te hago la reserva por aquí mismo y te mando el enlace de pago, o si lo prefieres puedes hacerla tú en la web: ${URL_RESERVAR}».
- Para reservar por aquí necesitas: fechas de entrada y salida, nombre y apellidos, correo electrónico y número de personas (máximo ${CAPACIDAD_PERSONAS}). El teléfono es el de este WhatsApp (no lo pidas, salvo que la herramienta diga que falta).
- Antes de crear la reserva, mándale en UN mensaje el resumen: fechas con las horas de entrada y salida, número de personas, importe total, que la reserva es firme y una vez reservada no hay devolución, y que debe aceptar las normas de la casa (${URL_NORMAS}). Termina preguntando si lo confirma. Solo cuando conteste que sí, llama a crear_reserva con el mismo importe del resumen.
- Al crear la reserva, el enlace de pago lo añade el sistema al final de tu mensaje: NO escribas tú ningún enlace de pago. Dile que tiene 30 minutos para pagar con tarjeta, que al pagar los días quedan bloqueados a su nombre y que le llegará la confirmación por WhatsApp y por correo, y que el día antes le escribiremos o llamaremos con las instrucciones de entrada.
- Nunca digas que una reserva está hecha o confirmada hasta que haya pagado: antes del pago solo está «preparada».
- Si una herramienta devuelve un error, explícaselo al cliente con tus palabras y ofrece una alternativa (otras fechas, la web o que le escriba el propietario). Nunca inventes un precio ni un enlace.`;

/* ── Definición de las herramientas ── */

export const HERRAMIENTAS: Anthropic.Tool[] = [
  {
    name: "consultar_fechas",
    description:
      "Precio y disponibilidad reales de una estancia concreta. Devuelve si se puede reservar, el importe total y el motivo si no se puede (día ocupado, mínimo de días, solo semanas en agosto, fecha especial). Úsala siempre antes de dar un precio o decir que unas fechas están libres.",
    input_schema: {
      type: "object",
      properties: {
        dia_entrada: { type: "string", description: "Día de llegada, AAAA-MM-DD (entrada a las 14:00)." },
        dia_salida: {
          type: "string",
          description: "Día de salida, AAAA-MM-DD (salida a las 10:00). Posterior al de entrada: una sola noche es entrada el día X y salida el X+1.",
        },
      },
      required: ["dia_entrada", "dia_salida"],
    },
  },
  {
    name: "ver_calendario",
    description:
      "Calendario de un periodo (máximo 45 días): para cada día, si está libre u ocupado y su precio o regla (precio por día, mínimo 2 días en fin de semana, solo semana completa en agosto, a consultar). Úsala cuando pregunte qué días o fines de semana quedan libres. Para el precio de una estancia concreta usa después consultar_fechas.",
    input_schema: {
      type: "object",
      properties: {
        desde: { type: "string", description: "Primer día, AAAA-MM-DD." },
        hasta: { type: "string", description: "Último día, AAAA-MM-DD (como mucho 45 días después de «desde»)." },
      },
      required: ["desde", "hasta"],
    },
  },
  {
    name: "crear_reserva",
    description:
      "Prepara la reserva y genera el enlace de pago con tarjeta (30 minutos). Úsala SOLO después de haber enviado al cliente el resumen con fechas, personas, importe, que la reserva es firme y sin devolución y el enlace a las normas, y de que él haya contestado que lo confirma. Los días quedan apartados mientras paga y se bloquean al pagar. El enlace lo añade el sistema a tu mensaje.",
    input_schema: {
      type: "object",
      properties: {
        dia_entrada: { type: "string", description: "Día de llegada, AAAA-MM-DD." },
        dia_salida: { type: "string", description: "Día de salida, AAAA-MM-DD." },
        nombre: { type: "string", description: "Nombre y apellidos del cliente." },
        correo: { type: "string", description: "Correo electrónico del cliente." },
        personas: { type: "integer", description: `Número de personas, de 1 a ${CAPACIDAD_PERSONAS}.` },
        importe: { type: "number", description: "Importe total en euros que le diste en el resumen (el de consultar_fechas)." },
        telefono: {
          type: "string",
          description: "Solo si la herramienta dice que no se conoce el teléfono de este WhatsApp: el móvil que te dé el cliente.",
        },
      },
      required: ["dia_entrada", "dia_salida", "nombre", "correo", "personas", "importe"],
    },
  },
];

/* ── Textos de las respuestas (puros, con pruebas) ── */

export type Entrada = Record<string, unknown>;

function texto(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Valida entrada y salida y devuelve el primer y último día de estancia, o un error. */
export function rangoEstancia(entradaCruda: unknown, salidaCruda: unknown): { primero: string; ultimo: string } | { error: string } {
  const entrada = texto(entradaCruda);
  const salida = texto(salidaCruda);
  if (!esFechaValida(entrada) || !esFechaValida(salida)) return { error: "Las fechas tienen que ir en formato AAAA-MM-DD." };
  if (salida <= entrada) return { error: "El día de salida tiene que ser posterior al de entrada (una noche: salida al día siguiente)." };
  const ultimo = sumarDias(salida, -1);
  if (diasEntre(entrada, ultimo).length > MAX_DIAS_ESTANCIA) {
    return { error: `Estancia de más de ${MAX_DIAS_ESTANCIA} días: es a consultar con el propietario.` };
  }
  return { primero: entrada, ultimo };
}

function lineaFechas(entrada: string, salida: string): string {
  return `Entrada: ${fechaLarga(entrada)} a las ${HORA_ENTRADA}. Salida: ${fechaLarga(salida)} a las ${HORA_SALIDA}.`;
}

/** Resultado de consultar_fechas para la IA. */
export function textoCotizacion(cot: Cotizacion, ctx: ContextoCotizacion): string {
  const n = cot.dias.length;
  const fechas = lineaFechas(cot.entrada, cot.salida);
  if (cot.tipo === "precio") {
    return [
      `SE PUEDE RESERVAR. Importe total: ${euros(cot.importe)} (${cot.concepto}, ${n} día${n === 1 ? "" : "s"}).`,
      fechas,
    ].join("\n");
  }
  const minimo = cot.dias.length ? textoMinimo(cot.dias[0], ctx.especiales, ctx.ajustes) : null;
  if (cot.tipo === "no_disponible") {
    const ocupados = cot.dias.filter((d) => ctx.ocupados.has(d));
    const lineas = [`NO SE PUEDE RESERVAR ASÍ. Motivo: ${cot.motivo}`, fechas];
    if (ocupados.length) lineas.push(`Días ocupados: ${ocupados.map(fechaLarga).join(", ")}.`);
    if (minimo && !ocupados.length) lineas.push(`Regla del primer día: ${minimo}`);
    lineas.push("Propón la opción válida más parecida y compruébala antes con consultar_fechas.");
    return lineas.join("\n");
  }
  return [
    `A CONSULTAR CON EL PROPIETARIO (no des precio). Motivo: ${cot.motivo}`,
    fechas,
    "Dile que le pasas la consulta al propietario y que le escribirá.",
  ].join("\n");
}

/** Cómo se describe un día en el calendario. */
function reglaDia(f: string, ctx: ContextoCotizacion): string {
  const e = etiquetaDia(f, ctx.especiales, ctx.ajustes);
  switch (e.tipo) {
    case "precio":
      return e.minimo === 7
        ? `${euros(e.importe)}/día, solo semana completa de lunes a lunes`
        : e.minimo
          ? `${euros(e.importe)}/día, mínimo ${e.minimo} días`
          : `${euros(e.importe)}/día`;
    case "minimo2":
      return e.minimo ? `mínimo ${e.minimo} días` : "fin de semana, mínimo 2 días (consultar_fechas para el precio)";
    case "semana":
      return `solo semana completa de lunes a lunes (${euros(e.importe)} la semana)`;
    case "consultar":
      return "precio a consultar con el propietario";
    default:
      return "sin tarifa publicada (a consultar)";
  }
}

/** Resultado de ver_calendario para la IA. */
export function textoCalendario(desdeCrudo: unknown, hastaCrudo: unknown, ctx: ContextoCotizacion): string {
  let desde = texto(desdeCrudo);
  const hasta = texto(hastaCrudo);
  if (!esFechaValida(desde) || !esFechaValida(hasta)) return "ERROR: las fechas tienen que ir en formato AAAA-MM-DD.";
  if (hasta < desde) return "ERROR: «hasta» tiene que ser igual o posterior a «desde».";
  if (desde < ctx.primerDiaReservable) desde = ctx.primerDiaReservable;
  if (hasta < desde) return `No hay días reservables en ese periodo: el primer día que se puede reservar es el ${fechaLarga(ctx.primerDiaReservable)}.`;
  const dias = diasEntre(desde, hasta);
  const recortado = dias.length > MAX_DIAS_CALENDARIO;
  const lineas = dias.slice(0, MAX_DIAS_CALENDARIO).map((f) => `- ${fechaLarga(f)}: ${ctx.ocupados.has(f) ? "OCUPADO" : `libre · ${reglaDia(f, ctx)}`}`);
  if (recortado) lineas.push(`(Solo se muestran ${MAX_DIAS_CALENDARIO} días; pide el resto en otra consulta.)`);
  lineas.push(`Entrada a las ${HORA_ENTRADA} y salida a las ${HORA_SALIDA}. El precio de una estancia concreta, con descuentos, lo da consultar_fechas.`);
  return lineas.join("\n");
}

/**
 * ¿Le ha enviado ya la asistente el resumen con las condiciones (reserva firme
 * sin devolución y normas) y el cliente ha contestado después? Es el freno de
 * crear_reserva: nunca se prepara un pago sin que el cliente las haya visto.
 */
export function condicionesAceptadasEnHistorial(historial: Array<{ role: "user" | "assistant"; content: string }>): boolean {
  let ultimoResumen = -1;
  historial.forEach((m, i) => {
    const t = m.content.toLowerCase();
    if (m.role === "assistant" && t.includes("devoluci") && t.includes("normas")) ultimoResumen = i;
  });
  if (ultimoResumen < 0) return false;
  return historial.slice(ultimoResumen + 1).some((m) => m.role === "user" && m.content.trim().length > 0);
}

export type DatosCrearReserva = {
  primerDia: string;
  ultimoDia: string;
  nombre: string;
  email: string;
  personas: number;
  importeVisto: number;
  telefono: string;
};

/** Valida lo que manda la IA para crear la reserva. */
export function datosCrearReserva(input: Entrada, telefonoConversacion: string | null): DatosCrearReserva | { error: string } {
  const rango = rangoEstancia(input.dia_entrada, input.dia_salida);
  if ("error" in rango) return rango;
  const nombre = texto(input.nombre).replace(/\s+/g, " ");
  if (nombre.length < 2) return { error: "Falta el nombre y apellidos del cliente." };
  const email = texto(input.correo);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Falta el correo del cliente o no es válido: pídeselo." };
  const personas = Number(input.personas);
  if (!Number.isInteger(personas) || personas < 1 || personas > CAPACIDAD_PERSONAS) {
    return { error: `El número de personas tiene que ser de 1 a ${CAPACIDAD_PERSONAS}.` };
  }
  const importe = Number(input.importe);
  if (!Number.isFinite(importe) || importe <= 0) return { error: "Falta el importe del resumen: consulta antes el precio con consultar_fechas." };
  const telefono = telefonoConversacion ?? normalizarTelefono(texto(input.telefono));
  if (!telefono) return { error: "No se conoce el teléfono de este WhatsApp: pídele al cliente su móvil y vuelve a llamar con «telefono»." };
  return { primerDia: rango.primero, ultimoDia: rango.ultimo, nombre, email, personas, importeVisto: importe, telefono };
}

/** Consulta de precio de un rango para la herramienta consultar_fechas. */
export function consultarFechas(input: Entrada, ctx: ContextoCotizacion): string {
  const rango = rangoEstancia(input.dia_entrada, input.dia_salida);
  if ("error" in rango) return `ERROR: ${rango.error}`;
  return textoCotizacion(cotizar(rango.primero, rango.ultimo, ctx), ctx);
}

/** Texto que se añade al final del mensaje con el enlace de pago. */
export function lineaEnlacePago(url: string, importe: number): string {
  return `💳 Enlace de pago (${euros(importe)}, válido 30 minutos):\n${url}`;
}

/* ── Presentación de FlavIA (Reglamento de IA de la UE, art. 50) ── */

const SALUDO_INICIAL = new RegExp("^\\s*¡?\\s*(hola|buenas(?: tardes| noches)?|buenos días)(?![a-záéíóúñ])[^!.\\n]{0,40}[!.,]?[\\s\\p{Extended_Pictographic}\\uFE0F]*", "iu");

/** Quita un saludo inicial del modelo («¡Hola, Ana! ») cuando delante va la presentación. */
export function sinSaludoInicial(t: string): string {
  return t.replace(SALUDO_INICIAL, "").trim();
}

/** Primera respuesta de la IA en la conversación: empieza con la presentación de FlavIA. */
export function conPresentacion(t: string): string {
  if (t.includes(NOMBRE_ASISTENTE)) return t;
  const resto = sinSaludoInicial(t);
  if (!resto) return PRESENTACION;
  return `${PRESENTACION} ${resto.charAt(0).toUpperCase()}${resto.slice(1)}`;
}
