// server/sincronizacionBooking.ts
// Sincronización del calendario con Booking por iCal, en los dos sentidos:
// - Booking → web: cada 15 minutos se lee el calendario de Booking (la dirección
//   «Exportar calendario» de la extranet) y sus noches quedan ocupadas en la web
//   (tabla calendarioExterno, que se rehace entera en cada lectura buena).
// - Web → Booking: /api/calendario/<clave>.ics da las reservas pagadas en la web
//   y los días cerrados a mano, para pegarlo en «Importar calendario» de Booking.
//   Los días que se habían copiado a mano de Booking (cerrados en el panel y que
//   Booking ya tenía al conectarlo) se apuntan una sola vez en bookingCopias: no se
//   borran del panel, no se exportan a Booking y se abren solos cuando Booking los
//   libera. El dueño puede quedárselos como cierres propios desde el panel.
// Si una reserva de Booking choca con una de la web, o la lectura falla horas
// seguidas, se avisa al dueño.

import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { getDb } from "./db";
import { calendarioExterno, sincronizaciones, occupiedDates, reservas, reservaDias, bookingCopias } from "../drizzle/schema";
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
  /** Días cerrados a mano que también tenía Booking: se abrirán solos si Booking los libera. */
  copias: string[];
};

export async function estadoSincronizacion(): Promise<EstadoSincronizacion> {
  const fila = await filaSincronizacion();
  const url = urlBooking(fila);
  const clave = await claveExport();
  const db = await getDb();
  const hoy = hoyEnMadrid().iso;
  const copias = db
    ? (await db.select({ fecha: bookingCopias.fecha }).from(bookingCopias).where(gte(bookingCopias.fecha, hoy)).catch(() => []))
        .map((c) => c.fecha)
        .sort()
    : [];
  return {
    conectado: !!url,
    urlBooking: url ? urlEnmascarada(url) : null,
    urlExport: clave ? `${urlPublica()}/api/calendario/${clave}.ics` : null,
    ultimaSync: fila?.ultimaSyncAt ? new Date(fila.ultimaSyncAt).toISOString() : null,
    ultimoError: fila?.ultimoError ?? null,
    dias: fila?.dias ?? null,
    copias,
  };
}

/**
 * Antes de conectar Booking: olvida que Booking ya pidió el calendario de la web
 * (p. ej. por una prueba), para que en la primera lectura se apunten las copias.
 */
export async function olvidarPeticionesDeBooking(): Promise<{ ok: boolean; error?: string }> {
  const db = await getDb();
  if (!db) return { ok: false, error: "La base de datos no está disponible" };
  const fila = await filaSincronizacion();
  if (fila?.copiasRevisadasAt) return { ok: false, error: "Los días copiados ya se revisaron al conectar Booking" };
  await db.update(sincronizaciones).set({ exportPedidoAt: null }).where(eq(sincronizaciones.id, ID));
  return { ok: true };
}

/** El dueño se queda como cierres propios los días que también tenía Booking. */
export async function mantenerCopiasCerradas(): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const r = await db.delete(bookingCopias);
  return (r[0] as any)?.affectedRows ?? 0;
}

/** Guarda (o quita, con null) la dirección del calendario de Booking y sincroniza al momento. */
export async function guardarUrlBooking(url: string | null): Promise<{ ok: boolean; error?: string }> {
  const db = await getDb();
  if (!db) return { ok: false, error: "La base de datos no está disponible" };
  if (url !== null && !urlBookingValida(url)) {
    return { ok: false, error: "Pega la dirección «Exportar calendario» de Booking (empieza por https://…booking.com/)." };
  }
  // Si hay una lectura en marcha (con la dirección anterior), se espera a que acabe.
  await esperarLectura();
  const anterior = urlBooking(await filaSincronizacion());
  const nueva = url?.trim() ?? null;
  await db
    .update(sincronizaciones)
    .set({ url: nueva, ultimoError: null, caidaHuella: null })
    .where(eq(sincronizaciones.id, ID));
  if (url === null) {
    // Sin Booking conectado, sus días dejan de cerrar la web.
    await db.delete(calendarioExterno).where(eq(calendarioExterno.origen, ID));
    await db.update(sincronizaciones).set({ dias: null, ultimaSyncAt: null }).where(eq(sincronizaciones.id, ID));
    return { ok: true };
  }
  // Una lectura del cron pudo empezar mientras se guardaba: se espera y se lee ya
  // con la dirección nueva. Si la dirección ha cambiado, lo que traiga se aplica
  // directamente (no se compara con lo de la dirección anterior).
  await esperarLectura();
  const r = await lanzar({ direccionNueva: anterior !== nueva });
  return r.ok ? { ok: true } : { ok: false, error: r.error };
}

type Resultado = { ok: boolean; dias?: number; error?: string; aviso?: string };
let enCurso: Promise<Resultado> | null = null;

/** Espera a que no haya ninguna lectura en marcha. */
async function esperarLectura() {
  for (let l = enCurso; l; l = enCurso) await l.catch(() => undefined);
}

function lanzar(opciones: { direccionNueva?: boolean; bajoDemanda?: boolean } = {}): Promise<Resultado> {
  const lectura: Promise<Resultado> = sincronizar(opciones).finally(() => {
    if (enCurso === lectura) enCurso = null;
  });
  enCurso = lectura;
  return lectura;
}

/** Lee el calendario de Booking y deja sus noches ocupadas en la web. */
export function sincronizarBooking(): Promise<Resultado> {
  return enCurso ?? lanzar();
}

/** Relee Booking si la última lectura (buena o no) tiene más de `maxEdadMs`. */
export async function leerBookingSiAntigua(maxEdadMs: number): Promise<void> {
  const fila = await filaSincronizacion();
  if (!fila || !urlBooking(fila)) return;
  const ultima = fila.ultimoIntentoAt ? new Date(fila.ultimoIntentoAt).getTime() : 0;
  if (Date.now() - ultima < maxEdadMs) return;
  await (enCurso ?? lanzar({ bajoDemanda: true }));
}

/** Lecturas iguales seguidas que hacen falta para dar por buena una caída grande de noches. */
const LECTURAS_PARA_CONFIRMAR_CAIDA = 3;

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
      await res.body?.cancel().catch(() => undefined);
      const destino = res.headers.get("location");
      if (!destino) throw new Error(`Booking respondió ${res.status} sin dirección`);
      actual = new URL(destino, actual).toString();
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`Booking respondió ${res.status}`);
    }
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

class DireccionCambiada extends Error {}

async function sincronizar(opciones: { direccionNueva?: boolean; bajoDemanda?: boolean }): Promise<Resultado> {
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
    const futurasAhora = Array.from(noches.keys()).filter((f) => f >= hoy).sort();
    const huella = createHash("sha256").update(futurasAhora.join(",")).digest("hex").slice(0, 40);

    let dudosa = false;
    let caidaConfirmada = false;
    let nochesAbiertas: string[] = [];
    await db.transaction(async (tx) => {
      // Mientras se leía, ¿se ha cambiado o quitado la dirección? Entonces no se aplica.
      const ahora = await tx
        .select({ url: sincronizaciones.url, caidaHuella: sincronizaciones.caidaHuella })
        .from(sincronizaciones)
        .where(eq(sincronizaciones.id, ID))
        .limit(1)
        .for("update");
      if ((ahora[0]?.url?.trim() || null) !== url) throw new DireccionCambiada("La dirección de Booking ha cambiado mientras se leía");

      // Si de pronto salen muchas menos noches (o ninguna), puede ser una respuesta rara
      // de Booking: las noches nuevas se cierran ya, pero no se abre ningún día hasta
      // que otra lectura diga lo mismo.
      const antes = await tx
        .select({ fecha: calendarioExterno.fecha })
        .from(calendarioExterno)
        .where(and(eq(calendarioExterno.origen, ID), gte(calendarioExterno.fecha, hoy)));
      // La huella guardada lleva cuántas lecturas seguidas han dado lo mismo («huella:n»).
      const [huellaGuardada, vecesGuardadas] = String(ahora[0]?.caidaHuella ?? "").split(":");
      const veces = huellaGuardada === huella ? Number(vecesGuardadas) || 1 : 0;
      const caida = !opciones.direccionNueva && antes.length >= 2 && futurasAhora.length < antes.length / 2;
      // Las lecturas al reservar o pagar (bajo demanda) no cuentan para confirmar una
      // caída: tienen que ser las lecturas periódicas, separadas 15 minutos.
      dudosa = caida && (opciones.bajoDemanda || veces + 1 < LECTURAS_PARA_CONFIRMAR_CAIDA);
      caidaConfirmada = caida && !dudosa;
      const ahoraSet = new Set(futurasAhora);
      nochesAbiertas = antes.map((a) => a.fecha).filter((f) => !ahoraSet.has(f)).sort();

      const filas = Array.from(noches.entries()).map(([fecha, resumen]) => ({
        fecha,
        origen: ID,
        resumen: resumen ? resumen.slice(0, 200) : null,
      }));
      if (dudosa) {
        for (let i = 0; i < filas.length; i += 200) {
          await tx
            .insert(calendarioExterno)
            .values(filas.slice(i, i + 200))
            .onDuplicateKeyUpdate({ set: { fecha: sql`${calendarioExterno.fecha}` } });
        }
        const error = `Booking ha devuelto ${futurasAhora.length} noches ocupadas (antes ${antes.length}): las nuevas ya están cerradas; los días no se abren hasta que ${LECTURAS_PARA_CONFIRMAR_CAIDA} lecturas seguidas digan lo mismo`;
        await tx
          .update(sincronizaciones)
          .set({
            caidaHuella: opciones.bajoDemanda ? ahora[0]?.caidaHuella ?? null : `${huella}:${veces + 1}`,
            ultimoIntentoAt: sql`NOW()` as any,
            ultimoError: error,
          })
          .where(eq(sincronizaciones.id, ID));
        return;
      }
      // Se rehace entero (si Booking cancela una reserva, su día se abre en la web).
      await tx.delete(calendarioExterno).where(eq(calendarioExterno.origen, ID));
      for (let i = 0; i < filas.length; i += 200) await tx.insert(calendarioExterno).values(filas.slice(i, i + 200));
      await tx
        .update(sincronizaciones)
        .set({
          ultimaSyncAt: sql`NOW()` as any,
          ultimoIntentoAt: sql`NOW()` as any,
          ultimoError: null,
          dias: noches.size,
          avisoErrorAt: null,
          caidaHuella: null,
        })
        .where(eq(sincronizaciones.id, ID));
    });

    if (dudosa) {
      await avisarConflictos(noches, fila?.conflictosAvisados ?? "", false).catch((err) =>
        console.error("[Booking] No se han podido revisar los conflictos:", err)
      );
      await avisarSiLlevaHorasSinLeer().catch(() => undefined);
      return {
        ok: true,
        dias: noches.size,
        aviso: `Booking ha devuelto muchas menos noches que antes: las nuevas ya están cerradas y los días no se abren hasta que ${LECTURAS_PARA_CONFIRMAR_CAIDA} lecturas seguidas lo confirmen.`,
      };
    }

    // Una caída grande confirmada abre muchos días de golpe: se avisa siempre.
    if (caidaConfirmada && nochesAbiertas.length) {
      await avisarDueno("Booking ha liberado muchos días a la vez", [
        `Booking ya no tiene ocupadas estas ${nochesAbiertas.length} noches y se han abierto en la web: ${nochesAbiertas
          .map((f) => fechaLarga(f))
          .join(", ")}.`,
        "Si no es porque se hayan cancelado reservas de Booking, revisa el calendario de Booking y la conexión en el panel.",
      ]).catch(() => false);
    }

    // Días cerrados a mano que también tenía Booking: se apuntan una sola vez (nunca
    // se borran del panel) y desde entonces se abren cuando Booking los libera.
    await revisarCopiasManuales(noches, fila).catch((err) => console.error("[Booking] Días copiados de Booking:", err));
    // Con una dirección recién puesta no se abre nada: si fuera la de otro alojamiento,
    // abriría de golpe los días copiados. Se hace desde la lectura siguiente.
    if (!opciones.direccionNueva) {
      await liberarCopiasQueBookingAbre(noches).catch((err) => console.error("[Booking] Días copiados de Booking:", err));
    }

    await avisarConflictos(noches, fila?.conflictosAvisados ?? "", primeraLectura).catch((err) =>
      console.error("[Booking] No se han podido revisar los conflictos:", err)
    );
    return { ok: true, dias: noches.size };
  } catch (err: any) {
    const error = String(err?.message ?? err).slice(0, 480);
    if (err instanceof DireccionCambiada) return { ok: false, error };
    console.error("[Booking] No se ha podido leer el calendario:", error);
    await db
      .update(sincronizaciones)
      .set({ ultimoIntentoAt: sql`NOW()` as any, ultimoError: error })
      .where(eq(sincronizaciones.id, ID));
    await avisarSiLlevaHorasSinLeer().catch(() => undefined);
    return { ok: false, error };
  }
}

/** Días de reservas pagadas en la web (nunca cuentan como copia de Booking). */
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

/**
 * La primera vez que se lee Booking (y nunca más, aunque se desconecte y se vuelva
 * a conectar), los días cerrados a mano en el panel que Booking también tiene se
 * apuntan como copias. No se hace si Booking ya ha pedido el calendario de la web:
 * entonces Booking podría tener esos días precisamente porque se los mandó la web.
 */
async function revisarCopiasManuales(
  noches: Map<string, string>,
  fila: { copiasRevisadasAt: Date | null; exportPedidoAt: Date | null } | null
) {
  if (fila?.copiasRevisadasAt) return;
  const db = await getDb();
  if (!db) return;
  if (!fila?.exportPedidoAt) {
    const hoy = hoyEnMadrid().iso;
    const pagadas = await diasDeReservasPagadas();
    const candidatas = Array.from(noches.entries())
      .filter(([fecha, resumen]) => fecha >= hoy && !esDeLaWeb(resumen) && !pagadas.has(fecha))
      .map(([fecha]) => fecha);
    const cerradas: string[] = [];
    for (let i = 0; i < candidatas.length; i += 200) {
      const filas = await db
        .select({ fecha: occupiedDates.date })
        .from(occupiedDates)
        .where(inArray(occupiedDates.date, candidatas.slice(i, i + 200)));
      cerradas.push(...filas.map((f) => f.fecha));
    }
    for (let i = 0; i < cerradas.length; i += 200) {
      await db
        .insert(bookingCopias)
        .values(cerradas.slice(i, i + 200).map((fecha) => ({ fecha })))
        .onDuplicateKeyUpdate({ set: { fecha: sql`${bookingCopias.fecha}` } });
    }
    console.log(
      `[Booking] Días cerrados a mano que también tiene Booking (${cerradas.length}): ${cerradas.sort().join(", ") || "ninguno"}`
    );
    if (cerradas.length) {
      await avisarDueno("Booking conectado: días cerrados a mano que también tiene Booking", [
        `Estos días los tenías cerrados a mano en la web y Booking también los tiene ocupados: ${cerradas
          .sort()
          .map((f) => fechaLarga(f))
          .join(", ")}.`,
        "Se toman como copia de Booking: no se le mandan y se abrirán solos en la web cuando Booking los libere.",
        "Si alguno lo cerraste tú por tu cuenta (una reserva directa, uso propio…), entra en el panel → Reservas → Sincronización con Booking y pulsa «Son cierres míos: mantenerlos cerrados».",
      ]).catch(() => false);
    }
  } else {
    console.log("[Booking] Booking ya leía el calendario de la web: no se apunta ningún día como copia");
    await avisarDueno("Booking conectado", [
      "Booking ya leía el calendario de la web antes de conectarlo, así que los días que tenías cerrados a mano siguen siendo cierres de la web y se mandan a Booking.",
      "Si alguno era solo una copia de una reserva de Booking y Booking la cancela, ese día no se abrirá solo: ábrelo tú en el panel.",
    ]).catch(() => false);
  }
  await db.update(sincronizaciones).set({ copiasRevisadasAt: sql`NOW()` as any }).where(eq(sincronizaciones.id, ID));
}

/** Las copias que Booking ya no tiene se abren en la web (Booking ha liberado el día). */
async function liberarCopiasQueBookingAbre(noches: Map<string, string>) {
  const db = await getDb();
  if (!db) return;
  const copias = (await db.select({ fecha: bookingCopias.fecha }).from(bookingCopias)).map((c) => c.fecha);
  if (!copias.length) return;
  const hoy = hoyEnMadrid().iso;
  const cerradas = new Set(
    (await db.select({ fecha: occupiedDates.date }).from(occupiedDates).where(inArray(occupiedDates.date, copias))).map(
      (f) => f.fecha
    )
  );
  const pagadas = await diasDeReservasPagadas();
  const olvidar: string[] = [];
  const abrir: string[] = [];
  for (const fecha of copias) {
    // Ya no está cerrado a mano, ya pasó o es de una reserva de la web: deja de ser copia.
    if (!cerradas.has(fecha) || fecha < hoy || pagadas.has(fecha)) olvidar.push(fecha);
    else if (!noches.has(fecha)) abrir.push(fecha);
  }
  if (abrir.length) {
    // Solo cae lo que siga siendo copia en este instante (si el dueño acaba de pulsar
    // «mantenerlos cerrados» o de cerrarlo a mano, ya no está en bookingCopias).
    await db
      .delete(occupiedDates)
      .where(
        and(
          inArray(occupiedDates.date, abrir),
          inArray(occupiedDates.date, db.select({ fecha: bookingCopias.fecha }).from(bookingCopias))
        )
      );
    console.log(`[Booking] Booking ha liberado días copiados a mano; abiertos en la web: ${abrir.sort().join(", ")}`);
    await avisarDueno("Días abiertos en la web: Booking los ha liberado", [
      `Booking ya no tiene ocupados estos días que estaban cerrados a mano como copia de Booking, y se han abierto en la web: ${abrir
        .map((f) => fechaLarga(f))
        .join(", ")}.`,
      "Si alguno debía seguir cerrado, ciérralo otra vez en el panel (Calendario).",
    ]).catch(() => false);
  }
  const fuera = olvidar.concat(abrir);
  if (fuera.length) await db.delete(bookingCopias).where(inArray(bookingCopias.fecha, fuera));
}

/** Lo que Booking pudiera devolver de lo que le manda la web. */
function esDeLaWeb(resumen: string): boolean {
  return /\(web\)/i.test(resumen);
}

/**
 * Booking tiene ocupado (reservado o cerrado) algún día de una reserva de la web
 * pagada o pagándose: se avisa una vez por día. En la primera lectura solo se
 * avisa de las reservas ya pagadas (si una que se está pagando llega a pagarse,
 * el propio cobro detecta el choque y la marca en conflicto).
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
    .select({ fecha: reservaDias.fecha, reservaId: reservaDias.reservaId, nombre: reservas.nombre, estado: reservas.estado, codigo: reservas.codigo })
    .from(reservaDias)
    .leftJoin(reservas, eq(reservas.id, reservaDias.reservaId))
    .where(
      and(
        inArray(reservaDias.fecha, fechasBooking),
        sql`(${reservaDias.expiraAt} IS NULL OR ${reservaDias.expiraAt} > NOW())`
      )
    );
  // Un pago aún abierto sobre días que Booking ya ha vendido se cierra: mejor que
  // no llegue a cobrarse (si ya estaba pagado, el cierre lo confirma en conflicto).
  const abiertos = Array.from(new Set(choques.filter((c) => c.estado === "pendiente" && c.codigo).map((c) => c.codigo as string)));
  if (abiertos.length) {
    const { cancelarReservaPendiente } = await import("./reservas");
    for (const codigo of abiertos) await cancelarReservaPendiente(codigo).catch(() => undefined);
  }
  const avisadas = new Set(yaAvisadas.split(",").filter(Boolean));
  const nuevos = choques.filter((c) => !avisadas.has(c.fecha));
  if (!nuevos.length) return;
  const guardar = async () => {
    const todas = Array.from(new Set([...Array.from(avisadas), ...nuevos.map((c) => c.fecha)])).filter((f) => f >= hoy);
    await db.update(sincronizaciones).set({ conflictosAvisados: todas.join(",") }).where(eq(sincronizaciones.id, ID));
  };
  const aAvisar = primeraLectura ? nuevos.filter((c) => c.estado === "pagada" || c.estado === "conflicto") : nuevos;
  if (!aAvisar.length) return guardar();
  const porReserva = new Map<number, { nombre: string; estado: string; fechas: string[] }>();
  for (const c of aAvisar) {
    const r = porReserva.get(c.reservaId) ?? { nombre: c.nombre ?? "?", estado: c.estado ?? "?", fechas: [] };
    r.fechas.push(c.fecha);
    porReserva.set(c.reservaId, r);
  }
  const lineas = [
    "Booking tiene reservados o cerrados días de una reserva de la web:",
    ...Array.from(porReserva.values()).map(
      (r) =>
        `- ${r.nombre} (${r.estado === "pendiente" ? "estaba pagando: se intenta cerrar su pago; revisa en el panel si quedó pagada" : r.estado}): ${r.fechas.sort().map((f) => fechaLarga(f)).join(", ")}`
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
export async function calendarioParaBooking(clave: string, agente = ""): Promise<string | null> {
  const buena = await claveExport();
  if (!buena) return null;
  const a = Buffer.from(clave);
  const b = Buffer.from(buena);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  const db = await getDb();
  if (!db) return null;
  // Se apunta que Booking ya lee la web (desde entonces, Booking puede tener días
  // por habérselos mandado la web: ya no se toman como copias hechas a mano).
  // Las pruebas a mano desde la consola (curl, wget, python) no cuentan.
  if (!/^(curl|wget|python|node-fetch|undici)/i.test(agente.trim())) await db
    .update(sincronizaciones)
    .set({ exportPedidoAt: sql`NOW()` as any })
    .where(eq(sincronizaciones.id, ID))
    .catch(() => undefined);
  const desde = sumarDias(hoyEnMadrid().iso, -1);
  const [pagadas, manuales, copias] = await Promise.all([
    db
      .select({ id: reservas.id, entrada: reservas.entrada, salida: reservas.salida })
      .from(reservas)
      .where(and(inArray(reservas.estado, ["pagada", "conflicto"]), gte(reservas.salida, desde))),
    db.select({ fecha: occupiedDates.date }).from(occupiedDates).where(gte(occupiedDates.date, desde)),
    db.select({ fecha: bookingCopias.fecha }).from(bookingCopias),
  ]);
  const copiasDeBooking = new Set(copias.map((c) => c.fecha));
  const bloques: Array<{ primero: string; ultimo: string; uid: string; resumen: string }> = [];
  const enReservas = new Set<string>();
  for (const r of pagadas) {
    const ultimo = sumarDias(r.salida, -1);
    if (ultimo < r.entrada) continue;
    bloques.push({ primero: r.entrada, ultimo, uid: `reserva-${r.id}@villacampito.com`, resumen: "Reservado (web)" });
    for (let f = r.entrada; f <= ultimo; f = sumarDias(f, 1)) enReservas.add(f);
  }
  // Días cerrados a mano en el panel, salvo los que eran copia de lo que ya tenía
  // Booking (si se mandaran, Booking los tendría cerrados aunque cancele su reserva).
  const cerrados = manuales.map((r) => r.fecha).filter((f) => !enReservas.has(f) && !copiasDeBooking.has(f));
  for (const [primero, ultimo] of bloquesSeguidos(cerrados)) {
    bloques.push({ primero, ultimo, uid: `cerrado-${primero}@villacampito.com`, resumen: "Cerrado (web)" });
  }
  bloques.sort((x, y) => (x.primero < y.primero ? -1 : 1));
  return generarICal(bloques);
}
