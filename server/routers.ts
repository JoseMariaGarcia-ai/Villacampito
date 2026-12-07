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
      return { dates };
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

  whatsapp: whatsappRouter,
});

export type AppRouter = typeof appRouter;
