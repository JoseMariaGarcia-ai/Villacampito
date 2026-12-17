import { describe, expect, it } from "vitest";
import { ofertaMasDias, ofertaParaVenderMas, textoOfertaMasDias } from "../shared/ofertasDias";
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
  it("no ofrece días ocupados; si el siguiente está ocupado, ofrece el anterior", () => {
    const o = ofertaMasDias("2026-02-03", "2026-02-03", ctx({ ocupados: new Set(["2026-02-04"]) }))!;
    expect(o.opciones.map((x) => [x.primero, x.ultimo])).toEqual([["2026-02-02", "2026-02-03"]]);
    expect(ofertaMasDias("2026-02-03", "2026-02-03", ctx({ ocupados: new Set(["2026-02-02", "2026-02-04"]) }))).toBeNull();
  });
  it("un miércoles ofrece 2 días y también martes a jueves", () => {
    const o = ofertaMasDias("2026-02-04", "2026-02-04", ctx())!;
    expect(o.opciones.map((x) => x.etiqueta)).toEqual(["2 días (miércoles y jueves)", "3 días (martes a jueves)"]);
  });
  it("sin descuento real no promete el 20 %", () => {
    const ajustes = new Map([["2026-02-04", { precio: 400, minimo: null }]]);
    const especiales = new Set(["2026-02-04"]);
    const c = ctx({ ajustes, especiales });
    const o = ofertaMasDias("2026-02-03", "2026-02-03", c)!;
    // martes + miércoles especial a 400 € no lleva 20 %: no se ofrece; el resto sí, y más barato que sus días sueltos
    expect(o.opciones.some((x) => x.primero === "2026-02-03" && x.ultimo === "2026-02-04")).toBe(false);
    for (const x of o.opciones) {
      let suma = 0;
      for (let d = x.primero; d <= x.ultimo; d = new Date(Date.parse(d) + 86_400_000).toISOString().slice(0, 10)) {
        const u = cotizar(d, d, c);
        suma += u.tipo === "precio" ? u.importe : NaN;
      }
      expect(x.importe).toBeLessThan(suma);
    }
  });
  it("la oferta sigue a la vista al elegir una de sus opciones", () => {
    const o = ofertaMasDias("2026-02-03", "2026-02-03", ctx(), ["2026-02-03", "2026-02-04"])!;
    expect(o.opciones[0].actual).toBe(true);
  });
  it("a FlavIA solo le da opciones con más días", () => {
    expect(ofertaParaVenderMas("2026-07-03", "2026-07-05", ctx())).toBeNull(); // ya pidió viernes a domingo
    const o = ofertaParaVenderMas("2026-07-04", "2026-07-05", ctx())!;
    expect(o.opciones.map((x) => x.etiqueta)).toEqual(["Viernes a domingo (3 días)"]);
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
    expect(t).toContain("OPCIONES DE MÁS DÍAS");
    expect(t).toContain("2 días (martes y miércoles)");
    expect(textoOfertaMasDias(ofertaMasDias("2026-07-04", "2026-07-05", ctx())!)).toContain("← la que ha pedido");
  });
});
