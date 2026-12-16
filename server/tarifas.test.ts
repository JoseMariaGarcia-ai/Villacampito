import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { cotizar, etiquetaDia, diaSemana, euros, tablaTarifas } from "../shared/tarifas";
import { firmaWebhookValida } from "./stripe";

const ctx = (extra: Partial<Parameters<typeof cotizar>[2]> = {}) => ({
  ocupados: new Set<string>(),
  especiales: new Set<string>(),
  primerDiaReservable: "2026-01-01",
  ...extra,
});

describe("tarifas: precio de una estancia", () => {
  it("día entre semana en temporada baja", () => {
    expect(diaSemana("2026-02-03")).toBe(2); // martes
    const c = cotizar("2026-02-03", "2026-02-03", ctx());
    expect(c).toMatchObject({ tipo: "precio", importe: 250, entrada: "2026-02-03", salida: "2026-02-04" });
  });

  it("viernes suelto en baja tiene precio propio", () => {
    expect(cotizar("2026-02-06", "2026-02-06", ctx())).toMatchObject({ tipo: "precio", importe: 350 });
  });

  it("fin de semana de 2 y 3 días", () => {
    expect(cotizar("2026-02-06", "2026-02-07", ctx())).toMatchObject({ tipo: "precio", importe: 550 });
    expect(cotizar("2026-02-06", "2026-02-08", ctx())).toMatchObject({ tipo: "precio", importe: 650 });
  });

  it("sábado suelto en verano: mínimo 2 días", () => {
    const c = cotizar("2026-07-04", "2026-07-04", ctx());
    expect(c.tipo).toBe("no_disponible");
    expect(cotizar("2026-07-03", "2026-07-04", ctx())).toMatchObject({ tipo: "precio", importe: 1550 });
  });

  it("semana de lunes a lunes", () => {
    expect(cotizar("2026-07-06", "2026-07-12", ctx())).toMatchObject({ tipo: "precio", importe: 3050, salida: "2026-07-13" });
  });

  it("agosto solo por semanas completas (3.500 €)", () => {
    expect(cotizar("2026-08-03", "2026-08-09", ctx())).toMatchObject({ tipo: "precio", importe: 3500 });
    expect(cotizar("2026-08-04", "2026-08-06", ctx()).tipo).toBe("consultar");
    expect(etiquetaDia("2026-08-05", new Set())).toEqual({ tipo: "semana", importe: 3500 });
  });

  it("un día ocupado o especial no se reserva online", () => {
    expect(cotizar("2026-02-03", "2026-02-04", ctx({ ocupados: new Set(["2026-02-04"]) })).tipo).toBe("no_disponible");
    expect(cotizar("2026-02-06", "2026-02-07", ctx({ especiales: new Set(["2026-02-07"]) })).tipo).toBe("consultar");
    expect(etiquetaDia("2026-02-07", new Set(["2026-02-07"]))).toEqual({ tipo: "consultar" });
  });

  it("antes del primer día reservable, consultar", () => {
    expect(cotizar("2026-02-03", "2026-02-03", ctx({ primerDiaReservable: "2026-02-10" })).tipo).toBe("consultar");
  });

  it("cambio de temporada, consultar", () => {
    expect(cotizar("2026-03-30", "2026-04-02", ctx()).tipo).toBe("consultar");
  });

  it("varios días seguidos: cada día a su precio y el fin de semana con su pack", () => {
    // martes y miércoles en baja: 250 + 250
    expect(cotizar("2026-02-03", "2026-02-04", ctx())).toMatchObject({ tipo: "precio", importe: 500, concepto: "2 días" });
    // jueves a domingo en verano: 450 + fin de semana de 3 días 1.850
    expect(cotizar("2026-07-02", "2026-07-05", ctx())).toMatchObject({ tipo: "precio", importe: 2300 });
    // sábado y domingo en baja: pack de 2 días
    expect(cotizar("2026-02-07", "2026-02-08", ctx())).toMatchObject({ tipo: "precio", importe: 550 });
    // domingo y lunes en verano: el domingo no se alquila suelto
    expect(cotizar("2026-07-05", "2026-07-06", ctx()).tipo).toBe("consultar");
  });

  it("nunca más que el precio de la semana", () => {
    // miércoles a martes en verano (7 días que no empiezan en lunes)
    expect(cotizar("2026-07-08", "2026-07-14", ctx())).toMatchObject({ tipo: "precio", importe: 3050 });
  });

  it("más de una semana, consultar", () => {
    expect(cotizar("2026-07-06", "2026-07-15", ctx()).tipo).toBe("consultar");
  });

  it("sin tarifas publicadas, consultar", () => {
    expect(cotizar("2030-02-05", "2030-02-05", ctx()).tipo).toBe("consultar");
  });

  it("euros con punto de miles", () => {
    expect(euros(3500)).toBe("3.500 €");
    expect(euros(250)).toBe("250 €");
  });

  it("la tabla de la web sale de las mismas tarifas", () => {
    expect(tablaTarifas(2026).length).toBeGreaterThan(5);
    expect(tablaTarifas(2027).length).toBeGreaterThan(5);
  });
});

describe("firma del webhook de Stripe", () => {
  const secreto = "whsec_prueba";
  const cuerpo = '{"id":"evt_1"}';
  const t = 1_800_000_000;
  const firma = createHmac("sha256", secreto).update(`${t}.${cuerpo}`).digest("hex");

  it("acepta una firma buena", () => {
    expect(firmaWebhookValida(cuerpo, `t=${t},v1=${firma}`, secreto, t)).toBe(true);
  });
  it("rechaza otro cuerpo, otro secreto o una firma caducada", () => {
    expect(firmaWebhookValida('{"id":"evt_2"}', `t=${t},v1=${firma}`, secreto, t)).toBe(false);
    expect(firmaWebhookValida(cuerpo, `t=${t},v1=${firma}`, "otro", t)).toBe(false);
    expect(firmaWebhookValida(cuerpo, `t=${t},v1=${firma}`, secreto, t + 1000)).toBe(false);
    expect(firmaWebhookValida(cuerpo, undefined, secreto, t)).toBe(false);
  });
});
