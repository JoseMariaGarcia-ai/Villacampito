import { describe, expect, it } from "vitest";
import { leerICal, nochesDeEventos, bloquesSeguidos, generarICal, urlBookingValida, urlEnmascarada } from "./ical";

// Formato real de Booking (export de la extranet).
const BOOKING = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Booking.com//Booking.com Calendar//EN",
  "BEGIN:VEVENT",
  "UID:2027-04-29-abc@booking.com",
  "DTSTAMP:20261217T120000Z",
  "DTSTART;VALUE=DATE:20270429",
  "DTEND;VALUE=DATE:20270502",
  "SUMMARY:CLOSED - Not available",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:x@booking.com",
  "DTSTART;VALUE=DATE:20270116",
  "DTEND;VALUE=DATE:20270117",
  "SUMMARY:Reservado",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

describe("iCal de Booking", () => {
  it("lee los eventos y la salida no cuenta como noche", () => {
    const ev = leerICal(BOOKING);
    expect(ev).toHaveLength(2);
    const noches = nochesDeEventos(ev, "2027-01-01");
    expect(Array.from(noches.keys()).sort()).toEqual(["2027-01-16", "2027-04-29", "2027-04-30", "2027-05-01"]);
  });
  it("líneas partidas, fecha con hora y sin DTEND", () => {
    const t = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART:20270210T140000Z\nSUMMARY:Una reserva muy lar\n ga\nEND:VEVENT\nEND:VCALENDAR";
    const ev = leerICal(t);
    expect(ev[0]).toMatchObject({ inicio: "2027-02-10", fin: "2027-02-11", resumen: "Una reserva muy larga" });
  });
  it("no acepta algo que no es un calendario, ni cortado, ni con fechas raras", () => {
    expect(() => leerICal("<html>error</html>")).toThrow();
    expect(() => leerICal("<html>BEGIN:VCALENDAR END:VCALENDAR</html>")).toThrow();
    // Cortado a mitad: no puede abrir días.
    expect(() => leerICal(BOOKING.split("\r\n").slice(0, 12).join("\r\n"))).toThrow();
    // Fecha con otro formato: error, no un evento menos.
    expect(() => leerICal("BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART;VALUE=DATE:2027-01-01\nEND:VEVENT\nEND:VCALENDAR")).toThrow();
    // Un calendario vacío es válido (sin reservas).
    expect(leerICal("BEGIN:VCALENDAR\nVERSION:2.0\nEND:VCALENDAR")).toEqual([]);
  });
  it("cancelados fuera, duración en días y cierres largos desde hoy", () => {
    const t = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20270301", "DTEND;VALUE=DATE:20270303", "STATUS:CANCELLED", "END:VEVENT",
      "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20270310", "DURATION:P3D", "END:VEVENT",
      "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20250101", "DTEND;VALUE=DATE:20280101", "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");
    const ev = leerICal(t);
    expect(ev).toHaveLength(2);
    expect(ev[0]).toMatchObject({ inicio: "2027-03-10", fin: "2027-03-13" });
    // El cierre de 2025 a 2028 cuenta desde hoy, no se queda en las primeras 400 noches.
    expect(nochesDeEventos([ev[1]], "2027-06-01").has("2027-06-01")).toBe(true);
  });
  it("una fecha de fin que no se entiende o anterior al inicio es un error (no abre días)", () => {
    const ev = (dtend: string) =>
      `BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART:20270110\n${dtend}\nEND:VEVENT\nEND:VCALENDAR`;
    expect(() => leerICal(ev("DTEND;VALUE=DATE:2027-01-20"))).toThrow();
    expect(() => leerICal(ev("DTEND:20270105"))).toThrow();
    // Fin igual al inicio: una noche (cierra, no abre).
    expect(leerICal(ev("DTEND:20270110"))[0]).toMatchObject({ inicio: "2027-01-10", fin: "2027-01-11" });
  });
  it("las propiedades de una alarma no son del evento", () => {
    const t = [
      "BEGIN:VCALENDAR", "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20270110", "DURATION:P5D",
      "BEGIN:VALARM", "TRIGGER:-PT15M", "DURATION:PT15M", "END:VALARM",
      "END:VEVENT", "END:VCALENDAR",
    ].join("\n");
    expect(leerICal(t)[0]).toMatchObject({ inicio: "2027-01-10", fin: "2027-01-15" });
  });
  it("ignora noches pasadas", () => {
    expect(nochesDeEventos(leerICal(BOOKING), "2027-04-30").size).toBe(2);
  });
});

describe("iCal de la web para Booking", () => {
  it("agrupa días seguidos y la salida es el día siguiente", () => {
    expect(bloquesSeguidos(["2027-02-08", "2027-02-06", "2027-02-07", "2027-03-01"])).toEqual([
      ["2027-02-06", "2027-02-08"],
      ["2027-03-01", "2027-03-01"],
    ]);
    const ics = generarICal([{ primero: "2027-02-06", ultimo: "2027-02-08", uid: "c@villacampito.com", resumen: "Cerrado (web)" }]);
    expect(ics).toContain("DTSTART;VALUE=DATE:20270206\r\n");
    expect(ics).toContain("DTEND;VALUE=DATE:20270209\r\n");
    // Lo que genera la web lo lee igual.
    expect(Array.from(nochesDeEventos(leerICal(ics), "2027-01-01").keys())).toEqual(["2027-02-06", "2027-02-07", "2027-02-08"]);
  });
});

describe("dirección de Booking", () => {
  it("solo Booking y por https", () => {
    expect(urlBookingValida("https://ical.booking.com/v1/export?t=abc")).toBe(true);
    expect(urlBookingValida("https://admin.booking.com/hotel/x.ics")).toBe(true);
    expect(urlBookingValida("http://ical.booking.com/v1/export?t=abc")).toBe(false);
    expect(urlBookingValida("https://booking.com.malo.net/x")).toBe(false);
    expect(urlBookingValida("https://169.254.169.254/")).toBe(false);
    expect(urlBookingValida("no es una url")).toBe(false);
    expect(urlBookingValida("https://user:pw@ical.booking.com/x")).toBe(false);
    expect(urlBookingValida("https://ical.booking.com:8443/x")).toBe(false);
  });
  it("no enseña la clave", () => {
    expect(urlEnmascarada("https://ical.booking.com/v1/export?t=secreto")).toBe("https://ical.booking.com/v1/export?…");
  });
});
