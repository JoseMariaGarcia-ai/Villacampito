// server/sincronizacionBooking.ts
// Sincronización del calendario con Booking y con Vrbo por iCal, en los dos
// sentidos (cada plataforma es un «canal» con su fila en `sincronizaciones`).
// - La web lee cada canal cada 15 minutos y cierra sus noches (calendarioExterno,
//   con el canal en `origen`).
// - Cada canal tiene su propia dirección de la web para importar: lleva las
//   reservas pagadas y los cierres a mano de la web y, como respaldo, las noches
//   de los OTROS canales (a Booking las de Vrbo y a Vrbo las de Booking). Nunca se
//   le devuelven a un canal sus propias noches, para que no haya bucles.
// Lo de abajo es el funcionamiento con Booking, que vale igual para Vrbo salvo
// las «copias» (solo Booking):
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
import { and, eq, gte, inArray, notInArray, sql } from "drizzle-orm";
import { getDb } from "./db";
import { calendarioExterno, sincronizaciones, occupiedDates, reservas, reservaDias, bookingCopias } from "../drizzle/schema";
import { leerICal, nochesDeEventos, bloquesSeguidos, generarICal, urlBookingValida, urlVrboValida, urlEnmascarada } from "./ical";
import { hoyEnMadrid } from "./whatsappUtil";
import { avisarDueno } from "./avisosReserva";
import { fechaLarga, sumarDias } from "../shared/tarifas";

/**
 * Versión de los identificadores del calendario exportado. Subirla hace que Booking y
 * Vrbo vean todos los cierres como nuevos y los vuelvan a aplicar (02/01/2027: el 6-8
 * de febrero se había abierto a mano en Booking y no se volvía a cerrar).
 */
const VERSION_UID = 2;

/** Canales de calendario que sincroniza la web. */
export type Canal = "booking" | "vrbo";
export const CANALES: Canal[] = ["booking", "vrbo"];
const NOMBRE: Record<Canal, string> = { booking: "Booking", vrbo: "Vrbo" };
const URL_VALIDA: Record<Canal, (u: string) => boolean> = { booking: urlBookingValida, vrbo: urlVrboValida };
const AYUDA_URL: Record<Canal, string> = {
  booking: "Pega la dirección «Exportar calendario» de Booking (empieza por https://…booking.com/).",
  vrbo: "Pega la dirección «Exportar calendario» de Vrbo (de vrbo.com o homeaway).",
};
/** Fila de Booking (las «copias» y su marca solo existen para Booking). */
const ID: Canal = "booking";

const TIEMPO_LECTURA_MS = 20_000;
const TAMANO_MAXIMO = 2_000_000;
/** Horas sin poder leer Booking antes de avisar al dueño. */
const HORAS_SIN_LEER_AVISO = 6;

function urlPublica(): string {
  return (process.env.PUBLIC_URL?.trim() || "https://villacampito.com").replace(/\/+$/, "");
}

const filasCreadas = new Set<Canal>();

async function filaSincronizacion(canal: Canal = ID) {
  const db = await getDb();
  if (!db) return null;
  if (!filasCreadas.has(canal)) {
    await db.insert(sincronizaciones).values({ id: canal }).onDuplicateKeyUpdate({ set: { id: canal } });
    filasCreadas.add(canal);
  }
  const filas = await db.select().from(sincronizaciones).where(eq(sincronizaciones.id, canal)).limit(1);
  return filas[0] ?? null;
}

/** Dirección del calendario del canal guardada en el panel. */
function urlCanal(canal: Canal, fila: { url: string | null } | null): string | null {
  const u = fila?.url?.trim() || "";
  return u && URL_VALIDA[canal](u) ? u : null;
}

/** Clave de la dirección del calendario de la web para ese canal (se crea la primera vez). */
async function claveExport(canal: Canal = ID): Promise<string | null> {
  const db = await getDb();
  if (!db) return null;
  const fila = await filaSincronizacion(canal);
  if (fila?.tokenExport) return fila.tokenExport;
  const clave = randomBytes(24).toString("hex");
  await db
    .update(sincronizaciones)
    .set({ tokenExport: clave })
    .where(and(eq(sincronizaciones.id, canal), sql`${sincronizaciones.tokenExport} IS NULL`));
  return (await filaSincronizacion(canal))?.tokenExport ?? clave;
}

export type EstadoSincronizacion = {
  canal: Canal;
  nombre: string;
  conectado: boolean;
  urlBooking: string | null;
  urlExport: string | null;
  ultimaSync: string | null;
  ultimoError: string | null;
  dias: number | null;
  /** Días cerrados a mano que también tenía Booking: se abrirán solos si Booking los libera. */
  copias: string[];
  /** Próximas noches ocupadas leídas de ese canal (para comprobar la conexión). */
  proximasNoches: string[];
  /** La propia plataforma ha leído su dirección de la web en las últimas 48 h. */
  leeSuDireccion: boolean;
  /** Otra plataforma ha leído la dirección de este canal en las últimas 48 h (peligro de bucle). */
  leidaPorOtra: boolean;
};

export async function estadoSincronizacion(canal: Canal = ID): Promise<EstadoSincronizacion> {
  const fila = await filaSincronizacion(canal);
  const url = urlCanal(canal, fila);
  const clave = await claveExport(canal);
  const db = await getDb();
  const hoy = hoyEnMadrid().iso;
  const copias =
    db && canal === ID
      ? (await db.select({ fecha: bookingCopias.fecha }).from(bookingCopias).where(gte(bookingCopias.fecha, hoy)).catch(() => []))
          .map((c) => c.fecha)
          .sort()
      : [];
  const proximasNoches = db
    ? (
        await db
          .select({ fecha: calendarioExterno.fecha })
          .from(calendarioExterno)
          .where(and(eq(calendarioExterno.origen, canal), gte(calendarioExterno.fecha, hoy)))
          .catch(() => [])
      )
        .map((c) => c.fecha)
        .sort()
        .slice(0, 60)
    : [];
  return {
    canal,
    nombre: NOMBRE[canal],
    conectado: !!url,
    urlBooking: url ? urlEnmascarada(url) : null,
    urlExport: clave ? `${urlPublica()}/api/calendario/${clave}.ics` : null,
    ultimaSync: fila?.ultimaSyncAt ? new Date(fila.ultimaSyncAt).toISOString() : null,
    ultimoError: fila?.ultimoError ?? null,
    dias: fila?.dias ?? null,
    copias,
    proximasNoches,
    leeSuDireccion: !!fila?.lecturaPropiaAt && Date.now() - new Date(fila.lecturaPropiaAt).getTime() < 48 * 3_600_000,
    leidaPorOtra: !!fila?.lecturaAjenaAt && Date.now() - new Date(fila.lecturaAjenaAt).getTime() < 48 * 3_600_000,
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

/** Guarda (o quita, con null) la dirección del calendario de un canal y sincroniza al momento. */
export async function guardarUrlCanal(canal: Canal, url: string | null): Promise<{ ok: boolean; error?: string }> {
  const db = await getDb();
  if (!db) return { ok: false, error: "La base de datos no está disponible" };
  if (url !== null && !URL_VALIDA[canal](url)) return { ok: false, error: AYUDA_URL[canal] };
  // Si hay una lectura en marcha (con la dirección anterior), se espera a que acabe.
  await esperarLectura(canal);
  const anterior = urlCanal(canal, await filaSincronizacion(canal));
  const nueva = url?.trim() ?? null;
  await db
    .update(sincronizaciones)
    .set({ url: nueva, ultimoError: null, caidaHuella: null })
    .where(eq(sincronizaciones.id, canal));
  if (url === null) {
    // Sin el canal conectado, sus días dejan de cerrar la web.
    await db.delete(calendarioExterno).where(eq(calendarioExterno.origen, canal));
    await db.update(sincronizaciones).set({ dias: null, ultimaSyncAt: null }).where(eq(sincronizaciones.id, canal));
    return { ok: true };
  }
  // Una lectura del cron pudo empezar mientras se guardaba: se espera y se lee ya
  // con la dirección nueva. Si la dirección ha cambiado, lo que traiga se aplica
  // directamente (no se compara con lo de la dirección anterior).
  await esperarLectura(canal);
  const r = await lanzar(canal, { direccionNueva: anterior !== nueva });
  return r.ok ? { ok: true } : { ok: false, error: r.error };
}

export function guardarUrlBooking(url: string | null) {
  return guardarUrlCanal(ID, url);
}

type Resultado = { ok: boolean; dias?: number; error?: string; aviso?: string };
const enCurso = new Map<Canal, Promise<Resultado>>();

/** Espera a que no haya ninguna lectura en marcha de ese canal. */
async function esperarLectura(canal: Canal) {
  for (let l = enCurso.get(canal); l; l = enCurso.get(canal)) await l.catch(() => undefined);
}

function lanzar(canal: Canal, opciones: { direccionNueva?: boolean; bajoDemanda?: boolean } = {}): Promise<Resultado> {
  const lectura: Promise<Resultado> = sincronizar(canal, opciones).finally(() => {
    if (enCurso.get(canal) === lectura) enCurso.delete(canal);
  });
  enCurso.set(canal, lectura);
  return lectura;
}

/** Lee el calendario de un canal y deja sus noches ocupadas en la web. */
export function sincronizarCanal(canal: Canal): Promise<Resultado> {
  return enCurso.get(canal) ?? lanzar(canal);
}

export function sincronizarBooking(): Promise<Resultado> {
  return sincronizarCanal(ID);
}

/** Lee todos los canales conectados (la tarea de cada 15 minutos). */
export async function sincronizarTodos(): Promise<void> {
  for (const canal of CANALES) {
    const fila = await filaSincronizacion(canal).catch(() => null);
    if (urlCanal(canal, fila)) await sincronizarCanal(canal).catch((err) => console.error(`[${NOMBRE[canal]}] Sincronización:`, err));
  }
}

/** Relee los canales conectados cuya última lectura (buena o no) tenga más de `maxEdadMs`. */
export async function leerBookingSiAntigua(maxEdadMs: number): Promise<void> {
  // En serie: las dos lecturas tocan la misma tabla.
  for (const canal of CANALES) {
    const fila = await filaSincronizacion(canal);
    if (!fila || !urlCanal(canal, fila)) continue;
    const ultima = fila.ultimoIntentoAt ? new Date(fila.ultimoIntentoAt).getTime() : 0;
    if (Date.now() - ultima < maxEdadMs) continue;
    await (enCurso.get(canal) ?? lanzar(canal, { bajoDemanda: true }));
  }
}

/** Lecturas iguales seguidas que hacen falta para dar por buena una caída grande de noches. */
const LECTURAS_PARA_CONFIRMAR_CAIDA = 3;

/** Lee la dirección siguiendo como mucho 3 redirecciones, todas dentro de la plataforma, y con tamaño máximo. */
async function descargar(canal: Canal, url: string): Promise<string> {
  const nombre = NOMBRE[canal];
  let actual = url;
  for (let salto = 0; salto <= 3; salto++) {
    if (!URL_VALIDA[canal](actual)) throw new Error(`La dirección de ${nombre} redirige fuera de ${nombre}`);
    const res = await fetch(actual, {
      headers: { "User-Agent": "VillaCampito-Calendario/1.0", Accept: "text/calendar, */*" },
      redirect: "manual",
      signal: AbortSignal.timeout(TIEMPO_LECTURA_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      const destino = res.headers.get("location");
      if (!destino) throw new Error(`${nombre} respondió ${res.status} sin dirección`);
      actual = new URL(destino, actual).toString();
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`${nombre} respondió ${res.status}`);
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
        throw new Error(`El calendario de ${nombre} es demasiado grande`);
      }
      trozos.push(value);
    }
    return Buffer.concat(trozos.map((t) => Buffer.from(t))).toString("utf8");
  }
  throw new Error(`Demasiadas redirecciones al leer ${nombre}`);
}

class DireccionCambiada extends Error {}

async function sincronizar(canal: Canal, opciones: { direccionNueva?: boolean; bajoDemanda?: boolean }): Promise<Resultado> {
  const nombre = NOMBRE[canal];
  const db = await getDb();
  if (!db) return { ok: false, error: "La base de datos no está disponible" };
  const fila = await filaSincronizacion(canal);
  const url = urlCanal(canal, fila);
  if (!url) return { ok: false, error: `${nombre} no está conectado` };
  const primeraLectura = !fila?.ultimaSyncAt;

  try {
    const eventos = leerICal(await descargar(canal, url));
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
        .where(eq(sincronizaciones.id, canal))
        .limit(1)
        .for("update");
      if ((ahora[0]?.url?.trim() || null) !== url) throw new DireccionCambiada(`La dirección de ${nombre} ha cambiado mientras se leía`);

      // Si de pronto salen muchas menos noches (o ninguna), puede ser una respuesta rara
      // de Booking: las noches nuevas se cierran ya, pero no se abre ningún día hasta
      // que otra lectura diga lo mismo.
      const antes = await tx
        .select({ fecha: calendarioExterno.fecha })
        .from(calendarioExterno)
        .where(and(eq(calendarioExterno.origen, canal), gte(calendarioExterno.fecha, hoy)));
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
        origen: canal,
        resumen: resumen ? resumen.slice(0, 200) : null,
      }));
      if (dudosa) {
        for (let i = 0; i < filas.length; i += 200) {
          await tx
            .insert(calendarioExterno)
            .values(filas.slice(i, i + 200))
            .onDuplicateKeyUpdate({ set: { fecha: sql`${calendarioExterno.fecha}` } });
        }
        const error = `${nombre} ha devuelto ${futurasAhora.length} noches ocupadas (antes ${antes.length}): las nuevas ya están cerradas; los días no se abren hasta que ${LECTURAS_PARA_CONFIRMAR_CAIDA} lecturas seguidas digan lo mismo`;
        await tx
          .update(sincronizaciones)
          .set({
            caidaHuella: opciones.bajoDemanda ? ahora[0]?.caidaHuella ?? null : `${huella}:${veces + 1}`,
            ultimoIntentoAt: sql`NOW()` as any,
            ultimoError: error,
          })
          .where(eq(sincronizaciones.id, canal));
        return;
      }
      // Se rehace (si el canal cancela una reserva, su día se abre en la web). Las
      // noches que ya estaban conservan cuándo se vieron por primera vez.
      const nuevas = filas.map((f) => f.fecha);
      if (nuevas.length) {
        await tx.delete(calendarioExterno).where(and(eq(calendarioExterno.origen, canal), notInArray(calendarioExterno.fecha, nuevas)));
      } else {
        await tx.delete(calendarioExterno).where(eq(calendarioExterno.origen, canal));
      }
      for (let i = 0; i < filas.length; i += 200) {
        await tx
          .insert(calendarioExterno)
          .values(filas.slice(i, i + 200))
          .onDuplicateKeyUpdate({ set: { resumen: sql`VALUES(${calendarioExterno.resumen})` } });
      }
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
        .where(eq(sincronizaciones.id, canal));
    });

    if (dudosa) {
      await avisarConflictos(canal, noches, fila?.conflictosAvisados ?? "", false).catch((err) =>
        console.error(`[${nombre}] No se han podido revisar los conflictos:`, err)
      );
      await avisarSiLlevaHorasSinLeer(canal).catch(() => undefined);
      return {
        ok: true,
        dias: noches.size,
        aviso: `${nombre} ha devuelto muchas menos noches que antes: las nuevas ya están cerradas y los días no se abren hasta que ${LECTURAS_PARA_CONFIRMAR_CAIDA} lecturas seguidas lo confirmen.`,
      };
    }

    // Una caída grande confirmada abre muchos días de golpe: se avisa siempre.
    if (caidaConfirmada && nochesAbiertas.length) {
      await avisarDueno(`${nombre} ha liberado muchos días a la vez`, [
        `${nombre} ya no tiene ocupadas estas ${nochesAbiertas.length} noches y se han abierto en la web: ${nochesAbiertas
          .map((f) => fechaLarga(f))
          .join(", ")}.`,
        `Si no es porque se hayan cancelado reservas de ${nombre}, revisa el calendario de ${nombre} y la conexión en el panel.`,
      ]).catch(() => false);
    }

    // Días cerrados a mano que también tenía Booking: se apuntan una sola vez (nunca
    // se borran del panel) y desde entonces se abren cuando Booking los libera.
    if (canal === ID) await revisarCopiasManuales(noches, fila).catch((err) => console.error("[Booking] Días copiados de Booking:", err));
    // Con una dirección recién puesta no se abre nada: si fuera la de otro alojamiento,
    // abriría de golpe los días copiados. Se hace desde la lectura siguiente.
    if (canal === ID && !opciones.direccionNueva) {
      await liberarCopiasQueBookingAbre(noches).catch((err) => console.error("[Booking] Días copiados de Booking:", err));
    }

    await avisarConflictos(canal, noches, fila?.conflictosAvisados ?? "", primeraLectura).catch((err) =>
      console.error(`[${nombre}] No se han podido revisar los conflictos:`, err)
    );
    return { ok: true, dias: noches.size };
  } catch (err: any) {
    const error = String(err?.message ?? err).slice(0, 480);
    if (err instanceof DireccionCambiada) return { ok: false, error };
    console.error(`[${nombre}] No se ha podido leer el calendario:`, error);
    await db
      .update(sincronizaciones)
      .set({ ultimoIntentoAt: sql`NOW()` as any, ultimoError: error })
      .where(eq(sincronizaciones.id, canal));
    await avisarSiLlevaHorasSinLeer(canal).catch(() => undefined);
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
  return /\(web\)|v[ií]a web/i.test(resumen);
}

/**
 * Booking tiene ocupado (reservado o cerrado) algún día de una reserva de la web
 * pagada o pagándose: se avisa una vez por día. En la primera lectura solo se
 * avisa de las reservas ya pagadas (si una que se está pagando llega a pagarse,
 * el propio cobro detecta el choque y la marca en conflicto).
 */
async function avisarConflictos(canal: Canal, noches: Map<string, string>, yaAvisadas: string, primeraLectura: boolean) {
  const nombre = NOMBRE[canal];
  const hoy = hoyEnMadrid().iso;
  const fechasBooking = Array.from(noches.entries())
    .filter(([fecha, resumen]) => fecha >= hoy && !esDeLaWeb(resumen))
    .map(([fecha]) => fecha);
  if (!fechasBooking.length) return;
  const db = await getDb();
  if (!db) return;
  const choques = await db
    .select({
      fecha: reservaDias.fecha,
      reservaId: reservaDias.reservaId,
      nombre: reservas.nombre,
      estado: reservas.estado,
      codigo: reservas.codigo,
    })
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
  // Ante la duda se avisa siempre (una vez por día): mejor un aviso de más que una
  // doble reserva sin avisar. Si Vrbo devolviera en su calendario lo que le manda la
  // web, el aviso lo explica.
  const avisadas = new Set(yaAvisadas.split(",").filter(Boolean));
  const nuevos = choques.filter((c) => !avisadas.has(c.fecha));
  if (!nuevos.length) return;
  const guardar = async () => {
    const todas = Array.from(new Set([...Array.from(avisadas), ...nuevos.map((c) => c.fecha)])).filter((f) => f >= hoy);
    await db.update(sincronizaciones).set({ conflictosAvisados: todas.join(",") }).where(eq(sincronizaciones.id, canal));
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
    `${nombre} tiene reservados o cerrados días de una reserva de la web:`,
    ...Array.from(porReserva.values()).map(
      (r) =>
        `- ${r.nombre} (${r.estado === "pendiente" ? "estaba pagando: se intenta cerrar su pago; revisa en el panel si quedó pagada" : r.estado}): ${r.fechas.sort().map((f) => fechaLarga(f)).join(", ")}`
    ),
    `Si en ${nombre} es una reserva, revisa las dos y cancela la que sobre.`,
    ...(canal === ID
      ? []
      : [`Si en ${nombre} esos días solo salen bloqueados por el calendario importado de la web (no como reserva), es la propia reserva de la web y no hay que hacer nada.`]),
  ];
  if (await avisarDueno(`⚠️ Posible doble reserva ${nombre} / web`, lineas)) await guardar();
}

async function avisarSiLlevaHorasSinLeer(canal: Canal = ID) {
  const nombre = NOMBRE[canal];
  const db = await getDb();
  if (!db) return;
  const fila = await filaSincronizacion(canal);
  if (!fila || !urlCanal(canal, fila)) return;
  // Si nunca se ha leído, el error ya se ve en el panel al conectar.
  if (!fila.ultimaSyncAt) return;
  if (Date.now() - new Date(fila.ultimaSyncAt).getTime() < HORAS_SIN_LEER_AVISO * 3_600_000) return;
  if (fila.avisoErrorAt && Date.now() - new Date(fila.avisoErrorAt).getTime() < 24 * 3_600_000) return;
  const enviado = await avisarDueno(`⚠️ No se puede leer el calendario de ${nombre}`, [
    `Error: ${fila.ultimoError ?? "desconocido"}`,
    `Mientras tanto, la web no se entera de las reservas nuevas de ${nombre}.`,
    `Revisa en el panel (Reservas → Sincronización con ${nombre}) la dirección del calendario.`,
  ]);
  if (enviado) await db.update(sincronizaciones).set({ avisoErrorAt: sql`NOW()` as any }).where(eq(sincronizaciones.id, canal));
}

/** Plataforma que pide el calendario, por su agente (null si no se reconoce). */
export function plataformaDelAgente(agente: string): Canal | null {
  const a = agente.toLowerCase();
  if (/homeaway|vrbo|expedia|abritel|fewo|stayz|bookabach/.test(a)) return "vrbo";
  if (/booking\.com|bookingcom|booking/.test(a)) return "booking";
  return null;
}

const agentesVistos = new Map<string, string>();

/** ¿A qué canal pertenece esta clave de exportación? (comparación en tiempo constante) */
async function canalDeLaClave(clave: string): Promise<Canal | null> {
  for (const canal of CANALES) {
    const buena = await claveExport(canal);
    if (!buena) continue;
    const a = Buffer.from(clave);
    const b = Buffer.from(buena);
    if (a.length === b.length && timingSafeEqual(a, b)) return canal;
  }
  return null;
}

/**
 * Noches de los otros canales que se reenvían a `destino` como respaldo: nunca las
 * del propio destino (bucle), ni las que ya llevan la marca de la web (eco).
 */
export function nochesDeRespaldo(
  destino: Canal,
  externos: Array<{ fecha: string; origen: string; resumen: string | null }>,
  yaIncluidas: Set<string>
): Array<{ fecha: string; origen: Canal }> {
  // Lo que el propio destino ya tiene ocupado no se le manda (suele ser su propio eco).
  const suyas = new Set(externos.filter((e) => e.origen === destino).map((e) => e.fecha));
  const out = new Map<string, Canal>();
  for (const e of externos) {
    if (e.origen === destino || suyas.has(e.fecha) || !(CANALES as string[]).includes(e.origen)) continue;
    if (esDeLaWeb(e.resumen ?? "") || yaIncluidas.has(e.fecha) || out.has(e.fecha)) continue;
    out.set(e.fecha, e.origen as Canal);
  }
  return Array.from(out.entries())
    .map(([fecha, origen]) => ({ fecha, origen }))
    .sort((a, b) => (a.fecha < b.fecha ? -1 : 1));
}

/**
 * Calendario iCal de la web para el canal de esa clave: reservas pagadas y
 * cierres a mano de la web y, como respaldo, las noches de los otros canales.
 * null si la clave no es de ningún canal.
 */
export async function calendarioParaBooking(clave: string, agente = ""): Promise<string | null> {
  const destino = await canalDeLaClave(clave);
  if (!destino) return null;

  const db = await getDb();
  if (!db) return null;
  // Se apunta que el canal ya lee la web (en Booking, desde entonces puede tener días
  // por habérselos mandado la web: ya no se toman como copias hechas a mano).
  // Las pruebas a mano desde la consola (curl, wget, python) no cuentan.
  const quien = plataformaDelAgente(agente);
  // Se apunta (sin datos personales) qué agente lee cada dirección, para saber cómo se identifica cada plataforma.
  if (agentesVistos.get(destino) !== agente) {
    agentesVistos.set(destino, agente);
    console.log(`[Calendarios] La dirección de ${NOMBRE[destino]} la lee: «${agente.slice(0, 160)}»`);
  }
  if (quien === destino) {
    // La propia plataforma lee su dirección (identificada por su agente): desde ahora
    // se le pueden mandar las noches de los otros canales como respaldo.
    await db
      .update(sincronizaciones)
      .set({ lecturaPropiaAt: sql`NOW()` as any })
      .where(eq(sincronizaciones.id, destino))
      .catch(() => undefined);
  }
  if (quien && quien !== destino) {
    // Otra plataforma lee esta dirección (p. ej. Vrbo con la dirección de Booking):
    // mientras pase, a esta dirección no se le añaden noches de esa plataforma.
    await db
      .update(sincronizaciones)
      .set({ lecturaAjenaAt: sql`NOW()` as any })
      .where(eq(sincronizaciones.id, destino))
      .catch(() => undefined);
  } else if (!/^(curl|wget|python|node-fetch|undici)/i.test(agente.trim())) {
    await db
      .update(sincronizaciones)
      .set({ exportPedidoAt: sql`NOW()` as any })
      .where(eq(sincronizaciones.id, destino))
      .catch(() => undefined);
  }
  const desde = sumarDias(hoyEnMadrid().iso, -1);
  const [pagadas, manuales, copias, externos] = await Promise.all([
    db
      .select({ id: reservas.id, entrada: reservas.entrada, salida: reservas.salida })
      .from(reservas)
      .where(and(inArray(reservas.estado, ["pagada", "conflicto"]), gte(reservas.salida, desde))),
    db.select({ fecha: occupiedDates.date }).from(occupiedDates).where(gte(occupiedDates.date, desde)),
    db.select({ fecha: bookingCopias.fecha }).from(bookingCopias),
    db
      .select({ fecha: calendarioExterno.fecha, origen: calendarioExterno.origen, resumen: calendarioExterno.resumen })
      .from(calendarioExterno)
      .where(gte(calendarioExterno.fecha, desde)),
  ]);
  const copiasDeBooking = new Set(copias.map((c) => c.fecha));
  // El identificador lleva la primera y la última noche (y la versión): si un cierre
  // cambia de fechas, o se abrió a mano en el canal y hay que volver a mandarlo, el
  // canal lo ve como uno nuevo. Booking no vuelve a aplicar un identificador que ya
  // conoce (p. ej. si alguien abrió esos días a mano allí).
  const uid = (tipo: string, primero: string, ultimo: string) => `${tipo}-${primero}-${ultimo}-${VERSION_UID}@villacampito.com`;
  const bloques: Array<{ primero: string; ultimo: string; uid: string; resumen: string }> = [];
  const incluidas = new Set<string>();
  for (const r of pagadas) {
    const ultimo = sumarDias(r.salida, -1);
    if (ultimo < r.entrada) continue;
    bloques.push({ primero: r.entrada, ultimo, uid: uid(`reserva-${r.id}`, r.entrada, ultimo), resumen: "Reservado (web)" });
    for (let f = r.entrada; f <= ultimo; f = sumarDias(f, 1)) incluidas.add(f);
  }
  // Días cerrados a mano en el panel, salvo los que eran copia de lo que ya tenía
  // Booking (si se mandaran, Booking los tendría cerrados aunque cancele su reserva;
  // a los demás canales ya les llegan como noches de Booking).
  const cerrados = manuales.map((r) => r.fecha).filter((f) => !incluidas.has(f) && !copiasDeBooking.has(f));
  for (const [primero, ultimo] of bloquesSeguidos(cerrados)) {
    bloques.push({ primero, ultimo, uid: uid("cerrado", primero, ultimo), resumen: "Cerrado (web)" });
  }
  cerrados.forEach((f) => incluidas.add(f));
  // Respaldo: las noches de los otros canales, solo de los que ya importan su PROPIA
  // dirección de la web (si un canal siguiera importando la de otro, le volverían
  // sus propias noches y podría formarse un bucle).
  const filas = await db
    .select({ id: sincronizaciones.id, lecturaPropiaAt: sincronizaciones.lecturaPropiaAt, lecturaAjenaAt: sincronizaciones.lecturaAjenaAt })
    .from(sincronizaciones);
  const reciente = (d: Date | null) => !!d && Date.now() - new Date(d).getTime() < 48 * 3_600_000;
  // Solo cuenta que un canal lee su propia dirección si su agente se ha reconocido
  // (abrirla en un navegador no vale): si no se sabe, no se le mandan sus noches a nadie.
  const leeSuDireccion = new Set(filas.filter((f) => reciente(f.lecturaPropiaAt)).map((f) => f.id));
  // Si otra plataforma ha leído hace poco ESTA dirección, no se le añaden noches de nadie
  // (podrían ser las suyas propias y se formaría un bucle).
  const leidaPorOtra = reciente(filas.find((f) => f.id === destino)?.lecturaAjenaAt ?? null) || (!!quien && quien !== destino);
  const respaldo = leidaPorOtra
    ? []
    : nochesDeRespaldo(
        destino,
        externos.filter((e) => leeSuDireccion.has(e.origen)),
        incluidas
      );
  for (const origen of CANALES) {
    const suyas = respaldo.filter((n) => n.origen === origen).map((n) => n.fecha);
    for (const [primero, ultimo] of bloquesSeguidos(suyas)) {
      bloques.push({ primero, ultimo, uid: uid(origen, primero, ultimo), resumen: `Ocupado (${NOMBRE[origen]}, vía web)` });
    }
  }
  bloques.sort((x, y) => (x.primero < y.primero ? -1 : x.primero > y.primero ? 1 : 0));
  return generarICal(bloques);
}
