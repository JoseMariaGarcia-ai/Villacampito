// server/sincronizacionBooking.ts
// Sincronización del calendario con Booking por iCal, en los dos sentidos:
// - Booking → web: cada 15 minutos se lee el calendario de Booking (la dirección
//   «Exportar calendario» de la extranet) y sus noches quedan ocupadas en la web
//   (tabla calendarioExterno, que se rehace entera en cada lectura buena).
// - Web → Booking: /api/calendario/<clave>.ics da las reservas pagadas en la web
//   y los días cerrados a mano, para pegarlo en «Importar calendario» de Booking.
//   No se devuelven a Booking sus propios días (evita que se queden cerrados
//   para siempre cuando allí se cancela una reserva).
// Si una reserva de Booking choca con una de la web, o la lectura falla horas
// seguidas, se avisa al dueño.

import { randomBytes, timingSafeEqual } from "crypto";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { getDb } from "./db";
import { calendarioExterno, sincronizaciones, occupiedDates, reservas, reservaDias } from "../drizzle/schema";
import { leerICal, nochesDeEventos, bloquesSeguidos, generarICal, urlBookingValida, urlEnmascarada } from "./ical";
import { hoyEnMadrid } from "./whatsappUtil";
import { avisarDueno } from "./avisosReserva";
import { fechaLarga, sumarDias } from "../shared/tarifas";

const ID = "booking";
const TIEMPO_LECTURA_MS = 20_000;
const TAMANO_MAXIMO = 2_000_000;
/** Horas sin poder leer Booking antes de avisar al dueño. */
const HORAS_SIN_LEER_AVISO = 6;

function urlPublica(): string {
  return (process.env.PUBLIC_URL?.trim() || "https://villacampito.com").replace(/\/+$/, "");
}

async function filaSincronizacion() {
  const db = await getDb();
  if (!db) return null;
  await db.insert(sincronizaciones).values({ id: ID }).onDuplicateKeyUpdate({ set: { id: ID } });
  const filas = await db.select().from(sincronizaciones).where(eq(sincronizaciones.id, ID)).limit(1);
  return filas[0] ?? null;
}

/** Dirección del calendario de Booking: la guardada en el panel o, si no, la variable BOOKING_ICAL_URL. */
function urlBooking(fila: { url: string | null } | null): string | null {
  const u = fila?.url?.trim() || process.env.BOOKING_ICAL_URL?.trim() || "";
  return u && urlBookingValida(u) ? u : null;
}

/** Clave de la dirección del calendario de la web (se crea la primera vez). */
async function claveExport(): Promise<string | null> {
  const db = await getDb();
  if (!db) return null;
  const fila = await filaSincronizacion();
  if (fila?.tokenExport) return fila.tokenExport;
  const clave = randomBytes(24).toString("hex");
  await db
    .update(sincronizaciones)
    .set({ tokenExport: clave })
    .where(and(eq(sincronizaciones.id, ID), sql`${sincronizaciones.tokenExport} IS NULL`));
  return (await filaSincronizacion())?.tokenExport ?? clave;
}

export type EstadoSincronizacion = {
  conectado: boolean;
  urlBooking: string | null;
  urlExport: string | null;
  ultimaSync: string | null;
  ultimoError: string | null;
  dias: number | null;
};

export async function estadoSincronizacion(): Promise<EstadoSincronizacion> {
  const fila = await filaSincronizacion();
  const url = urlBooking(fila);
  const clave = await claveExport();
  return {
    conectado: !!url,
    urlBooking: url ? urlEnmascarada(url) : null,
    urlExport: clave ? `${urlPublica()}/api/calendario/${clave}.ics` : null,
    ultimaSync: fila?.ultimaSyncAt ? new Date(fila.ultimaSyncAt).toISOString() : null,
    ultimoError: fila?.ultimoError ?? null,
    dias: fila?.dias ?? null,
  };
}

/** Guarda (o quita, con null) la dirección del calendario de Booking y sincroniza al momento. */
export async function guardarUrlBooking(url: string | null): Promise<{ ok: boolean; error?: string }> {
  const db = await getDb();
  if (!db) return { ok: false, error: "La base de datos no está disponible" };
  if (url !== null && !urlBookingValida(url)) {
    return { ok: false, error: "Pega la dirección «Exportar calendario» de Booking (empieza por https://…booking.com/)." };
  }
  await filaSincronizacion();
  await db.update(sincronizaciones).set({ url: url?.trim() ?? null, ultimoError: null }).where(eq(sincronizaciones.id, ID));
  if (url === null) {
    // Sin Booking conectado, sus días dejan de cerrar la web.
    await db.delete(calendarioExterno).where(eq(calendarioExterno.origen, ID));
    await db.update(sincronizaciones).set({ dias: null, ultimaSyncAt: null }).where(eq(sincronizaciones.id, ID));
    return { ok: true };
  }
  const r = await sincronizarBooking();
  return r.ok ? { ok: true } : { ok: false, error: r.error };
}

let enCurso: Promise<{ ok: boolean; dias?: number; error?: string }> | null = null;

/** Lee el calendario de Booking y deja sus noches ocupadas en la web. */
export function sincronizarBooking(): Promise<{ ok: boolean; dias?: number; error?: string }> {
  if (!enCurso) enCurso = sincronizar().finally(() => (enCurso = null));
  return enCurso;
}

async function sincronizar(): Promise<{ ok: boolean; dias?: number; error?: string }> {
  const db = await getDb();
  if (!db) return { ok: false, error: "La base de datos no está disponible" };
  const fila = await filaSincronizacion();
  const url = urlBooking(fila);
  if (!url) return { ok: false, error: "Booking no está conectado" };

  let texto: string;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "VillaCampito-Calendario/1.0", Accept: "text/calendar, */*" },
      redirect: "follow",
      signal: AbortSignal.timeout(TIEMPO_LECTURA_MS),
    });
    if (!res.ok) throw new Error(`Booking respondió ${res.status}`);
    // Tras una redirección también tiene que seguir siendo Booking.
    if (res.url && !urlBookingValida(res.url)) throw new Error("La dirección de Booking redirige fuera de Booking");
    texto = await res.text();
    if (texto.length > TAMANO_MAXIMO) throw new Error("El calendario de Booking es demasiado grande");
    const eventos = leerICal(texto);
    const hoy = hoyEnMadrid().iso;
    const noches = nochesDeEventos(eventos, sumarDias(hoy, -1));

    // Se rehace entero (si Booking cancela una reserva, su día se abre en la web).
    await db.transaction(async (tx) => {
      await tx.delete(calendarioExterno).where(eq(calendarioExterno.origen, ID));
      const filas = Array.from(noches.entries()).map(([fecha, resumen]) => ({
        fecha,
        origen: ID,
        resumen: resumen ? resumen.slice(0, 200) : null,
      }));
      for (let i = 0; i < filas.length; i += 200) await tx.insert(calendarioExterno).values(filas.slice(i, i + 200));
    });
    await db
      .update(sincronizaciones)
      .set({ ultimaSyncAt: sql`NOW()` as any, ultimoIntentoAt: sql`NOW()` as any, ultimoError: null, dias: noches.size, avisoErrorAt: null })
      .where(eq(sincronizaciones.id, ID));
    await avisarConflictos(Array.from(noches.keys()), fila?.conflictosAvisados ?? "").catch((err) =>
      console.error("[Booking] No se han podido revisar los conflictos:", err)
    );
    return { ok: true, dias: noches.size };
  } catch (err: any) {
    const error = String(err?.message ?? err).slice(0, 480);
    console.error("[Booking] No se ha podido leer el calendario:", error);
    await db
      .update(sincronizaciones)
      .set({ ultimoIntentoAt: sql`NOW()` as any, ultimoError: error })
      .where(eq(sincronizaciones.id, ID));
    await avisarSiLlevaHorasSinLeer().catch(() => undefined);
    return { ok: false, error };
  }
}

/** Una reserva de Booking que pisa una reserva (o un pago en curso) de la web: se avisa una vez por día. */
async function avisarConflictos(fechasBooking: string[], yaAvisadas: string) {
  if (!fechasBooking.length) return;
  const db = await getDb();
  if (!db) return;
  const choques = await db
    .select({ fecha: reservaDias.fecha, reservaId: reservaDias.reservaId, nombre: reservas.nombre, estado: reservas.estado })
    .from(reservaDias)
    .leftJoin(reservas, eq(reservas.id, reservaDias.reservaId))
    .where(
      and(
        inArray(reservaDias.fecha, fechasBooking),
        sql`(${reservaDias.expiraAt} IS NULL OR ${reservaDias.expiraAt} > NOW())`
      )
    );
  const avisadas = new Set(yaAvisadas.split(",").filter(Boolean));
  const nuevos = choques.filter((c) => !avisadas.has(c.fecha));
  if (!nuevos.length) return;
  const lineas = [
    "Booking tiene ocupados días que también están reservados (o pagándose) en la web:",
    ...nuevos.map((c) => `- ${fechaLarga(c.fecha)}: reserva de la web de ${c.nombre ?? "?"} (${c.estado ?? "?"})`),
    "Revisa las dos reservas y cierra o cancela la que sobre.",
  ];
  const enviado = await avisarDueno("⚠️ Posible doble reserva Booking / web", lineas);
  if (enviado) {
    const hoy = hoyEnMadrid().iso;
    const todas = Array.from(new Set([...Array.from(avisadas), ...nuevos.map((c) => c.fecha)])).filter((f) => f >= hoy);
    await db.update(sincronizaciones).set({ conflictosAvisados: todas.join(",") }).where(eq(sincronizaciones.id, ID));
  }
}

async function avisarSiLlevaHorasSinLeer() {
  const db = await getDb();
  if (!db) return;
  const fila = await filaSincronizacion();
  if (!fila || !urlBooking(fila)) return;
  const referencia = fila.ultimaSyncAt ? new Date(fila.ultimaSyncAt).getTime() : 0;
  if (referencia && Date.now() - referencia < HORAS_SIN_LEER_AVISO * 3_600_000) return;
  if (fila.avisoErrorAt && Date.now() - new Date(fila.avisoErrorAt).getTime() < 24 * 3_600_000) return;
  const enviado = await avisarDueno("⚠️ No se puede leer el calendario de Booking", [
    `Error: ${fila.ultimoError ?? "desconocido"}`,
    "Mientras tanto, la web no se entera de las reservas nuevas de Booking.",
    "Revisa en el panel (Reservas → Sincronización con Booking) la dirección del calendario.",
  ]);
  if (enviado) await db.update(sincronizaciones).set({ avisoErrorAt: sql`NOW()` as any }).where(eq(sincronizaciones.id, ID));
}

/** Calendario iCal de la web para Booking. null si la clave no es la buena. */
export async function calendarioParaBooking(clave: string): Promise<string | null> {
  const buena = await claveExport();
  if (!buena) return null;
  const a = Buffer.from(clave);
  const b = Buffer.from(buena);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  const db = await getDb();
  if (!db) return null;
  const desde = sumarDias(hoyEnMadrid().iso, -1);
  const [pagadas, manuales, deBooking] = await Promise.all([
    db
      .select({ id: reservas.id, entrada: reservas.entrada, salida: reservas.salida })
      .from(reservas)
      .where(and(inArray(reservas.estado, ["pagada", "conflicto"]), gte(reservas.salida, desde))),
    db.select({ fecha: occupiedDates.date }).from(occupiedDates).where(gte(occupiedDates.date, desde)),
    db.select({ fecha: calendarioExterno.fecha }).from(calendarioExterno).where(eq(calendarioExterno.origen, ID)),
  ]);
  const yaEnBooking = new Set(deBooking.map((r) => r.fecha));
  const bloques: Array<{ primero: string; ultimo: string; uid: string; resumen: string }> = [];
  const enReservas = new Set<string>();
  for (const r of pagadas) {
    const ultimo = sumarDias(r.salida, -1);
    if (ultimo < r.entrada) continue;
    bloques.push({ primero: r.entrada, ultimo, uid: `reserva-${r.id}@villacampito.com`, resumen: "Reservado (web)" });
    for (let f = r.entrada; f <= ultimo; f = sumarDias(f, 1)) enReservas.add(f);
  }
  const cerrados = manuales.map((r) => r.fecha).filter((f) => !yaEnBooking.has(f) && !enReservas.has(f));
  for (const [primero, ultimo] of bloquesSeguidos(cerrados)) {
    bloques.push({ primero, ultimo, uid: `cerrado-${primero}@villacampito.com`, resumen: "Cerrado (web)" });
  }
  bloques.sort((x, y) => (x.primero < y.primero ? -1 : 1));
  return generarICal(bloques);
}
