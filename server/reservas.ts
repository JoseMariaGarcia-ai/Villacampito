// server/reservas.ts
// Reservas online con pago por Stripe.
//
// 1. El cliente elige los días; el precio sale de shared/tarifas.ts y aquí se
//    vuelve a calcular (nunca se cobra el que manda el navegador).
// 2. Al ir a pagar se crea la reserva «pendiente» y sus días quedan apartados
//    APARTADO_MIN minutos (Stripe cierra el pago a los 30).
// 3. Cuando Stripe confirma el pago (aviso del webhook o la página de vuelta,
//    lo que llegue antes) la reserva pasa a «pagada», los días quedan ocupados
//    en el calendario y se avisa al dueño UNA sola vez.
// 4. Lo que no se paga se libera solo.

import { randomBytes } from "crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb, createClientIfNotExists } from "./db";
import { reservas, reservaDias, fechasEspeciales, diaAjustes, occupiedDates, calendarioExterno, puentes as tablaPuentes, type Reserva } from "../drizzle/schema";
import { cotizar, temporadaDe, diasEntre, sumarDias, fechaCorta, esFechaValida, FECHAS_ESPECIALES_INICIALES, type AjusteDia, type Cotizacion, type ContextoCotizacion, type Puente } from "../shared/tarifas";
import { hoyEnMadrid, normalizarTelefono } from "./whatsappUtil";
import { stripeConfigurado, crearSesionCheckout, leerSesionCheckout, caducarSesionCheckout, type SesionCheckout } from "./stripe";
import { avisarReservaPagada, enviarCorreoAviso, lineasAviso, confirmarAlCliente, localizador, avisarClienteConflicto } from "./avisosReserva";

/** Minutos que se apartan los días mientras se paga (la sesión de Stripe dura 30). */
const APARTADO_MIN = 40;
/** Stripe exige al menos 30 minutos: 31 para no quedarse justo en el borde. */
const SESION_STRIPE_SEG = 31 * 60;
/** Pagos abiertos a la vez con el mismo teléfono. */
const MAX_PENDIENTES_POR_TELEFONO = 2;

export class ErrorReserva extends Error {
  constructor(
    public codigo: "BAD_REQUEST" | "CONFLICT" | "PRECONDITION_FAILED" | "NOT_FOUND",
    mensaje: string
  ) {
    super(mensaje);
  }
}

/* Una operación de reservas a la vez (el servicio corre en una sola instancia). */
let cola: Promise<unknown> = Promise.resolve();
function enExclusiva<T>(fn: () => Promise<T>): Promise<T> {
  const r = cola.then(fn, fn);
  cola = r.catch(() => undefined);
  return r;
}

async function dbObligatoria() {
  const db = await getDb();
  if (!db) throw new ErrorReserva("PRECONDITION_FAILED", "La base de datos no está disponible");
  return db;
}

function urlBase(): string {
  return (process.env.PUBLIC_URL?.trim() || "https://villacampito.com").replace(/\/+$/, "");
}

export function primerDiaReservable(): string {
  return sumarDias(hoyEnMadrid().iso, 1);
}

/* ── Fechas especiales ── */

/** Fila marcador: las fechas por defecto ya se cargaron una vez (si el dueño las borra, no vuelven). */
const MARCA_SEMBRADO = "SEMBRADO";

/** La primera vez, carga las fechas especiales por defecto (Navidad, fin de año…). */
export async function sembrarFechasEspeciales() {
  const db = await getDb();
  if (!db) return;
  const marca = await db.select().from(fechasEspeciales).where(eq(fechasEspeciales.fecha, MARCA_SEMBRADO)).limit(1);
  if (marca.length) return;
  const filas = await db.select({ n: sql<number>`count(*)` }).from(fechasEspeciales);
  if (Number(filas[0]?.n ?? 0) === 0) {
    await db.insert(fechasEspeciales).values(FECHAS_ESPECIALES_INICIALES);
    console.log(`[Reservas] ${FECHAS_ESPECIALES_INICIALES.length} fechas especiales cargadas`);
  }
  await db.insert(fechasEspeciales).values({ fecha: MARCA_SEMBRADO, motivo: "marca interna" });
}

export async function listarFechasEspeciales(): Promise<Array<{ fecha: string; motivo: string | null }>> {
  const db = await getDb();
  if (!db) return [];
  const filas = await db.select().from(fechasEspeciales).orderBy(fechasEspeciales.fecha);
  return filas.filter((f) => esFechaValida(f.fecha));
}

export async function marcarFechasEspeciales(fechas: string[], motivo: string | null) {
  const db = await dbObligatoria();
  for (const fecha of fechas) {
    await db.insert(fechasEspeciales).values({ fecha, motivo }).onDuplicateKeyUpdate({ set: { motivo } });
  }
}

export async function quitarFechasEspeciales(fechas: string[]) {
  if (!fechas.length) return;
  const db = await dbObligatoria();
  await db.delete(fechasEspeciales).where(inArray(fechasEspeciales.fecha, fechas));
}

/* ── Precio y mínimo de días puestos a mano ── */

export type AjusteGuardado = { fecha: string } & AjusteDia;

export async function listarAjustes(desde?: string): Promise<AjusteGuardado[]> {
  const db = await getDb();
  if (!db) return [];
  const filas = await db.select().from(diaAjustes).orderBy(diaAjustes.fecha);
  return filas
    .filter((f) => !desde || f.fecha >= desde)
    .map((f) => ({ fecha: f.fecha, precio: f.precio ?? null, minimo: f.minimo ?? null, incluir: incluirDeTexto(f.incluir) }));
}

function incluirDeTexto(t: string | null | undefined): string[] | null {
  const lista = (t ?? "").split(",").map((x) => x.trim()).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x));
  return lista.length ? lista.sort() : null;
}

/** precio/minimo/incluir: undefined = no se toca en esos días; null = se quita. */
export async function guardarAjustes(
  fechas: string[],
  precio: number | null | undefined,
  minimo: number | null | undefined,
  incluir?: string[] | null
) {
  const db = await dbObligatoria();
  const actuales = new Map((await db.select().from(diaAjustes).where(inArray(diaAjustes.fecha, fechas))).map((a) => [a.fecha, a]));
  for (const fecha of fechas) {
    const a = actuales.get(fecha);
    const p = precio === undefined ? a?.precio ?? null : precio;
    const m = minimo === undefined ? a?.minimo ?? null : minimo;
    const inc =
      incluir === undefined ? a?.incluir ?? null : incluir && incluir.length ? Array.from(new Set(incluir)).sort().join(",") : null;
    if (p == null && m == null && !inc) {
      await db.delete(diaAjustes).where(eq(diaAjustes.fecha, fecha));
    } else {
      await db
        .insert(diaAjustes)
        .values({ fecha, precio: p, minimo: m, incluir: inc })
        .onDuplicateKeyUpdate({ set: { precio: p, minimo: m, incluir: inc } });
    }
  }
}

export async function quitarAjustes(fechas: string[]) {
  if (!fechas.length) return;
  const db = await dbObligatoria();
  await db.delete(diaAjustes).where(inArray(diaAjustes.fecha, fechas));
}

function mapaAjustes(lista: AjusteGuardado[]): Map<string, AjusteDia> {
  return new Map(lista.map((a) => [a.fecha, { precio: a.precio, minimo: a.minimo, incluir: a.incluir ?? null }]));
}

/* ── Puentes y eventos con precio según las noches ── */

function preciosDeTexto(t: string): Record<string, number> {
  try {
    const o = JSON.parse(t);
    const out: Record<string, number> = {};
    for (const k of Object.keys(o ?? {})) {
      const n = Number(k);
      const v = Number(o[k]);
      if (Number.isInteger(n) && n >= 1 && n <= 14 && Number.isFinite(v) && v > 0) out[String(n)] = Math.round(v);
    }
    return out;
  } catch {
    return {};
  }
}

export async function listarPuentes(desde?: string): Promise<Puente[]> {
  const db = await getDb();
  if (!db) return [];
  // Solo «la tabla aún no existe» vale como «no hay puentes»: cualquier otro fallo se
  // propaga (si no, se cobraría un puente a precio de tabla).
  const filas = await db
    .select()
    .from(tablaPuentes)
    .orderBy(tablaPuentes.desde)
    .catch((e: unknown) => {
      const code = (e as { code?: string; cause?: { code?: string } })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
      if (code === "ER_NO_SUCH_TABLE") return [];
      throw e;
    });
  return filas
    .filter((p) => (!desde || p.hasta >= desde) && esFechaValida(p.desde) && esFechaValida(p.hasta))
    .map((p) => ({ id: p.id, nombre: p.nombre, desde: p.desde, hasta: p.hasta, minimo: p.minimo, precios: preciosDeTexto(p.precios) }));
}

/** Crea o cambia un puente. Devuelve el motivo si no es válido. */
export async function guardarPuente(p: Puente): Promise<string | null> {
  if (!esFechaValida(p.desde) || !esFechaValida(p.hasta) || p.hasta < p.desde) return "Las fechas no son válidas.";
  const noches = diasEntre(p.desde, p.hasta).length;
  if (noches > 14) return "Un puente puede tener como mucho 14 noches.";
  if (!Number.isInteger(p.minimo) || p.minimo < 1 || p.minimo > noches) return "El mínimo de noches no cabe en el puente.";
  const crudo = Object.keys(p.precios);
  const precios = preciosDeTexto(JSON.stringify(p.precios));
  if (!Object.keys(precios).length) return "Pon al menos un precio.";
  if (Object.keys(precios).length !== crudo.length) return "Los precios tienen que ser para 1 a 14 noches.";
  if (Object.keys(precios).some((k) => Number(k) > noches)) return "Hay un precio para más noches de las que tiene el puente.";
  if (Object.keys(precios).some((k) => Number(k) < p.minimo)) return "Hay un precio para menos noches que el mínimo.";
  if (!precios[String(p.minimo)]) return `Falta el precio de ${p.minimo} noches (el mínimo).`;
  if (diasEntre(p.desde, p.hasta).some((d) => temporadaDe(d)?.precios.soloSemanas))
    return "Un puente no puede caer en agosto (allí solo se alquila por semanas): pon precio a mano a esos días.";
  const db = await dbObligatoria();
  const otros = await db.select().from(tablaPuentes);
  const choca = otros.find((o) => o.id !== p.id && o.desde <= p.hasta && o.hasta >= p.desde);
  if (choca) return `Se solapa con «${choca.nombre}» (${choca.desde} a ${choca.hasta}).`;
  const valores = { nombre: p.nombre.trim().slice(0, 100) || "Puente", desde: p.desde, hasta: p.hasta, minimo: p.minimo, precios: JSON.stringify(precios) };
  if (p.id) {
    if (!otros.some((o) => o.id === p.id)) return "Ese puente ya no existe.";
    await db.update(tablaPuentes).set(valores).where(eq(tablaPuentes.id, p.id));
  }
  else await db.insert(tablaPuentes).values(valores);
  return null;
}

export async function borrarPuente(id: number) {
  const db = await dbObligatoria();
  await db.delete(tablaPuentes).where(eq(tablaPuentes.id, id));
}

/* ── Disponibilidad ── */

/**
 * Días que no se pueden reservar: marcados a mano, reservas pagadas y días apartados.
 * Con `telefonoPropio`, no cuentan los días apartados por un pago en curso de ese
 * mismo teléfono (al volver a reservar, ese pago se cierra y sus días se sueltan).
 */
export async function diasNoDisponibles(telefonoPropio?: string | null): Promise<Set<string>> {
  // Sin poder leer los días ocupados no se puede decir que algo está libre.
  const db = await dbObligatoria();
  const [manual, externos, reservados] = await Promise.all([
    db.select({ fecha: occupiedDates.date }).from(occupiedDates),
    // Noches ocupadas en Booking (sincronización por iCal).
    db.select({ fecha: calendarioExterno.fecha }).from(calendarioExterno),
    db
      .select({ fecha: reservaDias.fecha, telefono: reservas.telefono, estado: reservas.estado })
      .from(reservaDias)
      .leftJoin(reservas, eq(reservas.id, reservaDias.reservaId))
      .where(sql`${reservaDias.expiraAt} IS NULL OR ${reservaDias.expiraAt} > NOW()`),
  ]);
  const propios = (r: { telefono: string | null; estado: string | null }) =>
    !!telefonoPropio && r.estado === "pendiente" && r.telefono === telefonoPropio;
  return new Set([
    ...manual.map((r) => r.fecha),
    ...externos.map((r) => r.fecha),
    ...reservados.filter((r) => !propios(r)).map((r) => r.fecha),
  ]);
}

/** Noches ocupadas en un canal (Booking o Vrbo) tal como las da su calendario (para pintarlas en el panel). */
export async function diasDeBooking(canal: "booking" | "vrbo" = "booking"): Promise<string[]> {
  const db = await getDb();
  if (!db) return [];
  const filas = await db
    .select({ fecha: calendarioExterno.fecha })
    .from(calendarioExterno)
    .where(eq(calendarioExterno.origen, canal))
    .catch(() => [] as Array<{ fecha: string }>);
  return filas.map((f) => f.fecha).sort();
}

/** Días ocupados sin contar los pagos en curso: cerrados a mano, reservas pagadas y Booking. */
export async function diasOcupadosFijos(): Promise<string[]> {
  const db = await getDb();
  if (!db) return [];
  const [manual, externos, pagados] = await Promise.all([
    db.select({ fecha: occupiedDates.date }).from(occupiedDates),
    db
      .select({ fecha: calendarioExterno.fecha })
      .from(calendarioExterno)
      .catch(() => [] as Array<{ fecha: string }>),
    db.select({ fecha: reservaDias.fecha }).from(reservaDias).where(sql`${reservaDias.expiraAt} IS NULL`),
  ]);
  return Array.from(new Set([...manual, ...externos, ...pagados].map((r) => r.fecha))).sort();
}

export async function disponibilidad() {
  const desde = hoyEnMadrid().iso;
  const [ocupados, especiales, ajustes, puentes] = await Promise.all([
    diasNoDisponibles(),
    listarFechasEspeciales(),
    listarAjustes(desde),
    listarPuentes(desde),
  ]);
  return {
    ocupados: Array.from(ocupados).filter((f) => f >= desde).sort(),
    especiales: especiales.map((e) => e.fecha).filter((f) => f >= desde),
    ajustes,
    puentes,
    primerDiaReservable: primerDiaReservable(),
    pagoOnline: stripeConfigurado(),
  };
}

/** Días ocupados, fechas especiales y ajustes del panel, para cotizar o pintar el calendario. */
export async function contextoCalendario(telefonoPropio?: string | null): Promise<ContextoCotizacion & { ajustes: Map<string, AjusteDia> }> {
  const [ocupados, especiales, ajustes, puentes] = await Promise.all([
    diasNoDisponibles(telefonoPropio),
    listarFechasEspeciales(),
    listarAjustes(),
    listarPuentes(),
  ]);
  return {
    ocupados,
    especiales: new Set(especiales.map((e) => e.fecha)),
    ajustes: mapaAjustes(ajustes),
    puentes,
    primerDiaReservable: primerDiaReservable(),
  };
}

export async function cotizarEnServidor(primero: string, ultimo: string, telefonoPropio?: string | null): Promise<Cotizacion> {
  return cotizar(primero, ultimo, await contextoCalendario(telefonoPropio));
}

/** Comprueba fechas e importe; lanza el error que verá el cliente. */
function exigirPrecio(cot: Cotizacion, importeVisto: number): asserts cot is Extract<Cotizacion, { tipo: "precio" }> {
  if (cot.tipo !== "precio") throw new ErrorReserva(cot.tipo === "no_disponible" ? "CONFLICT" : "BAD_REQUEST", cot.motivo);
  if (Math.round(cot.importe * 100) !== Math.round(importeVisto * 100)) {
    throw new ErrorReserva("CONFLICT", `El precio de esas fechas es ${cot.importe} €. Revisa el resumen antes de pagar.`);
  }
}

/* ── Crear la reserva e ir a pagar ── */

export type DatosReserva = {
  primerDia: string;
  ultimoDia: string;
  nombre: string;
  telefono: string;
  email: string;
  personas: number;
  aceptaNormas: boolean;
  /** Importe que vio el cliente, en euros: si no coincide con el real, se avisa. */
  importeVisto: number;
  /** El teléfono es el del propio WhatsApp del cliente (FlavIA): puede cerrar sus pagos abiertos aunque cambie el correo. */
  telefonoVerificado?: boolean;
  /** Código del intento anterior del mismo navegador: ese pago abierto se cierra aunque cambie el correo. */
  codigoAnterior?: string | null;
  /** Conversación de WhatsApp desde la que la prepara FlavIA. */
  conversacionWa?: number | null;
};

/** Días apartados sin pagar entre todas las reservas a la vez (que nadie bloquee el calendario sin pagar). */
const MAX_DIAS_APARTADOS = 60;

/**
 * Antes de apartar días o de confirmar un pago se relee Booking si la última
 * lectura tiene más de 2 minutos (con un tope de 8 s para no hacer esperar).
 */
async function leerBookingSiHaceFalta(): Promise<void> {
  try {
    const m = await import("./sincronizacionBooking");
    await Promise.race([m.leerBookingSiAntigua(2 * 60_000), new Promise((r) => setTimeout(r, 8_000))]);
  } catch (err) {
    console.error("[Reservas] No se ha podido releer Booking:", err);
  }
}

export async function crearReservaYPago(d: DatosReserva): Promise<{ url: string; codigo: string }> {
  if (!stripeConfigurado()) {
    throw new ErrorReserva("PRECONDITION_FAILED", "El pago online aún no está activo. Escríbenos por WhatsApp.");
  }
  if (!d.aceptaNormas) {
    throw new ErrorReserva("BAD_REQUEST", "Tienes que aceptar las normas de la casa para reservar.");
  }
  const telefono = normalizarTelefono(d.telefono);
  if (!telefono) throw new ErrorReserva("BAD_REQUEST", "Revisa el teléfono (ej.: 640 723 374).");
  const nombre = d.nombre.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!nombre) throw new ErrorReserva("BAD_REQUEST", "Escribe tu nombre.");
  const email = d.email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ErrorReserva("BAD_REQUEST", "Escribe un correo válido.");
  if (!Number.isInteger(d.personas) || d.personas < 1 || d.personas > 8) {
    throw new ErrorReserva("BAD_REQUEST", "Elige cuántas personas sois (máximo 8).");
  }

  // Antes de tocar nada se comprueban fechas e importe (contando como libres
  // los días que este mismo teléfono tiene apartados): un intento con datos
  // malos nunca cierra los pagos abiertos de nadie.
  // El intento anterior de este mismo navegador (vuelve atrás desde el pago y corrige
  // algún dato, también el teléfono): su código solo lo tiene quien lo creó, así
  // que se cierra antes de cotizar, para que sus días no le salgan ocupados.
  if (d.codigoAnterior && /^[0-9a-f]{32}$/.test(d.codigoAnterior)) {
    await cancelarReservaPendiente(d.codigoAnterior).catch(() => undefined);
  }
  await leerBookingSiHaceFalta();
  exigirPrecio(await cotizarEnServidor(d.primerDia, d.ultimoDia, telefono), d.importeVisto);
  // Si el mismo cliente vuelve atrás desde el pago y lo intenta de nuevo, sus
  // pagos abiertos anteriores se cierran para que no le bloqueen sus propios días.
  await soltarPendientesDelTelefono(telefono, d.telefonoVerificado ? null : email);

  const { reserva, cot } = await enExclusiva(async () => {
    const db = await dbObligatoria();
    const cot = await cotizarEnServidor(d.primerDia, d.ultimoDia);
    exigirPrecio(cot, d.importeVisto);

    const apartados = await db
      .select({ n: sql<number>`COUNT(*)` })
      .from(reservaDias)
      .where(sql`${reservaDias.expiraAt} IS NOT NULL AND ${reservaDias.expiraAt} > NOW()`);
    if (Number(apartados[0]?.n ?? 0) + cot.dias.length > MAX_DIAS_APARTADOS) {
      throw new ErrorReserva("CONFLICT", "Ahora mismo hay muchas reservas a medio pagar. Inténtalo en unos minutos o escríbenos por WhatsApp.");
    }

    const codigo = randomBytes(16).toString("hex");
    const res = await db.insert(reservas).values({
      codigo,
      nombre,
      telefono,
      email,
      personas: d.personas,
      entrada: cot.entrada,
      salida: cot.salida,
      dias: cot.dias.length,
      importeCent: Math.round(cot.importe * 100),
      concepto: cot.concepto.slice(0, 100),
      aceptaNormas: true,
      conversacionWa: d.conversacionWa ?? null,
    });
    const id = Number((res[0] as any).insertId);

    // Se apartan los días. La fecha es clave única: si otra reserva se adelanta,
    // falla aquí y no se cobra nada.
    await db.delete(reservaDias).where(
      and(inArray(reservaDias.fecha, cot.dias), sql`${reservaDias.expiraAt} IS NOT NULL AND ${reservaDias.expiraAt} <= NOW()`)
    );
    try {
      await db.insert(reservaDias).values(
        cot.dias.map((fecha) => ({ fecha, reservaId: id, expiraAt: sql`DATE_ADD(NOW(), INTERVAL ${APARTADO_MIN} MINUTE)` as any }))
      );
    } catch {
      await db.update(reservas).set({ estado: "cancelada" }).where(eq(reservas.id, id));
      throw new ErrorReserva("CONFLICT", "Alguien acaba de reservar alguno de esos días. Elige otras fechas.");
    }
    const fila = await db.select().from(reservas).where(eq(reservas.id, id)).limit(1);
    return { reserva: fila[0], cot };
  });

  try {
    const sesion = await crearSesionCheckout({
      reservaId: reserva.id,
      importeCent: reserva.importeCent,
      descripcion: `Villa Campito · ${fechaCorta(cot.entrada)} a ${fechaCorta(cot.salida)} · ${cot.concepto}`,
      urlOk: `${urlBase()}/reserva/${reserva.codigo}?session_id={CHECKOUT_SESSION_ID}`,
      urlCancelar: `${urlBase()}/reserva/${reserva.codigo}?cancelada=1`,
      email: reserva.email,
      expiraEnSeg: SESION_STRIPE_SEG,
    });
    const db = await dbObligatoria();
    const guardada = await db
      .update(reservas)
      .set({ stripeSessionId: sesion.id })
      .where(and(eq(reservas.id, reserva.id), eq(reservas.estado, "pendiente")));
    if (((guardada[0] as any)?.affectedRows ?? 0) !== 1) {
      // Se canceló mientras se abría el pago (otra pestaña del mismo cliente): se cierra este pago.
      await caducarSesionCheckout(sesion.id).catch(() => undefined);
      throw new ErrorReserva("CONFLICT", "Has empezado otra reserva en otra pestaña. Sigue con esa o vuelve a elegir las fechas.");
    }
    if (!sesion.url) throw new Error("Stripe no ha devuelto la dirección de pago");
    return { url: sesion.url, codigo: reserva.codigo };
  } catch (err) {
    if (err instanceof ErrorReserva) throw err;
    console.error("[Reservas] No se ha podido abrir el pago:", err);
    // Si la sesión llegó a crearse, se cierra en Stripe antes de soltar los días.
    const db = await dbObligatoria();
    const filas = await db.select().from(reservas).where(eq(reservas.id, reserva.id)).limit(1);
    if (filas[0]) await soltarPendiente(filas[0], "cancelada").catch(() => undefined);
    throw new ErrorReserva("PRECONDITION_FAILED", "No se ha podido abrir el pago. Inténtalo de nuevo o escríbenos por WhatsApp.");
  }
}

/**
 * Libera los días de una reserva SOLO si sigue pendiente y su pago de Stripe es
 * el que se acaba de comprobar (si entretanto se le ha guardado otro, no se toca).
 * Devuelve true si la ha liberado.
 */
async function liberarReserva(id: number, estado: "cancelada" | "expirada", sesionComprobada: string | null): Promise<boolean> {
  const db = await dbObligatoria();
  const res = await db
    .update(reservas)
    .set({ estado })
    .where(and(eq(reservas.id, id), eq(reservas.estado, "pendiente"), sql`${reservas.stripeSessionId} <=> ${sesionComprobada}`));
  if (((res[0] as any)?.affectedRows ?? 0) !== 1) return false;
  await db.delete(reservaDias).where(and(eq(reservaDias.reservaId, id), sql`${reservaDias.expiraAt} IS NOT NULL`));
  return true;
}

/**
 * Suelta una reserva pendiente: primero cierra su pago en Stripe (para que no
 * se pueda pagar después unos días ya liberados). Si resulta que ya estaba
 * pagada, la confirma. Si no se puede comprobar, NO libera nada (lo hará el repaso).
 * Devuelve true si la reserva quedó liberada.
 */
async function soltarPendiente(r: Reserva, estado: "cancelada" | "expirada", intento = 0): Promise<boolean> {
  if (r.estado !== "pendiente") return false;
  if (r.stripeSessionId && stripeConfigurado()) {
    let sesion: SesionCheckout;
    try {
      sesion = await leerSesionCheckout(r.stripeSessionId);
      if (sesion.status === "open") sesion = await caducarSesionCheckout(r.stripeSessionId);
    } catch (err) {
      // p. ej. se pagó justo entre medias: se vuelve a mirar.
      try {
        sesion = await leerSesionCheckout(r.stripeSessionId);
      } catch {
        console.error(`[Reservas] No se ha podido cerrar el pago de la reserva ${r.id}:`, err);
        return false;
      }
    }
    if (sesion.payment_status === "paid") {
      await confirmarPagoDeSesion(sesion);
      return false;
    }
    // Pago completado pero aún sin cobrar (no debería pasar: solo tarjeta): no se libera.
    if (sesion.status !== "expired") return false;
  }
  const liberada = await enExclusiva(() => liberarReserva(r.id, estado, r.stripeSessionId ?? null));
  if (liberada) return true;
  // Se le acaba de guardar un pago (otra pestaña): se relee y se repite una vez.
  if (intento > 0) return false;
  const db = await dbObligatoria();
  const actual = (await db.select().from(reservas).where(eq(reservas.id, r.id)).limit(1))[0];
  return actual ? soltarPendiente(actual, estado, 1) : false;
}

/**
 * Cierra los pagos abiertos de un teléfono que son de la misma persona (mismo
 * correo) y comprueba que no tenga demasiados. Con solo el teléfono, que
 * cualquiera puede escribir, no se cierra el pago de nadie.
 */
async function soltarPendientesDelTelefono(telefono: string, email: string | null) {
  const db = await dbObligatoria();
  const abiertas = await db
    .select()
    .from(reservas)
    .where(and(eq(reservas.estado, "pendiente"), eq(reservas.telefono, telefono)))
    .limit(10);
  let quedan = 0;
  for (const r of abiertas) {
    if (email !== null && (r.email ?? "").trim().toLowerCase() !== email.trim().toLowerCase()) {
      quedan++;
      continue;
    }
    const soltada = await soltarPendiente(r, "cancelada").catch(() => false);
    if (!soltada) quedan++;
  }
  if (quedan >= MAX_PENDIENTES_POR_TELEFONO) {
    throw new ErrorReserva(
      "CONFLICT",
      "Ya tienes un pago abierto. Termínalo o espera unos minutos; si necesitas ayuda, escríbenos por WhatsApp."
    );
  }
}

/* ── Confirmar el pago ── */

/**
 * Marca como pagada la reserva de una sesión de Stripe cobrada. Se puede
 * llamar varias veces (aviso de Stripe y página de vuelta): solo actúa una.
 */
export async function confirmarPagoDeSesion(sesion: SesionCheckout): Promise<Reserva | null> {
  if (!sesion || sesion.payment_status !== "paid") return null;
  // Solo sesiones creadas por nosotros (llevan reservaId en metadata).
  const id = Number(sesion.metadata?.reservaId);
  if (!sesion.metadata?.reservaId || !Number.isFinite(id)) return null;
  // Con Booking al día, por si ha vendido esos días mientras se pagaba.
  await leerBookingSiHaceFalta();

  const { reserva, conflicto } = await enExclusiva(async () => {
    const db = await dbObligatoria();
    const filas = await db.select().from(reservas).where(eq(reservas.id, id)).limit(1);
    const r = filas[0];
    if (!r) return { reserva: null, conflicto: null };
    // Tiene que ser la sesión guardada en la reserva (la cuenta de Stripe puede
    // tener cobros de otros negocios con un reservaId en sus datos).
    if (r.stripeSessionId !== sesion.id) {
      console.error(`[Reservas] La sesión ${sesion.id} no es la de la reserva ${id}: no se confirma`);
      return { reserva: null, conflicto: null };
    }
    if (r.estado === "pagada" || r.estado === "conflicto") {
      return { reserva: r, conflicto: r.estado === "conflicto" ? "Pagada, pero esos días ya estaban ocupados." : null };
    }
    // Anulada por el dueño después de pagar: un aviso repetido de Stripe no la resucita.
    if (r.pagadaAt) return { reserva: null, conflicto: null };

    let motivoConflicto: string | null = null;
    if (sesion.amount_total !== r.importeCent || (sesion.currency ?? "eur").toLowerCase() !== "eur") {
      motivoConflicto = `El importe cobrado (${(sesion.amount_total ?? 0) / 100} ${sesion.currency ?? ""}) no coincide con el de la reserva (${r.importeCent / 100} €). Revísalo en Stripe.`;
    }

    const dias = diasEntre(r.entrada, sumarDias(r.salida, -1));
    // Los días tienen que seguir siendo de esta reserva (si el pago llegó tarde
    // y otra los cogió entretanto, es un conflicto que resuelve el dueño).
    const deOtra = await db
      .select()
      .from(reservaDias)
      .where(
        and(
          inArray(reservaDias.fecha, dias),
          sql`${reservaDias.reservaId} <> ${id}`,
          sql`(${reservaDias.expiraAt} IS NULL OR ${reservaDias.expiraAt} > NOW())`
        )
      );
    // Días ya bloqueados en el calendario, sin contar los que metió esta misma
    // reserva (si una confirmación anterior se cortó a medias).
    const propios = await db
      .select({ fecha: reservaDias.fecha })
      .from(reservaDias)
      .where(and(inArray(reservaDias.fecha, dias), eq(reservaDias.reservaId, id), sql`${reservaDias.expiraAt} IS NULL`));
    const yaSuyos = new Set(propios.map((x) => x.fecha));
    const manuales = (
      await db.select({ fecha: occupiedDates.date }).from(occupiedDates).where(inArray(occupiedDates.date, dias))
    ).filter((x) => !yaSuyos.has(x.fecha));
    // Días que Booking o Vrbo han vendido o cerrado mientras se pagaba (menos lo que vuelva de la propia web).
    const deBooking = (
      await db
        .select({ fecha: calendarioExterno.fecha, resumen: calendarioExterno.resumen })
        .from(calendarioExterno)
        .where(inArray(calendarioExterno.fecha, dias))
        .catch(() => [] as Array<{ fecha: string; resumen: string | null }>)
    ).filter((x) => !/\(web\)|v[ií]a web/i.test(x.resumen ?? ""));
    if (!motivoConflicto && (deOtra.length > 0 || manuales.length > 0)) {
      motivoConflicto = "Pagada, pero esos días ya estaban ocupados. Hay que hablar con el cliente (cambiar fechas o devolver el pago).";
    }
    if (!motivoConflicto && deBooking.length > 0) {
      motivoConflicto = "Pagada, pero mientras pagaba esos días se ocuparon en Booking o Vrbo. Hay que hablar con el cliente (cambiar fechas o devolver el pago).";
    }

    if (motivoConflicto) {
      // El cliente ya ha pagado: sus días que no tenga otra reserva quedan fijos
      // (no salen libres en la web) hasta que el dueño la resuelva o la anule.
      const deOtraFechas = new Set(deOtra.map((x) => x.fecha));
      for (const fecha of dias) {
        if (deOtraFechas.has(fecha)) continue;
        // También si su apartado ya había caducado (pagó tarde y nadie los cogió).
        await db
          .insert(reservaDias)
          .values({ fecha, reservaId: id, expiraAt: null })
          .onDuplicateKeyUpdate({ set: { reservaId: id, expiraAt: null } });
      }
    }
    if (!motivoConflicto) {
      await db.delete(reservaDias).where(and(inArray(reservaDias.fecha, dias), sql`${reservaDias.reservaId} <> ${id}`));
      for (const fecha of dias) {
        await db
          .insert(reservaDias)
          .values({ fecha, reservaId: id, expiraAt: null })
          .onDuplicateKeyUpdate({ set: { reservaId: id, expiraAt: null } });
        await db.insert(occupiedDates).values({ date: fecha }).onDuplicateKeyUpdate({ set: { date: fecha } });
      }
    }
    await db
      .update(reservas)
      .set({
        estado: motivoConflicto ? "conflicto" : "pagada",
        pagadaAt: new Date(),
        stripePaymentIntent: sesion.payment_intent ?? null,
        stripeSessionId: sesion.id,
      })
      .where(eq(reservas.id, id));
    const actual = await db.select().from(reservas).where(eq(reservas.id, id)).limit(1);
    return { reserva: actual[0], conflicto: motivoConflicto };
  });

  if (reserva) await avisarUnaVez(reserva, conflicto);
  return reserva;
}

/**
 * Avisa al dueño de una reserva pagada, una sola vez aunque se confirme dos veces.
 * Si no sale ni el correo ni el WhatsApp, se deja sin marcar para reintentarlo.
 */
async function avisarUnaVez(r: Reserva, conflicto: string | null) {
  const db = await dbObligatoria();
  const res = await db
    .update(reservas)
    .set({ avisadaAt: new Date() })
    .where(and(eq(reservas.id, r.id), sql`${reservas.avisadaAt} IS NULL`));
  if (((res[0] as any)?.affectedRows ?? 0) !== 1) return;

  // El contacto entra en la lista de clientes al pagar (no antes).
  await createClientIfNotExists({ name: r.nombre, phone: r.telefono }).catch((err) =>
    console.error("[Reservas] No se ha podido guardar el contacto:", err)
  );

  const extra = conflicto ? `⚠️ ATENCIÓN: ${conflicto}` : undefined;
  const { correo, whatsapp } = await avisarReservaPagada(r, extra);
  console.log(`[Reservas] Reserva ${r.id} ${conflicto ? "en CONFLICTO" : "pagada"}: aviso correo=${correo} whatsapp=${whatsapp}`);
  if (!correo && !whatsapp) {
    await db.update(reservas).set({ avisadaAt: null }).where(eq(reservas.id, r.id));
  }
  // Al cliente: el vale si la reserva es buena; si hay conflicto, un aviso corto
  // de que su pago ha llegado y que el dueño le contacta (el dueño habla con él).
  if (!conflicto) await confirmarClienteSiFalta(r);
  else if (!r.confirmacionWaAt && !r.confirmacionEmailAt) {
    // Una sola vez (se apunta en las marcas del vale, que una reserva en conflicto no usa).
    const env = await avisarClienteConflicto(r).catch((err) => {
      console.error("[Reservas] Aviso al cliente en conflicto:", err);
      return { wa: false, email: false };
    });
    if (env.wa || env.email) {
      await db
        .update(reservas)
        .set({ ...(env.wa ? { confirmacionWaAt: new Date() } : {}), ...(env.email ? { confirmacionEmailAt: new Date() } : {}) })
        .where(eq(reservas.id, r.id));
    }
  }
}

/** Reintenta el aviso al dueño de las reservas pagadas que aún no lo tienen (48 h). */
async function reintentarAvisosDueno() {
  const db = await getDb();
  if (!db) return;
  const filas = await db
    .select()
    .from(reservas)
    .where(
      and(
        inArray(reservas.estado, ["pagada", "conflicto"]),
        sql`${reservas.avisadaAt} IS NULL`,
        sql`${reservas.pagadaAt} > DATE_SUB(NOW(), INTERVAL 48 HOUR)`
      )
    )
    .limit(20);
  for (const r of filas) {
    try {
      await avisarUnaVez(r, r.estado === "conflicto" ? "Pagada, pero con un problema de fechas o importe: revísala en el panel." : null);
    } catch (err) {
      console.error(`[Reservas] Reintento de aviso ${r.id}:`, err);
    }
  }
}

/* ── Confirmación al cliente (vale), con reintento ── */

const confirmandoCliente = new Set<number>();

/** Manda al cliente lo que aún no se le haya mandado (WhatsApp y correo). */
async function confirmarClienteSiFalta(r: Reserva, forzar = false): Promise<{ wa: boolean; email: boolean }> {
  if (confirmandoCliente.has(r.id)) return { wa: !!r.confirmacionWaAt, email: !!r.confirmacionEmailAt };
  confirmandoCliente.add(r.id);
  try {
    // Se vuelve a leer: otra pasada (el repaso) pudo enviarlo mientras tanto.
    const db0 = await dbObligatoria();
    r = (await db0.select().from(reservas).where(eq(reservas.id, r.id)).limit(1))[0] ?? r;
    const ya = forzar ? { wa: false, email: false } : { wa: !!r.confirmacionWaAt, email: !!r.confirmacionEmailAt };
    const res = await confirmarAlCliente(r, ya);
    const db = await dbObligatoria();
    const cambios: Partial<Reserva> = {};
    if (res.wa && !ya.wa) cambios.confirmacionWaAt = new Date();
    if (res.email && !ya.email) cambios.confirmacionEmailAt = new Date();
    if (Object.keys(cambios).length) await db.update(reservas).set(cambios).where(eq(reservas.id, r.id));
    console.log(`[Reservas] Confirmación al cliente ${localizador(r)}: whatsapp=${res.wa} correo=${res.email}`);
    return res;
  } finally {
    confirmandoCliente.delete(r.id);
  }
}

/** Reintenta las confirmaciones al cliente que no salieron (WhatsApp desconectado, Resend caído…). */
async function reintentarConfirmacionesCliente() {
  const db = await getDb();
  if (!db) return;
  const hayCorreo = !!process.env.RESEND_API_KEY?.trim();
  const filas = await db
    .select()
    .from(reservas)
    .where(
      and(
        eq(reservas.estado, "pagada"),
        sql`${reservas.pagadaAt} > DATE_SUB(NOW(), INTERVAL 48 HOUR)`,
        hayCorreo
          ? sql`(${reservas.confirmacionWaAt} IS NULL OR (${reservas.email} IS NOT NULL AND ${reservas.confirmacionEmailAt} IS NULL))`
          : sql`${reservas.confirmacionWaAt} IS NULL`
      )
    )
    .limit(20);
  for (const r of filas) {
    try {
      await confirmarClienteSiFalta(r);
    } catch (err) {
      console.error(`[Reservas] Reintento de confirmación ${r.id}:`, err);
    }
  }
}

/** Aviso de Stripe de pago caducado: se liberan los días. */
export async function caducarReservaDeSesion(sesion: SesionCheckout) {
  // Solo sesiones de la web (la cuenta de Stripe puede tener cobros de otros negocios):
  // llevan reservaId en metadata y tienen que ser la sesión guardada en esa reserva.
  if (!sesion.metadata?.reservaId) return;
  const id = Number(sesion.metadata.reservaId);
  if (!Number.isFinite(id)) return;
  await enExclusiva(async () => {
    const db = await dbObligatoria();
    const filas = await db.select({ sesion: reservas.stripeSessionId }).from(reservas).where(eq(reservas.id, id)).limit(1);
    if (!filas[0] || filas[0].sesion !== sesion.id) return;
    await liberarReserva(id, "expirada", sesion.id);
  });
}

/**
 * Repaso periódico: reservas pendientes de hace más de APARTADO_MIN minutos.
 * Antes de liberarlas se pregunta a Stripe por si se pagaron y el aviso no llegó.
 */
export async function repasarReservasPendientes() {
  const db = await getDb();
  if (!db) return;
  const viejas = await db
    .select()
    .from(reservas)
    // El pago caduca a los 31 min: a los 32 ya se puede saber si se pagó, antes de que se suelte el apartado.
    .where(and(eq(reservas.estado, "pendiente"), sql`${reservas.createdAt} < DATE_SUB(NOW(), INTERVAL 32 MINUTE)`))
    .limit(50);
  for (const r of viejas) {
    try {
      if (r.stripeSessionId && stripeConfigurado()) {
        const sesion = await leerSesionCheckout(r.stripeSessionId);
        if (sesion.payment_status === "paid") {
          await confirmarPagoDeSesion(sesion);
          continue;
        }
        if (sesion.status === "open") continue; // aún puede pagarse
        if (sesion.status === "complete") continue; // pago en curso: no se sueltan los días
      }
      await enExclusiva(() => liberarReserva(r.id, "expirada", r.stripeSessionId ?? null));
    } catch (err) {
      console.error(`[Reservas] Error repasando la reserva ${r.id}:`, err);
    }
  }
  await reintentarAvisosDueno();
  await reintentarConfirmacionesCliente();
}

function enmascararCorreo(e: string | null): string | null {
  if (!e) return null;
  const [u, d] = e.split("@");
  if (!d) return null;
  return `${u.slice(0, 2)}${"•".repeat(Math.max(1, Math.min(6, u.length - 2)))}@${d}`;
}

function enmascararTelefono(t: string): string {
  const d = t.replace(/\D/g, "");
  return `•••• ${d.slice(-3)}`;
}

/* ── Página de la reserva (vuelta de Stripe) ── */

export type ReservaPublica = {
  estado: Reserva["estado"] | "anulada";
  localizador: string;
  nombre: string;
  nombrePila: string;
  personas: number | null;
  entrada: string;
  salida: string;
  dias: number;
  importe: number;
  concepto: string;
  correo: string | null;
  telefono: string;
};

export async function estadoReservaPublica(codigo: string, sessionId?: string): Promise<ReservaPublica> {
  const db = await dbObligatoria();
  let filas = await db.select().from(reservas).where(eq(reservas.codigo, codigo)).limit(1);
  let r = filas[0];
  if (!r) throw new ErrorReserva("NOT_FOUND", "No encontramos esa reserva.");

  // Al volver de Stripe se comprueba el pago directamente, sin esperar al aviso.
  if (r.estado === "pendiente" && stripeConfigurado() && r.stripeSessionId && (!sessionId || sessionId === r.stripeSessionId)) {
    try {
      const sesion = await leerSesionCheckout(r.stripeSessionId);
      const confirmada = await confirmarPagoDeSesion(sesion);
      if (confirmada) r = confirmada;
    } catch (err) {
      console.error("[Reservas] No se ha podido comprobar el pago:", err);
    }
  }
  return {
    // Una reserva pagada que el dueño ha anulado no es «no se ha cobrado nada».
    estado: r.estado === "cancelada" && r.pagadaAt ? "anulada" : r.estado,
    localizador: localizador(r),
    nombre: r.nombre,
    nombrePila: r.nombre.trim().split(/\s+/)[0],
    personas: r.personas ?? null,
    correo: enmascararCorreo(r.email),
    telefono: enmascararTelefono(r.telefono),
    entrada: r.entrada,
    salida: r.salida,
    dias: r.dias,
    importe: r.importeCent / 100,
    concepto: r.concepto,
  };
}

/** El cliente vuelve sin pagar: se liberan los días al momento. */
export async function cancelarReservaPendiente(codigo: string) {
  const db = await dbObligatoria();
  const filas = await db.select().from(reservas).where(eq(reservas.codigo, codigo)).limit(1);
  const r = filas[0];
  if (!r || r.estado !== "pendiente") return;
  // Se cierra el pago en Stripe antes de soltar los días (por si vuelve a la
  // pestaña del pago); si ya había pagado en otra pestaña, se confirma.
  await soltarPendiente(r, "cancelada");
}

/* ── Reservas de un teléfono (para FlavIA, la IA de WhatsApp) ── */

export type ReservaDelCliente = {
  localizador: string;
  estado: "pendiente" | "pagada" | "conflicto";
  entrada: string;
  salida: string;
  personas: number | null;
  importe: number;
  /** Enlace de pago aún abierto (solo pendientes). */
  urlPago: string | null;
};

/**
 * Pagos en curso y reservas pagadas por venir de un teléfono (el del propio
 * WhatsApp) o, si el chat no da el teléfono, las preparadas desde esa conversación.
 * Los pendientes se miran en Stripe: si ya están pagados se confirman aquí mismo.
 */
export async function reservasDelTelefono(telefono: string): Promise<ReservaDelCliente[]> {
  return reservasDelCliente(eq(reservas.telefono, telefono));
}

export async function reservasDeLaConversacion(conversacionWa: number): Promise<ReservaDelCliente[]> {
  return reservasDelCliente(eq(reservas.conversacionWa, conversacionWa));
}

async function reservasDelCliente(filtro: ReturnType<typeof eq>): Promise<ReservaDelCliente[]> {
  const db = await getDb();
  if (!db) return [];
  const hoy = hoyEnMadrid().iso;
  const filas = await db
    .select()
    .from(reservas)
    .where(and(filtro, inArray(reservas.estado, ["pendiente", "pagada", "conflicto"])))
    .orderBy(desc(reservas.createdAt))
    .limit(10);
  const lista: ReservaDelCliente[] = [];
  for (let r of filas) {
    let urlPago: string | null = null;
    if (r.estado === "pendiente" && r.stripeSessionId && stripeConfigurado()) {
      try {
        const sesion = await leerSesionCheckout(r.stripeSessionId);
        if (sesion.payment_status === "paid") {
          r = (await confirmarPagoDeSesion(sesion)) ?? r;
        } else if (sesion.status === "open") {
          urlPago = sesion.url;
        }
      } catch (err) {
        console.error(`[Reservas] No se ha podido mirar el pago de la reserva ${r.id}:`, err);
      }
    }
    if (r.estado === "pendiente" && !urlPago) continue; // pago cerrado: ya no cuenta
    if (r.estado !== "pendiente" && r.estado !== "pagada" && r.estado !== "conflicto") continue;
    if (r.salida < hoy) continue;
    lista.push({
      localizador: localizador(r),
      estado: r.estado,
      entrada: r.entrada,
      salida: r.salida,
      personas: r.personas ?? null,
      importe: r.importeCent / 100,
      urlPago,
    });
  }
  return lista;
}

/* ── Panel ── */

export async function listarReservas(limite = 200): Promise<Reserva[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(reservas).orderBy(desc(reservas.createdAt)).limit(limite);
}

/** El dueño anula una reserva desde el panel: se liberan sus días. */
export async function anularReservaPanel(id: number) {
  const db0 = await dbObligatoria();
  const previa = (await db0.select().from(reservas).where(eq(reservas.id, id)).limit(1))[0];
  if (!previa) throw new ErrorReserva("NOT_FOUND", "Reserva no encontrada");
  if (previa.estado === "pendiente") {
    // Se cierra el pago en Stripe antes de soltar los días.
    const soltada = await soltarPendiente(previa, "cancelada");
    if (!soltada) {
      throw new ErrorReserva("CONFLICT", "No se ha podido cerrar el pago en Stripe (o se acaba de pagar). Vuelve a mirarla en un minuto.");
    }
    return;
  }
  await enExclusiva(async () => {
    const db = await dbObligatoria();
    const filas = await db.select().from(reservas).where(eq(reservas.id, id)).limit(1);
    const r = filas[0];
    if (!r) throw new ErrorReserva("NOT_FOUND", "Reserva no encontrada");
    const dias = diasEntre(r.entrada, sumarDias(r.salida, -1));
    await db.delete(reservaDias).where(eq(reservaDias.reservaId, id));
    if (r.estado === "pagada") {
      await db.delete(occupiedDates).where(inArray(occupiedDates.date, dias));
    }
    await db.update(reservas).set({ estado: "cancelada" }).where(eq(reservas.id, id));
  });
}

/** Vuelve a mandar el aviso de una reserva (desde el panel). */
export async function reenviarAviso(id: number) {
  const db = await dbObligatoria();
  const filas = await db.select().from(reservas).where(eq(reservas.id, id)).limit(1);
  const r = filas[0];
  if (!r) throw new ErrorReserva("NOT_FOUND", "Reserva no encontrada");
  if (r.estado !== "pagada" && r.estado !== "conflicto") {
    throw new ErrorReserva("BAD_REQUEST", "Solo se reenvía el aviso de una reserva pagada.");
  }
  return avisarReservaPagada(r, r.estado === "conflicto" ? "⚠️ ATENCIÓN: pagada, pero con un problema de fechas o importe: revísala en el panel." : undefined);
}

/** Vuelve a mandar al cliente su confirmación (vale) por WhatsApp y correo. */
export async function reenviarConfirmacionCliente(id: number) {
  const db = await dbObligatoria();
  const filas = await db.select().from(reservas).where(eq(reservas.id, id)).limit(1);
  const r = filas[0];
  if (!r) throw new ErrorReserva("NOT_FOUND", "Reserva no encontrada");
  if (r.estado !== "pagada") throw new ErrorReserva("BAD_REQUEST", "Solo se confirma al cliente una reserva pagada.");
  return confirmarClienteSiFalta(r, true);
}

export { lineasAviso, enviarCorreoAviso };
