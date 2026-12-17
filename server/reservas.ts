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
import { reservas, reservaDias, fechasEspeciales, diaAjustes, occupiedDates, type Reserva } from "../drizzle/schema";
import { cotizar, diasEntre, sumarDias, fechaCorta, FECHAS_ESPECIALES_INICIALES, type AjusteDia, type Cotizacion } from "../shared/tarifas";
import { hoyEnMadrid, normalizarTelefono } from "./whatsappUtil";
import { stripeConfigurado, crearSesionCheckout, leerSesionCheckout, type SesionCheckout } from "./stripe";
import { avisarReservaPagada, enviarCorreoAviso, lineasAviso, confirmarAlCliente, localizador } from "./avisosReserva";

/** Minutos que se apartan los días mientras se paga (la sesión de Stripe dura 30). */
const APARTADO_MIN = 35;
const SESION_STRIPE_SEG = 30 * 60;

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

/** La primera vez, carga las fechas especiales por defecto (Navidad, fin de año…). */
export async function sembrarFechasEspeciales() {
  const db = await getDb();
  if (!db) return;
  const filas = await db.select({ n: sql<number>`count(*)` }).from(fechasEspeciales);
  if (Number(filas[0]?.n ?? 0) > 0) return;
  await db.insert(fechasEspeciales).values(FECHAS_ESPECIALES_INICIALES);
  console.log(`[Reservas] ${FECHAS_ESPECIALES_INICIALES.length} fechas especiales cargadas`);
}

export async function listarFechasEspeciales(): Promise<Array<{ fecha: string; motivo: string | null }>> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(fechasEspeciales).orderBy(fechasEspeciales.fecha);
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
    .map((f) => ({ fecha: f.fecha, precio: f.precio ?? null, minimo: f.minimo ?? null }));
}

export async function guardarAjustes(fechas: string[], precio: number | null, minimo: number | null) {
  const db = await dbObligatoria();
  if (precio == null && minimo == null) {
    await quitarAjustes(fechas);
    return;
  }
  for (const fecha of fechas) {
    await db.insert(diaAjustes).values({ fecha, precio, minimo }).onDuplicateKeyUpdate({ set: { precio, minimo } });
  }
}

export async function quitarAjustes(fechas: string[]) {
  if (!fechas.length) return;
  const db = await dbObligatoria();
  await db.delete(diaAjustes).where(inArray(diaAjustes.fecha, fechas));
}

function mapaAjustes(lista: AjusteGuardado[]): Map<string, AjusteDia> {
  return new Map(lista.map((a) => [a.fecha, { precio: a.precio, minimo: a.minimo }]));
}

/* ── Disponibilidad ── */

/** Días que no se pueden reservar: marcados a mano, reservas pagadas y días apartados. */
export async function diasNoDisponibles(): Promise<Set<string>> {
  const db = await getDb();
  if (!db) return new Set();
  const [manual, reservados] = await Promise.all([
    db.select({ fecha: occupiedDates.date }).from(occupiedDates),
    db
      .select({ fecha: reservaDias.fecha })
      .from(reservaDias)
      .where(sql`${reservaDias.expiraAt} IS NULL OR ${reservaDias.expiraAt} > NOW()`),
  ]);
  return new Set([...manual.map((r) => r.fecha), ...reservados.map((r) => r.fecha)]);
}

export async function disponibilidad() {
  const desde = hoyEnMadrid().iso;
  const [ocupados, especiales, ajustes] = await Promise.all([diasNoDisponibles(), listarFechasEspeciales(), listarAjustes(desde)]);
  return {
    ocupados: Array.from(ocupados).filter((f) => f >= desde).sort(),
    especiales: especiales.map((e) => e.fecha).filter((f) => f >= desde),
    ajustes,
    primerDiaReservable: primerDiaReservable(),
    pagoOnline: stripeConfigurado(),
  };
}

export async function cotizarEnServidor(primero: string, ultimo: string): Promise<Cotizacion> {
  const [ocupados, especiales, ajustes] = await Promise.all([diasNoDisponibles(), listarFechasEspeciales(), listarAjustes()]);
  return cotizar(primero, ultimo, {
    ocupados,
    especiales: new Set(especiales.map((e) => e.fecha)),
    ajustes: mapaAjustes(ajustes),
    primerDiaReservable: primerDiaReservable(),
  });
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
};

export async function crearReservaYPago(d: DatosReserva): Promise<{ url: string; codigo: string }> {
  if (!stripeConfigurado()) {
    throw new ErrorReserva("PRECONDITION_FAILED", "El pago online aún no está activo. Escríbenos por WhatsApp.");
  }
  if (!d.aceptaNormas) {
    throw new ErrorReserva("BAD_REQUEST", "Tienes que aceptar las normas de la casa para reservar.");
  }
  const telefono = normalizarTelefono(d.telefono);
  if (!telefono) throw new ErrorReserva("BAD_REQUEST", "Revisa el teléfono (ej.: 640 723 374).");
  const nombre = d.nombre.trim();
  if (!nombre) throw new ErrorReserva("BAD_REQUEST", "Escribe tu nombre.");
  const email = d.email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ErrorReserva("BAD_REQUEST", "Escribe un correo válido.");
  if (!Number.isInteger(d.personas) || d.personas < 1 || d.personas > 8) {
    throw new ErrorReserva("BAD_REQUEST", "Elige cuántas personas sois (máximo 8).");
  }

  const { reserva, cot } = await enExclusiva(async () => {
    const db = await dbObligatoria();
    const cot = await cotizarEnServidor(d.primerDia, d.ultimoDia);
    if (cot.tipo !== "precio") throw new ErrorReserva(cot.tipo === "no_disponible" ? "CONFLICT" : "BAD_REQUEST", cot.motivo);
    if (Math.round(cot.importe * 100) !== Math.round(d.importeVisto * 100)) {
      throw new ErrorReserva("CONFLICT", `El precio de esas fechas es ${cot.importe} €. Revisa el resumen antes de pagar.`);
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
      concepto: cot.concepto,
      aceptaNormas: true,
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

  // El contacto queda en la lista de clientes aunque no llegue a pagar.
  await createClientIfNotExists({ name: nombre, phone: telefono }).catch((err) =>
    console.error("[Reservas] No se ha podido guardar el contacto:", err)
  );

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
    await db.update(reservas).set({ stripeSessionId: sesion.id }).where(eq(reservas.id, reserva.id));
    if (!sesion.url) throw new Error("Stripe no ha devuelto la dirección de pago");
    return { url: sesion.url, codigo: reserva.codigo };
  } catch (err) {
    console.error("[Reservas] No se ha podido abrir el pago:", err);
    await liberarReserva(reserva.id, "cancelada");
    throw new ErrorReserva("PRECONDITION_FAILED", "No se ha podido abrir el pago. Inténtalo de nuevo o escríbenos por WhatsApp.");
  }
}

async function liberarReserva(id: number, estado: "cancelada" | "expirada") {
  const db = await dbObligatoria();
  await db.delete(reservaDias).where(eq(reservaDias.reservaId, id));
  await db.update(reservas).set({ estado }).where(and(eq(reservas.id, id), eq(reservas.estado, "pendiente")));
}

/* ── Confirmar el pago ── */

/**
 * Marca como pagada la reserva de una sesión de Stripe cobrada. Se puede
 * llamar varias veces (aviso de Stripe y página de vuelta): solo actúa una.
 */
export async function confirmarPagoDeSesion(sesion: SesionCheckout): Promise<Reserva | null> {
  if (sesion.payment_status !== "paid") return null;
  const id = Number(sesion.metadata?.reservaId ?? sesion.client_reference_id);
  if (!Number.isFinite(id)) return null;

  const { reserva, conflicto } = await enExclusiva(async () => {
    const db = await dbObligatoria();
    const filas = await db.select().from(reservas).where(eq(reservas.id, id)).limit(1);
    const r = filas[0];
    if (!r) return { reserva: null, conflicto: false };
    if (r.estado === "pagada" || r.estado === "conflicto") return { reserva: r, conflicto: false };
    if (sesion.amount_total != null && sesion.amount_total !== r.importeCent) {
      console.error(`[Reservas] Importe cobrado (${sesion.amount_total}) distinto del de la reserva ${id} (${r.importeCent})`);
    }

    const dias = diasEntre(r.entrada, sumarDias(r.salida, -1));
    // Los días tienen que seguir siendo de esta reserva (si el pago llegó tarde
    // y otra los cogió entretanto, es un conflicto que resuelve el dueño).
    const suyos = await db.select().from(reservaDias).where(inArray(reservaDias.fecha, dias));
    const deOtra = suyos.filter((x) => x.reservaId !== id && (x.expiraAt == null || x.expiraAt > new Date()));
    const manuales = await db.select({ fecha: occupiedDates.date }).from(occupiedDates).where(inArray(occupiedDates.date, dias));
    const hayConflicto = deOtra.length > 0 || manuales.length > 0;

    if (!hayConflicto) {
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
        estado: hayConflicto ? "conflicto" : "pagada",
        pagadaAt: new Date(),
        stripePaymentIntent: sesion.payment_intent ?? null,
        stripeSessionId: sesion.id,
      })
      .where(eq(reservas.id, id));
    const actual = await db.select().from(reservas).where(eq(reservas.id, id)).limit(1);
    return { reserva: actual[0], conflicto: hayConflicto };
  });

  if (reserva) await avisarUnaVez(reserva, conflicto);
  return reserva;
}

/** Avisa al dueño de una reserva pagada, una sola vez aunque se confirme dos veces. */
async function avisarUnaVez(r: Reserva, conflicto: boolean) {
  const db = await dbObligatoria();
  const res = await db
    .update(reservas)
    .set({ avisadaAt: new Date() })
    .where(and(eq(reservas.id, r.id), sql`${reservas.avisadaAt} IS NULL`));
  if (((res[0] as any)?.affectedRows ?? 0) !== 1) return;
  const extra = conflicto
    ? "⚠️ ATENCIÓN: pagada, pero esos días ya estaban ocupados. Hay que hablar con el cliente (cambiar fechas o devolver el pago)."
    : undefined;
  const { correo, whatsapp } = await avisarReservaPagada(r, extra);
  console.log(`[Reservas] Reserva ${r.id} ${conflicto ? "en CONFLICTO" : "pagada"}: aviso correo=${correo} whatsapp=${whatsapp}`);
  // Al cliente solo si la reserva es buena (en conflicto habla el dueño con él).
  if (!conflicto) await confirmarClienteSiFalta(r);
}

/* ── Confirmación al cliente (vale), con reintento ── */

const confirmandoCliente = new Set<number>();

/** Manda al cliente lo que aún no se le haya mandado (WhatsApp y correo). */
async function confirmarClienteSiFalta(r: Reserva, forzar = false): Promise<{ wa: boolean; email: boolean }> {
  if (confirmandoCliente.has(r.id)) return { wa: !!r.confirmacionWaAt, email: !!r.confirmacionEmailAt };
  confirmandoCliente.add(r.id);
  try {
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
        sql`${reservas.avisadaAt} IS NOT NULL`,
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
  const id = Number(sesion.metadata?.reservaId ?? sesion.client_reference_id);
  if (!Number.isFinite(id)) return;
  await enExclusiva(() => liberarReserva(id, "expirada"));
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
    .where(and(eq(reservas.estado, "pendiente"), sql`${reservas.createdAt} < DATE_SUB(NOW(), INTERVAL ${APARTADO_MIN} MINUTE)`))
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
      }
      await enExclusiva(() => liberarReserva(r.id, "expirada"));
    } catch (err) {
      console.error(`[Reservas] Error repasando la reserva ${r.id}:`, err);
    }
  }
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
  estado: Reserva["estado"];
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
    estado: r.estado,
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
  // Por si pagó en otra pestaña: se mira en Stripe antes de liberar.
  if (r.stripeSessionId && stripeConfigurado()) {
    try {
      const sesion = await leerSesionCheckout(r.stripeSessionId);
      if (sesion.payment_status === "paid") {
        await confirmarPagoDeSesion(sesion);
        return;
      }
    } catch {
      return; // ante la duda no se libera: lo hará el repaso
    }
  }
  await enExclusiva(() => liberarReserva(r.id, "cancelada"));
}

/* ── Panel ── */

export async function listarReservas(limite = 200): Promise<Reserva[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(reservas).orderBy(desc(reservas.createdAt)).limit(limite);
}

/** El dueño anula una reserva desde el panel: se liberan sus días. */
export async function anularReservaPanel(id: number) {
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
  return avisarReservaPagada(r);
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
