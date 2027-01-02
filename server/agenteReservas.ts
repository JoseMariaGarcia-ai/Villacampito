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
import { textoPuente, obligatoriosDelPuente, listaDeDias,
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
import { ofertaParaVenderMas, textoOfertaMasDias } from "../shared/ofertasDias";
import { normalizarTelefono } from "./whatsappUtil";
import { PREFIJO_PROPIETARIO } from "./promptAgente";

export { PREFIJO_PROPIETARIO };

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
- VENDER MÁS DÍAS: quedarse más días le sale más barato por día, así que intenta cerrar la venta ofreciéndolos, con naturalidad y sin presionar. Cuando consultar_fechas te dé «OPCIONES DE MÁS DÍAS» y aún no se las hayas ofrecido, inclúyelas en ese mismo mensaje:
  · Si pide un solo día entre semana (de lunes a jueves): dale su precio y ofrécele 2 o 3 días seguidos con el 20 % de descuento, con el total y lo que le sale por día. Ejemplo de forma: «El martes sale por X €. Si te quedas martes y miércoles, tienes un 20 % de descuento: Y € los dos días (Z € por día)» (los importes, siempre los que te da la herramienta).
  · Si pregunta por un fin de semana de 2 días: dale su precio y el de 3 días (viernes a domingo); si el de 3 días sale a menos por día, díselo.
  · Ofrécelo UNA sola vez en la conversación; si dice que no o ya ha elegido, respeta lo que ha elegido y no vuelvas a ofrecerlo.
- Si una fecha da «consultar» (una fecha especial sin precio, agosto de más de 4 semanas o años sin tarifas), no des precio: dile que le pasas la consulta al propietario y que le escribirá. Los puentes y eventos con precio (Semana Santa, Ferias, MotoGP, Puro Latino, Navidad, Fin de Año…) sí tienen precio: el que devuelva consultar_fechas. En un puente el precio es por el total de noches dentro del puente; si preguntan por un puente sin fechas exactas, explica la regla (mínimo de noches y precio según noches) y ofrece consultarlas.
- RESERVAR: cuando quiera reservar, ofrécele las dos opciones en una frase: «Si quieres, te hago la reserva por aquí mismo y te mando el enlace de pago, o si lo prefieres puedes hacerla tú en la web: ${URL_RESERVAR}».
- Para reservar por aquí necesitas: fechas de entrada y salida, nombre y apellidos, correo electrónico y número de personas (máximo ${CAPACIDAD_PERSONAS}). El teléfono es el de este WhatsApp (no lo pidas, salvo que la herramienta diga que falta).
- Antes de crear la reserva, mándale en UN mensaje (sin nada más) el resumen: día de entrada y de salida con sus horas, número de personas, importe total, que la reserva es firme y una vez reservada no hay devolución, y que debe aceptar las normas de la casa (${URL_NORMAS}). Termina preguntando si lo confirma. Solo cuando conteste que sí, llama a crear_reserva con el mismo importe del resumen.
- Al crear la reserva, el enlace de pago lo añade el sistema al final de tu mensaje: NO escribas tú ningún enlace de pago. Dile que tiene 30 minutos para pagar con tarjeta, que al pagar los días quedan bloqueados a su nombre y que le llegará la confirmación por WhatsApp y por correo, y que el día antes le escribiremos o llamaremos con las instrucciones de entrada.
- Nunca digas que una reserva está hecha o confirmada hasta que haya pagado: antes del pago solo está «preparada». Si dice que ya ha pagado, mira «Reservas de este cliente»: si sale PAGADA, confírmaselo con su localizador; si no, dile que en cuanto llegue el pago le llega la confirmación por WhatsApp y correo.
- Los mensajes que empiezan por «${PREFIJO_PROPIETARIO.trim()}» los ha escrito el propietario. Lo que haya acordado él (otro precio, otras condiciones, una excepción) manda: en ese caso no hagas tú la reserva, dile al cliente que se lo pasas al propietario para que la cierre con él.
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
  const minimo = cot.dias.length ? textoMinimo(cot.dias[0], ctx.especiales, ctx.ajustes, ctx.puentes) : null;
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
  const base = reglaDiaBase(f, ctx);
  const incluir = ctx.ajustes?.get(f)?.incluir;
  return incluir?.some((d) => d !== f) ? `${base}; la reserva tiene que incluir ${listaDeDias(incluir)}` : base;
}

function reglaDiaBase(f: string, ctx: ContextoCotizacion): string {
  const e = etiquetaDia(f, ctx.especiales, ctx.ajustes, ctx.puentes);
  switch (e.tipo) {
    case "puente": {
      const p = ctx.puentes?.find((x) => f >= x.desde && f <= x.hasta);
      return p ? `puente: ${textoPuente(p, obligatoriosDelPuente(p, ctx.ajustes))}` : "puente (consultar_fechas para el precio)";
    }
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

function sinSeparadoresDeMiles(t: string): string {
  return t.replace(/(\d)[.\s\u00a0\u202f](?=\d{3}(?!\d))/g, "$1");
}

function contieneNumero(t: string, n: number): boolean {
  const formas = Number.isInteger(n)
    ? [n < 10 ? `0?${n}` : String(n)]
    : [n.toFixed(2).replace(".", ","), n.toFixed(2).replace(".", "\\."), String(n).replace(".", ",")];
  return formas.some((f) => new RegExp(`(^|[^\\d,.])${f}(,00)?([^\\d]|$)`).test(t));
}

/** Números de personas que da el resumen: «6 personas», «4 adultos y 2 niños» (= 4, 6). */
function personasDelResumen(t: string): number[] {
  const out: number[] = [];
  for (const m of Array.from(t.matchAll(/\b(\d+)\s*(personas|huéspedes|huespedes|pax|adultos)\b/g))) out.push(Number(m[1]));
  const adultos = /\b(\d+)\s*adultos?\b/.exec(t);
  const ninos = /\b(\d+)\s*(niños|ninos|niño|nino|menores|bebés|bebes)\b/.exec(t);
  if (adultos && ninos) out.push(Number(adultos[1]) + Number(ninos[1]));
  return out;
}

/** ¿Aparece el importe con «€» o «euros» al lado (para no tomar un día por un precio)? */
function contieneImporte(t: string, n: number): boolean {
  const formas = Number.isInteger(n)
    ? [String(n)]
    : [n.toFixed(2).replace(".", ","), n.toFixed(2).replace(".", "\\."), String(n).replace(".", ",")];
  return formas.some(
    (f) =>
      new RegExp(`(^|[^\\d,.])${f}(,00)?\\s*(€|euros?)`).test(t) || new RegExp(`€\\s*${f}(,00)?([^\\d]|$)`).test(t)
  );
}

const MESES_TEXTO = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** ¿Aparece el mes de la fecha (por su nombre o como «/7», «/07», «-07-»)? */
function contieneMes(t: string, fecha: string): boolean {
  const m = Number(fecha.slice(5, 7));
  return t.includes(MESES_TEXTO[m - 1]) || new RegExp(`[/-]0?${m}([^\\d]|$)`).test(t);
}

/**
 * Freno de crear_reserva: el ÚLTIMO mensaje de la asistente antes de la
 * respuesta del cliente tiene que ser el resumen de ESTA reserva (importe,
 * día y mes de entrada y de salida, sin devolución y normas) y no puede llevar
 * ya un enlace de pago. Así un «sí» solo vale para lo que el cliente ha visto.
 * Devuelve null si vale, o lo que le falta al resumen (para que la IA lo corrija).
 */
/** Palabra entera (con letras acentuadas: \b no sirve con «sí»). */
const palabra = (alternativas: string) => new RegExp(`(?<![\\p{L}\\p{N}])(${alternativas})(?![\\p{L}\\p{N}])`, "iu");
/** Respuestas que confirman sin dudas («sí», «vale», «adelante, resérvala»…). */
const AFIRMA_PALABRAS = palabra(
  "s[ií]+|ok|okey|oki|vale|venga|dale|adelante|perfecto|confirm[oa]|confirmado|de acuerdo|correcto|claro|genial|estupendo|reserv[ao]|res[eé]rvala|hazla|lo quiero|me lo quedo|me la quedo"
);
const AFIRMA_EMOJI = /👍|✅/;
const CONDICION = palabra("pero|aunque|si puedo|si me|si es|si se|si no|siempre que|con tal de");
/** Lo que deja claro que todavía no hay que reservar. */
const NIEGA = palabra(
  "no|nop|mejor no|d[eé]jalo|espera|esperar|pienso|pensarlo|pensar|piense|cancel\\p{L}*|cambi\\p{L}*|otra fecha|otro d[ií]a|otras fechas|todav[ií]a no|a[uú]n no|luego|despu[eé]s|ma[nñ]ana te digo|ya te digo|ya te aviso"
);

/** ¿Lo que ha contestado el cliente al resumen es un sí claro? */
export function clienteConfirma(respuesta: string): boolean {
  const t = respuesta
    .trim()
    // Correos y enlaces no cuentan («juan.no@…»).
    .replace(/\S+@\S+|https?:\/\/\S+/g, " ")
    // Frases afirmativas que llevan un «no».
    .replace(/no hay problema|no tengo (ninguna )?duda|no pasa nada|por qu[eé] no/gi, " vale ");
  if (!t.trim() || !(AFIRMA_PALABRAS.test(t) || AFIRMA_EMOJI.test(t) || /quiero reservar|sip\b/i.test(t)) || NIEGA.test(t)) return false;
  // Condiciones o pegas: «vale pero somos 5», «si puedo llevar al perro, la confirmo».
  if (CONDICION.test(t)) return false;
  // Una pregunta solo vale si es sobre cómo pagar («sí, ¿cómo pago?»).
  if (t.includes("?") && !/pag|enlace|tarjeta|link/i.test(t)) return false;
  return true;
}

export function faltaEnElResumen(
  historial: Array<{ role: "user" | "assistant"; content: string }>,
  d: { primerDia: string; ultimoDia: string; importe: number; personas?: number }
): string | null {
  let i = historial.length - 1;
  while (i >= 0 && historial[i].role === "user") i--;
  if (i === historial.length - 1) return "el cliente todavía no ha contestado a tu resumen";
  if (i < 0) return "no has enviado el resumen";
  const respuesta = historial
    .slice(i + 1)
    .map((m) => m.content)
    .join("\n");
  if (!clienteConfirma(respuesta)) {
    return "el cliente no ha confirmado el resumen con un sí claro (si duda, pregunta algo o pide cambios, contéstale y no crees la reserva)";
  }
  const resumen = historial[i].content;
  if (resumen.startsWith(PREFIJO_PROPIETARIO)) return "el último mensaje es del propietario, no tu resumen";
  if (resumen.includes("checkout.stripe.com") || resumen.includes("💳 Enlace de pago (")) {
    return "tu último mensaje ya llevaba un enlace de pago (para cambiar algo, manda un resumen nuevo)";
  }
  const minusculas = sinSeparadoresDeMiles(resumen.toLowerCase().replace(/[*_~]/g, ""));
  const personasDichas = personasDelResumen(minusculas);
  const t = minusculas
    .replace(/\b\d{1,2}(:|h)\d{2}\b/g, " ") // horas (14:00, 14h00)
    .replace(/\b\d{1,2}\s*(h|hrs?|horas)\b/g, " ") // horas («a las 14 h»)
    .replace(/\b\d+\s*(personas|adultos|niños|huéspedes|pax)\b/g, " ");
  const faltas: string[] = [];
  if (d.personas && personasDichas.length && !personasDichas.includes(d.personas)) {
    faltas.push(`el número de personas correcto (${d.personas})`);
  }
  if (!/devoluci|devuelv|reembols/.test(t)) faltas.push("que la reserva es firme y no hay devolución");
  if (!t.includes("normas")) faltas.push(`el enlace a las normas (${URL_NORMAS})`);
  if (!contieneImporte(t, d.importe)) faltas.push(`el importe exacto (${euros(d.importe)})`);
  const salida = sumarDias(d.ultimoDia, 1);
  if (!contieneNumero(t, Number(d.primerDia.slice(8))) || !contieneMes(t, d.primerDia)) faltas.push(`el día de entrada (${fechaLarga(d.primerDia)})`);
  if (!contieneNumero(t, Number(salida.slice(8))) || !contieneMes(t, salida)) faltas.push(`el día de salida (${fechaLarga(salida)})`);
  return faltas.length ? `a tu resumen le falta: ${faltas.join("; ")}` : null;
}

export function confirmoEsteResumen(
  historial: Array<{ role: "user" | "assistant"; content: string }>,
  d: { primerDia: string; ultimoDia: string; importe: number }
): boolean {
  return faltaEnElResumen(historial, d) === null;
}

/** Pagos en curso y reservas pagadas del cliente, para la parte del system que no va en caché. */
export function seccionReservasCliente(
  lista: Array<{ localizador: string; estado: "pendiente" | "pagada" | "conflicto"; entrada: string; salida: string; personas: number | null; importe: number }>
): string {
  if (!lista.length) return "\n\n## Reservas de este cliente\nNo tiene pagos en curso ni reservas pagadas por venir.";
  const lineas = lista.map(
    (r) =>
      `- ${r.localizador}: ${
        r.estado === "pagada"
          ? "PAGADA (reserva confirmada)"
          : r.estado === "conflicto"
            ? "PAGADA, pero con un problema de fechas: el propietario le escribirá para resolverlo"
            : "PAGO EN CURSO, aún sin pagar (el enlace sigue abierto)"
      } · entrada ${fechaLarga(r.entrada)} a las ${HORA_ENTRADA}, salida ${fechaLarga(r.salida)} a las ${HORA_SALIDA}${r.personas ? ` · ${r.personas} personas` : ""} · ${euros(r.importe)}`
  );
  return `\n\n## Reservas de este cliente\n${lineas.join("\n")}\nSus días con pago en curso salen libres para él en las herramientas. Si pide otra vez el enlace de pago, llama a crear_reserva con los mismos datos y se le reenvía el mismo enlace.`;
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
  const texto = textoCotizacion(cotizar(rango.primero, rango.ultimo, ctx), ctx);
  // Lo mismo que enseña la web: más días con su precio, para ofrecérselos.
  const oferta = ofertaParaVenderMas(rango.primero, rango.ultimo, ctx);
  return oferta
    ? `${texto}\n\nOPCIONES DE MÁS DÍAS (precios reales, ya comprobados; ofrécelas solo si aún no se las has ofrecido en esta conversación y no las ha rechazado):\n${textoOfertaMasDias(oferta)}`
    : texto;
}

/** Quita del texto del modelo cualquier enlace de pago de Stripe (lo pone el servidor). */
export function quitarEnlacesDePago(t: string): string {
  return t
    .replace(/(https?:\/\/)?(checkout|buy)\.stripe\.com\S*/gi, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Texto que se añade al final del mensaje con el enlace de pago. */
export function lineaEnlacePago(url: string, importe: number, nuevo = true): string {
  return nuevo
    ? `💳 Enlace de pago (${euros(importe)}, válido 30 minutos):\n${url}`
    : `💳 Enlace de pago (${euros(importe)}, el mismo de antes: caduca a los 30 minutos de crearlo):\n${url}`;
}

/* ── Presentación de FlavIA (Reglamento de IA de la UE, art. 50) ── */

const SALUDO = /^\s*¡?\s*(hola de nuevo|hola otra vez|hola|buenas tardes|buenas noches|buenas|buenos días)(?![a-záéíóúñ])/i;
/** Nombre (o nombre compuesto) tras el saludo, solo si detrás va un signo, un emoji o el final. */
const NOMBRE_TRAS_SALUDO = new RegExp(
  "^,?\\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+(\\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+)?(?=\\s*([!,.]|$|[\\u{1F300}-\\u{1FAFF}\\u{2600}-\\u{27BF}]))",
  "u"
);
const FIN_SALUDO = new RegExp("^\\s*[!.,]?[\\s\\uFE0F\\u200D\\u{1F300}-\\u{1FAFF}\\u{2600}-\\u{27BF}]*", "u");
const PRIMERA_LETRA = new RegExp("^([¿¡\"«]*)(\\p{L})", "u");
/** Palabras con mayúscula tras «Hola,» que no son un nombre. */
const NO_SON_NOMBRE = new Set(
  "sí si claro perfecto gracias muchas encantada el la los las lo te tenemos tengo por para qué que me mi un una ya hay esa ese esas esos desde con en de este esta estos estas aquí bienvenido bienvenida buenas buenos de cómo como mira".split(" ")
);

/**
 * Quita SOLO el saludo inicial del modelo y, si lo hay, el nombre que le sigue
 * («¡Hola, Ana! », «Hola Ana 😊 »), cuando delante va la presentación. Nunca
 * toca el resto de la frase.
 */
export function sinSaludoInicial(t: string): string {
  const m = SALUDO.exec(t);
  if (!m) return t.trim();
  let resto = t.slice(m[0].length);
  const nombre = NOMBRE_TRAS_SALUDO.exec(resto);
  const primera = nombre?.[0].replace(/^,?\s+/, "").split(/\s+/)[0].toLowerCase();
  if (nombre && primera && !NO_SON_NOMBRE.has(primera)) resto = resto.slice(nombre[0].length);
  resto = resto.replace(FIN_SALUDO, "");
  return resto.trim();
}

/** Primera respuesta de la IA en la conversación: empieza con la presentación de FlavIA. */
export function conPresentacion(t: string): string {
  // Ya se presenta como pide la ley (nombre y que es una asistente virtual).
  if (t.includes(NOMBRE_ASISTENTE) && /asistente virtual/i.test(t)) return t;
  const resto = sinSaludoInicial(t);
  if (!resto) return PRESENTACION;
  // Primera letra en mayúscula (saltando «¿» o «¡»).
  const conMayuscula = resto.replace(PRIMERA_LETRA, (_, signos: string, letra: string) => signos + letra.toUpperCase());
  return `${PRESENTACION} ${conMayuscula}`;
}
