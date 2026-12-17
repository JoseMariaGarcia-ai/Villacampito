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
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(valor.trim());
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

/** Lee los eventos de un calendario iCal. Lanza un error si no es un calendario. */
export function leerICal(texto: string): EventoICal[] {
  if (!/BEGIN:VCALENDAR/i.test(texto)) throw new Error("La respuesta no es un calendario iCal");
  const eventos: EventoICal[] = [];
  let actual: Partial<EventoICal> | null = null;
  for (const linea of lineasDesplegadas(texto)) {
    const dosPuntos = linea.indexOf(":");
    if (dosPuntos < 0) continue;
    const nombre = linea.slice(0, dosPuntos).split(";")[0].trim().toUpperCase();
    const valor = linea.slice(dosPuntos + 1);
    if (nombre === "BEGIN" && valor.trim().toUpperCase() === "VEVENT") actual = {};
    else if (nombre === "END" && valor.trim().toUpperCase() === "VEVENT") {
      if (actual?.inicio) {
        // Sin DTEND, un evento de día completo dura un día.
        const fin = actual.fin && actual.fin > actual.inicio ? actual.fin : sumarDias(actual.inicio, 1);
        eventos.push({ inicio: actual.inicio, fin, uid: actual.uid ?? null, resumen: actual.resumen ?? null });
      }
      actual = null;
    } else if (actual) {
      if (nombre === "DTSTART") actual.inicio = fechaICal(valor) ?? undefined;
      else if (nombre === "DTEND") actual.fin = fechaICal(valor) ?? undefined;
      else if (nombre === "UID") actual.uid = valor.trim().slice(0, 200);
      else if (nombre === "SUMMARY") actual.resumen = desescapar(valor).slice(0, 200);
    }
  }
  return eventos;
}

/** Noches ocupadas por los eventos (desde `desde`, incluido), sin repetir. */
export function nochesDeEventos(eventos: EventoICal[], desde: string): Map<string, string> {
  const noches = new Map<string, string>();
  for (const e of eventos) {
    let f = e.inicio;
    for (let k = 0; f < e.fin && k < MAX_NOCHES_EVENTO; k++, f = sumarDias(f, 1)) {
      if (f >= desde && !noches.has(f)) noches.set(f, e.resumen ?? "");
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
    return u.protocol === "https:" && (u.hostname === "booking.com" || u.hostname.endsWith(".booking.com"));
  } catch {
    return false;
  }
}

/** La dirección de Booking lleva una clave: en el panel solo se enseña el principio. */
export function urlEnmascarada(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.hostname}${u.pathname}${u.search ? "?…" : ""}`;
  } catch {
    return "…";
  }
}
