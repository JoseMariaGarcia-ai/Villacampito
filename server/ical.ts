// server/ical.ts
// Leer y escribir calendarios iCal (.ics) para sincronizar con Booking.
//
// Booking exporta cada reserva o día cerrado como un evento de día completo:
//   DTSTART;VALUE=DATE:20270416   (día de entrada)
//   DTEND;VALUE=DATE:20270418     (día de salida, NO incluido)
// Las noches ocupadas son de DTSTART a DTEND menos un día, igual que los «días»
// de la web (entrada a las 14:00, salida a las 10:00 del día siguiente al último).

export type EventoICal = { inicio: string; fin: string; uid: string | null; resumen: string | null };

const MAX_NOCHES_EVENTO = 400;

/** Une las líneas partidas (RFC 5545: una línea que empieza por espacio sigue a la anterior). */
function lineasDesplegadas(texto: string): string[] {
  return texto.replace(/\r\n|\r/g, "\n").replace(/\n[ \t]/g, "").split("\n");
}

/** «20270416» o «20270416T140000Z» → «2027-04-16» (o null si no es una fecha válida). */
function fechaICal(valor: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T\d{4,6}Z?)?$/.exec(valor.trim());
  if (!m) return null;
  const [a, mes, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const x = new Date(Date.UTC(a, mes - 1, d));
  if (x.getUTCFullYear() !== a || x.getUTCMonth() !== mes - 1 || x.getUTCDate() !== d) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function sumarDias(f: string, n: number): string {
  const [a, m, d] = f.split("-").map(Number);
  const x = new Date(Date.UTC(a, m - 1, d + n));
  return x.toISOString().slice(0, 10);
}

function desescapar(t: string): string {
  return t.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1").trim();
}

/** «P3D», «P1W» → días (0 si no es una duración en días o semanas). */
function diasDeDuracion(valor: string): number {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?/.exec(valor.trim().toUpperCase());
  if (!m) return 0;
  return Number(m[1] ?? 0) * 7 + Number(m[2] ?? 0);
}

/**
 * Lee los eventos de un calendario iCal. Es estricto a propósito: si algo no se
 * entiende (calendario cortado, evento sin fecha legible), lanza un error en vez
 * de devolver menos eventos, porque menos eventos abrirían días en la web.
 */
export function leerICal(texto: string): EventoICal[] {
  const lineas = lineasDesplegadas(texto).map((l) => l.trim()).filter(Boolean);
  if (!lineas.length || lineas[0].toUpperCase() !== "BEGIN:VCALENDAR") throw new Error("La respuesta no es un calendario iCal");
  if (!lineas.some((l) => l.toUpperCase() === "END:VCALENDAR")) throw new Error("El calendario llega cortado");
  const eventos: EventoICal[] = [];
  let actual:
    | (Partial<EventoICal> & { duracion?: number; cancelado?: boolean; dtstartCrudo?: string; dtendCrudo?: string })
    | null = null;
  // Bloques metidos dentro del evento (p. ej. una alarma VALARM): sus propiedades no son del evento.
  let anidados = 0;
  for (const linea of lineas) {
    const dosPuntos = linea.indexOf(":");
    if (dosPuntos < 0) continue;
    const nombre = linea.slice(0, dosPuntos).split(";")[0].trim().toUpperCase();
    const valor = linea.slice(dosPuntos + 1);
    const bloque = valor.trim().toUpperCase();
    if (nombre === "BEGIN" && bloque === "VEVENT") {
      if (actual) throw new Error("Hay un evento sin cerrar en el calendario");
      actual = {};
      anidados = 0;
    } else if (nombre === "END" && bloque === "VEVENT") {
      if (!actual) continue;
      if (anidados > 0) throw new Error("Hay un evento con un bloque sin cerrar");
      if (!actual.inicio) throw new Error(`Hay un evento con una fecha que no se entiende (${actual.dtstartCrudo ?? "sin fecha"})`);
      if (actual.dtendCrudo !== undefined && (!actual.fin || actual.fin < actual.inicio)) {
        throw new Error(`Hay un evento con una fecha de fin que no se entiende (${actual.dtendCrudo})`);
      }
      if (!actual.cancelado) {
        // Sin DTEND: su duración o, si no la hay, un día.
        const fin =
          actual.fin && actual.fin > actual.inicio
            ? actual.fin
            : sumarDias(actual.inicio, Math.max(1, actual.duracion ?? 1));
        eventos.push({ inicio: actual.inicio, fin, uid: actual.uid ?? null, resumen: actual.resumen ?? null });
      }
      actual = null;
    } else if (actual && nombre === "BEGIN") {
      anidados++;
    } else if (actual && nombre === "END") {
      anidados = Math.max(0, anidados - 1);
    } else if (actual && anidados === 0) {
      if (nombre === "DTSTART") {
        actual.dtstartCrudo = valor.trim().slice(0, 40);
        actual.inicio = fechaICal(valor) ?? undefined;
      } else if (nombre === "DTEND") {
        actual.dtendCrudo = valor.trim().slice(0, 40);
        actual.fin = fechaICal(valor) ?? undefined;
      }
      else if (nombre === "DURATION") actual.duracion = diasDeDuracion(valor);
      else if (nombre === "STATUS") actual.cancelado = valor.trim().toUpperCase() === "CANCELLED";
      else if (nombre === "UID") actual.uid = valor.trim().slice(0, 200);
      else if (nombre === "SUMMARY") actual.resumen = desescapar(valor).slice(0, 200);
    }
  }
  if (actual) throw new Error("El calendario termina con un evento sin cerrar");
  return eventos;
}

/** Noches ocupadas por los eventos (desde `desde`, incluido), sin repetir. */
export function nochesDeEventos(eventos: EventoICal[], desde: string): Map<string, string> {
  const noches = new Map<string, string>();
  for (const e of eventos) {
    let f = e.inicio > desde ? e.inicio : desde;
    for (let k = 0; f < e.fin && k < MAX_NOCHES_EVENTO; k++, f = sumarDias(f, 1)) {
      if (!noches.has(f)) noches.set(f, e.resumen ?? "");
    }
  }
  return noches;
}

/** Agrupa días sueltos en bloques seguidos: [primer día, último día]. */
export function bloquesSeguidos(fechas: string[]): Array<[string, string]> {
  const orden = Array.from(new Set(fechas)).sort();
  const bloques: Array<[string, string]> = [];
  for (const f of orden) {
    const ultimo = bloques[bloques.length - 1];
    if (ultimo && sumarDias(ultimo[1], 1) === f) ultimo[1] = f;
    else bloques.push([f, f]);
  }
  return bloques;
}

function compacta(f: string): string {
  return f.replace(/-/g, "");
}

/**
 * Calendario iCal con los días ocupados en la web (para que Booking los cierre).
 * Cada bloque de noches seguidas es un evento de día completo con salida el día
 * siguiente a la última noche.
 */
export function generarICal(bloques: Array<{ primero: string; ultimo: string; uid: string; resumen: string }>, ahora = new Date()): string {
  const sello = ahora.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const lineas = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Villa Campito//Reservas//ES",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:Villa Campito",
  ];
  for (const b of bloques) {
    lineas.push(
      "BEGIN:VEVENT",
      `UID:${b.uid}`,
      `DTSTAMP:${sello}`,
      `DTSTART;VALUE=DATE:${compacta(b.primero)}`,
      `DTEND;VALUE=DATE:${compacta(sumarDias(b.ultimo, 1))}`,
      `SUMMARY:${b.resumen.replace(/[\\,;]/g, (c) => `\\${c}`)}`,
      "END:VEVENT"
    );
  }
  lineas.push("END:VCALENDAR");
  return lineas.join("\r\n") + "\r\n";
}

/** Solo se aceptan calendarios de Booking (evita que el servidor pida direcciones internas). */
export function urlBookingValida(url: string): boolean {
  try {
    const u = new URL(url.trim());
    return (
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      !u.port &&
      (u.hostname === "booking.com" || u.hostname.endsWith(".booking.com"))
    );
  } catch {
    return false;
  }
}

/** Dominios de Vrbo (y sus marcas de HomeAway) desde los que se acepta leer el calendario. */
const DOMINIOS_VRBO = ["vrbo.com", "homeaway.com", "homeaway.es", "homeaway.co.uk", "abritel.fr", "fewo-direkt.de", "stayz.com.au", "bookabach.co.nz"];

/** Dirección «Exportar calendario» de Vrbo (también http: algunas lo dan así). */
export function urlVrboValida(url: string): boolean {
  try {
    const u = new URL(url.trim());
    return (
      (u.protocol === "https:" || u.protocol === "http:") &&
      !u.username &&
      !u.password &&
      !u.port &&
      DOMINIOS_VRBO.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`))
    );
  } catch {
    return false;
  }
}

/** La dirección de Booking lleva una clave: en el panel solo se enseña el principio. */
export function urlEnmascarada(url: string): string {
  try {
    const u = new URL(url);
    // La clave puede ir en la consulta (Booking) o en la ruta (Vrbo): se enseña solo el principio.
    const partes = u.pathname.split("/");
    const ultima = partes.pop() ?? "";
    const ruta = [...partes, ultima.length > 6 ? `${ultima.slice(0, 3)}…` : ultima].join("/");
    return `${u.protocol}//${u.hostname}${ruta}${u.search ? "?…" : ""}`;
  } catch {
    return "…";
  }
}
