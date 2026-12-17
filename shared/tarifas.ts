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
/** Descuento de agosto por reservar 2 o más semanas seguidas (decisión del dueño, 17/12/2026). */
export const DESCUENTO_SEMANAS_AGOSTO = 0.2;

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

const BAJA: PreciosTemporada = { entreSemana: 250, viernes: 350, sabado: 350, domingo: 250, finde2: 550, finde3: 650, semana: null };
const ABRIL: PreciosTemporada = { entreSemana: 250, viernes: 450, sabado: 450, domingo: 300, finde2: 650, finde3: 750, semana: null };
const MAYO_JUNIO: PreciosTemporada = { entreSemana: 350, viernes: null, sabado: null, domingo: null, finde2: 1050, finde3: 1250, semana: 2050 };
const VERANO: PreciosTemporada = { entreSemana: 450, viernes: null, sabado: null, domingo: null, finde2: 1550, finde3: 1850, semana: 3050 };
const AGOSTO: PreciosTemporada = { entreSemana: null, viernes: null, sabado: null, domingo: null, finde2: null, finde3: null, semana: 3500, soloSemanas: true };
const SEPTIEMBRE_1: PreciosTemporada = { entreSemana: 350, viernes: null, sabado: null, domingo: null, finde2: 1250, finde3: 1550, semana: 2050 };
const SEPTIEMBRE_2: PreciosTemporada = { entreSemana: 250, viernes: null, sabado: null, domingo: null, finde2: 1050, finde3: 1250, semana: 1550 };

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
export type AjusteDia = { precio: number | null; minimo: number | null };
export type AjustesDias = ReadonlyMap<string, AjusteDia>;
const SIN_AJUSTES: AjustesDias = new Map();

export type EtiquetaDia =
  | { tipo: "precio"; importe: number; minimo?: number }
  | { tipo: "minimo2"; minimo?: number } // fin de semana de 2 días como mínimo
  | { tipo: "semana"; importe: number } // solo semanas completas
  | { tipo: "consultar" }
  | { tipo: "sin_tarifa" };

export function etiquetaDia(f: string, especiales: ReadonlySet<string>, ajustes: AjustesDias = SIN_AJUSTES): EtiquetaDia {
  const a = ajustes.get(f);
  const minimo = a?.minimo != null && a.minimo > 1 ? a.minimo : undefined;
  if (a?.precio != null) {
    // Sin «se alquila solo», un día de agosto o de fin de semana de temporada alta
    // sigue con su mínimo aunque tenga precio propio.
    let m = minimo;
    if (m == null && a.minimo !== 1 && !especiales.has(f) && noSeVendeSuelto(f)) {
      m = temporadaDe(f)?.precios.soloSemanas ? 7 : 2;
    }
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

/**
 * Lo que vale un día en la tabla aunque no se venda suelto: su precio suelto; en
 * agosto, la séptima parte de la semana; en un fin de semana de temporada alta, su
 * parte del pack (viernes y sábado, la mitad del de 2 días; domingo, lo que añade
 * el de 3 días). Un precio a mano se cobra como diferencia sobre esto.
 */
function precioEquivalente(f: string, especiales: ReadonlySet<string>): number | null {
  if (especiales.has(f)) return null;
  const t = temporadaDe(f);
  if (!t) return null;
  const p = t.precios;
  if (p.soloSemanas) return p.semana != null ? Math.round(p.semana / 7) : null;
  const ds = diaSemana(f);
  const suelto = precioSuelto(p, ds);
  if (suelto != null) return suelto;
  if (p.finde2 == null) return null;
  if (ds === 5 || ds === 6) return Math.round(p.finde2 / 2);
  if (ds === 0) return p.finde3 != null ? p.finde3 - p.finde2 : Math.round(p.finde2 / 2);
  return null;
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
export function textoMinimo(f: string, especiales: ReadonlySet<string>, ajustes: AjustesDias = SIN_AJUSTES): string | null {
  const a = ajustes.get(f);
  if (a?.minimo != null) return a.minimo > 1 ? `En esta fecha la reserva mínima es de ${a.minimo} días.` : null;
  const e = etiquetaDia(f, especiales, ajustes);
  if (e.tipo === "minimo2") return TEXTO_MINIMO_FINDE;
  if (e.tipo === "semana") return TEXTO_SEMANAS_AGOSTO;
  if (e.tipo === "precio" && e.minimo) return e.minimo === 7 ? TEXTO_SEMANAS_AGOSTO : TEXTO_MINIMO_FINDE;
  return null;
}

/** Días mínimos de una estancia que empiece por `f` (para proponer la salida en el calendario). */
export function minimoDelDia(f: string, especiales: ReadonlySet<string>, ajustes: AjustesDias = SIN_AJUSTES): number {
  const a = ajustes.get(f);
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
    if (m != null && n < m) {
      return {
        tipo: "no_disponible",
        motivo: `En esta fecha la reserva mínima es de ${m} días (el ${fechaLarga(d).replace(/ de \d{4}$/, "")}).`,
        ...base,
      };
    }
  }
  // Un día con precio puesto a mano se puede reservar aunque sea fecha especial.
  if (dias.some((d) => ctx.especiales.has(d) && precioAMano(d) == null)) {
    return { tipo: "consultar", motivo: "Esas fechas tienen precio especial: escríbenos y te lo damos al momento.", ...base };
  }
  const ok = (importe: number, concepto: string): Cotizacion => ({ tipo: "precio", importe, concepto, ...base });

  // Un precio a mano funciona como subida o bajada sobre lo que vale ese día en
  // la tabla (así se mantienen los packs, la semana, los mínimos y los
  // descuentos). Se cobra tal cual («fijo») solo si el día no tiene valor de
  // tabla (fecha especial, sin tarifa) o si el dueño lo deja alquilar solo en un
  // día que la tabla no vende suelto.
  const equivalente = (d: string) => precioEquivalente(d, ctx.especiales);
  const esFijo = (d: string) =>
    precioAMano(d) != null && (equivalente(d) == null || (noSeVendeSuelto(d) && ajustes.get(d)?.minimo === 1));
  const fijos = dias.filter(esFijo);
  const deTabla = dias.filter((d) => !esFijo(d));

  // Todos los días con precio fijo a mano: la suma.
  if (deTabla.length === 0) {
    const total = dias.reduce((acc, d) => acc + (precioAMano(d) ?? 0), 0);
    return ok(total, n === 1 ? "Precio del día" : `${n} días`);
  }
  const tarifas = new Set(deTabla.map((d) => temporadaDe(d)?.precios ?? null));
  if (tarifas.has(null)) {
    return { tipo: "consultar", motivo: "Aún no hay tarifas publicadas para esas fechas: escríbenos y te damos precio.", ...base };
  }
  if (tarifas.size > 1) {
    return { tipo: "consultar", motivo: "Tu estancia cambia de temporada: escríbenos y te damos el precio.", ...base };
  }
  const p = temporadaDe(deTabla[0])!.precios;
  const ds = diaSemana(primero);
  // Diferencia de los precios a mano sobre el precio de tabla de su día.
  const ajuste = dias.reduce((acc, d) => {
    const m = precioAMano(d);
    const t = equivalente(d);
    return m != null && t != null && !esFijo(d) ? acc + (m - t) : acc;
  }, 0);

  // Agosto: semanas completas de lunes a lunes; 2 o más semanas, 20 % de descuento.
  if (p.soloSemanas && p.semana != null && ds === 1 && n % 7 === 0) {
    // Todos los precios a mano de la estancia cuentan como diferencia sobre la semana.
    const ajusteSemanas = dias.reduce((acc, d) => {
      const m = precioAMano(d);
      const t = equivalente(d);
      return m != null && t != null ? acc + (m - t) : acc;
    }, 0);
    const semanas = n / 7;
    if (semanas === 1) return ok(Math.max(0, p.semana + ajusteSemanas), "Semana (lunes a lunes)");
    const pct = Math.round(DESCUENTO_SEMANAS_AGOSTO * 100);
    return ok(
      Math.max(0, Math.round(semanas * p.semana * (1 - DESCUENTO_SEMANAS_AGOSTO)) + ajusteSemanas),
      `${semanas} semanas (lunes a lunes, −${pct} %)`
    );
  }
  if (p.soloSemanas) {
    return {
      tipo: "no_disponible",
      motivo: "En agosto se reserva por semanas completas, de lunes a lunes.",
      ...base,
    };
  }
  if (n > 7) {
    return { tipo: "consultar", motivo: "Para estancias de más de una semana, escríbenos y te damos precio.", ...base };
  }
  // Semana completa de lunes a lunes.
  if (n === 7 && ds === 1 && p.semana != null && fijos.length === 0) {
    return ok(p.semana + ajuste, "Semana (lunes a lunes)");
  }

  // Cada día a su precio y el fin de semana con su precio de pack (viernes a
  // domingo, viernes y sábado, o sábado y domingo), salvo que alguno de esos
  // días tenga un precio fijo a mano.
  const sinFijos = (desde: number, cuantos: number) => dias.slice(desde, desde + cuantos).every((d) => !esFijo(d));
  let total = 0;
  let packs = 0;
  let entreSemana = 0; // días de lunes a jueves cobrados a precio de tabla
  for (let i = 0; i < n; ) {
    const d = dias[i];
    const dsi = diaSemana(d);
    if (esFijo(d)) {
      total += precioAMano(d)!;
      i++;
      continue;
    }
    if (dsi === 5 && i + 2 < n && p.finde3 != null && sinFijos(i, 3)) {
      total += p.finde3;
      packs++;
      i += 3;
      continue;
    }
    if ((dsi === 5 || dsi === 6) && i + 1 < n && p.finde2 != null && sinFijos(i, 2)) {
      total += p.finde2;
      packs++;
      i += 2;
      continue;
    }
    const suelto = precioSuelto(p, dsi);
    if (suelto == null) {
      if (fijos.length > 0) {
        return {
          tipo: "consultar",
          motivo: "Ese fin de semana tiene un día con precio especial: escríbenos y te lo damos al momento.",
          ...base,
        };
      }
      if (n === 1 && p.finde2 != null && ajustes.get(d)?.minimo !== 1) {
        return { tipo: "no_disponible", motivo: TEXTO_MINIMO_FINDE, ...base };
      }
      return {
        tipo: "consultar",
        motivo:
          dsi === 0 && p.finde2 != null
            ? "En estas fechas el fin de semana se alquila entrando el viernes o el sábado: escríbenos y te ayudamos."
            : "Para esas fechas el precio se da a medida: escríbenos por WhatsApp y te lo damos al momento.",
        ...base,
      };
    }
    total += suelto;
    if (dsi >= 1 && dsi <= 4) entreSemana++;
    i++;
  }
  // 2 o más días entre semana: 20 % de descuento en esos días (decisión del dueño, 17/12/2026).
  let descuento = 0;
  if (entreSemana >= 2 && p.entreSemana != null) {
    descuento = Math.round(entreSemana * p.entreSemana * DESCUENTO_ENTRE_SEMANA);
    total -= descuento;
  }
  // Nunca más que la semana (si no hay precios fijos por medio).
  let topeSemana = false;
  if (p.semana != null && total > p.semana && fijos.length === 0) {
    total = p.semana;
    topeSemana = true;
  }
  total = Math.max(0, total + ajuste);

  let concepto: string;
  if (topeSemana) {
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
  if (descuento > 0 && !topeSemana) concepto += ` (−${Math.round(DESCUENTO_ENTRE_SEMANA * 100)} % entre semana)`;
  return ok(total, concepto);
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
        type: "2 semanas (lunes a lunes)",
        price: precioTexto(Math.round(2 * p.semana! * (1 - DESCUENTO_SEMANAS_AGOSTO))),
        note: `−${Math.round(DESCUENTO_SEMANAS_AGOSTO * 100)} % (también en 3 o 4 semanas)`,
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
    filas.push({ type: "Quincenas", price: "Consultar", note: "" });
  } else {
    filas.push({ type: "Semana", price: "Suma de los días", note: "Con el descuento entre semana" });
    filas.push({ type: "Quincenas", price: "Consultar", note: "" });
  }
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
