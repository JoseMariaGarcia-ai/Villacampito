import { describe, expect, it } from "vitest";
import {
  rangoEstancia,
  consultarFechas,
  textoCalendario,
  confirmoEsteResumen,
  faltaEnElResumen,
  clienteConfirma,
  seccionReservasCliente,
  quitarEnlacesDePago,
  PREFIJO_PROPIETARIO,
  datosCrearReserva,
  conPresentacion,
  sinSaludoInicial,
  INSTRUCCIONES_AGENTE,
  PRESENTACION,
} from "./agenteReservas";
import { corregirPrompt } from "./promptAgente";
import { cotizar } from "../shared/tarifas";

const ctx = (extra: Record<string, unknown> = {}) => ({
  ocupados: new Set<string>(),
  especiales: new Set<string>(),
  primerDiaReservable: "2026-01-01",
  ...extra,
});

describe("FlavIA: fechas de la estancia", () => {
  it("la salida es el día siguiente a la última noche", () => {
    expect(rangoEstancia("2026-02-03", "2026-02-05")).toEqual({ primero: "2026-02-03", ultimo: "2026-02-04" });
  });
  it("salida igual o anterior a la entrada es un error", () => {
    expect(rangoEstancia("2026-02-03", "2026-02-03")).toHaveProperty("error");
    expect(rangoEstancia("2026-02-03", "2026-02-01")).toHaveProperty("error");
    expect(rangoEstancia("3/2/2026", "2026-02-05")).toHaveProperty("error");
  });
});

describe("FlavIA: consultar_fechas da lo mismo que la web", () => {
  it("un día entre semana en temporada baja", () => {
    const t = consultarFechas({ dia_entrada: "2026-02-03", dia_salida: "2026-02-04" }, ctx());
    expect(t).toContain("SE PUEDE RESERVAR");
    expect(t).toContain("250 €");
    expect(t).toContain("a las 14:00");
    expect(t).toContain("a las 10:00");
  });
  it("coincide con cotizar en varios casos", () => {
    for (const [e, s] of [["2026-02-03", "2026-02-06"], ["2026-07-10", "2026-07-12"], ["2026-08-03", "2026-08-10"]]) {
      const c = cotizar(e, (() => { const d = new Date(s + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })(), ctx());
      const t = consultarFechas({ dia_entrada: e, dia_salida: s }, ctx());
      if (c.tipo === "precio") expect(t).toContain("SE PUEDE RESERVAR");
      else expect(t).not.toContain("SE PUEDE RESERVAR");
    }
  });
  it("un día ocupado lo dice", () => {
    const t = consultarFechas({ dia_entrada: "2026-02-03", dia_salida: "2026-02-05" }, ctx({ ocupados: new Set(["2026-02-04"]) }));
    expect(t).toContain("NO SE PUEDE RESERVAR");
    expect(t).toContain("Días ocupados");
  });
  it("agosto suelto no se puede y da la regla", () => {
    const t = consultarFechas({ dia_entrada: "2026-08-05", dia_salida: "2026-08-06" }, ctx());
    expect(t).not.toContain("SE PUEDE RESERVAR.");
  });
});

describe("FlavIA: ver_calendario", () => {
  it("marca ocupados y libres", () => {
    const t = textoCalendario("2026-02-02", "2026-02-04", ctx({ ocupados: new Set(["2026-02-03"]) }));
    expect(t).toMatch(/martes 3 de febrero de 2026: OCUPADO/);
    expect(t).toMatch(/lunes 2 de febrero de 2026: libre/);
  });
  it("no enseña días anteriores al primer día reservable", () => {
    const t = textoCalendario("2026-01-01", "2026-01-03", ctx({ primerDiaReservable: "2026-01-03" }));
    expect(t).not.toContain("1 de enero");
    expect(t).toContain("3 de enero");
  });
  it("recorta a 45 días", () => {
    const t = textoCalendario("2026-02-01", "2026-06-01", ctx());
    expect(t.split("\n").filter((l) => l.startsWith("- ")).length).toBe(45);
  });
});

describe("FlavIA: freno de crear_reserva", () => {
  const d = { primerDia: "2026-07-10", ultimoDia: "2026-07-11", importe: 1550 };
  const resumen = {
    role: "assistant" as const,
    content: "Resumen: entrada el viernes 10 de julio a las 14:00 y salida el domingo 12 a las 10:00, 6 personas, 1.550 €. La reserva es firme y no hay devolución. Normas: https://villacampito.com/#normas ¿Lo confirmas?",
  };
  it("vale un sí justo después del resumen de esta reserva", () => {
    expect(confirmoEsteResumen([{ role: "user", content: "hola" }, resumen, { role: "user", content: "Sí" }], d)).toBe(true);
    // «reembolsable» también vale
    const r2 = { ...resumen, content: resumen.content.replace("no hay devolución", "no es reembolsable") };
    expect(confirmoEsteResumen([r2, { role: "user", content: "vale" }], d)).toBe(true);
  });
  it("sin resumen, sin respuesta o con otras fechas o importe no vale", () => {
    expect(confirmoEsteResumen([{ role: "user", content: "quiero reservar" }], d)).toBe(false);
    expect(confirmoEsteResumen([{ role: "user", content: "hola" }, resumen], d)).toBe(false);
    expect(confirmoEsteResumen([resumen, { role: "user", content: "mejor el siguiente" }], { ...d, primerDia: "2026-07-17", ultimoDia: "2026-07-18" })).toBe(false);
    expect(confirmoEsteResumen([resumen, { role: "user", content: "sí" }], { ...d, importe: 1500 })).toBe(false);
  });
  it("el resumen tiene que ser el último mensaje de la asistente", () => {
    const enlace = { role: "assistant" as const, content: "Listo.\n\n💳 Enlace de pago (1.550 €, válido 30 minutos):\nhttps://checkout.stripe.com/c/pay/x" };
    expect(confirmoEsteResumen([resumen, { role: "user", content: "sí" }, enlace, { role: "user", content: "gracias" }], d)).toBe(false);
  });
  it("un mensaje del propietario no cuenta como resumen", () => {
    const dueño = { role: "assistant" as const, content: PREFIJO_PROPIETARIO + resumen.content };
    expect(confirmoEsteResumen([dueño, { role: "user", content: "sí" }], d)).toBe(false);
  });
  it("valida los datos y usa el teléfono de la conversación", () => {
    const base = { dia_entrada: "2026-02-03", dia_salida: "2026-02-05", nombre: "Ana López", correo: "ana@ejemplo.com", personas: 4, importe: 400 };
    expect(datosCrearReserva(base, "34600111222")).toMatchObject({ primerDia: "2026-02-03", ultimoDia: "2026-02-04", telefono: "34600111222", importeVisto: 400 });
    expect(datosCrearReserva({ ...base, personas: 9 }, "34600111222")).toHaveProperty("error");
    expect(datosCrearReserva({ ...base, correo: "ana" }, "34600111222")).toHaveProperty("error");
    expect(datosCrearReserva(base, null)).toHaveProperty("error");
    expect(datosCrearReserva({ ...base, telefono: "600 111 222" }, null)).toMatchObject({ telefono: expect.stringContaining("600111222") });
  });
});

describe("FlavIA: presentación como asistente virtual", () => {
  it("nunca se come la respuesta", () => {
    expect(conPresentacion("Hola, ¿en qué fechas quieres venir?")).toBe(`${PRESENTACION} ¿En qué fechas quieres venir?`);
    expect(conPresentacion("Hola Ana, el finde del 10 está libre.")).toBe(`${PRESENTACION} El finde del 10 está libre.`);
    expect(conPresentacion("Hola Ana, sí: tenemos piscina y barbacoa")).toBe(`${PRESENTACION} Sí: tenemos piscina y barbacoa`);
    expect(conPresentacion("Hola Ana 😊 Sí, tenemos piscina. ¿Qué fechas?")).toBe(`${PRESENTACION} Sí, tenemos piscina. ¿Qué fechas?`);
    expect(conPresentacion("Hola, Sí, está libre.")).toBe(`${PRESENTACION} Sí, está libre.`);
  });
  it("se presenta y quita el saludo del modelo", () => {
    expect(conPresentacion("¡Hola, Ana! 😊 Claro, te cuento.")).toBe(`${PRESENTACION} Claro, te cuento.`);
    expect(conPresentacion("Buenas tardes. El precio es 250 €.")).toBe(`${PRESENTACION} El precio es 250 €.`);
    expect(conPresentacion("El precio es 250 €.")).toBe(`${PRESENTACION} El precio es 250 €.`);
  });
  it("no quita palabras que solo empiezan como un saludo", () => {
    expect(sinSaludoInicial("Holanda no, El Puerto.")).toBe("Holanda no, El Puerto.");
  });
  it("no repite la presentación si ya la dice", () => {
    const yaPresentada = "Soy FlavIA, la asistente virtual de Villa Campito. Dime.";
    expect(conPresentacion(yaPresentada)).toBe(yaPresentada);
    // Con el nombre pero sin decir que es una asistente virtual, se presenta (ley).
    expect(conPresentacion("Claro, FlavIA te ayuda.")).toContain("asistente virtual");
  });
  it("las instrucciones dicen que es asistente virtual y dan la web", () => {
    expect(INSTRUCCIONES_AGENTE).toContain("asistente virtual");
    expect(INSTRUCCIONES_AGENTE).toContain("https://villacampito.com/#reservar");
    expect(PRESENTACION).toContain("asistente virtual de Villa Campito");
  });
});

describe("FlavIA: prompt guardado puesto al día", () => {
  it("cambia los párrafos antiguos que impedían reservar", () => {
    const viejo = `Eres el asistente virtual de Villa Campito, una villa.\nCuando un cliente quiera reservar: pídele fechas y número de personas, indícale la tarifa correspondiente según la base de conocimientos si puedes, y luego dile textualmente algo como "Le paso tu solicitud a mi compañero y te escribe lo antes posible para confirmar la reserva". No confirmes ni bloquees reservas tú mismo.`;
    const { texto, aplicados } = corregirPrompt(viejo);
    expect(aplicados).toBe(2);
    expect(texto).toContain("FlavIA");
    expect(texto).not.toContain("No confirmes ni bloquees");
    expect(corregirPrompt(texto).aplicados).toBe(0);
  });
});

describe("FlavIA: reservas del cliente y enlaces", () => {
  it("enseña los pagos en curso y las pagadas", () => {
    const t = seccionReservasCliente([
      { localizador: "VC-0007", estado: "pagada", entrada: "2026-07-10", salida: "2026-07-12", personas: 6, importe: 1550 },
      { localizador: "VC-0008", estado: "pendiente", entrada: "2026-08-03", salida: "2026-08-10", personas: null, importe: 3500 },
    ]);
    expect(t).toContain("VC-0007: PAGADA");
    expect(t).toContain("VC-0008: PAGO EN CURSO");
    expect(seccionReservasCliente([])).toContain("No tiene pagos en curso");
  });
  it("quita los enlaces de pago que escriba el modelo", () => {
    expect(quitarEnlacesDePago("Aquí tienes: https://checkout.stripe.com/c/pay/cs_123#abc\nGracias")).toBe("Aquí tienes:\nGracias");
  });
});

describe("FlavIA: el freno acepta los resúmenes reales", () => {
  const condiciones = "La reserva es firme y no hay devolución. Normas: https://villacampito.com/#normas";
  const conSi = (texto: string) => [{ role: "assistant" as const, content: texto }, { role: "user" as const, content: "sí" }];
  const julio = { primerDia: "2027-07-05", ultimoDia: "2027-07-07", importe: 1550 };
  it("días con cero delante y fechas numéricas", () => {
    expect(confirmoEsteResumen(conSi(`Entrada 05/07 a las 14:00, salida 08/07 a las 10:00, 1550€. ${condiciones}`), julio)).toBe(true);
    expect(confirmoEsteResumen(conSi(`Del lunes 05 de julio al jueves 8 de julio: 1.550,00 €. ${condiciones}`), julio)).toBe(true);
    expect(confirmoEsteResumen(conSi(`Entrada 2027-07-05, salida 2027-07-08, 1 550 €. ${condiciones}`), julio)).toBe(true);
  });
  it("anunciar el enlace de pago en el resumen no lo invalida", () => {
    expect(confirmoEsteResumen(conSi(`Del 5 al 8 de julio, 1.550 €. ${condiciones} ¿Lo confirmas? Si me dices que sí te mando el enlace de pago.`), julio)).toBe(true);
  });
  it("«no se devuelve» y decimales", () => {
    const d = { ...julio, importe: 1237.5 };
    expect(confirmoEsteResumen(conSi(`Del 5 al 8 de julio, 1.237,5 €. Una vez reservada no se devuelve el importe. Normas: https://villacampito.com/#normas`), d)).toBe(true);
  });
  it("otro mes, o solo las horas, no valen", () => {
    expect(confirmoEsteResumen(conSi(`Del 5 al 8 de agosto, 1.550 €. ${condiciones}`), julio)).toBe(false);
    const d14 = { primerDia: "2027-07-14", ultimoDia: "2027-07-15", importe: 900 };
    expect(confirmoEsteResumen(conSi(`Entrada el miércoles a las 14:00 y salida el viernes a las 10:00 de julio, 900 €. ${condiciones}`), { ...d14, ultimoDia: "2027-07-09" })).toBe(false);
  });
  it("explica lo que falta", () => {
    expect(faltaEnElResumen(conSi(`Del 5 al 8 de julio. ${condiciones}`), julio)).toMatch(/importe exacto/);
  });
});

describe("FlavIA: bordes de la presentación", () => {
  it("nombres compuestos y frases que no son un nombre", () => {
    expect(conPresentacion("Hola, María José, el precio es 250 €.")).toBe(`${PRESENTACION} El precio es 250 €.`);
    expect(conPresentacion("Hola, Mañana te digo el precio.")).toBe(`${PRESENTACION} Mañana te digo el precio.`);
    expect(conPresentacion("Hola, Villa Campito tiene piscina.")).toBe(`${PRESENTACION} Villa Campito tiene piscina.`);
    expect(conPresentacion("¡Hola de nuevo! Te cuento.")).toBe(`${PRESENTACION} Te cuento.`);
  });
});

describe("FlavIA: el cliente tiene que confirmar el resumen", () => {
  const condiciones = "La reserva es firme y no hay devolución. Normas: https://villacampito.com/#normas";
  const julio = { primerDia: "2027-07-05", ultimoDia: "2027-07-07", importe: 1550 };
  const resumen = `Del 5 al 8 de julio, 4 personas, 1.550 €. ${condiciones} ¿Lo confirmas?`;
  const con = (respuesta: string) => [{ role: "assistant" as const, content: resumen }, { role: "user" as const, content: respuesta }];
  it("un sí claro vale", () => {
    for (const r of ["sí", "Sí, adelante", "vale", "ok", "perfecto, resérvala", "👍", "Sí, ¿cómo pago?"]) {
      expect(confirmoEsteResumen(con(r), julio), r).toBe(true);
    }
  });
  it("dudas, negativas o cambios no valen", () => {
    for (const r of ["No, déjalo, me lo pienso", "sí pero cambia a 6 personas", "¿y si es del 6?", "vale, luego te digo", "espera"]) {
      expect(confirmoEsteResumen(con(r), julio), r).toBe(false);
    }
  });
  it("personas distintas o un día tomado por precio no valen", () => {
    expect(faltaEnElResumen(con("sí"), { ...julio, personas: 6 })).toMatch(/personas/);
    const sinEuros = `Del 5 al 8 de julio. Total 1550. ${condiciones}`;
    expect(confirmoEsteResumen([{ role: "assistant", content: sinEuros }, { role: "user", content: "sí" }], julio)).toBe(false);
  });
});

describe("FlavIA: casos de la segunda revisión", () => {
  const condiciones = "La reserva es firme y no hay devolución. Normas: https://villacampito.com/#normas";
  const julio = { primerDia: "2027-07-05", ultimoDia: "2027-07-07", importe: 1550, personas: 6 };
  const con = (resumen: string, respuesta = "sí") => [
    { role: "assistant" as const, content: resumen },
    { role: "user" as const, content: respuesta },
  ];
  it("sí con frases que llevan un «no» y otras formas de aceptar", () => {
    for (const r of ["Sí, no hay problema", "Sí, lo confirmo. No tengo dudas", "Quiero reservar", "sip", "sí, mi correo es juan.no@gmail.com"]) {
      expect(clienteConfirma(r), r).toBe(true);
    }
  });
  it("condiciones o pegas no valen", () => {
    for (const r of ["Si me dejas pagar la mitad ahora, vale", "si puedo llevar al perro la confirmo", "vale pero somos 5"]) {
      expect(clienteConfirma(r), r).toBe(false);
    }
  });
  it("adultos y niños suman las personas, y la negrita no estorba", () => {
    expect(confirmoEsteResumen(con(`Del 5 al 8 de julio, 4 adultos y 2 niños, *1.550* €. ${condiciones}`), julio)).toBe(true);
    expect(confirmoEsteResumen(con(`Del 5 al 8 de julio, 4 adultos y 2 niños (6 personas), 1.550 €. ${condiciones}`), julio)).toBe(true);
    expect(faltaEnElResumen(con(`Del 5 al 8 de julio, 5 personas, 1.550 €. ${condiciones}`), julio)).toMatch(/personas/);
  });
});
