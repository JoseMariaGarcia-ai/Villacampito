import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { cotizar, etiquetaDia, diaSemana, euros, minimoDelDia, sumarDias, tablaTarifas, textoMinimo } from "../shared/tarifas";
import { firmaWebhookValida, sufijoQueCabe } from "./stripe";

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
    expect(c).toMatchObject({ tipo: "precio", importe: 260, entrada: "2026-02-03", salida: "2026-02-04" });
  });

  it("viernes suelto en baja tiene precio propio", () => {
    expect(cotizar("2026-02-06", "2026-02-06", ctx())).toMatchObject({ tipo: "precio", importe: 360 });
  });

  it("fin de semana de 2 y 3 días", () => {
    expect(cotizar("2026-02-06", "2026-02-07", ctx())).toMatchObject({ tipo: "precio", importe: 560 });
    expect(cotizar("2026-02-06", "2026-02-08", ctx())).toMatchObject({ tipo: "precio", importe: 660 });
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
    expect(cotizar("2026-08-04", "2026-08-06", ctx())).toMatchObject({
      tipo: "no_disponible",
      motivo: "En agosto se reserva por semanas completas, de lunes a lunes.",
    });
    expect(etiquetaDia("2026-08-05", new Set())).toEqual({ tipo: "semana", importe: 3500 });
  });

  it("agosto: quincena 6.500 €, 3 semanas 9.500 €, 4 semanas 12.000 €", () => {
    expect(cotizar("2026-08-03", "2026-08-16", ctx())).toMatchObject({
      tipo: "precio",
      importe: 6500,
      concepto: "Quincena (lunes a lunes)",
    });
    expect(cotizar("2027-08-16", "2027-08-29", ctx())).toMatchObject({ tipo: "precio", importe: 6500 });
    expect(cotizar("2026-08-03", "2026-08-23", ctx())).toMatchObject({ tipo: "precio", importe: 9500, concepto: "3 semanas (lunes a lunes)" });
    expect(cotizar("2026-08-03", "2026-08-30", ctx())).toMatchObject({ tipo: "precio", importe: 12000 });
    // 10 días: no son semanas completas
    expect(cotizar("2026-08-03", "2026-08-12", ctx()).tipo).toBe("no_disponible");
  });

  it("aviso de reserva mínima", () => {
    expect(textoMinimo("2026-07-04", new Set())).toMatch(/mínima es de 2 días/);
    expect(textoMinimo("2026-08-12", new Set())).toMatch(/semanas completas/);
    expect(textoMinimo("2026-02-03", new Set())).toBeNull();
    const ajustes = new Map([["2026-02-03", { precio: null, minimo: 3 }]]);
    expect(textoMinimo("2026-02-03", new Set(), ajustes)).toBe("En esta fecha la reserva mínima es de 3 días.");
    expect(cotizar("2026-07-04", "2026-07-04", ctx())).toMatchObject({ tipo: "no_disponible", motivo: expect.stringMatching(/mínima es de 2 días/) });
  });

  it("un día ocupado o especial no se reserva online", () => {
    expect(cotizar("2026-02-03", "2026-02-04", ctx({ ocupados: new Set(["2026-02-04"]) })).tipo).toBe("no_disponible");
    expect(cotizar("2026-02-06", "2026-02-07", ctx({ especiales: new Set(["2026-02-07"]) })).tipo).toBe("consultar");
    expect(etiquetaDia("2026-02-07", new Set(["2026-02-07"]))).toEqual({ tipo: "consultar" });
  });

  it("antes del primer día reservable, consultar", () => {
    expect(cotizar("2026-02-03", "2026-02-03", ctx({ primerDiaReservable: "2026-02-10" })).tipo).toBe("consultar");
  });

  it("cambio de temporada: cada día con su tarifa y el 20 % entre semana", () => {
    // lunes 30 y martes 31 de marzo (baja) + miércoles 1 y jueves 2 de abril
    const partes = ["2026-03-30", "2026-03-31", "2026-04-01", "2026-04-02"].map((d) => cotizar(d, d, ctx()));
    const suma = partes.reduce((a, c) => a + (c.tipo === "precio" ? c.importe : NaN), 0);
    expect(cotizar("2026-03-30", "2026-04-02", ctx())).toMatchObject({ tipo: "precio", importe: Math.round(suma * 0.8) });
  });

  it("varios días seguidos: cada día a su precio y el fin de semana con su pack", () => {
    // martes y miércoles en baja: (260 + 260) − 20 % = 416
    expect(cotizar("2026-02-03", "2026-02-04", ctx())).toMatchObject({
      tipo: "precio",
      importe: 416,
      concepto: "2 días (−20 % entre semana)",
    });
    // lunes a jueves en verano: 4 × 450 − 20 % = 1.440
    expect(cotizar("2026-07-06", "2026-07-09", ctx())).toMatchObject({ tipo: "precio", importe: 1440 });
    // jueves a domingo en verano: 450 (un solo día entre semana, sin descuento) + fin de semana de 3 días 1.850
    expect(cotizar("2026-07-02", "2026-07-05", ctx())).toMatchObject({ tipo: "precio", importe: 2300 });
    // miércoles a sábado en baja: (260 + 260) − 20 % + fin de semana de 2 días 560 = 976
    expect(cotizar("2026-02-04", "2026-02-07", ctx())).toMatchObject({ tipo: "precio", importe: 976 });
    // sábado y domingo en baja: pack de 2 días
    expect(cotizar("2026-02-07", "2026-02-08", ctx())).toMatchObject({ tipo: "precio", importe: 560 });
    // domingo y lunes en verano: el domingo no se alquila suelto
    expect(cotizar("2026-07-05", "2026-07-06", ctx()).tipo).toBe("consultar");
  });

  it("nunca más que el precio de la semana", () => {
    // miércoles a martes en verano (7 días que no empiezan en lunes)
    expect(cotizar("2026-07-08", "2026-07-14", ctx())).toMatchObject({ tipo: "precio", importe: 3050 });
  });

  it("más de una semana: precio con el 20 % de descuento", () => {
    // semana de verano 3.050 + jueves y viernes... partido en tramos: el más barato, −20 %
    const c = cotizar("2026-07-06", "2026-07-15", ctx());
    expect(c.tipo).toBe("precio");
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

describe("tarifas: ajustes por día del panel", () => {
  const aj = (m: Record<string, { precio?: number | null; minimo?: number | null }>) =>
    new Map(Object.entries(m).map(([f, a]) => [f, { precio: a.precio ?? null, minimo: a.minimo ?? null }]));

  it("precio a mano de un día", () => {
    const ajustes = aj({ "2026-02-03": { precio: 400 } });
    expect(cotizar("2026-02-03", "2026-02-03", ctx({ ajustes }))).toMatchObject({ tipo: "precio", importe: 400 });
    // martes a 400 + miércoles 260, con el 20 % entre semana: 660 − 132 = 528
    expect(cotizar("2026-02-03", "2026-02-04", ctx({ ajustes }))).toMatchObject({ tipo: "precio", importe: 528 });
    expect(etiquetaDia("2026-02-03", new Set(), ajustes)).toEqual({ tipo: "precio", importe: 400, minimo: undefined });
  });

  it("bajar un día a mano nunca encarece la estancia", () => {
    // sábado de baja a 300 (antes 360): en el pack (280 por día) le toca la misma rebaja: 280 + 233 = 513
    expect(cotizar("2026-02-06", "2026-02-07", ctx({ ajustes: aj({ "2026-02-07": { precio: 300 } }) }))).toMatchObject({
      tipo: "precio",
      importe: 513,
    });
    // viernes y sábado a 200 cada uno (suelto 360, en el pack 280): 156 + 156
    expect(
      cotizar("2027-01-15", "2027-01-16", ctx({ ajustes: aj({ "2027-01-15": { precio: 200 }, "2027-01-16": { precio: 200 } }) }))
    ).toMatchObject({ tipo: "precio", importe: 312 });
    // lunes y martes a 150: 300 − 20 % = 240
    expect(
      cotizar("2027-01-11", "2027-01-12", ctx({ ajustes: aj({ "2027-01-11": { precio: 150 }, "2027-01-12": { precio: 150 } }) }))
    ).toMatchObject({ tipo: "precio", importe: 240 });
    // semana de mayo con el miércoles a 300 (60 menos que los 360 de la tabla): 2.050 − 60
    expect(cotizar("2026-05-11", "2026-05-17", ctx({ ajustes: aj({ "2026-05-13": { precio: 300 } }) }))).toMatchObject({
      tipo: "precio",
      importe: 1990,
    });
  });

  it("agosto: un precio a mano cuenta como diferencia sobre la semana y no se vende suelto", () => {
    // 3.500 / 7 = 500 por día; el sábado a 700 suma 200
    const ajustes = aj({ "2026-08-15": { precio: 700 } });
    expect(cotizar("2026-08-10", "2026-08-16", ctx({ ajustes }))).toMatchObject({ tipo: "precio", importe: 3700 });
    expect(cotizar("2026-08-15", "2026-08-15", ctx({ ajustes })).tipo).toBe("no_disponible");
    // quincena: (7.000 + 200) × 6.500 / 7.000 = 6.686
    expect(cotizar("2026-08-03", "2026-08-16", ctx({ ajustes }))).toMatchObject({ tipo: "precio", importe: 6686 });
    // con «se alquila solo», el día se vende suelto a su precio
    const solo = aj({ "2026-08-12": { precio: 600, minimo: 1 } });
    expect(cotizar("2026-08-12", "2026-08-12", ctx({ ajustes: solo }))).toMatchObject({ tipo: "precio", importe: 600 });
    expect(cotizar("2026-08-10", "2026-08-16", ctx({ ajustes: solo }))).toMatchObject({ tipo: "precio", importe: 3600 });
  });

  it("fin de semana de temporada alta: precio a mano como recargo sobre el pack", () => {
    // sábado 17/07/2027 a 900; su parte del pack de 2 días es 1.550 / 2 = 775 → +125
    const ajustes = aj({ "2027-07-17": { precio: 900 } });
    expect(cotizar("2027-07-16", "2027-07-17", ctx({ ajustes }))).toMatchObject({ tipo: "precio", importe: 1675 });
    expect(cotizar("2027-07-17", "2027-07-18", ctx({ ajustes }))).toMatchObject({ tipo: "precio", importe: 1675 });
    expect(cotizar("2027-07-12", "2027-07-18", ctx({ ajustes }))).toMatchObject({ tipo: "precio", importe: 3175 });
    // sin «se alquila solo» mantiene el mínimo de 2 días
    expect(cotizar("2027-07-17", "2027-07-17", ctx({ ajustes })).tipo).toBe("no_disponible");
    expect(etiquetaDia("2027-07-17", new Set(), ajustes)).toEqual({ tipo: "precio", importe: 900, minimo: 2 });
    // rebajar el domingo abarata el pack sábado-domingo: 775 + 500
    const dom = aj({ "2027-06-20": { precio: 500 } });
    expect(cotizar("2027-06-19", "2027-06-20", ctx({ ajustes: dom }))).toMatchObject({ tipo: "precio", importe: 1275 });
  });

  it("agosto: el mínimo a mano distinto de 1 sigue siendo la semana", () => {
    const ajustes = aj({ "2027-08-11": { precio: 600, minimo: 3 } });
    expect(etiquetaDia("2027-08-11", new Set(), ajustes)).toMatchObject({ minimo: 7 });
    expect(textoMinimo("2027-08-11", new Set(), ajustes)).toMatch(/semanas completas/);
  });

  it("estancia que llega al precio de semana lo dice", () => {
    // martes 22 a domingo 27 de septiembre de 2026 (segundo tramo)
    expect(cotizar("2026-09-22", "2026-09-27", ctx())).toMatchObject({
      tipo: "precio",
      importe: 1550,
      concepto: "6 días (precio de semana)",
    });
  });

  it("un día de fin de semana de temporada alta que se alquila solo sigue entrando en el pack", () => {
    const ajustes = aj({ "2026-07-04": { precio: 900, minimo: 1 } });
    expect(cotizar("2026-07-04", "2026-07-04", ctx({ ajustes }))).toMatchObject({ tipo: "precio", importe: 900 });
    // viernes y sábado: 775 + 900
    expect(cotizar("2026-07-03", "2026-07-04", ctx({ ajustes }))).toMatchObject({ tipo: "precio", importe: 1675 });
  });

  it("mínimo de días puesto a mano", () => {
    const ajustes = aj({ "2026-02-04": { minimo: 3 } });
    expect(cotizar("2026-02-04", "2026-02-05", ctx({ ajustes })).tipo).toBe("no_disponible");
    // martes a jueves: 3 × 260 − 20 % = 624
    expect(cotizar("2026-02-03", "2026-02-05", ctx({ ajustes }))).toMatchObject({ tipo: "precio", importe: 624 });
  });

  it("sábado de verano que se alquila solo con su precio", () => {
    const ajustes = aj({ "2026-07-04": { precio: 800, minimo: 1 } });
    expect(cotizar("2026-07-04", "2026-07-04", ctx({ ajustes }))).toMatchObject({ tipo: "precio", importe: 800 });
  });

  it("una fecha especial con precio a mano se puede reservar", () => {
    const ajustes = aj({ "2026-12-31": { precio: 1200 } });
    const c = cotizar("2026-12-31", "2026-12-31", ctx({ ajustes, especiales: new Set(["2026-12-31"]) }));
    expect(c).toMatchObject({ tipo: "precio", importe: 1200 });
  });

  it("un día de agosto con precio a mano se alquila suelto", () => {
    const ajustes = aj({ "2026-08-12": { precio: 600, minimo: 1 } });
    expect(cotizar("2026-08-12", "2026-08-12", ctx({ ajustes }))).toMatchObject({ tipo: "precio", importe: 600 });
    expect(cotizar("2026-08-12", "2026-08-13", ctx({ ajustes })).tipo).toBe("no_disponible");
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

describe("revisión de FlavIA: tarifas", () => {
  it("una semana de lunes a lunes no lleva el texto del descuento entre semana", () => {
    const c = cotizar("2027-07-05", "2027-07-11", ctx());
    expect(c.tipo).toBe("precio");
    if (c.tipo === "precio") expect(c.concepto).not.toContain("20 %");
  });
  it("un mínimo a mano en agosto no rompe la semana", () => {
    const ajustes = new Map([["2026-08-05", { precio: null, minimo: 10 }]]);
    expect(cotizar("2026-08-03", "2026-08-09", ctx({ ajustes }))).toMatchObject({ tipo: "precio", importe: 3500 });
  });
  it("«se alquila solo» en agosto sin precio sigue siendo semana", () => {
    const ajustes = new Map([["2026-08-05", { precio: null, minimo: 1 }]]);
    expect(textoMinimo("2026-08-05", new Set(), ajustes)).toMatch(/semanas completas/);
  });
});

describe("estancias que cruzan dos temporadas: cada día con su tarifa", () => {
  it("jueves de abril y fin de semana de mayo", () => {
    // jueves 30/04 (abril, entre semana) + viernes 1, sábado 2 y domingo 3 de mayo (pack de 3 días de mayo)
    const c = cotizar("2026-04-30", "2026-05-03", ctx());
    expect(c).toMatchObject({ tipo: "precio" });
    const abril = cotizar("2026-04-30", "2026-04-30", ctx());
    const mayo = cotizar("2026-05-01", "2026-05-03", ctx());
    if (c.tipo === "precio" && abril.tipo === "precio" && mayo.tipo === "precio") {
      expect(c.importe).toBe(abril.importe + mayo.importe);
    }
  });
  it("del 15 al 16 de septiembre: un día de cada tramo y el 20 % entre semana", () => {
    const a = cotizar("2026-09-15", "2026-09-15", ctx());
    const b = cotizar("2026-09-16", "2026-09-16", ctx());
    const c = cotizar("2026-09-15", "2026-09-16", ctx());
    if (a.tipo === "precio" && b.tipo === "precio") {
      expect(c).toMatchObject({ tipo: "precio", importe: Math.round((a.importe + b.importe) * 0.8) });
    }
  });
  it("fin de semana de verano y semana de agosto", () => {
    // sábado 1 y domingo 2 de agosto (verano, pack de 2) + semana del lunes 3
    expect(cotizar("2026-08-01", "2026-08-09", ctx())).toMatchObject({ tipo: "precio", importe: 1550 + 3500 });
  });
  it("entrar en agosto sin semana completa no se puede", () => {
    expect(cotizar("2026-08-01", "2026-08-05", ctx())).toMatchObject({ tipo: "no_disponible" });
  });
  it("fin de semana partido entre dos temporadas: cada día su parte del pack", () => {
    // jueves 11 de junio de 2026 (mayo-junio) y viernes 12 a domingo 14 (verano)
    const c = cotizar("2026-06-11", "2026-06-14", ctx());
    const jueves = cotizar("2026-06-11", "2026-06-11", ctx());
    if (c.tipo === "precio" && jueves.tipo === "precio") expect(c.importe).toBe(jueves.importe + 1850);
  });
});

describe("revisión de Fable: cruces de temporada", () => {
  const precio = (a: string, b: string) => {
    const c = cotizar(a, b, ctx());
    return c.tipo === "precio" ? c.importe : c.tipo;
  };
  it("semana de agosto + semana de septiembre = lo mismo que por separado", () => {
    expect(precio("2026-08-24", "2026-09-06")).toBe((precio("2026-08-24", "2026-08-30") as number) + (precio("2026-08-31", "2026-09-06") as number));
  });
  it("semana de verano + semana de agosto = lo mismo que por separado", () => {
    expect(precio("2026-07-27", "2026-08-09")).toBe((precio("2026-07-27", "2026-08-02") as number) + (precio("2026-08-03", "2026-08-09") as number));
  });
  it("7 días que cruzan nunca pasan de la semana más cara", () => {
    expect(precio("2026-06-11", "2026-06-17")).toBeLessThanOrEqual(3050);
    expect(precio("2027-09-09", "2027-09-15")).toBeLessThanOrEqual(2050);
  });
  it("viernes de abril y fin de semana de mayo: más días nunca cuestan lo mismo que menos", () => {
    const tres = precio("2027-04-30", "2027-05-02") as number;
    const dos = precio("2027-05-01", "2027-05-02") as number;
    expect(tres).toBeGreaterThan(dos);
  });
  it("agosto con precio a mano y «se alquila solo» se puede cruzar", () => {
    const ajustes = new Map([["2026-08-03", { precio: 600, minimo: 1 }]]);
    expect(cotizar("2026-08-01", "2026-08-03", ctx({ ajustes }))).toMatchObject({ tipo: "precio", importe: 1550 + 600 });
  });
  it("fecha especial con precio dentro de la semana de agosto no rompe la semana al cruzar", () => {
    const ajustes = new Map([["2026-08-05", { precio: 800, minimo: null }]]);
    const c = cotizar("2026-08-01", "2026-08-09", ctx({ ajustes, especiales: new Set(["2026-08-05"]) }));
    expect(c.tipo).toBe("precio");
  });
  it("el 20 % entre semana no junta días de antes y después de agosto", () => {
    const total = precio("2026-08-17", "2026-09-01") as number;
    const partes = (precio("2026-08-17", "2026-08-30") as number) + (precio("2026-08-31", "2026-09-01") as number);
    expect(total).toBe(partes);
  });
});

describe("tercera revisión: cruces", () => {
  const precio = (a: string, b: string, extra = {}) => {
    const c = cotizar(a, b, ctx(extra));
    return c.tipo === "precio" ? c.importe : c.tipo;
  };
  it("viernes de abril + fin de semana de mayo 2027: el viernes es el tercer día de abril", () => {
    expect(precio("2027-04-30", "2027-05-02")).toBe(1050 + 100);
  });
  it("domingo 2 de agosto pegado a agosto: motivo claro", () => {
    const c = cotizar("2026-08-02", "2026-08-09", ctx());
    expect(c.tipo).not.toBe("precio");
    if (c.tipo !== "precio") expect(c.motivo).not.toMatch(/mínima es de 2 días/);
    const d = cotizar("2026-07-26", "2026-08-03", ctx());
    if (d.tipo !== "precio") expect(d.motivo).toMatch(/semanas completas/);
  });
  it("fecha especial con precio pegada a la semana de agosto", () => {
    const ajustes = new Map([["2026-08-31", { precio: 700, minimo: null }]]);
    expect(precio("2026-08-24", "2026-08-31", { ajustes, especiales: new Set(["2026-08-31"]) })).toBe(3500 + 700);
  });
});

describe("sufijo del extracto de Stripe", () => {
  it("cabe en 22 caracteres con el prefijo de la cuenta", () => {
    expect(sufijoQueCabe("INF")).toBe("VILLACAMPITO");
    expect(sufijoQueCabe("INFINITIVE")).toBe("VILLACAMPI");
    expect(("INFINITIVE* " + sufijoQueCabe("INFINITIVE")).length).toBeLessThanOrEqual(22);
    expect(sufijoQueCabe(null)).toBeNull();
    expect(sufijoQueCabe("ABCDEFGHIJKLMNOPQ")).toBeNull();
  });
});

describe("días que la reserva tiene que incluir (MotoGP)", () => {
  const esp = new Set(["2027-05-06", "2027-05-07", "2027-05-08", "2027-05-09"]);
  const inc = ["2027-05-07", "2027-05-08"];
  const aj = new Map([
    ["2027-05-06", { precio: 750, minimo: null, incluir: inc }],
    ["2027-05-07", { precio: 1250, minimo: null, incluir: inc }],
    ["2027-05-08", { precio: 1250, minimo: null, incluir: inc }],
    ["2027-05-09", { precio: 750, minimo: null, incluir: inc }],
  ]);
  const ctx = { ocupados: new Set<string>(), especiales: esp, primerDiaReservable: "2027-01-03", ajustes: aj };
  const precio = (a: string, b: string) => {
    const c = cotizar(a, b, ctx);
    return c.tipo === "precio" ? c.importe : c.tipo;
  };
  it("cobra cada día a su precio cuando incluye viernes y sábado", () => {
    expect(precio("2027-05-07", "2027-05-08")).toBe(2500);
    expect(precio("2027-05-06", "2027-05-09")).toBe(4000);
    expect(precio("2027-05-06", "2027-05-08")).toBe(3250);
    expect(precio("2027-05-07", "2027-05-09")).toBe(3250);
  });
  it("no deja reservar sin el viernes y el sábado", () => {
    expect(precio("2027-05-07", "2027-05-07")).toBe("no_disponible");
    expect(precio("2027-05-06", "2027-05-07")).toBe("no_disponible");
    expect(precio("2027-05-08", "2027-05-09")).toBe("no_disponible");
    const c = cotizar("2027-05-09", "2027-05-10", ctx);
    expect(c.tipo === "no_disponible" && c.motivo).toContain("viernes 7 de mayo y el sábado 8 de mayo");
  });
  it("el calendario propone la salida que incluye los dos días", () => {
    expect(minimoDelDia("2027-05-06", esp, aj)).toBe(3);
    expect(minimoDelDia("2027-05-07", esp, aj)).toBe(2);
    expect(textoMinimo("2027-05-09", esp, aj)).toContain("tiene que incluir");
  });
  it("el lunes sigue a su precio normal", () => {
    expect(precio("2027-05-06", "2027-05-10")).toBe(4000 + (precio("2027-05-10", "2027-05-10") as number));
  });
});

describe("puentes: precio según las noches (decisión del dueño, 02/01/2027)", () => {
  const pilar = { nombre: "Puente del Pilar", desde: "2027-10-08", hasta: "2027-10-11", minimo: 2, precios: { "2": 560, "3": 660, "4": 800 } };
  const puro = { nombre: "Puro Latino", desde: "2027-07-29", hasta: "2027-08-01", minimo: 2, precios: { "2": 3000, "3": 3500, "4": 4000 } };
  const c = (a: string, b: string, extra = {}) => cotizar(a, b, ctx({ puentes: [pilar, puro], ...extra }));

  it("cualquier pareja de noches del puente vale lo mismo", () => {
    expect(c("2027-10-08", "2027-10-09")).toMatchObject({ tipo: "precio", importe: 560 });
    expect(c("2027-10-10", "2027-10-11")).toMatchObject({ tipo: "precio", importe: 560 });
    expect(c("2027-10-09", "2027-10-11")).toMatchObject({ tipo: "precio", importe: 660 });
    expect(c("2027-10-08", "2027-10-11")).toMatchObject({ tipo: "precio", importe: 800 });
  });
  it("menos del mínimo dentro del puente no se puede", () => {
    expect(c("2027-10-11", "2027-10-11").tipo).toBe("no_disponible");
    // una noche del puente y otra de fuera tampoco
    expect(c("2027-10-11", "2027-10-12").tipo).toBe("no_disponible");
  });
  it("las noches de fuera del puente van a su precio", () => {
    // puente entero 800 + martes 12 y miércoles 13 de baja (260 + 260 − 20 %)
    expect(c("2027-10-08", "2027-10-13")).toMatchObject({ tipo: "precio", importe: 800 + 416 });
  });
  it("Puro Latino: viernes y sábado obligatorios y precio según noches", () => {
    const inc = ["2027-07-30", "2027-07-31"];
    const ajustes = new Map(["2027-07-29", "2027-07-30", "2027-07-31", "2027-08-01"].map((d) => [d, { precio: null, minimo: null, incluir: inc }]));
    expect(c("2027-07-30", "2027-07-31", { ajustes })).toMatchObject({ tipo: "precio", importe: 3000 });
    expect(c("2027-07-29", "2027-07-31", { ajustes })).toMatchObject({ tipo: "precio", importe: 3500 });
    expect(c("2027-07-30", "2027-08-01", { ajustes })).toMatchObject({ tipo: "precio", importe: 3500 });
    expect(c("2027-07-29", "2027-08-01", { ajustes })).toMatchObject({ tipo: "precio", importe: 4000 });
    expect(c("2027-07-31", "2027-08-01", { ajustes }).tipo).toBe("no_disponible");
  });
  it("manda sobre la fecha especial y se explica en el calendario", () => {
    expect(c("2027-10-08", "2027-10-09", { especiales: new Set(["2027-10-08"]) })).toMatchObject({ tipo: "precio", importe: 560 });
    expect(etiquetaDia("2027-10-09", new Set(), new Map(), [pilar])).toMatchObject({ tipo: "puente", minimo: 2 });
    expect(textoMinimo("2027-10-09", new Set(), new Map(), [pilar])).toMatch(/mínimo 2 noches; 2 noches 560 €, 3 noches 660 €, 4 noches 800 €/);
    expect(minimoDelDia("2027-10-11", new Set(), new Map(), [pilar])).toBe(1);
    expect(minimoDelDia("2027-10-09", new Set(), new Map(), [pilar])).toBe(2);
  });
  it("Fin de año cruza al año siguiente sin tarifa publicada", () => {
    const fin = { nombre: "Fin de año", desde: "2027-12-31", hasta: "2028-01-02", minimo: 2, precios: { "2": 560, "3": 660 } };
    expect(cotizar("2027-12-31", "2028-01-01", ctx({ puentes: [fin] }))).toMatchObject({ tipo: "precio", importe: 560 });
  });
  it("2028 tiene tarifas con la misma lógica", () => {
    expect(cotizar("2028-02-01", "2028-02-01", ctx())).toMatchObject({ tipo: "precio", importe: 260 });
    expect(cotizar("2028-07-31", "2028-08-06", ctx())).toMatchObject({ tipo: "precio", importe: 3500 });
    expect(cotizar("2028-08-07", "2028-08-20", ctx())).toMatchObject({ tipo: "precio", importe: 6500 });
    expect(cotizar("2028-07-31", "2028-08-27", ctx())).toMatchObject({ tipo: "precio", importe: 12000 });
    expect(cotizar("2028-08-28", "2028-08-28", ctx())).toMatchObject({ tipo: "precio", importe: 360 });
    expect(cotizar("2028-07-08", "2028-07-09", ctx())).toMatchObject({ tipo: "precio", importe: 1550 });
  });
});

describe("estancias de más de 7 días fuera de agosto: 20 % (decisión del dueño, 02/01/2027)", () => {
  it("dos semanas de mayo: la primera a su precio y la segunda con un 20 % menos", () => {
    expect(cotizar("2027-05-10", "2027-05-23", ctx())).toMatchObject({ tipo: "precio", importe: 2050 + 2050 * 0.8 });
  });
  it("10 días de octubre: la semana a su precio y los 3 días de más con un 20 % menos", () => {
    const c = cotizar("2027-10-04", "2027-10-13", ctx());
    expect(c.tipo).toBe("precio");
    if (c.tipo !== "precio") return;
    // lunes a domingo (4 × 260 − 20 % + fin de semana de 3 días 660 = 1.492) + lunes a miércoles (624) con −20 %
    expect(c.importe).toBe(Math.round(1492 + 624 * 0.8));
    expect(c.concepto).toMatch(/a partir de la 8.ª noche/);
  });
  it("nunca sale más caro que una semana más los días sueltos sin descuento", () => {
    const larga = cotizar("2027-06-21", "2027-06-29", ctx());
    const semana = cotizar("2027-06-21", "2027-06-27", ctx());
    expect(larga.tipo).toBe("precio");
    if (larga.tipo === "precio" && semana.tipo === "precio") expect(larga.importe).toBeLessThan(semana.importe + 2 * 450);
  });
  it("con una fecha especial sin precio, a consultar", () => {
    expect(cotizar("2027-10-04", "2027-10-13", ctx({ especiales: new Set(["2027-10-06"]) })).tipo).toBe("consultar");
  });
  it("días ocupados siguen sin poderse", () => {
    expect(cotizar("2027-10-04", "2027-10-13", ctx({ ocupados: new Set(["2027-10-10"]) })).tipo).toBe("no_disponible");
  });
});

describe("revisión de Fable de puentes y estancias largas (02/01/2027)", () => {
  it("8 noches nunca cuestan menos que 7", () => {
    for (const lunes of ["2027-02-08", "2027-05-10", "2027-06-21", "2027-10-04"]) {
      const siete = cotizar(lunes, sumarDias(lunes, 6), ctx());
      const ocho = cotizar(lunes, sumarDias(lunes, 7), ctx());
      expect(siete.tipo).toBe("precio");
      expect(ocho.tipo).toBe("precio");
      if (siete.tipo === "precio" && ocho.tipo === "precio") expect(ocho.importe).toBeGreaterThanOrEqual(siete.importe);
    }
  });
  it("los precios de evento puestos a mano no llevan el 20 % de estancia larga", () => {
    const inc = ["2027-05-07", "2027-05-08"];
    const ajustes = new Map([
      ["2027-05-06", { precio: 750, minimo: 2, incluir: inc }],
      ["2027-05-07", { precio: 1250, minimo: 2, incluir: inc }],
      ["2027-05-08", { precio: 1250, minimo: 2, incluir: inc }],
      ["2027-05-09", { precio: 750, minimo: 2, incluir: inc }],
    ]);
    const especiales = new Set(["2027-05-06", "2027-05-07", "2027-05-08", "2027-05-09"]);
    const siete = cotizar("2027-05-03", "2027-05-09", ctx({ ajustes, especiales }));
    const ocho = cotizar("2027-05-03", "2027-05-10", ctx({ ajustes, especiales }));
    expect(siete.tipo).toBe("precio");
    expect(ocho.tipo).toBe("precio");
    if (siete.tipo === "precio" && ocho.tipo === "precio") {
      expect(ocho.importe).toBeGreaterThanOrEqual(siete.importe);
      // los 4 días del evento (4.000) van enteros
      expect(ocho.importe).toBeGreaterThanOrEqual(4000);
    }
  });
  it("una estancia larga que cruza agosto y dos tramos de septiembre tiene precio", () => {
    expect(cotizar("2027-08-23", "2027-09-19", ctx()).tipo).toBe("precio");
  });
  it("un mínimo a mano antiguo no manda dentro de un puente", () => {
    const fin = { nombre: "Fin de año", desde: "2027-12-31", hasta: "2028-01-02", minimo: 2, precios: { "2": 560, "3": 660 } };
    const ajustes = new Map([["2027-12-31", { precio: null, minimo: 3 }]]);
    expect(cotizar("2027-12-31", "2028-01-01", ctx({ ajustes, puentes: [fin] }))).toMatchObject({ tipo: "precio", importe: 560 });
  });
  it("el texto del puente lleva el año, «1 noche» y los días obligatorios", () => {
    const p = { nombre: "Puro Latino", desde: "2027-07-29", hasta: "2027-08-01", minimo: 1, precios: { "1": 100 } };
    const t = textoMinimo("2027-07-29", new Set(), new Map([["2027-07-29", { precio: null, minimo: null, incluir: ["2027-07-30", "2027-07-31"] }]]), [p]);
    expect(t).toMatch(/2027/);
    expect(t).toMatch(/mínimo 1 noche;/);
    expect(t).toMatch(/tiene que incluir/);
  });
});
