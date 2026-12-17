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

/** ¿Lleva de verdad descuento? (más barato que cada día por separado). */
function llevaDescuento(o: OpcionDias, ctx: ContextoCotizacion): boolean {
  let suma = 0;
  for (let k = 0; k < o.dias; k++) {
    const d = sumarDias(o.primero, k);
    const c = cotizar(d, d, ctx);
    if (c.tipo !== "precio") return false;
    suma += c.importe;
  }
  return o.importe < suma;
}

/**
 * Ofertas de más días a partir de un día elegido (`primero` a `ultimo`, ambos
 * incluidos). `actual` es lo que tiene elegido ahora (por defecto, eso mismo):
 * así la oferta sigue a la vista cuando elige una de sus opciones.
 * null si no hay nada que ofrecer.
 */
export function ofertaMasDias(
  primero: string,
  ultimo: string,
  ctx: ContextoCotizacion,
  actual: [string, string] = [primero, ultimo]
): OfertaDias | null {
  if (ultimo < primero) return null;
  const n = Math.round((Date.parse(ultimo) - Date.parse(primero)) / 86_400_000) + 1;
  const ds = diaSemana(primero);

  // Un solo día de lunes a jueves: 2 y 3 días seguidos entre semana que lo
  // incluyan (primero los que empiezan ese día), solo si llevan el descuento.
  if (n === 1 && ds >= 1 && ds <= 4) {
    const opciones: OpcionDias[] = [];
    for (let dias = 2; dias <= 3; dias++) {
      for (let atras = 0; atras < dias; atras++) {
        const desde = sumarDias(primero, -atras);
        const dsDesde = diaSemana(desde);
        if (dsDesde < 1 || dsDesde + dias - 1 > 4) continue;
        const o = opcion(desde, sumarDias(desde, dias - 1), `${dias} días (${listaDias(desde, dias)})`, ctx, actual);
        if (o && llevaDescuento(o, ctx)) {
          opciones.push(o);
          break;
        }
      }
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

/** Para FlavIA: solo las opciones con MÁS días que lo que ha pedido (vender más, nunca menos). */
export function ofertaParaVenderMas(primero: string, ultimo: string, ctx: ContextoCotizacion): OfertaDias | null {
  const o = ofertaMasDias(primero, ultimo, ctx);
  if (!o) return null;
  const n = Math.round((Date.parse(ultimo) - Date.parse(primero)) / 86_400_000) + 1;
  const opciones = o.opciones.filter((x) => x.dias > n);
  return opciones.length ? { ...o, opciones } : null;
}

/** La misma oferta en texto, para FlavIA. */
export function textoOfertaMasDias(o: OfertaDias): string {
  const lineas = o.opciones.map((x) => `- ${x.etiqueta}: ${x.importe} € en total (${x.porDia} € por día)${x.actual ? " ← la que ha pedido" : ""} [entrada ${x.primero}, salida ${sumarDias(x.ultimo, 1)}]`);
  return `${o.texto}\n${lineas.join("\n")}`;
}
