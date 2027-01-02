// shared/tarifas.ts
// Tarifas de Villa Campito y cálculo del precio de una estancia.
// Es la ÚNICA fuente de los precios: la usan la tabla de tarifas de la web, el
// calendario de reservas y el servidor (que vuelve a calcular el precio antes
// de cobrar). Para cambiar un precio, se cambia aquí.
//
// Un «día» es un día de estancia: entrada a las 14:00 de ese día y salida a las
// 10:00 del día siguiente al último día elegido.

export const HORA_ENTRADA = "14:00";
export const HORA_SALIDA = "10:00";

/** Descuento de los días entre semana (lunes a jueves) cuando la estancia tiene 2 o más. */
export const DESCUENTO_ENTRE_SEMANA = 0.2;
/**
 * Agosto (decisión del dueño, 02/01/2027), siempre de lunes a lunes: semana 3.500 €,
 * quincena 6.500 €, 3 semanas 9.500 €, 4 semanas 12.000 €. Más, a consultar.
 */
export const PRECIOS_SEMANAS_AGOSTO: Readonly<Record<number, number>> = { 2: 6500, 3: 9500, 4: 12000 };
export const PRECIO_QUINCENA_AGOSTO = PRECIOS_SEMANAS_AGOSTO[2];
const TEXTO_MAS_SEMANAS_AGOSTO = "Para más de cuatro semanas en agosto, escríbenos y te damos el precio.";

/** Precio de 1 a 4 semanas de agosto; null = a consultar. */
function precioSemanasAgosto(bruto: number, semanas: number, semana: number): number | null {
  if (semanas === 1) return bruto;
  const fijo = PRECIOS_SEMANAS_AGOSTO[semanas];
  // Los precios puestos a mano (si los hay) se respetan en proporción.
  return fijo != null ? bruto * (fijo / (semanas * semana)) : null;
}

/**
 * Estancias de más de 7 días fuera de agosto (decisión del dueño, 02/01/2027): la primera
 * semana a su precio y un 20 % de descuento en las noches a partir de la octava.
 */
export const DESCUENTO_ESTANCIA_LARGA = 0.2;

function conceptoSemanasAgosto(semanas: number): string {
  return semanas === 1 ? "Semana" : semanas === 2 ? "Quincena" : `${semanas} semanas`;
}

/** Precios de una temporada, en euros. null = no se vende así (consultar). */
export type PreciosTemporada = {
  /** Lunes a jueves, un solo día. */
  entreSemana: number | null;
  /** Viernes, sábado y domingo sueltos (solo en temporada baja). */
  viernes: number | null;
  sabado: number | null;
  domingo: number | null;
  /** Viernes-sábado o sábado-domingo. */
  finde2: number | null;
  /** Viernes, sábado y domingo. */
  finde3: number | null;
  /** 7 días de lunes a domingo (salida el lunes). */
  semana: number | null;
  /** Solo se alquila por semanas completas de lunes a lunes (agosto). */
  soloSemanas?: boolean;
};

export type Temporada = {
  /** Primer y último día de estancia de la temporada (AAAA-MM-DD, incluidos). */
  desde: string;
  hasta: string;
  /** Título de la tabla de tarifas de la web. */
  titulo: string;
  precios: PreciosTemporada;
};

// Subida del 02/01/2027 (decisión del dueño): 250 → 260, 350 → 360 y el fin de semana de
// temporada baja 550 → 560 (2 días) y 650 → 660 (3 días).
const BAJA: PreciosTemporada = { entreSemana: 260, viernes: 360, sabado: 360, domingo: 260, finde2: 560, finde3: 660, semana: null };
const ABRIL: PreciosTemporada = { entreSemana: 260, viernes: 450, sabado: 450, domingo: 300, finde2: 650, finde3: 750, semana: null };
const MAYO_JUNIO: PreciosTemporada = { entreSemana: 360, viernes: null, sabado: null, domingo: null, finde2: 1050, finde3: 1250, semana: 2050 };
const VERANO: PreciosTemporada = { entreSemana: 450, viernes: null, sabado: null, domingo: null, finde2: 1550, finde3: 1850, semana: 3050 };
const AGOSTO: PreciosTemporada = { entreSemana: null, viernes: null, sabado: null, domingo: null, finde2: null, finde3: null, semana: 3500, soloSemanas: true };
const SEPTIEMBRE_1: PreciosTemporada = { entreSemana: 360, viernes: null, sabado: null, domingo: null, finde2: 1250, finde3: 1550, semana: 2050 };
const SEPTIEMBRE_2: PreciosTemporada = { entreSemana: 260, viernes: null, sabado: null, domingo: null, finde2: 1050, finde3: 1250, semana: 1550 };

export const TEMPORADAS: Temporada[] = [
  // ── 2026 ──
  { desde: "2026-01-01", hasta: "2026-03-31", titulo: "Enero — Febrero — Marzo", precios: BAJA },
  { desde: "2026-04-01", hasta: "2026-04-30", titulo: "Abril", precios: ABRIL },
  { desde: "2026-05-01", hasta: "2026-06-11", titulo: "1 Mayo — 11 Junio", precios: MAYO_JUNIO },
  // El tramo de verano llega hasta el fin de semana del 1-2 de agosto (salida el lunes 3).
  { desde: "2026-06-12", hasta: "2026-08-02", titulo: "12 Junio — 3 Agosto", precios: VERANO },
  // Semanas de lunes a lunes: 3-10, 10-17, 17-24 y 24-31 de agosto.
  { desde: "2026-08-03", hasta: "2026-08-30", titulo: "Agosto (desde el lunes 3)", precios: AGOSTO },
  // El lunes 31 de agosto va con el primer tramo de septiembre.
  { desde: "2026-08-31", hasta: "2026-09-15", titulo: "1 — 15 Septiembre", precios: SEPTIEMBRE_1 },
  { desde: "2026-09-16", hasta: "2026-09-30", titulo: "16 — 30 Septiembre", precios: SEPTIEMBRE_2 },
  { desde: "2026-10-01", hasta: "2026-12-31", titulo: "Octubre — Noviembre — Diciembre", precios: BAJA },
  // ── 2027 ──
  { desde: "2027-01-01", hasta: "2027-03-31", titulo: "Enero — Febrero — Marzo", precios: BAJA },
  { desde: "2027-04-01", hasta: "2027-04-30", titulo: "Abril", precios: ABRIL },
  { desde: "2027-05-01", hasta: "2027-06-13", titulo: "1 Mayo — 13 Junio", precios: MAYO_JUNIO },
  // Incluye el fin de semana del sábado 31 de julio y domingo 1 de agosto.
  { desde: "2027-06-14", hasta: "2027-08-01", titulo: "14 Junio — 1 Agosto", precios: VERANO },
  // Semanas de lunes a lunes: 2-9, 9-16, 16-23 y 23-30 de agosto.
  { desde: "2027-08-02", hasta: "2027-08-29", titulo: "Agosto (desde el lunes 2)", precios: AGOSTO },
  { desde: "2027-08-30", hasta: "2027-09-12", titulo: "1 — 12 Septiembre", precios: SEPTIEMBRE_1 },
  { desde: "2027-09-13", hasta: "2027-09-30", titulo: "13 — 30 Septiembre", precios: SEPTIEMBRE_2 },
  { desde: "2027-10-01", hasta: "2027-12-31", titulo: "Octubre — Noviembre — Diciembre", precios: BAJA },
  // ── 2028 (misma lógica que 2027, decisión del dueño del 02/01/2027) ──
  { desde: "2028-01-01", hasta: "2028-03-31", titulo: "Enero — Febrero — Marzo", precios: BAJA },
  { desde: "2028-04-01", hasta: "2028-04-30", titulo: "Abril", precios: ABRIL },
  { desde: "2028-05-01", hasta: "2028-06-11", titulo: "1 Mayo — 11 Junio", precios: MAYO_JUNIO },
  // Agosto empieza el lunes 31 de julio (el lunes de antes del 7, decisión del dueño).
  { desde: "2028-06-12", hasta: "2028-07-30", titulo: "12 Junio — 30 Julio", precios: VERANO },
  // Semanas de lunes a lunes: 31 de julio-7, 7-14, 14-21 y 21-28 de agosto.
  { desde: "2028-07-31", hasta: "2028-08-27", titulo: "Agosto (desde el lunes 31 de julio)", precios: AGOSTO },
  { desde: "2028-08-28", hasta: "2028-09-10", titulo: "28 Agosto — 10 Septiembre", precios: SEPTIEMBRE_1 },
  { desde: "2028-09-11", hasta: "2028-09-30", titulo: "11 — 30 Septiembre", precios: SEPTIEMBRE_2 },
  { desde: "2028-10-01", hasta: "2028-12-31", titulo: "Octubre — Noviembre — Diciembre", precios: BAJA },
];

/** Años con tarifas publicadas. */
export const ANIOS_CON_TARIFAS = Array.from(new Set(TEMPORADAS.map((t) => Number(t.desde.slice(0, 4))))).sort();

/* ── Fechas ── */

const RE_FECHA = /^\d{4}-\d{2}-\d{2}$/;

export function esFechaValida(f: string): boolean {
  if (!RE_FECHA.test(f)) return false;
  const [a, m, d] = f.split("-").map(Number);
  const x = new Date(Date.UTC(a, m - 1, d));
  return x.getUTCFullYear() === a && x.getUTCMonth() === m - 1 && x.getUTCDate() === d;
}

function aUtc(f: string): Date {
  const [a, m, d] = f.split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d));
}

export function sumarDias(f: string, n: number): string {
  const x = aUtc(f);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

/** 0 = domingo … 6 = sábado. */
export function diaSemana(f: string): number {
  return aUtc(f).getUTCDay();
}

/** Días seguidos de `primero` a `ultimo`, ambos incluidos. */
export function diasEntre(primero: string, ultimo: string): string[] {
  const dias: string[] = [];
  for (let f = primero; f <= ultimo && dias.length < 400; f = sumarDias(f, 1)) dias.push(f);
  return dias;
}

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** «viernes 12 de junio de 2026». */
export function fechaLarga(f: string): string {
  const [a, m, d] = f.split("-").map(Number);
  return `${DIAS[diaSemana(f)]} ${d} de ${MESES[m - 1]} de ${a}`;
}

/** «12/06/2026». */
export function fechaCorta(f: string): string {
  const [a, m, d] = f.split("-");
  return `${d}/${m}/${a}`;
}

/** «1.050» (en español toLocaleString no separa los miles de 4 cifras). */
export function miles(n: number): string {
  const [entero, dec] = (Math.round(n * 100) / 100).toString().split(".");
  const conPuntos = entero.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return dec ? `${conPuntos},${dec.padEnd(2, "0")}` : conPuntos;
}

export function euros(n: number): string {
  return `${miles(n)} €`;
}

export function temporadaDe(f: string): Temporada | null {
  return TEMPORADAS.find((t) => f >= t.desde && f <= t.hasta) ?? null;
}

/* ── Precio que se enseña en cada día del calendario ── */

/**
 * Ajuste que el dueño pone a un día desde el panel.
 * - precio: precio de ese día (euros). Manda sobre la tabla y los packs de fin de
 *   semana, y hace reservable un día de precio especial.
 * - minimo: días mínimos de la estancia que incluya ese día (1 = se alquila solo).
 */
export type AjusteDia = {
  precio: number | null;
  minimo: number | null;
  /** Días que tiene que incluir la estancia que incluya este día (p. ej. el viernes y el sábado de la MotoGP). */
  incluir?: readonly string[] | null;
};

/** Días que obliga a incluir un día y que faltan en la estancia. */
function faltanObligatorios(dias: readonly string[], ajustes: AjustesDias): string[] {
  const en = new Set(dias);
  const faltan = new Set<string>();
  for (const d of dias) for (const o of ajustes.get(d)?.incluir ?? []) if (!en.has(o)) faltan.add(o);
  return Array.from(faltan).sort();
}

/** «el viernes 7 y el sábado 8 de mayo» */
export function listaDeDias(dias: readonly string[]): string {
  const textos = dias.map((d) => "el " + fechaLarga(d).replace(/ de \d{4}$/, ""));
  return textos.length <= 1 ? textos.join("") : `${textos.slice(0, -1).join(", ")} y ${textos[textos.length - 1]}`;
}
export type AjustesDias = ReadonlyMap<string, AjusteDia>;

/**
 * Puente o evento con precio según las noches que se reserven dentro de él
 * (p. ej. 2 noches 560 €, 3 noches 660 €). Las noches de fuera del puente van a
 * su precio de siempre. `minimo`: noches mínimas dentro del puente.
 */
export type Puente = {
  id?: number;
  nombre: string;
  desde: string;
  hasta: string;
  minimo: number;
  /** Precio total según el número de noches dentro del puente ("2": 560, "3": 660…). */
  precios: Readonly<Record<string, number>>;
};

export function puenteDe(f: string, puentes: readonly Puente[] | undefined): Puente | null {
  return puentes?.find((p) => f >= p.desde && f <= p.hasta) ?? null;
}

/** «2 noches 560 €, 3 noches 660 €» */
export function preciosDelPuente(p: Puente): string {
  return Object.keys(p.precios)
    .map(Number)
    .filter((n) => Number.isFinite(n) && p.precios[String(n)] > 0)
    .sort((a, b) => a - b)
    .map((n) => `${n} noche${n === 1 ? "" : "s"} ${miles(p.precios[String(n)])} €`)
    .join(", ");
}

export function textoPuente(p: Puente, incluir?: readonly string[] | null): string {
  const desde = p.desde.slice(0, 4) === p.hasta.slice(0, 4) ? fechaLarga(p.desde).replace(/ de \d{4}$/, "") : fechaLarga(p.desde);
  const obligatorios = incluir?.length ? ` La reserva tiene que incluir ${listaDeDias(incluir)}.` : "";
  return `${p.nombre} (noches del ${desde} al ${fechaLarga(p.hasta)}): mínimo ${p.minimo} ${p.minimo === 1 ? "noche" : "noches"}; ${preciosDelPuente(p)}.${obligatorios}`;
}

/** Días obligatorios puestos en los días de un puente (p. ej. viernes y sábado de Puro Latino). */
export function obligatoriosDelPuente(p: Puente, ajustes: AjustesDias | undefined): string[] {
  if (!ajustes) return [];
  const set = new Set<string>();
  for (const d of diasEntre(p.desde, p.hasta)) for (const o of ajustes.get(d)?.incluir ?? []) set.add(o);
  return Array.from(set).sort();
}
const SIN_AJUSTES: AjustesDias = new Map();

export type EtiquetaDia =
  | { tipo: "precio"; importe: number; minimo?: number }
  | { tipo: "minimo2"; minimo?: number } // fin de semana de 2 días como mínimo
  | { tipo: "semana"; importe: number } // solo semanas completas
  | { tipo: "consultar" }
  | { tipo: "sin_tarifa" }
  | { tipo: "puente"; nombre: string; minimo: number; desde: number | null }; // precio por noches dentro del puente

export function etiquetaDia(
  f: string,
  especiales: ReadonlySet<string>,
  ajustes: AjustesDias = SIN_AJUSTES,
  puentes?: readonly Puente[]
): EtiquetaDia {
  const pu = puenteDe(f, puentes);
  if (pu) return { tipo: "puente", nombre: pu.nombre, minimo: pu.minimo, desde: pu.precios[String(pu.minimo)] ?? null };
  const a = ajustes.get(f);
  const minimo = a?.minimo != null && a.minimo > 1 ? a.minimo : undefined;
  const enAgosto = !especiales.has(f) && temporadaDe(f)?.precios.soloSemanas === true;
  if (a?.precio != null) {
    // Sin «se alquila solo», un día de agosto o de fin de semana de temporada alta
    // sigue con su mínimo aunque tenga precio propio. En agosto, siempre la semana.
    let m = minimo;
    if (enAgosto && a.minimo !== 1) m = 7;
    else if (m == null && a.minimo !== 1 && !especiales.has(f) && noSeVendeSuelto(f)) m = 2;
    return { tipo: "precio", importe: a.precio, minimo: m };
  }
  if (especiales.has(f)) return { tipo: "consultar" };
  const t = temporadaDe(f);
  if (!t) return { tipo: "sin_tarifa" };
  const p = t.precios;
  if (p.soloSemanas) return p.semana != null ? { tipo: "semana", importe: p.semana } : { tipo: "consultar" };
  const ds = diaSemana(f);
  const suelto = precioSuelto(p, ds);
  if (suelto != null) {
    // Un mínimo puesto a mano manda; si no, el del fin de semana.
    return { tipo: "precio", importe: suelto, minimo };
  }
  if ((ds === 5 || ds === 6 || ds === 0) && p.finde2 != null && a?.minimo !== 1) return { tipo: "minimo2", minimo };
  return { tipo: "consultar" };
}

function precioSuelto(p: PreciosTemporada, ds: number): number | null {
  return ds === 5 ? p.viernes : ds === 6 ? p.sabado : ds === 0 ? p.domingo : p.entreSemana;
}

/** Día que la tabla no vende suelto (fin de semana de temporada alta, agosto). */
function noSeVendeSuelto(f: string): boolean {
  const t = temporadaDe(f);
  if (!t) return false;
  return t.precios.soloSemanas === true || precioSuelto(t.precios, diaSemana(f)) == null;
}

export const TEXTO_MINIMO_FINDE =
  "En esta fecha la reserva mínima es de 2 días: viernes y sábado, sábado y domingo, o de viernes a domingo.";
export const TEXTO_SEMANAS_AGOSTO = "En agosto se reserva por semanas completas, de lunes a lunes.";

/** Aviso de reserva mínima de un día (null si se puede reservar suelto). */
export function textoMinimo(
  f: string,
  especiales: ReadonlySet<string>,
  ajustes: AjustesDias = SIN_AJUSTES,
  puentes?: readonly Puente[]
): string | null {
  const pu = puenteDe(f, puentes);
  if (pu) return textoPuente(pu, obligatoriosDelPuente(pu, ajustes));
  const a = ajustes.get(f);
  const enAgosto = !especiales.has(f) && temporadaDe(f)?.precios.soloSemanas === true;
  // «Se alquila solo» en agosto solo vale con precio propio.
  if (enAgosto && (a?.minimo !== 1 || a?.precio == null)) return TEXTO_SEMANAS_AGOSTO;
  if (a?.incluir?.length) {
    const otros = a.incluir.filter((d) => d !== f);
    if (otros.length) return `En esta fecha la reserva tiene que incluir ${listaDeDias(a.incluir)}.`;
  }
  if (a?.minimo != null) return a.minimo > 1 ? `En esta fecha la reserva mínima es de ${a.minimo} días.` : null;
  const e = etiquetaDia(f, especiales, ajustes);
  if (e.tipo === "minimo2") return TEXTO_MINIMO_FINDE;
  if (e.tipo === "semana") return TEXTO_SEMANAS_AGOSTO;
  if (e.tipo === "precio" && e.minimo) return e.minimo === 7 ? TEXTO_SEMANAS_AGOSTO : TEXTO_MINIMO_FINDE;
  return null;
}

/** Días mínimos de una estancia que empiece por `f` (para proponer la salida en el calendario). */
export function minimoDelDia(
  f: string,
  especiales: ReadonlySet<string>,
  ajustes: AjustesDias = SIN_AJUSTES,
  puentes?: readonly Puente[]
): number {
  const pu = puenteDe(f, puentes);
  if (pu) {
    // Desde ese día, lo que falte para el mínimo dentro del puente (o hasta su final).
    const hastaFin = diasEntre(f, pu.hasta).length;
    const obligatorios = (ajustes.get(f)?.incluir ?? []).filter((d) => d > f).sort();
    const hastaObligatorio = obligatorios.length ? diasEntre(f, obligatorios[obligatorios.length - 1]).length : 1;
    return Math.max(Math.min(pu.minimo, hastaFin), hastaObligatorio);
  }
  const a = ajustes.get(f);
  if (!especiales.has(f) && temporadaDe(f)?.precios.soloSemanas && (a?.minimo !== 1 || a?.precio == null)) return 7;
  // Días obligatorios posteriores: la estancia llega al menos hasta el último.
  const posteriores = (a?.incluir ?? []).filter((d) => d > f).sort();
  if (posteriores.length) {
    const hasta = diasEntre(f, posteriores[posteriores.length - 1]).length;
    return Math.max(hasta, a?.minimo ?? 1);
  }
  if (a?.minimo != null) return a.minimo;
  const e = etiquetaDia(f, especiales, ajustes);
  if (e.tipo === "minimo2") return 2;
  if (e.tipo === "semana") return 7;
  if (e.tipo === "precio" && e.minimo) return e.minimo;
  return 1;
}

/* ── Precio de una estancia ── */

export type Cotizacion =
  | { tipo: "precio"; importe: number; concepto: string; dias: string[]; entrada: string; salida: string }
  | { tipo: "consultar"; motivo: string; dias: string[]; entrada: string; salida: string }
  | { tipo: "no_disponible"; motivo: string; dias: string[]; entrada: string; salida: string };

export type ContextoCotizacion = {
  /** Días ya ocupados (no se pueden reservar). */
  ocupados: ReadonlySet<string>;
  /** Fechas con precio especial: siempre «consultar». */
  especiales: ReadonlySet<string>;
  /** Primer día que se puede reservar online (normalmente mañana). */
  primerDiaReservable: string;
  /** Precios y mínimos puestos a mano desde el panel. */
  ajustes?: AjustesDias;
  /** Puentes y eventos con precio según las noches. */
  puentes?: readonly Puente[];
};

/**
 * Precio de quedarse los días de `primero` a `ultimo` (ambos incluidos; salida
 * a las 10:00 del día siguiente a `ultimo`).
 */
export function cotizar(primero: string, ultimo: string, ctx: ContextoCotizacion): Cotizacion {
  const dias = diasEntre(primero, ultimo);
  const entrada = primero;
  const salida = sumarDias(ultimo, 1);
  const base = { dias, entrada, salida };
  const ajustes = ctx.ajustes ?? SIN_AJUSTES;
  const precioAMano = (d: string) => ajustes.get(d)?.precio ?? null;

  if (!esFechaValida(primero) || !esFechaValida(ultimo) || ultimo < primero) {
    return { tipo: "no_disponible", motivo: "Fechas no válidas.", ...base };
  }
  if (primero < ctx.primerDiaReservable) {
    return { tipo: "consultar", motivo: "Para entrar hoy, escríbenos por WhatsApp y te decimos si es posible.", ...base };
  }
  const ocupado = dias.find((d) => ctx.ocupados.has(d));
  if (ocupado) {
    return { tipo: "no_disponible", motivo: `El ${fechaLarga(ocupado)} ya está ocupado.`, ...base };
  }
  const n = dias.length;
  // Mínimo de días puesto a mano en algún día de la estancia.
  for (const d of dias) {
    const m = ajustes.get(d)?.minimo;
    // En agosto se reserva por semanas: un mínimo a mano allí no cambia la regla.
    if (!ctx.especiales.has(d) && temporadaDe(d)?.precios.soloSemanas) continue;
    // En un puente manda su propio mínimo de noches.
    if (puenteDe(d, ctx.puentes)) continue;
    if (m != null && n < m) {
      return {
        tipo: "no_disponible",
        motivo: `En esta fecha la reserva mínima es de ${m} días (el ${fechaLarga(d).replace(/ de \d{4}$/, "")}).`,
        ...base,
      };
    }
  }
  // Días que la estancia tiene que incluir (p. ej. el viernes y el sábado de un evento).
  const faltan = faltanObligatorios(dias, ajustes);
  if (faltan.length) {
    return {
      tipo: "no_disponible",
      motivo: `En esas fechas la reserva tiene que incluir ${listaDeDias(faltan)}.`,
      ...base,
    };
  }
  // Puentes y eventos con precio según las noches: mandan sobre todo lo demás en sus días.
  if (ctx.puentes?.length && dias.some((d) => puenteDe(d, ctx.puentes))) return cotizarConPuentes(dias, ctx, base);
  // Más de 7 días sin agosto: por tramos y un 20 % de descuento.
  if (n > 7 && !dias.some((d) => temporadaDe(d)?.precios.soloSemanas && !ctx.especiales.has(d))) return cotizarLarga(dias, ctx, base);
  // Un día con precio puesto a mano se puede reservar aunque sea fecha especial.
  if (dias.some((d) => ctx.especiales.has(d) && precioAMano(d) == null)) {
    return { tipo: "consultar", motivo: "Esas fechas tienen precio especial: escríbenos y te lo damos al momento.", ...base };
  }
  const ok = (importe: number, concepto: string): Cotizacion => ({ tipo: "precio", importe, concepto, ...base });
  const consultar = (motivo: string): Cotizacion => ({ tipo: "consultar", motivo, ...base });

  // Días con precio a mano que se cobran tal cual: fecha especial, sin tarifa
  // publicada, o días que el dueño deja alquilar solos («se alquila solo»).
  const libreAMano = (d: string) =>
    precioAMano(d) != null && (ctx.especiales.has(d) || !temporadaDe(d) || ajustes.get(d)?.minimo === 1);
  if (dias.every(libreAMano)) {
    const total = dias.reduce((acc, d) => acc + precioAMano(d)!, 0);
    return total > 0 ? ok(total, n === 1 ? "Precio del día" : `${n} días`) : consultar("Escríbenos y te damos el precio.");
  }
  if (dias.some((d) => !temporadaDe(d) && precioAMano(d) == null)) {
    return consultar("Aún no hay tarifas publicadas para esas fechas: escríbenos y te damos precio.");
  }
  // Días que van «fuera de tabla» (especiales o sin tarifa, ya con precio a mano).
  const fueraDeTabla = (d: string) => ctx.especiales.has(d) || !temporadaDe(d);
  const tarifas = new Set(dias.filter((d) => !fueraDeTabla(d)).map((d) => temporadaDe(d)!.precios));
  // Estancia que cruza dos temporadas: cada día con la tarifa de la suya. También
  // agosto con días pegados fuera de tabla (fecha especial o sin tarifa, con precio).
  const soloAgosto = tarifas.size === 1 && Array.from(tarifas)[0].soloSemanas === true;
  if (tarifas.size > 1 || (soloAgosto && dias.some((d) => fueraDeTabla(d) && !temporadaDe(d)?.precios.soloSemanas))) {
    return cotizarVariasTemporadas(dias, ctx, base);
  }
  if (tarifas.size !== 1) return consultar("Escríbenos y te damos el precio.");
  const p = Array.from(tarifas)[0];
  const ds = diaSemana(primero);

  // Agosto: semana o quincena de lunes a lunes; más, a consultar.
  // Cada día vale la séptima parte de la semana; un precio a mano sustituye esa parte.
  if (p.soloSemanas) {
    if (p.semana != null && ds === 1 && n % 7 === 0) {
      const parte = p.semana / 7;
      const semanas = n / 7;
      const bruto = dias.reduce((acc, d) => acc + (precioAMano(d) ?? parte), 0);
      const precio = precioSemanasAgosto(bruto, semanas, p.semana);
      if (precio == null) return consultar(TEXTO_MAS_SEMANAS_AGOSTO);
      const total = Math.round(precio);
      if (total <= 0) return consultar("Escríbenos y te damos el precio.");
      return ok(total, `${conceptoSemanasAgosto(semanas)} (lunes a lunes)`);
    }
    return { tipo: "no_disponible", motivo: TEXTO_SEMANAS_AGOSTO, ...base };
  }
  if (n > 7) return cotizarLarga(dias, ctx, base);

  // Cada día vale su parte de la tabla: su precio suelto o su parte del pack de
  // fin de semana (viernes a domingo, viernes y sábado, o sábado y domingo). Un
  // precio a mano sustituye esa parte; dentro de un pack, si el día tiene precio
  // suelto, se le aplica la misma rebaja que lleva el pack.
  const valorAMano = (d: string, parte: number): number => {
    const m = precioAMano(d)!;
    const suelto = precioSuelto(p, diaSemana(d));
    return suelto != null && suelto > 0 ? Math.round((m * parte) / suelto) : m;
  };
  const rompePack = (desde: number, cuantos: number) => dias.slice(desde, desde + cuantos).some(fueraDeTabla);
  let total = 0;
  let packs = 0;
  let hayAMano = false;
  let diferenciaAMano = 0; // lo que cambian los precios a mano respecto a la tabla
  const entreSemana: number[] = []; // valor de cada día de lunes a jueves
  const sumarPack = (desde: number, partes: number[]) => {
    partes.forEach((parte, k) => {
      const d = dias[desde + k];
      const v = precioAMano(d) != null ? valorAMano(d, parte) : parte;
      if (precioAMano(d) != null) {
        hayAMano = true;
        diferenciaAMano += v - parte;
      }
      total += v;
    });
    packs++;
  };
  for (let i = 0; i < n; ) {
    const d = dias[i];
    const dsi = diaSemana(d);
    const m = precioAMano(d);
    if (fueraDeTabla(d)) {
      total += m!;
      hayAMano = true;
      i++;
      continue;
    }
    if (dsi === 5 && i + 2 < n && p.finde3 != null && p.finde2 != null && !rompePack(i, 3)) {
      const mitad = Math.round(p.finde2 / 2);
      sumarPack(i, [mitad, p.finde2 - mitad, p.finde3 - p.finde2]);
      i += 3;
      continue;
    }
    if ((dsi === 5 || dsi === 6) && i + 1 < n && p.finde2 != null && !rompePack(i, 2)) {
      const mitad = Math.round(p.finde2 / 2);
      sumarPack(i, [mitad, p.finde2 - mitad]);
      i += 2;
      continue;
    }
    const suelto = precioSuelto(p, dsi);
    if (suelto == null) {
      // Día que la tabla no vende suelto: solo si el dueño lo deja alquilar solo.
      if (m != null && ajustes.get(d)?.minimo === 1) {
        total += m;
        hayAMano = true;
        i++;
        continue;
      }
      if (n === 1 && p.finde2 != null) return { tipo: "no_disponible", motivo: TEXTO_MINIMO_FINDE, ...base };
      return consultar(
        dsi === 0 && p.finde2 != null
          ? "En estas fechas el fin de semana se alquila entrando el viernes o el sábado: escríbenos y te ayudamos."
          : "Para esas fechas el precio se da a medida: escríbenos por WhatsApp y te lo damos al momento."
      );
    }
    const v = m ?? suelto;
    if (m != null) {
      hayAMano = true;
      diferenciaAMano += m - suelto;
    }
    total += v;
    if (dsi >= 1 && dsi <= 4) entreSemana.push(v);
    i++;
  }
  // 2 o más días entre semana: 20 % de descuento sobre lo que valen esos días.
  let descuento = 0;
  if (entreSemana.length >= 2) {
    descuento = Math.round(entreSemana.reduce((a, b) => a + b, 0) * DESCUENTO_ENTRE_SEMANA);
    total -= descuento;
  }
  // Semana de lunes a lunes sin precios a mano: su precio. Y nunca más que la
  // semana (más lo que cambien los precios a mano), salvo con fechas especiales.
  let topeSemana = false;
  let esSemana = false;
  if (p.semana != null && !dias.some(fueraDeTabla)) {
    if (n === 7 && ds === 1 && !hayAMano) {
      total = p.semana;
      esSemana = true;
    } else if (total > p.semana + diferenciaAMano) {
      total = p.semana + diferenciaAMano;
      topeSemana = true;
    }
  }
  total = Math.round(total);
  if (total <= 0) return consultar("Escríbenos y te damos el precio.");

  let concepto: string;
  if (esSemana) {
    concepto = "Semana (lunes a lunes)";
  } else if (topeSemana) {
    concepto = `${n} días (precio de semana)`;
  } else if (n === 1) {
    concepto = ds === 5 ? "Viernes" : ds === 6 ? "Sábado" : ds === 0 ? "Domingo" : "Día entre semana";
  } else if (packs === 1 && n === 2) {
    concepto = "Fin de semana (2 días)";
  } else if (packs === 1 && n === 3 && ds === 5 && p.finde3 != null) {
    concepto = "Fin de semana (3 días)";
  } else {
    concepto = `${n} días`;
  }
  if (descuento > 0 && !topeSemana && !esSemana) concepto += ` (−${Math.round(DESCUENTO_ENTRE_SEMANA * 100)} % entre semana)`;
  return ok(total, concepto);
}

/**
 * Estancia que cruza temporadas (decisión del dueño, 17/12/2026): cada día va
 * con la tarifa de SU temporada y con las mismas reglas que dentro de una.
 * La estancia se parte en tramos seguidos (antes de agosto, agosto, después):
 * - un tramo de una sola temporada se cotiza igual que siempre (packs de fin
 *   de semana, 20 % entre semana, precio y tope de semana, precios a mano);
 * - un tramo que cruza temporadas: cada día su parte del pack o su precio
 *   suelto de su temporada, 20 % en 2 o más días de lunes a jueves, y nunca
 *   más que la semana más cara de sus temporadas;
 * - agosto: semanas completas de lunes a lunes (precio fijo de 1 a 4 semanas), salvo días
 *   con precio a mano que se alquilan solos.
 */
/**
 * Estancia que toca algún puente: cada tramo dentro de un puente vale lo que diga
 * el puente según sus noches; el resto, su precio de siempre.
 */
function cotizarConPuentes(dias: string[], ctx: ContextoCotizacion, base: { dias: string[]; entrada: string; salida: string }): Cotizacion {
  const ajustes = ctx.ajustes ?? SIN_AJUSTES;
  // Mínimos y días obligatorios ya se comprobaron con la estancia entera.
  const ajustesTramo: AjustesDias = new Map(
    Array.from(ajustes.entries()).map(([d, a]) => [d, { precio: a.precio, minimo: a.minimo === 1 ? 1 : null }])
  );
  const ctxTramo: ContextoCotizacion = { ...ctx, ajustes: ajustesTramo, puentes: [] };
  const tramos: Array<{ puente: Puente | null; dias: string[] }> = [];
  for (const d of dias) {
    const p = puenteDe(d, ctx.puentes);
    const ultimo = tramos[tramos.length - 1];
    if (ultimo && ultimo.puente === p) ultimo.dias.push(d);
    else tramos.push({ puente: p, dias: [d] });
  }
  let total = 0;
  const partes: string[] = [];
  for (const t of tramos) {
    if (t.puente) {
      const p = t.puente;
      const k = t.dias.length;
      if (k < p.minimo) {
        return {
          tipo: "no_disponible",
          motivo: `En ${p.nombre} la reserva mínima es de ${p.minimo} noches dentro del puente (del ${fechaLarga(p.desde).replace(/ de \d{4}$/, "")} al ${fechaLarga(p.hasta).replace(/ de \d{4}$/, "")}).`,
          ...base,
        };
      }
      const precio = p.precios[String(k)];
      if (!(precio > 0)) {
        return { tipo: "consultar", motivo: `Para ${k} noches en ${p.nombre}, escríbenos y te damos el precio.`, ...base };
      }
      total += precio;
      partes.push(`${p.nombre} (${k} noches)`);
      continue;
    }
    const c = cotizar(t.dias[0], t.dias[t.dias.length - 1], ctxTramo);
    if (c.tipo !== "precio") return { ...c, ...base };
    total += c.importe;
    partes.push(c.concepto);
  }
  return { tipo: "precio", importe: Math.round(total), concepto: partes.join(" + "), ...base };
}

/**
 * Más de 7 días fuera de agosto: una semana (7 días seguidos) a su precio de siempre y
 * el resto de noches, a su precio con un 20 % de descuento. Se prueba dónde cae la
 * semana y se queda el precio más bajo que sea válido. Los días de precio especial
 * (eventos con precio a mano) nunca llevan descuento. Y nunca sale más barata que una
 * estancia más corta que quepa dentro (añadir una noche no abarata).
 */
function cotizarLarga(dias: string[], ctx: ContextoCotizacion, base: { dias: string[]; entrada: string; salida: string }): Cotizacion {
  const ajustes = ctx.ajustes ?? SIN_AJUSTES;
  // Mínimos y días obligatorios ya se comprobaron con la estancia entera.
  const ajustesTramo: AjustesDias = new Map(
    Array.from(ajustes.entries()).map(([d, a]) => [d, { precio: a.precio, minimo: a.minimo === 1 ? 1 : null }])
  );
  const ctxTramo: ContextoCotizacion = { ...ctx, ajustes: ajustesTramo };
  const precioAMano = (d: string) => ajustes.get(d)?.precio ?? null;
  const esEspecial = (d: string) => (ctx.especiales.has(d) || !temporadaDe(d)) && precioAMano(d) != null;
  let primerFallo: Cotizacion | null = null;
  const memoTrozo = new Map<string, number | null>();
  /** Precio de dias[i..j] (hasta 7 días) con su tarifa de siempre; null si no vale. */
  const corto = (i: number, j: number): number | null => {
    const k = `${i}|${j}`;
    if (memoTrozo.has(k)) return memoTrozo.get(k)!;
    const q = cotizar(dias[i], dias[j], ctxTramo);
    if (q.tipo !== "precio") primerFallo ??= q;
    const v = q.tipo === "precio" ? q.importe : null;
    memoTrozo.set(k, v);
    return v;
  };
  /** Precio de dias[i..j] en tramos de hasta 7 días. */
  const trozo = (i: number, j: number): number | null => {
    let suma = 0;
    for (let a = i; a <= j; a += 7) {
      const p = corto(a, Math.min(a + 6, j));
      if (p == null) return null;
      suma += p;
    }
    return suma;
  };
  const especiales = (i: number, j: number) => {
    let s = 0;
    for (let a = i; a <= j; a++) if (esEspecial(dias[a])) s += precioAMano(dias[a])!;
    return s;
  };
  const memoB = new Map<string, number | null>();
  /** Semana a su precio + resto con −20 %, la combinación más barata (dias[i..j], 8 días o más). */
  const B = (i: number, j: number): number | null => {
    const key = `${i}|${j}`;
    if (memoB.has(key)) return memoB.get(key)!;
    let mejor: number | null = null;
    for (let k = i; k + 6 <= j; k++) {
      const semana = corto(k, k + 6);
      if (semana == null) continue;
      let extra = 0;
      let esp = 0;
      let vale = true;
      for (const [a, b] of [[i, k - 1], [k + 7, j]]) {
        if (a > b) continue;
        const p = trozo(a, b);
        if (p == null) {
          vale = false;
          break;
        }
        extra += p;
        esp += especiales(a, b);
      }
      if (!vale) continue;
      const total = semana + esp + Math.max(0, extra - esp) * (1 - DESCUENTO_ESTANCIA_LARGA);
      if (mejor == null || total < mejor) mejor = total;
    }
    memoB.set(key, mejor);
    return mejor;
  };
  const memoF = new Map<string, number | null>();
  /** Lo que vale dias[i..j] sin ser nunca menos que una estancia más corta dentro. */
  const F = (i: number, j: number): number | null => {
    if (j - i + 1 <= 7) return corto(i, j);
    const key = `${i}|${j}`;
    if (memoF.has(key)) return memoF.get(key)!;
    const candidatos = [B(i, j), F(i + 1, j), F(i, j - 1)].filter((v): v is number => v != null);
    const v = B(i, j) == null ? null : Math.max(...candidatos);
    memoF.set(key, v);
    return v;
  };
  const n = dias.length;
  const propio = B(0, n - 1);
  if (propio == null) {
    const fallo = primerFallo as Cotizacion | null;
    if (fallo?.tipo === "consultar" && c0EsEspecial(fallo)) return { ...fallo, ...base };
    return { tipo: "consultar", motivo: "Para esas fechas, escríbenos y te damos el precio.", ...base };
  }
  const total = Math.round(F(0, n - 1)!);
  const suelo = total > Math.round(propio);
  return {
    tipo: "precio",
    importe: total,
    concepto: suelo
      ? `${n} días (precio de una estancia más corta dentro)`
      : `${n} días (−${Math.round(DESCUENTO_ESTANCIA_LARGA * 100)} % a partir de la 8.ª noche)`,
    ...base,
  };
}

function c0EsEspecial(c: Cotizacion): boolean {
  return c.tipo === "consultar" && /precio especial|tarifas publicadas/.test(c.motivo);
}

function cotizarVariasTemporadas(
  dias: string[],
  ctx: ContextoCotizacion,
  base: { dias: string[]; entrada: string; salida: string }
): Cotizacion {
  const ajustes = ctx.ajustes ?? SIN_AJUSTES;
  const precioAMano = (d: string) => ajustes.get(d)?.precio ?? null;
  const consultar = (motivo: string): Cotizacion => ({ tipo: "consultar", motivo, ...base });
  const esAgosto = (d: string) => temporadaDe(d)?.precios.soloSemanas === true;
  const libreAMano = (d: string) =>
    precioAMano(d) != null && (ctx.especiales.has(d) || !temporadaDe(d) || ajustes.get(d)?.minimo === 1);
  // Los mínimos de días ya se comprobaron con la estancia entera: en cada tramo no cuentan
  // (sí «se alquila solo»).
  const ajustesTramo: AjustesDias = new Map(
    Array.from(ajustes.entries()).map(([d, a]) => [d, { precio: a.precio, minimo: a.minimo === 1 ? 1 : null }])
  );
  const ctxTramo: ContextoCotizacion = { ...ctx, ajustes: ajustesTramo };

  // Tramos seguidos de agosto / fuera de agosto.
  const tramos: string[][] = [];
  for (const d of dias) {
    const ultimo = tramos[tramos.length - 1];
    if (ultimo && esAgosto(ultimo[0]) === esAgosto(d)) ultimo.push(d);
    else tramos.push([d]);
  }

  // Primero las semanas de agosto: si no están completas, es lo que hay que decir.
  for (const tramo of tramos) {
    if (!esAgosto(tramo[0]) || tramo.every(libreAMano)) continue;
    const p = temporadaDe(tramo[0])!.precios;
    if (p.semana == null || diaSemana(tramo[0]) !== 1 || tramo.length % 7 !== 0) {
      return { tipo: "no_disponible", motivo: TEXTO_SEMANAS_AGOSTO, ...base };
    }
  }

  let total = 0;
  const partes: string[] = [];
  for (const tramo of tramos) {
    if (esAgosto(tramo[0])) {
      if (tramo.every(libreAMano)) {
        total += tramo.reduce((acc, d) => acc + precioAMano(d)!, 0);
        partes.push(`${tramo.length} día${tramo.length === 1 ? "" : "s"} de agosto (precio puesto a mano)`);
        continue;
      }
      const p = temporadaDe(tramo[0])!.precios;
      if (p.semana == null || diaSemana(tramo[0]) !== 1 || tramo.length % 7 !== 0) {
        return { tipo: "no_disponible", motivo: TEXTO_SEMANAS_AGOSTO, ...base };
      }
      const semanas = tramo.length / 7;
      const bruto = tramo.reduce((acc, d) => acc + (precioAMano(d) ?? temporadaDe(d)!.precios.semana! / 7), 0);
      const precio = precioSemanasAgosto(bruto, semanas, temporadaDe(tramo[0])!.precios.semana!);
      if (precio == null) return consultar(TEXTO_MAS_SEMANAS_AGOSTO);
      total += precio;
      partes.push(`${conceptoSemanasAgosto(semanas)} de agosto`);
      continue;
    }
    const temporadas = new Set(tramo.filter((d) => !ctx.especiales.has(d) && temporadaDe(d)).map((d) => temporadaDe(d)!.precios));
    if (temporadas.size <= 1) {
      const c = cotizar(tramo[0], tramo[tramo.length - 1], ctxTramo);
      if (c.tipo !== "precio") {
        // Un domingo suelto pegado a otra temporada: el fin de semana se empieza viernes o sábado.
        if (tramo.length === 1 && diaSemana(tramo[0]) === 0 && precioAMano(tramo[0]) == null) {
          return consultar("En estas fechas el fin de semana se alquila entrando el viernes o el sábado: escríbenos y te ayudamos.");
        }
        return { ...c, ...base };
      }
      total += c.importe;
      partes.push(c.concepto);
      continue;
    }
    if (tramo.length > 7) {
      const q = cotizarLarga(tramo, ctxTramo, base);
      if (q.tipo !== "precio") return { ...q, ...base };
      total += q.importe;
      partes.push(q.concepto);
      continue;
    }
    const r = tramoVariasTemporadas(tramo, ctx);
    if (typeof r === "string") return consultar(r);
    total += r.importe;
    partes.push(r.concepto);
  }

  total = Math.round(total);
  if (total <= 0) return consultar("Escríbenos y te damos el precio.");
  const n = dias.length;
  const concepto = partes.length === 1 ? partes[0] : `${n} días: ${partes.join(" + ")}`;
  return { tipo: "precio", importe: total, concepto, ...base };
}

/** Un tramo (fuera de agosto, como mucho 7 días) que cruza temporadas. Devuelve el motivo si no se puede. */
function tramoVariasTemporadas(dias: string[], ctx: ContextoCotizacion): { importe: number; concepto: string } | string {
  const ajustes = ctx.ajustes ?? SIN_AJUSTES;
  const precioAMano = (d: string) => ajustes.get(d)?.precio ?? null;
  const fueraDeTabla = (d: string) => ctx.especiales.has(d) || !temporadaDe(d);
  const tarifa = (d: string) => temporadaDe(d)!.precios;
  const n = dias.length;
  if (n > 7) return "Para estancias de más de una semana, escríbenos y te damos precio.";

  let total = 0;
  let diferenciaAMano = 0;
  const entreSemana: number[] = [];
  /** Valor de un día con parte `parte`; un precio a mano la sustituye (en proporción si tiene precio suelto). */
  const valor = (d: string, parte: number): number => {
    const m = precioAMano(d);
    if (m == null) return parte;
    const suelto = precioSuelto(tarifa(d), diaSemana(d));
    const v = suelto != null && suelto > 0 ? Math.round((m * parte) / suelto) : m;
    diferenciaAMano += v - parte;
    return v;
  };
  const enTabla = (i: number, k: number) => {
    for (let j = i; j < i + k; j++) if (j >= n || fueraDeTabla(dias[j])) return false;
    return true;
  };
  const mitad = (p: PreciosTemporada) => Math.round(p.finde2! / 2);

  for (let i = 0; i < n; ) {
    const d = dias[i];
    const m = precioAMano(d);
    if (fueraDeTabla(d)) {
      total += m!;
      i++;
      continue;
    }
    const ds = diaSemana(d);
    if (ds === 5 && enTabla(i, 3)) {
      const [v, sa, dom] = [tarifa(dias[i]), tarifa(dias[i + 1]), tarifa(dias[i + 2])];
      if (v.finde2 != null && sa.finde2 != null && dom.finde2 != null && dom.finde3 != null) {
        if (v === sa) {
          // Viernes y sábado de la misma temporada: el domingo es lo que va del pack de 2 al de 3 de la suya.
          total += valor(dias[i], mitad(v)) + valor(dias[i + 1], sa.finde2 - mitad(sa)) + valor(dias[i + 2], dom.finde3 - dom.finde2);
        } else {
          // Viernes de otra temporada: sábado y domingo, su pack de 2; el viernes, el tercer día
          // de su temporada (lo que va del pack de 2 al de 3), o su precio suelto si no hay pack de 3.
          const sueltoV = v.finde3 != null ? v.finde3 - v.finde2 : precioSuelto(v, 5) ?? mitad(v);
          total += valor(dias[i], sueltoV) + valor(dias[i + 1], mitad(sa)) + valor(dias[i + 2], dom.finde2 - mitad(dom));
        }
        i += 3;
        continue;
      }
    }
    if ((ds === 5 || ds === 6) && enTabla(i, 2)) {
      const [a, b] = [tarifa(dias[i]), tarifa(dias[i + 1])];
      if (a.finde2 != null && b.finde2 != null) {
        total += valor(dias[i], mitad(a)) + valor(dias[i + 1], b.finde2 - mitad(b));
        i += 2;
        continue;
      }
    }
    const suelto = precioSuelto(tarifa(d), ds);
    if (suelto == null) {
      if (m != null && ajustes.get(d)?.minimo === 1) {
        total += m;
        i++;
        continue;
      }
      return ds === 0 && tarifa(d).finde2 != null
        ? "En estas fechas el fin de semana se alquila entrando el viernes o el sábado: escríbenos y te ayudamos."
        : "Para esas fechas el precio se da a medida: escríbenos por WhatsApp y te lo damos al momento.";
    }
    const v = valor(d, suelto);
    total += v;
    if (ds >= 1 && ds <= 4) entreSemana.push(v);
    i++;
  }

  let concepto = `${n} días`;
  if (entreSemana.length >= 2) {
    total -= Math.round(entreSemana.reduce((a, b) => a + b, 0) * DESCUENTO_ENTRE_SEMANA);
    concepto += ` (−${Math.round(DESCUENTO_ENTRE_SEMANA * 100)} % entre semana)`;
  }
  // Nunca más que la semana más cara de sus temporadas (más lo que cambien los precios a mano).
  const semanas = dias.filter((d) => !fueraDeTabla(d)).map((d) => tarifa(d).semana).filter((x): x is number => x != null);
  if (semanas.length && !dias.some(fueraDeTabla)) {
    const tope = Math.max(...semanas) + diferenciaAMano;
    if (total > tope) {
      total = tope;
      concepto = `${n} días (precio de semana)`;
    }
  }
  return { importe: Math.round(total), concepto };
}

/* ── Tabla de tarifas de la web ── */

export type FilaTarifa = { type: string; price: string; note: string };

function precioTexto(n: number): string {
  return `${miles(n)}€`;
}

export function filasTarifa(p: PreciosTemporada): FilaTarifa[] {
  if (p.soloSemanas) {
    return [
      { type: "Semana (lunes a lunes)", price: precioTexto(p.semana!), note: "Solo semanas completas" },
      {
        type: "Quincena (lunes a lunes)",
        price: precioTexto(PRECIO_QUINCENA_AGOSTO),
        note: `3 semanas ${precioTexto(PRECIOS_SEMANAS_AGOSTO[3])} · 4 semanas ${precioTexto(PRECIOS_SEMANAS_AGOSTO[4])}`,
      },
    ];
  }
  const filas: FilaTarifa[] = [];
  if (p.entreSemana != null) filas.push({ type: "Día entre semana", price: precioTexto(p.entreSemana), note: `2 o más días: −${Math.round(DESCUENTO_ENTRE_SEMANA * 100)} %` });
  if (p.viernes != null) filas.push({ type: "Viernes", price: precioTexto(p.viernes), note: "" });
  if (p.sabado != null) filas.push({ type: "Sábado", price: precioTexto(p.sabado), note: "" });
  if (p.domingo != null) filas.push({ type: "Domingo", price: precioTexto(p.domingo), note: "" });
  if (p.finde2 != null) filas.push({ type: "Fin de semana (2 días)", price: precioTexto(p.finde2), note: "" });
  if (p.finde3 != null) filas.push({ type: "Fin de semana (3 días)", price: precioTexto(p.finde3), note: "" });
  if (p.semana != null) {
    filas.push({ type: "Semana (lunes a lunes)", price: precioTexto(p.semana), note: "" });
  } else {
    filas.push({ type: "Semana", price: "Suma de los días", note: "Con el descuento entre semana" });
  }
  filas.push({ type: "Más de 7 días (quincenas…)", price: `−${Math.round(DESCUENTO_ESTANCIA_LARGA * 100)} %`, note: "En las noches a partir de la 8.ª" });
  return filas;
}

/** Bloques de la tabla de tarifas de un año, en el orden de la web. */
export function tablaTarifas(anio: number): Array<{ period: string; rows: FilaTarifa[] }> {
  return TEMPORADAS.filter((t) => t.desde.startsWith(String(anio))).map((t) => ({ period: t.titulo, rows: filasTarifa(t.precios) }));
}

/* ── Fechas especiales por defecto (precio a consultar) ── */

/**
 * Navidad, fin de año, Reyes y Semana Santa: precio especial, siempre a
 * consultar. El dueño añade o quita más desde el panel (Feria, Mundial de
 * Motociclismo, Puro Latino, puentes…).
 */
export const FECHAS_ESPECIALES_INICIALES: Array<{ fecha: string; motivo: string }> = [
  ...diasEntre("2026-12-24", "2026-12-26").map((fecha) => ({ fecha, motivo: "Navidad" })),
  ...diasEntre("2026-12-31", "2027-01-01").map((fecha) => ({ fecha, motivo: "Fin de año" })),
  ...diasEntre("2027-01-05", "2027-01-06").map((fecha) => ({ fecha, motivo: "Reyes" })),
  ...diasEntre("2027-03-25", "2027-03-28").map((fecha) => ({ fecha, motivo: "Semana Santa" })),
  ...diasEntre("2027-12-24", "2027-12-26").map((fecha) => ({ fecha, motivo: "Navidad" })),
  { fecha: "2027-12-31", motivo: "Fin de año" },
];
