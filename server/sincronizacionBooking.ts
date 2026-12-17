// server/sincronizacionBooking.ts
// Sincronización del calendario con Booking por iCal, en los dos sentidos:
// - Booking → web: cada 15 minutos se lee el calendario de Booking (la dirección
//   «Exportar calendario» de la extranet) y sus noches quedan ocupadas en la web
//   (tabla calendarioExterno, que se rehace entera en cada lectura buena).
// - Web → Booking: /api/calendario/<clave>.ics da las reservas pagadas en la web
//   y los días cerrados a mano, para pegarlo en «Importar calendario» de Booking.
//   Los días que se habían copiado a mano de Booking se quitan del panel en la
//   primera lectura (desde entonces los lleva la sincronización y se abren solos
//   si Booking cancela).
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

let filaCreada = false;

async function filaSincronizacion() {
  const db = await getDb();
  if (!db) return null;
  if (!filaCreada) {
    await db.insert(sincronizaciones).values({ id: ID }).onDuplicateKeyUpdate({ set: { id: ID } });
    filaCreada = true;
  }
  const filas = await db.select().from(sincronizaciones).where(eq(sincronizaciones.id, ID)).limit(1);
  return filas[0] ?? null;
}

/** Dirección del calendario de Booking guardada en el panel. */
function urlBooking(fila: { url: string | null } | null): string | null {
  const u = fila?.url?.trim() || "";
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
  // Si hay una lectura en marcha (con la dirección anterior), se espera a que acabe.
  if (enCurso) await enCurso.catch(() => undefined);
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

/** Lee la dirección siguiendo como mucho 3 redirecciones, todas dentro de booking.com, y con tamaño máximo. */
async function descargar(url: string): Promise<string> {
  let actual = url;
  for (let salto = 0; salto <= 3; salto++) {
    if (!urlBookingValida(actual)) throw new Error("La dirección de Booking redirige fuera de Booking");
    const res = await fetch(actual, {
      headers: { "User-Agent": "VillaCampito-Calendario/1.0", Accept: "text/calendar, */*" },
      redirect: "manual",
      signal: AbortSignal.timeout(TIEMPO_LECTURA_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      const destino = res.headers.get("location");
      if (!destino) throw new Error(`Booking respondió ${res.status} sin dirección`);
      actual = new URL(destino, actual).toString();
      continue;
    }
    if (!res.ok) throw new Error(`Booking respondió ${res.status}`);
    if (!res.body) return await res.text();
    const lector = res.body.getReader();
    const trozos: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await lector.read();
      if (done) break;
      total += value.byteLength;
      if (total > TAMANO_MAXIMO) {
        await lector.cancel().catch(() => undefined);
        throw new Error("El calendario de Booking es demasiado grande");
      }
      trozos.push(value);
    }
    return Buffer.concat(trozos.map((t) => Buffer.from(t))).toString("utf8");
  }
  throw new Error("Demasiadas redirecciones al leer Booking");
}

/** Lectura con muchas menos noches que la anterior: se aplica solo si la siguiente da lo mismo. */
let caidaPendiente: string | null = null;

async function sincronizar(): Promise<{ ok: boolean; dias?: number; error?: string }> {
  const db = await getDb();
  if (!db) return { ok: false, error: "La base de datos no está disponible" };
  const fila = await filaSincronizacion();
  const url = urlBooking(fila);
  if (!url) return { ok: false, error: "Booking no está conectado" };
  const primeraLectura = !fila?.ultimaSyncAt;

  try {
    const eventos = leerICal(await descargar(url));
    const hoy = hoyEnMadrid().iso;
    const desde = sumarDias(hoy, -1);
    const noches = nochesDeEventos(eventos, desde);

    // Mientras se leía, ¿se ha cambiado o quitado la dirección? Entonces no se aplica.
    const ahora = await db.select({ url: sincronizaciones.url }).from(sincronizaciones).where(eq(sincronizaciones.id, ID)).limit(1);
    if ((ahora[0]?.url?.trim() || null) !== url) return { ok: false, error: "La dirección de Booking ha cambiado mientras se leía" };

    // Si de pronto salen muchas menos noches (o ninguna), puede ser una respuesta rara
    // de Booking: no se abren los días hasta que la lectura siguiente diga lo mismo.
    const antes = await db
      .select({ fecha: calendarioExterno.fecha })
      .from(calendarioExterno)
      .where(and(eq(calendarioExterno.origen, ID), gte(calendarioExterno.fecha, hoy)));
    const futurasAhora = Array.from(noches.keys()).filter((f) => f >= hoy);
    const huella = futurasAhora.sort().join(",");
    if (antes.length >= 2 && futurasAhora.length < antes.length / 2 && caidaPendiente !== huella) {
      caidaPendiente = huella;
      const error = `Booking ha devuelto ${futurasAhora.length} noches ocupadas (antes ${antes.length}): se confirma en la próxima lectura antes de abrir días`;
      await db.update(sincronizaciones).set({ ultimoIntentoAt: sql`NOW()` as any, ultimoError: error }).where(eq(sincronizaciones.id, ID));
      return { ok: false, error };
    }
    caidaPendiente = null;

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

    // Primera lectura: los días que se habían copiado a mano de Booking pasan a
    // llevarlos la sincronización (así se abren solos si Booking cancela).
    if (primeraLectura) await quitarCopiasManuales(noches).catch((err) => console.error("[Booking] Limpieza de días copiados:", err));

    await db
      .update(sincronizaciones)
      .set({ ultimaSyncAt: sql`NOW()` as any, ultimoIntentoAt: sql`NOW()` as any, ultimoError: null, dias: noches.size, avisoErrorAt: null })
      .where(eq(sincronizaciones.id, ID));
    await avisarConflictos(noches, fila?.conflictosAvisados ?? "", primeraLectura).catch((err) =>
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

/** Días de reservas pagadas en la web (no se tocan nunca al limpiar). */
async function diasDeReservasPagadas(): Promise<Set<string>> {
  const db = await getDb();
  if (!db) return new Set();
  const filas = await db
    .select({ fecha: reservaDias.fecha })
    .from(reservaDias)
    .leftJoin(reservas, eq(reservas.id, reservaDias.reservaId))
    .where(inArray(reservas.estado, ["pagada", "conflicto"]));
  return new Set(filas.map((f) => f.fecha));
}

/** Quita del panel los días cerrados a mano que ya trae Booking (salvo reservas de la web). */
async function quitarCopiasManuales(noches: Map<string, string>) {
  const db = await getDb();
  if (!db) return;
  const pagadas = await diasDeReservasPagadas();
  const deBooking = Array.from(noches.entries())
    .filter(([fecha, resumen]) => !esDeLaWeb(resumen) && !pagadas.has(fecha))
    .map(([fecha]) => fecha);
  if (!deBooking.length) return;
  for (let i = 0; i < deBooking.length; i += 200) {
    await db.delete(occupiedDates).where(inArray(occupiedDates.date, deBooking.slice(i, i + 200)));
  }
  console.log(`[Booking] Primera lectura: ${deBooking.length} día(s) copiados a mano pasan a la sincronización`);
}

/** Lo que Booking pudiera devolver de lo que le manda la web. */
function esDeLaWeb(resumen: string): boolean {
  return /\(web\)/i.test(resumen);
}

/**
 * Booking tiene ocupado (reservado o cerrado) algún día de una reserva de la web
 * pagada o pagándose: se avisa una vez por día. En la primera lectura no se avisa
 * (lo normal es que el dueño ya los hubiera cerrado a mano en Booking).
 */
async function avisarConflictos(noches: Map<string, string>, yaAvisadas: string, primeraLectura: boolean) {
  const hoy = hoyEnMadrid().iso;
  const fechasBooking = Array.from(noches.entries())
    .filter(([fecha, resumen]) => fecha >= hoy && !esDeLaWeb(resumen))
    .map(([fecha]) => fecha);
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
  const guardar = async () => {
    const todas = Array.from(new Set([...Array.from(avisadas), ...nuevos.map((c) => c.fecha)])).filter((f) => f >= hoy);
    await db.update(sincronizaciones).set({ conflictosAvisados: todas.join(",") }).where(eq(sincronizaciones.id, ID));
  };
  if (primeraLectura) return guardar();
  const porReserva = new Map<number, { nombre: string; estado: string; fechas: string[] }>();
  for (const c of nuevos) {
    const r = porReserva.get(c.reservaId) ?? { nombre: c.nombre ?? "?", estado: c.estado ?? "?", fechas: [] };
    r.fechas.push(c.fecha);
    porReserva.set(c.reservaId, r);
  }
  const lineas = [
    "Booking tiene reservados o cerrados días de una reserva de la web:",
    ...Array.from(porReserva.values()).map(
      (r) => `- ${r.nombre} (${r.estado === "pendiente" ? "pagando ahora" : r.estado}): ${r.fechas.sort().map((f) => fechaLarga(f)).join(", ")}`
    ),
    "Si en Booking es una reserva, revisa las dos y cancela la que sobre.",
  ];
  if (await avisarDueno("⚠️ Posible doble reserva Booking / web", lineas)) await guardar();
}

async function avisarSiLlevaHorasSinLeer() {
  const db = await getDb();
  if (!db) return;
  const fila = await filaSincronizacion();
  if (!fila || !urlBooking(fila)) return;
  // Si nunca se ha leído, el error ya se ve en el panel al conectar.
  if (!fila.ultimaSyncAt) return;
  if (Date.now() - new Date(fila.ultimaSyncAt).getTime() < HORAS_SIN_LEER_AVISO * 3_600_000) return;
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
  const [pagadas, manuales] = await Promise.all([
    db
      .select({ id: reservas.id, entrada: reservas.entrada, salida: reservas.salida })
      .from(reservas)
      .where(and(inArray(reservas.estado, ["pagada", "conflicto"]), gte(reservas.salida, desde))),
    db.select({ fecha: occupiedDates.date }).from(occupiedDates).where(gte(occupiedDates.date, desde)),
  ]);
  const bloques: Array<{ primero: string; ultimo: string; uid: string; resumen: string }> = [];
  const enReservas = new Set<string>();
  for (const r of pagadas) {
    const ultimo = sumarDias(r.salida, -1);
    if (ultimo < r.entrada) continue;
    bloques.push({ primero: r.entrada, ultimo, uid: `reserva-${r.id}@villacampito.com`, resumen: "Reservado (web)" });
    for (let f = r.entrada; f <= ultimo; f = sumarDias(f, 1)) enReservas.add(f);
  }
  // Días cerrados a mano en el panel (los que venían de Booking se quitaron en la
  // primera lectura; los que se cierran después son de la web).
  const cerrados = manuales.map((r) => r.fecha).filter((f) => !enReservas.has(f));
  for (const [primero, ultimo] of bloquesSeguidos(cerrados)) {
    bloques.push({ primero, ultimo, uid: `cerrado-${primero}@villacampito.com`, resumen: "Cerrado (web)" });
  }
  bloques.sort((x, y) => (x.primero < y.primero ? -1 : 1));
  return generarICal(bloques);
}
