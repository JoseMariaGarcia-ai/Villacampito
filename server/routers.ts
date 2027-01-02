import { systemRouter } from "./_core/systemRouter";
import { whatsappRouter } from "./whatsapp.router";
import { publicProcedure, router, exigirAdmin } from "./_core/trpc";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  getAllOccupiedDates, addOccupiedDates, removeOccupiedDates,
  getAllOffers, getActiveOffer, createOffer, updateOffer, toggleOfferActive, deleteOffer,
  getAllClients, createClient, deleteClient,
} from "./db";
import { normalizarTelefono } from "./whatsappUtil";
import {
  ErrorReserva,
  disponibilidad,
  crearReservaYPago,
  estadoReservaPublica,
  cancelarReservaPendiente,
  listarReservas,
  anularReservaPanel,
  reenviarAviso,
  reenviarConfirmacionCliente,
  listarFechasEspeciales,
  marcarFechasEspeciales,
  quitarFechasEspeciales,
  listarAjustes,
  guardarAjustes,
  quitarAjustes,
} from "./reservas";

/** Procedure that requires admin password in input */
/** «AAAA-MM-DD» que sea una fecha real (no 2026-02-30). */
const fechaValida = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((f) => {
    const [a, m, d] = f.split("-").map(Number);
    const fecha = new Date(Date.UTC(a, m - 1, d));
    return fecha.getUTCFullYear() === a && fecha.getUTCMonth() === m - 1 && fecha.getUTCDate() === d;
  }, "Fecha no válida");

/** Imagen subida a la web (/uploads/…) o a su almacén (https://…). */
const urlImagen = z
  .string()
  .max(500)
  .regex(/^(\/uploads\/|https:\/\/)[^\s"'<>]+$/, "Imagen no válida");

/** Convierte los errores de las reservas en errores de tRPC con su mensaje. */
async function conErroresDeReserva<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ErrorReserva) throw new TRPCError({ code: err.codigo, message: err.message });
    throw err;
  }
}

/** Como mucho 6 intentos de reserva por conexión y hora (que nadie aparte todo el calendario). */
const reservasPorIp = new Map<string, number[]>();
function limitarReservasPorIp(ip: string | undefined) {
  const clave = ip || "desconocida";
  const ahora = Date.now();
  const recientes = (reservasPorIp.get(clave) ?? []).filter((t) => ahora - t < 60 * 60_000);
  if (recientes.length >= 6) {
    reservasPorIp.set(clave, recientes);
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Demasiados intentos. Escríbenos por WhatsApp y te ayudamos." });
  }
  // Se apunta al entrar, antes de nada (así frena también las ráfagas a la vez).
  recientes.push(ahora);
  reservasPorIp.set(clave, recientes);
  if (reservasPorIp.size > 5000) reservasPorIp.clear();
}

function devolverIntentoPorIp(ip: string | undefined) {
  const lista = reservasPorIp.get(ip || "desconocida");
  if (lista?.length) lista.pop();
}

const adminProcedure = publicProcedure
  .input(z.object({ password: z.string() }))
  .use(({ input, ctx, next }) => {
    exigirAdmin(input.password, ctx);
    return next();
  });

export const appRouter = router({
  system: systemRouter,

  calendar: router({
    /** Public: get all occupied dates */
    getOccupiedDates: publicProcedure.query(async () => {
      const dates = await getAllOccupiedDates();
      // Días que ocupa Booking (sincronización por iCal): se ven en el panel, pero no se liberan desde aquí.
      const { diasDeBooking } = await import("./reservas");
      const [booking, vrbo] = await Promise.all([diasDeBooking("booking"), diasDeBooking("vrbo")]);
      return { dates, booking, vrbo };
    }),

    /** Admin: verify password */
    verifyPassword: publicProcedure
      .input(z.object({ password: z.string() }))
      .mutation(({ input, ctx }) => {
        exigirAdmin(input.password, ctx);
        return { success: true };
      }),

    /** Admin: add occupied dates */
    addDates: adminProcedure
      .input(z.object({
        dates: z.array(fechaValida).max(400),
      }))
      .mutation(async ({ input }) => {
        const added = await addOccupiedDates(input.dates);
        return { added, total: (await getAllOccupiedDates()).length };
      }),

    /** Admin: remove occupied dates */
    removeDates: adminProcedure
      .input(z.object({
        dates: z.array(fechaValida).max(400),
      }))
      .mutation(async ({ input }) => {
        const removed = await removeOccupiedDates(input.dates);
        return { removed, total: (await getAllOccupiedDates()).length };
      }),
  }),

  offers: router({
    /** Public: get the currently active offer (for popup) */
    getActive: publicProcedure.query(async () => {
      const offer = await getActiveOffer();
      return { offer };
    }),

    /** Admin: get all offers */
    getAll: adminProcedure.query(async () => {
      const items = await getAllOffers();
      return { offers: items };
    }),

    /** Admin: create a new offer */
    create: adminProcedure
      .input(z.object({
        title: z.string().trim().min(1, "El título es obligatorio").max(200, "El título admite 200 caracteres como máximo"),
        description: z.string().trim().min(1, "La descripción es obligatoria").max(5000),
        discount: z.string().trim().max(100, "El descuento admite 100 caracteres como máximo").optional(),
        imageUrl: urlImagen.optional(),
      }))
      .mutation(async ({ input }) => {
        const offer = await createOffer({
          title: input.title,
          description: input.description,
          discount: input.discount,
          imageUrl: input.imageUrl,
        });
        return { offer };
      }),

    /** Admin: update an existing offer */
    update: adminProcedure
      .input(z.object({
        id: z.number(),
        title: z.string().trim().min(1).max(200, "El título admite 200 caracteres como máximo").optional(),
        description: z.string().trim().min(1).max(5000).optional(),
        // null o vacío = quitar el descuento
        discount: z.string().trim().max(100, "El descuento admite 100 caracteres como máximo").nullable().optional(),
        imageUrl: urlImagen.nullable().optional(),
      }))
      .mutation(async ({ input }) => {
        const offer = await updateOffer(input.id, {
          title: input.title,
          description: input.description,
          discount: input.discount,
          imageUrl: input.imageUrl,
        });
        return { offer };
      }),

    /** Admin: toggle offer active/inactive */
    toggleActive: adminProcedure
      .input(z.object({
        id: z.number(),
        active: z.boolean(),
      }))
      .mutation(async ({ input }) => {
        const offer = await toggleOfferActive(input.id, input.active);
        return { offer };
      }),

    /** Admin: delete an offer */
    delete: adminProcedure
      .input(z.object({
        id: z.number(),
      }))
      .mutation(async ({ input }) => {
        const deleted = await deleteOffer(input.id);
        return { deleted };
      }),
  }),

  clients: router({
    /** Admin: list clients, optionally filtered by name or phone */
    getAll: adminProcedure
      .input(z.object({ password: z.string(), search: z.string().optional() }))
      .query(async ({ input }) => {
        const items = await getAllClients(input.search);
        return { clients: items };
      }),

    /** Admin: add a new client */
    create: adminProcedure
      .input(z.object({
        name: z.string().trim().min(1, "El nombre es obligatorio").max(200),
        phone: z.string().min(1, "El teléfono es obligatorio").max(40),
      }))
      .mutation(async ({ input }) => {
        const phone = normalizarTelefono(input.phone);
        if (!phone) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Teléfono no válido (ej.: 640 723 374 o +34 640 723 374)" });
        }
        const client = await createClient({ name: input.name, phone });
        return { client };
      }),

    /** Admin: delete a client */
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const deleted = await deleteClient(input.id);
        return { deleted };
      }),
  }),

  reservas: router({
    /** Público: días ocupados, fechas especiales y si el pago online está activo. */
    disponibilidad: publicProcedure.query(() => disponibilidad()),

    /** Público: crea la reserva y devuelve la dirección de pago de Stripe. */
    crear: publicProcedure
      .input(
        z.object({
          primerDia: fechaValida,
          ultimoDia: fechaValida,
          nombre: z.string().trim().min(2, "Escribe tu nombre").max(200),
          telefono: z.string().trim().min(6, "Escribe tu teléfono").max(40),
          email: z.string().trim().email("Escribe un correo válido").max(200),
          personas: z.number({ message: "Elige cuántas personas sois" }).int().min(1).max(8, "Máximo 8 personas"),
          aceptaNormas: z.boolean().refine((v) => v === true, "Tienes que aceptar las normas de la casa"),
          importeVisto: z.number().min(0).max(100_000),
          codigoAnterior: z.string().regex(/^[0-9a-f]{32}$/).nullish(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        limitarReservasPorIp(ctx.req.ip);
        try {
          return await conErroresDeReserva(() => crearReservaYPago({ ...input }));
        } catch (err) {
          // Un error de datos no gasta intento: se rechaza antes de tocar nada.
          // Un conflicto sí lo gasta (no se puede probar sin límite).
          if (err instanceof TRPCError && err.code === "BAD_REQUEST") {
            devolverIntentoPorIp(ctx.req.ip);
          }
          throw err;
        }
      }),

    /** Público: estado de una reserva (página de vuelta del pago). */
    estado: publicProcedure
      .input(z.object({ codigo: z.string().regex(/^[0-9a-f]{32}$/), sessionId: z.string().max(255).optional() }))
      .query(({ input }) => conErroresDeReserva(() => estadoReservaPublica(input.codigo, input.sessionId))),

    /** Público: el cliente vuelve sin pagar. */
    cancelar: publicProcedure
      .input(z.object({ codigo: z.string().regex(/^[0-9a-f]{32}$/) }))
      .mutation(async ({ input }) => {
        await cancelarReservaPendiente(input.codigo);
        return { ok: true };
      }),

    /** Panel: reservas recientes. */
    listar: adminProcedure.query(async () => ({ reservas: await listarReservas() })),

    /** Panel: anular una reserva y liberar sus días. */
    anular: adminProcedure
      .input(z.object({ id: z.number().int() }))
      .mutation(async ({ input }) => {
        await conErroresDeReserva(() => anularReservaPanel(input.id));
        return { ok: true };
      }),

    /** Panel: volver a mandar el aviso de una reserva. */
    reenviarAviso: adminProcedure
      .input(z.object({ id: z.number().int() }))
      .mutation(({ input }) => conErroresDeReserva(() => reenviarAviso(input.id))),

    /** Panel: fechas con precio especial (se consultan, no se reservan online). */
    reenviarConfirmacion: adminProcedure
      .input(z.object({ id: z.number().int() }))
      .mutation(({ input }) => conErroresDeReserva(() => reenviarConfirmacionCliente(input.id))),

    especiales: adminProcedure.query(async () => ({ fechas: await listarFechasEspeciales() })),

    marcarEspeciales: adminProcedure
      .input(z.object({ fechas: z.array(fechaValida).min(1).max(400), motivo: z.string().trim().max(100).optional() }))
      .mutation(async ({ input }) => {
        await marcarFechasEspeciales(input.fechas, input.motivo || null);
        return { ok: true, total: input.fechas.length };
      }),

    ajustes: adminProcedure.query(async () => ({ ajustes: await listarAjustes() })),

    guardarAjustes: adminProcedure
      .input(
        z.object({
          fechas: z.array(fechaValida).min(1).max(400),
          precio: z.number().int().min(1).max(50_000).nullable().optional(),
          minimo: z.number().int().min(1).max(7).nullable().optional(),
          incluir: z.array(fechaValida).max(14).nullable().optional(),
        })
      )
      .mutation(async ({ input }) => {
        // Los días obligatorios tienen que estar cerca (como mucho 6 días antes o después de cada día).
        if (input.incluir?.length) {
          const dist = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
          const lejos = input.incluir.find((o) => input.fechas.some((f) => dist(o, f) > 6));
          if (lejos) throw new TRPCError({ code: "BAD_REQUEST", message: `El día ${lejos} está a más de 6 días de los seleccionados: revisa los días que tiene que incluir.` });
        }
        await guardarAjustes(input.fechas, input.precio, input.minimo, input.incluir);
        return { ok: true, total: input.fechas.length };
      }),

    contabilidad: adminProcedure.input(z.object({ anio: z.number().int().min(2020).max(2100) })).query(async ({ input }) => {
      const { resumenAnio, pendientesDeApuntar } = await import("./contabilidad");
      const [resumen, anterior, pendientes] = await Promise.all([resumenAnio(input.anio), resumenAnio(input.anio - 1), pendientesDeApuntar()]);
      return { ...resumen, anterior: { total: anterior.total, meses: anterior.meses.map((m) => m.importe), reservas: anterior.reservas }, pendientes };
    }),

    contabilidadLineas: adminProcedure.input(z.object({ desde: fechaValida, hasta: fechaValida })).query(async ({ input }) => {
      const { lineasContabilidad } = await import("./contabilidad");
      return { lineas: await lineasContabilidad(input.desde, input.hasta) };
    }),

    guardarApunte: adminProcedure
      .input(
        z.object({
          id: z.number().int().positive().optional(),
          nombre: z.string().trim().min(1).max(200),
          telefono: z.string().trim().max(30).nullable().optional(),
          importe: z.number().min(0).max(1_000_000),
          canal: z.enum(["booking", "airbnb", "vrbo", "directo", "otro", "propio"]),
          bizum: z.number().min(0).max(1_000_000).nullable().optional(),
          efectivo: z.number().min(0).max(1_000_000).nullable().optional(),
          mesContable: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).nullable().optional(),
          entrada: fechaValida,
          salida: fechaValida.nullable().optional(),
          notas: z.string().trim().max(300).nullable().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { crearApunte, editarApunte } = await import("./contabilidad");
        const { id, password: _p, ...datos } = input as typeof input & { password?: string };
        const error = id ? await editarApunte(id, datos) : await crearApunte(datos);
        if (error) throw new TRPCError({ code: "BAD_REQUEST", message: error });
        return { ok: true };
      }),

    borrarApunte: adminProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ input }) => {
      const { borrarApunte } = await import("./contabilidad");
      await borrarApunte(input.id);
      return { ok: true };
    }),

    puentes: adminProcedure.query(async () => {
      const { listarPuentes } = await import("./reservas");
      return { puentes: await listarPuentes() };
    }),

    guardarPuente: adminProcedure
      .input(
        z.object({
          id: z.number().int().positive().optional(),
          nombre: z.string().trim().min(1).max(100),
          desde: fechaValida,
          hasta: fechaValida,
          minimo: z.number().int().min(1).max(14),
          precios: z.record(z.string().regex(/^\d{1,2}$/), z.number().int().min(1).max(100_000)),
        })
      )
      .mutation(async ({ input }) => {
        const { guardarPuente } = await import("./reservas");
        const error = await guardarPuente(input);
        if (error) throw new TRPCError({ code: "BAD_REQUEST", message: error });
        return { ok: true };
      }),

    borrarPuente: adminProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ input }) => {
      const { borrarPuente } = await import("./reservas");
      await borrarPuente(input.id);
      return { ok: true };
    }),

    quitarAjustes: adminProcedure
      .input(z.object({ fechas: z.array(fechaValida).min(1).max(400) }))
      .mutation(async ({ input }) => {
        await quitarAjustes(input.fechas);
        return { ok: true };
      }),

    quitarEspeciales: adminProcedure
      .input(z.object({ fechas: z.array(fechaValida).min(1).max(400) }))
      .mutation(async ({ input }) => {
        await quitarFechasEspeciales(input.fechas);
        return { ok: true, total: input.fechas.length };
      }),

    /** Panel: estado de la sincronización con Booking. */
    sincronizacion: adminProcedure
      .input(z.object({ canal: z.enum(["booking", "vrbo"]).default("booking") }))
      .query(async ({ input }) => {
        const { estadoSincronizacion } = await import("./sincronizacionBooking");
        return estadoSincronizacion(input.canal);
      }),

    /** Panel: guardar (o quitar) la dirección del calendario de Booking. */
    guardarBooking: adminProcedure
      .input(z.object({ url: z.string().trim().max(1000).nullable(), canal: z.enum(["booking", "vrbo"]).default("booking") }))
      .mutation(async ({ input }) => {
        const { guardarUrlCanal } = await import("./sincronizacionBooking");
        const r = await guardarUrlCanal(input.canal, input.url ? input.url : null);
        if (!r.ok) throw new TRPCError({ code: "BAD_REQUEST", message: r.error ?? "No se ha podido guardar" });
        return { ok: true };
      }),

    /** Panel: leer ya el calendario de Booking. */
    sincronizarBooking: adminProcedure
      .input(z.object({ canal: z.enum(["booking", "vrbo"]).default("booking") }))
      .mutation(async ({ input }) => {
      const { sincronizarCanal } = await import("./sincronizacionBooking");
      const r = await sincronizarCanal(input.canal);
      if (!r.ok) throw new TRPCError({ code: "BAD_REQUEST", message: r.error ?? "No se ha podido leer el calendario" });
      return { ok: true, dias: r.dias ?? 0, aviso: r.aviso ?? null };
    }),

    /** Panel: correo de prueba al dueño y a info@villacampito.com (comprueba Resend y la recepción). */
    probarCorreo: adminProcedure.mutation(async () => {
      const { enviarCorreoAviso, enviarCorreo } = await import("./avisosReserva");
      const lineas = [
        "Esto es un correo de prueba de la web de Villa Campito.",
        "Si te llega, los avisos de reserva y los vales para los clientes ya salen bien.",
      ];
      const aviso = await enviarCorreoAviso("Prueba de correo · Villa Campito", lineas);
      const info = await enviarCorreo({
        para: ["info@villacampito.com"],
        asunto: "Prueba de recepción en info@villacampito.com",
        texto: "Si este correo te llega a tu buzón, lo que escriban los clientes a info@villacampito.com te llegará también.",
        html: "<p>Si este correo te llega a tu buzón, lo que escriban los clientes a info@villacampito.com te llegará también.</p>",
      });
      return { aviso, info };
    }),

    /** Panel: estado de la cuenta de Stripe y del aviso de pago. */
    estadoStripe: adminProcedure.query(async () => {
      const { estadoStripe } = await import("./stripeAjustes");
      return estadoStripe();
    }),

    /** Panel: crear en Stripe el aviso de pago de la web (guarda su secreto). */
    crearWebhookStripe: adminProcedure.mutation(async () => {
      const { crearWebhookStripe } = await import("./stripeAjustes");
      const r = await crearWebhookStripe();
      if (!r.ok) throw new TRPCError({ code: "BAD_REQUEST", message: r.error ?? "No se ha podido crear el aviso" });
      return r;
    }),

    /** Soporte: antes de conectar Booking, olvidar que ya pidió el calendario de la web. */
    olvidarPeticionesBooking: adminProcedure.mutation(async () => {
      const { olvidarPeticionesDeBooking } = await import("./sincronizacionBooking");
      const r = await olvidarPeticionesDeBooking();
      if (!r.ok) throw new TRPCError({ code: "BAD_REQUEST", message: r.error ?? "No se ha podido" });
      return { ok: true };
    }),

    /** Panel: quedarse como cierres propios los días cerrados a mano que también tenía Booking. */
    mantenerCopiasBooking: adminProcedure.mutation(async () => {
      const { mantenerCopiasCerradas } = await import("./sincronizacionBooking");
      return { ok: true, dias: await mantenerCopiasCerradas() };
    }),
  }),

  whatsapp: whatsappRouter,
});

export type AppRouter = typeof appRouter;
