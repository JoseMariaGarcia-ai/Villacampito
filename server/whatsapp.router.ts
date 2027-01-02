// server/whatsapp.router.ts
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, publicProcedure, exigirAdmin } from "./_core/trpc";
import {
  getAllConversations,
  getMessages,
  saveMessage,
  markConversationRead,
  setConversationAi,
  getVillaPrompt,
  setVillaPrompt,
  getVillaKnowledge,
  setVillaKnowledge,
  getAiGlobalEnabled,
  setAiGlobalEnabled,
  createCampaign,
  getAllCampaigns,
  getCampaignRecipients,
  changeCampaignStatus,
  cancelCampaign,
  pauseConversationAi,
  clearConversationAiPause,
  updateConversationPreview,
} from "./whatsapp.db";
import { MINUTOS_PAUSA_HUMANA } from "./pausaHumana";
import { getAllClients } from "./db";
import { sendManualMessage, sendTestMessage, estadoCanal } from "./whatsapp.service";

const adminProcedure = publicProcedure
  .input(z.object({ password: z.string() }).passthrough())
  .use(({ input, ctx, next }) => {
    exigirAdmin((input as any).password, ctx);
    return next();
  });

export const whatsappRouter = router({
  /** API oficial de Meta: estado de la conexión. */
  metaEstado: adminProcedure.query(async () => {
    const { estadoMeta } = await import("./whatsappMeta");
    return estadoMeta();
  }),
  /** API oficial: final del registro integrado (el código y los identificadores que da Meta). */
  metaCompletarRegistro: adminProcedure
    .input(z.object({ code: z.string().min(10).max(2000), wabaId: z.string().max(30).nullish(), telefonoId: z.string().max(30).nullish() }))
    .mutation(async ({ input }) => {
      const { completarRegistro } = await import("./whatsappMeta");
      const r = await completarRegistro(input);
      if (!r.ok) throw new TRPCError({ code: "BAD_REQUEST", message: r.error ?? "No se ha podido conectar" });
      return r;
    }),
  /** API oficial: activar o desactivar el envío y la recepción por la API oficial. */
  metaActivar: adminProcedure.input(z.object({ activo: z.boolean() })).mutation(async ({ input }) => {
    const { activarMeta, estadoMeta } = await import("./whatsappMeta");
    if (input.activo) {
      const e = await estadoMeta();
      if (!e.conectado) throw new TRPCError({ code: "BAD_REQUEST", message: "Primero hay que conectar el número con «Conectar WhatsApp»." });
    }
    const r = await activarMeta(input.activo);
    if (!r.ok) throw new TRPCError({ code: "BAD_REQUEST", message: r.error ?? "No se ha podido cambiar" });
    return r;
  }),

  /** Estado del canal de WhatsApp (API oficial). */
  status: adminProcedure.query(() => estadoCanal()),

  // ── Conversations ──────────────────────────────────────────────────────────

  conversations: adminProcedure.query(async () => {
    return getAllConversations();
  }),

  markRead: adminProcedure
    .input(z.object({ password: z.string(), conversationId: z.number() }))
    .mutation(async ({ input }) => {
      await markConversationRead(input.conversationId);
      return { ok: true };
    }),

  setConversationAi: adminProcedure
    .input(z.object({ password: z.string(), conversationId: z.number(), enabled: z.boolean() }))
    .mutation(async ({ input }) => {
      await setConversationAi(input.conversationId, input.enabled);
      // Volver a activar la IA a mano quita también la pausa de los 30 minutos.
      if (input.enabled) await clearConversationAiPause(input.conversationId);
      return { ok: true };
    }),

  // ── Messages ───────────────────────────────────────────────────────────────

  messages: adminProcedure
    .input(z.object({ password: z.string(), conversationId: z.number(), limit: z.number().int().min(1).max(500).default(50) }))
    .query(async ({ input }) => {
      return getMessages(input.conversationId, input.limit);
    }),

  sendMessage: adminProcedure
    .input(z.object({ password: z.string(), jid: z.string(), text: z.string().min(1) }))
    .mutation(async ({ input }) => {
      // Find conversation id by jid
      const convs = await getAllConversations();
      const conv = convs.find((c) => c.jid === input.jid);
      if (!conv) throw new TRPCError({ code: "NOT_FOUND", message: "Conversación no encontrada" });

      // Ha contestado una persona: la IA se calla 30 minutos en esta
      // conversación. Se pausa ANTES de enviar, para que una respuesta de la
      // IA que se estaba preparando no salga justo detrás.
      await pauseConversationAi(conv.id, MINUTOS_PAUSA_HUMANA);
      const waId = await sendManualMessage(input.jid, input.text);
      await saveMessage(conv.id, "outbound_manual", input.text, waId);
      await updateConversationPreview(conv.id, input.text, false).catch(() => undefined);
      return { ok: true };
    }),

  // ── AI configuration ───────────────────────────────────────────────────────

  getAiConfig: adminProcedure.query(async () => {
    const [prompt, knowledge, globalEnabled] = await Promise.all([
      getVillaPrompt(),
      getVillaKnowledge(),
      getAiGlobalEnabled(),
    ]);
    return { prompt, knowledge, globalEnabled };
  }),

  setPrompt: adminProcedure
    .input(z.object({ password: z.string(), prompt: z.string().min(1) }))
    .mutation(async ({ input }) => {
      await setVillaPrompt(input.prompt);
      return { ok: true };
    }),

  setKnowledge: adminProcedure
    .input(z.object({ password: z.string(), content: z.string().min(1) }))
    .mutation(async ({ input }) => {
      await setVillaKnowledge(input.content);
      return { ok: true };
    }),

  setGlobalAi: adminProcedure
    .input(z.object({ password: z.string(), enabled: z.boolean() }))
    .mutation(async ({ input }) => {
      await setAiGlobalEnabled(input.enabled);
      return { ok: true };
    }),

  // ── Bulk campaigns ──────────────────────────────────────────────────────────

  campaigns: router({
    getAll: adminProcedure.query(async () => {
      return getAllCampaigns();
    }),

    recipients: adminProcedure
      .input(z.object({ password: z.string(), campaignId: z.number() }))
      .query(async ({ input }) => {
        return getCampaignRecipients(input.campaignId);
      }),

    /** Creates and immediately starts a campaign for the given clients (all-clients or a filtered subset) */
    create: adminProcedure
      .input(z.object({
        password: z.string(),
        message: z.string().min(1, "El mensaje es obligatorio"),
        clientIds: z.array(z.number()).min(1, "Selecciona al menos un cliente"),
        imageUrl: z.string().optional(),
      }))
      .mutation(async ({ input }) => {
        const all = await getAllClients();
        const selected = all.filter((c) => input.clientIds.includes(c.id));
        if (selected.length === 0) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "No se encontraron los clientes seleccionados" });
        }
        const campaign = await createCampaign(
          input.message,
          selected.map((c) => ({ name: c.name, phone: c.phone })),
          input.imageUrl
        );
        return { campaign };
      }),

    /** Sends a one-off test message to a single number, bypassing the campaign queue/pacing */
    sendTest: adminProcedure
      .input(z.object({
        password: z.string(),
        phone: z.string().min(1, "El teléfono es obligatorio"),
        message: z.string().min(1, "El mensaje es obligatorio"),
        imageUrl: z.string().optional(),
      }))
      .mutation(async ({ input }) => {
        await sendTestMessage(input.phone, input.message, input.imageUrl);
        return { ok: true };
      }),

    pause: adminProcedure
      .input(z.object({ password: z.string(), id: z.number() }))
      .mutation(async ({ input }) => {
        await changeCampaignStatus(input.id, "running", "paused");
        return { ok: true };
      }),

    resume: adminProcedure
      .input(z.object({ password: z.string(), id: z.number() }))
      .mutation(async ({ input }) => {
        // Solo una campaña en pausa: nunca reactivar una cancelada o terminada.
        const ok = await changeCampaignStatus(input.id, "paused", "running");
        if (!ok) throw new TRPCError({ code: "CONFLICT", message: "La campaña no está en pausa" });
        return { ok: true };
      }),

    cancel: adminProcedure
      .input(z.object({ password: z.string(), id: z.number() }))
      .mutation(async ({ input }) => {
        await cancelCampaign(input.id);
        return { ok: true };
      }),
  }),
});
