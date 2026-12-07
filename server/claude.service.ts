// server/claude.service.ts
// Claude Sonnet integration with Anthropic prompt caching.
// The system prompt + knowledge base are marked as cacheable, so only
// new messages are billed at full price. Cache lasts up to 5 min (ephemeral)
// or 1 hour (extended). This cuts API costs ~90% for a busy villa.

import Anthropic from "@anthropic-ai/sdk";
import {
  getVillaPrompt,
  getVillaKnowledge,
  getMessagesForClaude,
} from "./whatsapp.db";
import { getAllOccupiedDates } from "./db";
import { fechasOcupadasFuturas, hoyEnMadrid, prepararHistorialClaude } from "./whatsappUtil";

const client = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
  // Por WhatsApp una respuesta que tarda minutos ya no sirve.
  timeout: 45_000,
  maxRetries: 2,
});

const MODEL = "claude-sonnet-4-6";
const MAX_TOKENS = 1024;
/** How many recent messages to include as context for Claude */
const CONTEXT_MESSAGES = 20;

/**
 * Build the availability section dynamically so Claude always has
 * up-to-date occupied dates when answering booking questions.
 */
async function buildAvailabilitySection(): Promise<string> {
  const hoy = hoyEnMadrid();
  const cabecera = `## Fecha de hoy\nHoy es ${hoy.texto} (${hoy.iso}), hora de España.`;
  const dates = fechasOcupadasFuturas(await getAllOccupiedDates(), hoy.iso);
  if (!dates.length) {
    return `\n\n${cabecera}\n\n## Disponibilidad\nActualmente no hay fechas ocupadas registradas.`;
  }
  const list = dates.map((d) => `- ${d}`).join("\n");
  return `\n\n${cabecera}\n\n## Fechas ocupadas (no disponibles)\n${list}`;
}

/**
 * Generate an AI reply for an incoming WhatsApp message.
 *
 * Uses Anthropic prompt caching:
 * - system prompt → cache_control "ephemeral" (5 min TTL by default)
 * - knowledge base → cache_control "ephemeral"
 * - availability (changes often) → NOT cached
 * - conversation history → NOT cached (changes every message)
 */
export async function generateReply(conversationId: number, incomingText: string): Promise<string> {
  const [systemPrompt, knowledge, availability, history] = await Promise.all([
    getVillaPrompt(),
    getVillaKnowledge(),
    buildAvailabilitySection(),
    getMessagesForClaude(conversationId, CONTEXT_MESSAGES),
  ]);

  // Últimos mensajes de la conversación; el que se contesta ya suele estar
  // guardado como último mensaje del cliente y no se repite.
  const messages: Anthropic.MessageParam[] = prepararHistorialClaude(history, incomingText);

  // cache_control lo admite la API aunque los tipos de esta versión del SDK
  // no lo recojan. Un bloque vacío lo rechaza la API: se quitan.
  const system = [
    { type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } },
    { type: "text", text: knowledge, cache_control: { type: "ephemeral" } },
    // Availability is NOT cached — it changes when dates are added/removed
    { type: "text", text: availability },
  ].filter((b) => b.text && b.text.trim()) as unknown as Anthropic.TextBlockParam[];

  const response = await client.messages.create({
    model: MODEL,
    max_tokens: MAX_TOKENS,
    system,
    messages,
  });

  const texto = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  if (!texto) throw new Error(`Claude no ha devuelto texto (stop_reason: ${response.stop_reason})`);
  if (response.stop_reason === "max_tokens") {
    console.warn("[Claude] La respuesta se ha cortado por longitud");
  }
  return texto;
}
