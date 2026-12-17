// shared/ofertasDias.ts
// Ofertas de «más días» para animar a reservar más (decisión del dueño,
// 17/12/2026): la usan el calendario de la web y FlavIA (la IA de WhatsApp),
// así las dos ofrecen lo mismo y con el precio real.
//
// - Un día suelto entre semana (de lunes a jueves): 2 y 3 días seguidos entre
//   semana, que llevan un 20 % de descuento.
// - Un día o un fin de semana: viernes y sábado, sábado y domingo, y viernes a
//   domingo de ese fin de semana, con su precio.

import { cotizar, diaSemana, sumarDias, DESCUENTO_ENTRE_SEMANA, type ContextoCotizacion } from "./tarifas";

export type OpcionDias = {
  primero: string;
  ultimo: string;
  /** Número de días (noches). */
  dias: number;
  importe: number;
  /** Precio medio por día, redondeado. */
  porDia: number;
  /** «2 días (martes y miércoles)», «Viernes a domingo (3 días)». */
  etiqueta: string;
  /** Es la estancia que ya tiene elegida. */
  actual: boolean;
};

export type OfertaDias = {
  tipo: "entre_semana" | "fin_de_semana";
  titulo: string;
  texto: string;
  opciones: OpcionDias[];
};

const NOMBRE = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const PCT = `${Math.round(DESCUENTO_ENTRE_SEMANA * 100)}\u00a0`; // «20 %» sin partirse en dos líneas

function listaDias(primero: string, n: number): string {
  const nombres = Array.from({ length: n }, (_, k) => NOMBRE[diaSemana(sumarDias(primero, k))]);
  return nombres.length === 2 ? `${nombres[0]} y ${nombres[1]}` : `${nombres[0]} a ${nombres[nombres.length - 1]}`;
}

function opcion(primero: string, ultimo: string, etiqueta: string, ctx: ContextoCotizacion, actual: [string, string]): OpcionDias | null {
  const c = cotizar(primero, ultimo, ctx);
  if (c.tipo !== "precio") return null;
  return {
    primero,
    ultimo,
    dias: c.dias.length,
    importe: c.importe,
    porDia: Math.round(c.importe / c.dias.length),
    etiqueta,
    actual: primero === actual[0] && ultimo === actual[1],
  };
}

/**
 * Ofertas de más días para la estancia elegida (de `primero` a `ultimo`, ambos
 * incluidos). null si no hay nada que ofrecer.
 */
export function ofertaMasDias(primero: string, ultimo: string, ctx: ContextoCotizacion): OfertaDias | null {
  if (ultimo < primero) return null;
  const n = Math.round((Date.parse(ultimo) - Date.parse(primero)) / 86_400_000) + 1;
  const ds = diaSemana(primero);
  const actual: [string, string] = [primero, ultimo];

  // Un solo día de lunes a jueves: 2 y 3 días seguidos entre semana.
  if (n === 1 && ds >= 1 && ds <= 4) {
    const opciones: OpcionDias[] = [];
    for (let dias = 2; dias <= 3 && ds + dias - 1 <= 4; dias++) {
      const o = opcion(primero, sumarDias(primero, dias - 1), `${dias} días (${listaDias(primero, dias)})`, ctx, actual);
      if (o) opciones.push(o);
    }
    // Un jueves: miércoles y jueves.
    if (!opciones.length && ds === 4) {
      const o = opcion(sumarDias(primero, -1), primero, `2 días (${listaDias(sumarDias(primero, -1), 2)})`, ctx, actual);
      if (o) opciones.push(o);
    }
    if (!opciones.length) return null;
    return {
      tipo: "entre_semana",
      titulo: `Entre semana, 2 o más días: −${PCT}%`,
      texto: `Si reservas 2 o más días entre semana (de lunes a jueves), tienes un ${PCT}% de descuento.`,
      opciones,
    };
  }

  // Días de un mismo fin de semana (viernes a domingo).
  const offset = ds === 5 ? 0 : ds === 6 ? 1 : ds === 0 ? 2 : -1;
  if (offset >= 0 && n <= 3 - offset) {
    const viernes = sumarDias(primero, -offset);
    const sabado = sumarDias(viernes, 1);
    const domingo = sumarDias(viernes, 2);
    const opciones = [
      opcion(viernes, sabado, "Viernes y sábado (2 días)", ctx, actual),
      opcion(sabado, domingo, "Sábado y domingo (2 días)", ctx, actual),
      opcion(viernes, domingo, "Viernes a domingo (3 días)", ctx, actual),
    ].filter((o): o is OpcionDias => o !== null);
    if (!opciones.length || (opciones.length === 1 && opciones[0].actual)) return null;
    return {
      tipo: "fin_de_semana",
      titulo: "Precios de este fin de semana",
      texto: "Elige cuántos días quieres quedarte:",
      opciones,
    };
  }
  return null;
}

/** La misma oferta en texto, para FlavIA. */
export function textoOfertaMasDias(o: OfertaDias): string {
  const lineas = o.opciones.map((x) => `- ${x.etiqueta}: ${x.importe} € en total (${x.porDia} € por día)${x.actual ? " ← la que ha pedido" : ""} [entrada ${x.primero}, salida ${sumarDias(x.ultimo, 1)}]`);
  return `${o.texto}\n${lineas.join("\n")}`;
}
