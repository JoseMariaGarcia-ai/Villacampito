import { describe, expect, it } from "vitest";
import { ofertaMasDias, textoOfertaMasDias } from "../shared/ofertasDias";
import { cotizar } from "../shared/tarifas";
import { consultarFechas } from "./agenteReservas";

const ctx = (extra: Record<string, unknown> = {}) => ({
  ocupados: new Set<string>(),
  especiales: new Set<string>(),
  primerDiaReservable: "2026-01-01",
  ...extra,
});

describe("oferta de más días", () => {
  it("un martes suelto ofrece 2 y 3 días entre semana con el 20 %", () => {
    const o = ofertaMasDias("2026-02-03", "2026-02-03", ctx())!;
    expect(o.tipo).toBe("entre_semana");
    expect(o.texto).toMatch(/20\s%/);
    expect(o.opciones.map((x) => x.dias)).toEqual([2, 3]);
    const dos = cotizar("2026-02-03", "2026-02-04", ctx());
    expect(o.opciones[0].importe).toBe(dos.tipo === "precio" ? dos.importe : -1);
    expect(o.opciones[0].etiqueta).toBe("2 días (martes y miércoles)");
  });
  it("un jueves ofrece miércoles y jueves", () => {
    const o = ofertaMasDias("2026-02-05", "2026-02-05", ctx())!;
    expect(o.opciones[0]).toMatchObject({ primero: "2026-02-04", ultimo: "2026-02-05" });
  });
  it("no ofrece días ocupados", () => {
    const o = ofertaMasDias("2026-02-03", "2026-02-03", ctx({ ocupados: new Set(["2026-02-04"]) }));
    expect(o).toBeNull();
  });
  it("un día de fin de semana enseña 2 y 3 días de ese fin de semana", () => {
    const o = ofertaMasDias("2026-07-04", "2026-07-05", ctx())!; // sábado y domingo de verano
    expect(o.tipo).toBe("fin_de_semana");
    expect(o.opciones.map((x) => [x.etiqueta, x.importe])).toEqual([
      ["Viernes y sábado (2 días)", 1550],
      ["Sábado y domingo (2 días)", 1550],
      ["Viernes a domingo (3 días)", 1850],
    ]);
    expect(o.opciones[1].actual).toBe(true);
  });
  it("un domingo suelto (que no se puede) enseña las opciones de su fin de semana", () => {
    const o = ofertaMasDias("2026-07-05", "2026-07-05", ctx())!;
    expect(o.opciones.map((x) => x.etiqueta)).toEqual(["Viernes y sábado (2 días)", "Sábado y domingo (2 días)", "Viernes a domingo (3 días)"]);
    expect(o.opciones.some((x) => x.actual)).toBe(false);
  });
  it("una estancia larga no lleva oferta; agosto tampoco", () => {
    expect(ofertaMasDias("2026-02-02", "2026-02-05", ctx())).toBeNull();
    expect(ofertaMasDias("2026-08-05", "2026-08-05", ctx())).toBeNull();
  });
  it("FlavIA recibe la oferta en consultar_fechas", () => {
    const t = consultarFechas({ dia_entrada: "2026-02-03", dia_salida: "2026-02-04" }, ctx());
    expect(t).toContain("OFRÉCELE TAMBIÉN");
    expect(t).toContain("2 días (martes y miércoles)");
    expect(textoOfertaMasDias(ofertaMasDias("2026-07-04", "2026-07-05", ctx())!)).toContain("← la que ha pedido");
  });
});
