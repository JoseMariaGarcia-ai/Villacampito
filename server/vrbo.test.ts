import { describe, expect, it, vi } from "vitest";

vi.mock("./db", () => ({ getDb: async () => null }));
vi.mock("./avisosReserva", () => ({ avisarDueno: async () => true }));

import { urlVrboValida, urlBookingValida } from "./ical";
import { nochesDeRespaldo, plataformaDelAgente } from "./sincronizacionBooking";

describe("direcciones de Vrbo", () => {
  it("acepta las de Vrbo y HomeAway, también con http", () => {
    expect(urlVrboValida("http://www.vrbo.com/icalendar/abc123.ics")).toBe(true);
    expect(urlVrboValida("https://www.vrbo.com/icalendar/abc123.ics?nonTentative")).toBe(true);
    expect(urlVrboValida("https://www.homeaway.es/icalendar/abc.ics")).toBe(true);
  });
  it("rechaza otros dominios, usuarios y puertos", () => {
    expect(urlVrboValida("https://vrbo.com.evil.com/x.ics")).toBe(false);
    expect(urlVrboValida("https://user:pw@www.vrbo.com/x.ics")).toBe(false);
    expect(urlVrboValida("https://www.vrbo.com:8443/x.ics")).toBe(false);
    expect(urlVrboValida("ftp://www.vrbo.com/x.ics")).toBe(false);
    expect(urlVrboValida("https://ical.booking.com/v1/export?t=1")).toBe(false);
  });
  it("Booking sigue aceptando solo Booking", () => {
    expect(urlBookingValida("https://www.vrbo.com/icalendar/abc.ics")).toBe(false);
  });
});

describe("plataforma del agente", () => {
  it("reconoce Vrbo/HomeAway/Expedia y Booking", () => {
    expect(plataformaDelAgente("HomeAway iCal Fetcher")).toBe("vrbo");
    expect(plataformaDelAgente("Expedia-Calendar/1.0")).toBe("vrbo");
    expect(plataformaDelAgente("Booking.com iCal")).toBe("booking");
    expect(plataformaDelAgente("Mozilla/5.0")).toBeNull();
  });
});

describe("noches de respaldo", () => {
  const externos = [
    { fecha: "2027-03-01", origen: "booking", resumen: "CLOSED - Not available" },
    { fecha: "2027-03-02", origen: "vrbo", resumen: "Reserved" },
    { fecha: "2027-03-03", origen: "vrbo", resumen: "Cerrado (web)" },
    { fecha: "2027-03-04", origen: "vrbo", resumen: "Ocupado (Booking, vía web)" },
    { fecha: "2027-03-05", origen: "vrbo", resumen: null },
    { fecha: "2027-03-05", origen: "booking", resumen: null },
  ];
  it("a Booking le llegan las de Vrbo, nunca las suyas ni los ecos de la web", () => {
    expect(nochesDeRespaldo("booking", externos, new Set())).toEqual([{ fecha: "2027-03-02", origen: "vrbo" }]);
  });
  it("a Vrbo le llegan las de Booking", () => {
    expect(nochesDeRespaldo("vrbo", externos, new Set())).toEqual([{ fecha: "2027-03-01", origen: "booking" }]);
  });
  it("no manda lo que el destino ya tiene ni lo que ya va como reserva o cierre de la web", () => {
    expect(nochesDeRespaldo("booking", externos, new Set(["2027-03-02"]))).toEqual([]);
  });
  it("ignora orígenes desconocidos", () => {
    expect(nochesDeRespaldo("booking", [{ fecha: "2027-03-09", origen: "airbnb", resumen: null }], new Set())).toEqual([]);
  });
});
