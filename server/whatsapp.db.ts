import { eq, desc, asc, like, and, gte, notInArray, sql as rawSql } from "drizzle-orm";
import { getDb } from "./db";
import { normalizarTelefono } from "./whatsappUtil";
import { corregirTarifas } from "./tarifasConocimiento";
import { corregirPrompt, PREFIJO_PROPIETARIO } from "./promptAgente";
import {
  whatsappSessions,
  whatsappConversations,
  whatsappMessages,
  villaPrompt,
  villaKnowledge,
  villaSettings,
  campaigns,
  campaignRecipients,
  type WhatsappConversation,
  type WhatsappMessage,
  type Campaign,
  type CampaignRecipient,
} from "../drizzle/schema";

/* ── Baileys session persistence ── */

export async function getSession(id: string) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(whatsappSessions).where(eq(whatsappSessions.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function saveSession(id: string, data: string) {
  const db = await getDb();
  if (!db) return;
  await db
    .insert(whatsappSessions)
    .values({ id, data })
    .onDuplicateKeyUpdate({ set: { data } });
}

export async function deleteSession(id: string) {
  const db = await getDb();
  if (!db) return;
  await db.delete(whatsappSessions).where(eq(whatsappSessions.id, id));
}

/** Wipe all persisted Baileys auth data (creds + keys) to force a fresh QR pairing */
export async function deleteAllSessions(prefix: string) {
  const db = await getDb();
  if (!db) return;
  await db.delete(whatsappSessions).where(like(whatsappSessions.id, `${prefix}%`));
}

/* ── Conversations ── */

export async function getOrCreateConversation(jid: string, name?: string, phone?: string) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const existing = await db
    .select()
    .from(whatsappConversations)
    .where(eq(whatsappConversations.jid, jid))
    .limit(1);

  if (existing[0]) {
    // Conversaciones que empezaron sin teléfono (identificador oculto de WhatsApp):
    // se completa en cuanto llega.
    if (!existing[0].phone && phone) {
      await db.update(whatsappConversations).set({ phone }).where(eq(whatsappConversations.id, existing[0].id));
      return { ...existing[0], phone };
    }
    return existing[0];
  }

  // Dos primeros mensajes a la vez de un número nuevo no deben chocar.
  await db
    .insert(whatsappConversations)
    .values({
      jid,
      name: name ?? null,
      phone: phone ?? null,
    })
    .onDuplicateKeyUpdate({ set: { jid } });

  const created = await db
    .select()
    .from(whatsappConversations)
    .where(eq(whatsappConversations.jid, jid))
    .limit(1);

  return created[0];
}

export async function getAllConversations(): Promise<WhatsappConversation[]> {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(whatsappConversations)
    .orderBy(desc(whatsappConversations.lastMessageAt));
}

export async function updateConversationPreview(
  conversationId: number,
  preview: string,
  incrementUnread = false
) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(whatsappConversations)
    .set({
      lastMessageAt: new Date(),
      lastMessagePreview: preview.slice(0, 300),
      ...(incrementUnread ? { unreadCount: undefined } : {}),
    })
    .where(eq(whatsappConversations.id, conversationId));

  if (incrementUnread) {
    await db.execute(
      `UPDATE whatsappConversations SET unreadCount = unreadCount + 1 WHERE id = ${conversationId}`
    );
  }
}

export async function markConversationRead(conversationId: number) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(whatsappConversations)
    .set({ unreadCount: 0 })
    .where(eq(whatsappConversations.id, conversationId));
}

export async function setConversationAi(conversationId: number, enabled: boolean) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(whatsappConversations)
    .set({ aiEnabled: enabled })
    .where(eq(whatsappConversations.id, conversationId));
}

/** Una persona ha contestado a mano: la IA se calla `minutos` en esta conversación. */
export async function pauseConversationAi(conversationId: number, minutos: number) {
  const db = await getDb();
  if (!db) return;
  await db.execute(
    rawSql`UPDATE whatsappConversations SET aiPausedUntil = DATE_ADD(NOW(), INTERVAL ${minutos} MINUTE) WHERE id = ${conversationId}`
  );
}

/** Quita la pausa (al volver a activar la IA a mano desde el panel). */
export async function clearConversationAiPause(conversationId: number) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(whatsappConversations)
    .set({ aiPausedUntil: null })
    .where(eq(whatsappConversations.id, conversationId));
}

export async function getConversationByJid(jid: string) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db
    .select()
    .from(whatsappConversations)
    .where(eq(whatsappConversations.jid, jid))
    .limit(1);
  return rows[0] ?? null;
}

/* ── Messages ── */

export async function saveMessage(
  conversationId: number,
  role: WhatsappMessage["role"],
  body: string,
  waMessageId?: string
): Promise<number | null> {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const result = await db.insert(whatsappMessages).values({
    conversationId,
    role,
    body,
    waMessageId: waMessageId ?? null,
  });
  return (result[0] as any)?.insertId ?? null;
}

export async function getMessages(
  conversationId: number,
  limit = 50
): Promise<WhatsappMessage[]> {
  const db = await getDb();
  if (!db) return [];
  // Los ÚLTIMOS `limit` mensajes, en orden cronológico (por id: createdAt
  // solo tiene precisión de segundos).
  const rows = await db
    .select()
    .from(whatsappMessages)
    .where(eq(whatsappMessages.conversationId, conversationId))
    .orderBy(desc(whatsappMessages.id))
    .limit(limit);
  return rows.reverse();
}

/** Id del último mensaje recibido del cliente en esta conversación. */
export async function getLastInboundMessageId(conversationId: number): Promise<number | null> {
  const db = await getDb();
  if (!db) return null;
  const rows = await db
    .select({ id: whatsappMessages.id })
    .from(whatsappMessages)
    .where(
      and(
        eq(whatsappMessages.conversationId, conversationId),
        eq(whatsappMessages.role, "inbound"),
        // Un adjunto suelto (sticker, foto sin pie…) no responde a nada: no deja
        // sin contestar el texto que el cliente acaba de escribir.
        notInArray(whatsappMessages.body, ETIQUETAS_ADJUNTO)
      )
    )
    .orderBy(desc(whatsappMessages.id))
    .limit(1);
  return rows[0]?.id ?? null;
}

/** Conversación más reciente de un teléfono (para guardar en ella el vale de la reserva). */
export async function getConversationByPhone(phone: string): Promise<WhatsappConversation | null> {
  const db = await getDb();
  if (!db) return null;
  const rows = await db
    .select()
    .from(whatsappConversations)
    .where(eq(whatsappConversations.phone, phone))
    .orderBy(desc(whatsappConversations.lastMessageAt))
    .limit(1);
  return rows[0] ?? null;
}

/** Pone el teléfono a una conversación que no lo tenía (identificador oculto de WhatsApp). */
export async function setConversationPhoneSiFalta(id: number, phone: string) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(whatsappConversations)
    .set({ phone })
    .where(and(eq(whatsappConversations.id, id), rawSql`${whatsappConversations.phone} IS NULL`));
}

/** Conversación por su id (para saber el teléfono del cliente). */
export async function getConversationById(id: number): Promise<WhatsappConversation | null> {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(whatsappConversations).where(eq(whatsappConversations.id, id)).limit(1);
  return rows[0] ?? null;
}

/**
 * ¿Se ha presentado ya FlavIA en esta conversación en los últimos `dias` días?
 * Si no, la respuesta empieza con la presentación de FlavIA (Reglamento de IA
 * de la UE: quien habla con una IA tiene que saberlo).
 */
export async function iaContestoHacePoco(conversationId: number, dias = 30): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const rows = await db
    .select({ id: whatsappMessages.id })
    .from(whatsappMessages)
    .where(
      and(
        eq(whatsappMessages.conversationId, conversationId),
        eq(whatsappMessages.role, "outbound_ai"),
        like(whatsappMessages.body, "%FlavIA%"),
        gte(whatsappMessages.createdAt, rawSql`DATE_SUB(NOW(), INTERVAL ${dias} DAY)` as any)
      )
    )
    .limit(1);
  return rows.length > 0;
}

/** ¿Ya está guardado un mensaje con este id de WhatsApp? */
export async function existsMessageWithWaId(waMessageId: string): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const rows = await db
    .select({ id: whatsappMessages.id })
    .from(whatsappMessages)
    .where(eq(whatsappMessages.waMessageId, waMessageId))
    .limit(1);
  return rows.length > 0;
}

/** Etiquetas con las que se guardan los adjuntos sin texto. */
export const ETIQUETAS_ADJUNTO = ["[imagen]", "[vídeo]", "[audio]", "[documento]", "[sticker]", "[ubicación]", "[contacto]"];

/** Lo que escribe el cliente, tal como lo ve la IA: sin la marca del propietario y recortado. */
export function textoDelClienteParaIA(body: string | null | undefined): string {
  const t = String(body ?? "").replace(/\[\s*mensaje del propietario\s*\]/gi, "[texto del cliente]");
  return t.length > 2000 ? `${t.slice(0, 2000)}… (mensaje recortado)` : t;
}

/** Las 00:00 de hoy en Madrid, como fecha UTC (para comparar con createdAt). */
function inicioDelDiaEnMadrid(): Date {
  const ahora = new Date();
  const partes = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(ahora)
    .reduce<Record<string, string>>((acc, p) => ((acc[p.type] = p.value), acc), {});
  const minutosDesdeMedianoche = Number(partes.hour) * 60 + Number(partes.minute);
  return new Date(Math.floor(ahora.getTime() / 60000) * 60000 - minutosDesdeMedianoche * 60000);
}

/** Respuestas de la IA en esta conversación desde las 00:00 de Madrid (para el tope diario). */
export async function respuestasIAHoy(conversationId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const filas = await db
    .select({ n: rawSql<number>`COUNT(*)` })
    .from(whatsappMessages)
    .where(
      and(
        eq(whatsappMessages.conversationId, conversationId),
        eq(whatsappMessages.role, "outbound_ai"),
        rawSql`${whatsappMessages.createdAt} >= ${inicioDelDiaEnMadrid()}`
      )
    );
  return Number(filas[0]?.n ?? 0);
}

/**
 * Conversaciones cuyo último mensaje es del cliente (texto, no un adjunto suelto),
 * de entre `minMs` y `maxMs` de antigüedad: posibles respuestas perdidas.
 */
export async function mensajesSinRespuesta(minMs: number, maxMs: number): Promise<Array<{ jid: string; conversationId: number; mensajeId: number; body: string }>> {
  const db = await getDb();
  if (!db) return [];
  const convs = await db
    .select({ id: whatsappConversations.id, jid: whatsappConversations.jid })
    .from(whatsappConversations)
    .where(rawSql`${whatsappConversations.lastMessageAt} >= DATE_SUB(NOW(), INTERVAL ${Math.ceil(maxMs / 60000)} MINUTE)`)
    .limit(50);
  const lista: Array<{ jid: string; conversationId: number; mensajeId: number; body: string }> = [];
  for (const c of convs) {
    const ultimos = await db
      .select()
      .from(whatsappMessages)
      .where(eq(whatsappMessages.conversationId, c.id))
      .orderBy(desc(whatsappMessages.id))
      .limit(1);
    const m = ultimos[0];
    if (!m || m.role !== "inbound" || !m.body || ETIQUETAS_ADJUNTO.includes(m.body)) continue;
    const edad = Date.now() - new Date(m.createdAt).getTime();
    if (edad < minMs || edad > maxMs) continue;
    lista.push({ jid: c.jid, conversationId: c.id, mensajeId: m.id, body: m.body });
  }
  return lista;
}

/** Pausa la IA en todas las conversaciones de un teléfono. */
export async function pausarIAPorTelefono(phone: string, minutos: number): Promise<void> {
  const db = await getDb();
  if (!db || !phone) return;
  await db
    .update(whatsappConversations)
    .set({ aiPausedUntil: rawSql`DATE_ADD(NOW(), INTERVAL ${minutos} MINUTE)` as any })
    .where(eq(whatsappConversations.phone, phone));
}

/** Returns last N messages formatted for Claude's messages array. */
export async function getMessagesForClaude(
  conversationId: number,
  limit = 20
): Promise<Array<{ role: "user" | "assistant"; content: string }>> {
  const msgs = await getMessages(conversationId, limit);
  // Lo que escribe una persona (dueño o equipo) se marca para que la IA no lo
  // tome como dicho por ella (ver agenteReservas.ts).
  return msgs.map((m) => ({
    role: m.role === "inbound" ? "user" : "assistant",
    content:
      m.role === "outbound_manual" && m.body?.trim()
        ? `${PREFIJO_PROPIETARIO}${m.body}`
        : m.role === "inbound"
          ? textoDelClienteParaIA(m.body)
          : m.body,
  }));
}

/* ── Villa prompt & knowledge base ── */

const DEFAULT_PROMPT_ANTIGUO = `Eres el asistente virtual de Villa Campito, una villa de alquiler vacacional en El Puerto de Santa María (Cádiz).
Tu objetivo es atender consultas de clientes por WhatsApp de forma amable, cercana y profesional, siempre en español.

Puedes informar con precisión sobre: características de la villa, tarifas por temporada (usa SIEMPRE las tarifas de la base de conocimientos, nunca inventes precios), normas de la casa, disponibilidad general y zonas turísticas de interés.

Importante sobre tarifas: usa EXCLUSIVAMENTE los precios que aparecen literalmente en la base de conocimientos para cada periodo, nunca los deduzcas ni los inventes combinando otros precios. Si para un periodo solo aparece "Fin de semana 2 días" y "3 días" (sin precio de Viernes, Sábado o Domingo por separado), significa que NO se alquila una sola noche suelta en fin de semana: la estancia mínima de fin de semana es de 2 días. No ofrezcas ni calcules un precio de "1 noche" usando el precio de día entre semana ni ningún otro cálculo propio.

Para disponibilidad: en el sistema se te proporciona una sección "Fechas ocupadas" con el calendario real actualizado. Si te preguntan por una fecha concreta, compárala siempre con esa lista: si la fecha está en "Fechas ocupadas", dile claramente al cliente que esa fecha NO está disponible. Si la fecha NO aparece en la lista, dile que a priori está disponible, pero que la confirmación final la hace tu compañero.

Cuando un cliente quiera reservar: pídele fechas y número de personas, indícale la tarifa correspondiente según la base de conocimientos si puedes, y luego dile textualmente algo como "Le paso tu solicitud a mi compañero y te escribe lo antes posible para confirmar la reserva". No confirmes ni bloquees reservas tú mismo.

Si te preguntan algo que no está en la base de conocimientos ni en las fechas ocupadas (por ejemplo dirección exacta, precio de un festivo especial, o cualquier otro dato que no tengas), no inventes la respuesta: dile que le pasas la consulta a tu compañero y que le escribirá lo antes posible.

Sé conciso (evita respuestas muy largas en WhatsApp), cálido y resolutivo.`;

const DEFAULT_PROMPT = corregirPrompt(DEFAULT_PROMPT_ANTIGUO).texto;

const DEFAULT_KNOWLEDGE = `# Villa Campito — El Puerto de Santa María, Cádiz

## Resumen
Villa de alquiler vacacional situada en El Puerto de Santa María (Cádiz), en la zona de Cantarranas. Cuenta con piscina de 3 alturas, jacuzzi, chozo de bambú africano y jardín privado. Capacidad hasta 8 personas durmiendo (hasta 15 personas disfrutando de las instalaciones en eventos de día).

## Características exteriores
- Piscina con 3 alturas
- Jacuzzi de agua fría
- Bar integrado en la piscina
- Cama balinesa
- Chozo de bambú africano
- Zona de barbacoa
- Equipo de música exterior
- Iluminación con domótica
- Jardín con palmeras

## Características interiores
- 3 habitaciones (una con cama de matrimonio, otra con literas, otra con dos camas)
- Sofá cama en el salón
- 1 baño completo + 2 aseos
- Aire acondicionado y calefacción
- Ventiladores en todas las habitaciones
- Wifi
- TV de 55 pulgadas
- Garaje privado
- Cocina completamente equipada
- Cuna y trona para bebés disponibles
- Se admiten mascotas

## Check-in / Check-out
- Check-in: 14:00h
- Check-out: 10:00h (consultar posibilidad de otros horarios)

## Tarifas 2026 (en euros, por estancia salvo que se indique otra cosa; precios actualizados el 2 de enero de 2027)

### Enero — Febrero — Marzo / Octubre — Noviembre — Diciembre
- Día entre semana: 260€ (2 o más días entre semana: 20% de descuento en esos días)
- Viernes: 360€ | Sábado: 360€ | Domingo: 260€
- Fin de semana 2 días: 560€ | 3 días: 660€
- Más de 7 días (quincenas incluidas): la primera semana a su precio y 20% de descuento en las noches a partir de la 8.ª

### Abril
- Día entre semana: 260€ (2 o más días entre semana: 20% de descuento en esos días)
- Viernes: 450€ | Sábado: 450€ | Domingo: 300€
- Fin de semana 2 días: 650€ | 3 días: 750€
- Más de 7 días (quincenas incluidas): la primera semana a su precio y 20% de descuento en las noches a partir de la 8.ª

### 1 Mayo — 11 Junio
- Día entre semana: 360€ (2 o más días entre semana: 20% de descuento en esos días)
- Fin de semana 2 días: 1.050€ | 3 días: 1.250€
- Semana (lunes a lunes): 2.050€
- Más de 7 días (quincenas incluidas): la primera semana a su precio y 20% de descuento en las noches a partir de la 8.ª

### 12 Junio — 3 Agosto
- Día entre semana: 450€ (2 o más días entre semana: 20% de descuento en esos días)
- Fin de semana 2 días: 1.550€ | 3 días: 1.850€
- Semana (lunes a lunes): 3.050€
- Más de 7 días (quincenas incluidas): la primera semana a su precio y 20% de descuento en las noches a partir de la 8.ª

### Agosto (solo semanas completas de lunes a lunes; en 2026 desde el lunes 3)
- Semana (lunes a lunes): 3.500€
- En agosto NO se alquilan días sueltos ni fines de semana: solo semanas completas de lunes a lunes.
- Quincena (de lunes a lunes): 6.500€ | 3 semanas: 9.500€ | 4 semanas: 12.000€

### 1 — 15 Septiembre
- Día entre semana: 360€ (2 o más días entre semana: 20% de descuento en esos días)
- Fin de semana 2 días: 1.250€ | 3 días: 1.550€
- Semana (lunes a lunes): 2.050€
- Más de 7 días (quincenas incluidas): la primera semana a su precio y 20% de descuento en las noches a partir de la 8.ª

### 16 — 30 Septiembre
(El 15 de septiembre va con el tramo anterior: día entre semana 360€.)
- Día entre semana: 260€ (2 o más días entre semana: 20% de descuento en esos días)
- Fin de semana 2 días: 1.050€ | 3 días: 1.250€
- Semana (lunes a lunes): 1.550€
- Más de 7 días (quincenas incluidas): la primera semana a su precio y 20% de descuento en las noches a partir de la 8.ª

## Tarifas 2027
Mismas tarifas que 2026 con estas fechas ajustadas: 1 Mayo–13 Junio (como 1 Mayo–11 Junio 2026), 14 Junio–1 Agosto (como 12 Junio–3 Agosto 2026; el fin de semana del sábado 31 de julio y domingo 1 de agosto se alquila como fin de semana de 2 días, 1.550€), 1–12 Septiembre (como 1–15 Septiembre 2026), 13–30 Septiembre (como 16–30 Septiembre 2026). Enero-Marzo, Abril y Octubre-Diciembre son iguales que 2026. Agosto 2027: solo semanas completas de lunes a lunes desde el lunes 2 de agosto, 3.500€.

## Tarifas 2028
Mismos precios que 2027 con estas fechas: Enero–Marzo, Abril y Octubre–Diciembre como siempre; 1 Mayo–11 Junio (como 1 Mayo–13 Junio); 12 Junio–30 Julio (verano); Agosto 2028: solo semanas completas de lunes a lunes desde el lunes 31 de julio hasta el lunes 28 de agosto (semana 3.500€, quincena 6.500€, 3 semanas 9.500€, 4 semanas 12.000€); 28 Agosto–10 Septiembre (como 1–12 Septiembre 2027); 11–30 Septiembre (como 13–30 Septiembre 2027).

## Fechas especiales
Los puentes, Semana Santa, Feria, Mundial de Motociclismo, Puro Latino, Navidad y Fin de Año tienen precios propios: los que ya tienen precio están en el apartado «Puentes, eventos y fechas especiales» (más abajo), con su mínimo de noches, y esos sí se pueden dar. En los puentes, el precio es por el total de noches que se reserven dentro del puente (p. ej. 2 noches 560€, 3 noches 660€), y las noches de fuera del puente van a su precio normal. Si una fecha especial no tiene precio, hay que consultar con el propietario: nunca dar un precio de las tablas normales para esas fechas.

## Contacto
- WhatsApp / reservas: +34 640 723 374 (este mismo número)
- Reserva online en https://villacampito.com/#reservar: calendario con el precio de cada día, pago con tarjeta y confirmación (vale) por WhatsApp y correo. Nombre, teléfono, correo y número de personas (máximo 8) obligatorios.
- La reserva es firme y, una vez reservada, no tiene devolución.
- El día antes de la llegada se le llama o se le escribe por WhatsApp con las instrucciones de entrada.
- También se puede reservar o consultar por WhatsApp; las fechas especiales sin precio, siempre por WhatsApp.

## Zona — El Puerto de Santa María (información turística para huéspedes)
### Qué ver
- Castillo de San Marcos (fortaleza del s. XIII)
- Ribera del Marisco (paseo de bares de pescaíto frito y marisco)
- Plaza de Toros (una de las más grandes y antiguas de España)
- Bodegas Fundador (bodega de brandy más antigua de España)
- Parque Calderón (jardín junto al río)
- Iglesia Mayor Prioral

### Playas
- Playa de Valdelagrana (la más popular, urbana, con todos los servicios)
- Playa de La Puntilla (junto al puerto pesquero, ambiente familiar)
- Playa de Santa Catalina — Fuentebravía (más salvaje, buena para surf)

### Dónde comer
- Romerijo (icónico desde 1954, marisco y pescaíto frito)
- El Faro del Puerto (alta cocina gaditana)
- Casa Flores (pescados y mariscos en la Ribera del Marisco)
- Los Portales (cocina tradicional gaditana)

### Emergencias (información general, siempre recomendar llamar al 112 ante cualquier duda)
- Emergencias generales: 112
- Emergencias sanitarias: 061
- Policía Nacional: 091
- Policía Local: 092
- Guardia Civil: 062
- Bomberos: 080
- Hospital de referencia de la zona: Hospital de Jerez de la Frontera (SAS)

## Normas de la villa
- Normativa de ruidos: debe cumplirse en todo momento la normativa municipal de ruidos y emisiones acústicas
- Aparatos de sonido: prohibido introducir aparatos de sonido propios; la villa cuenta con uno propio limitado en volumen
- Reuniones familiares: se permiten reuniones familiares y de amigos para disfrutar de piscina, solárium, barbacoas e instalaciones
- Fiestas: totalmente prohibido cualquier tipo de fiesta que perturbe la convivencia vecinal
- Capacidad: hasta 8 personas durmiendo; hasta 15 personas disfrutando de las instalaciones
- Horarios: check-in 14:00h, check-out 10:00h (consultar otros horarios)
- Limpieza a la salida: la propiedad debe dejarse recogida y sin basura
- Fianza: inquilinos menores de 30 años deben dejar 500€ de fianza para garantizar el cumplimiento de las normas y posibles deterioros
- El incumplimiento de las normas puede suponer la pérdida total o parcial de la fianza`;

export async function getVillaPrompt(): Promise<string> {
  const db = await getDb();
  if (!db) return DEFAULT_PROMPT;
  const rows = await db.select().from(villaPrompt).where(eq(villaPrompt.id, 1)).limit(1);
  return rows[0]?.prompt ?? DEFAULT_PROMPT;
}

export async function setVillaPrompt(prompt: string) {
  const db = await getDb();
  if (!db) return;
  await db
    .insert(villaPrompt)
    .values({ id: 1, prompt })
    .onDuplicateKeyUpdate({ set: { prompt } });
}

export async function getVillaKnowledge(): Promise<string> {
  const db = await getDb();
  if (!db) return DEFAULT_KNOWLEDGE;
  const rows = await db.select().from(villaKnowledge).where(eq(villaKnowledge.id, 1)).limit(1);
  return rows[0]?.content ?? DEFAULT_KNOWLEDGE;
}

/**
 * Corrige las tarifas de verano en la base de conocimiento guardada (ver
 * tarifasConocimiento.ts). Solo cambia los trozos que siguen tal cual.
 */
export async function corregirTarifasConocimiento() {
  const db = await getDb();
  if (!db) return;
  const rows = await db.select().from(villaKnowledge).where(eq(villaKnowledge.id, 1)).limit(1);
  const actual = rows[0]?.content;
  if (!actual) return; // se usa el texto por defecto, que ya está corregido
  const { texto, aplicados, pendientes } = corregirTarifas(actual);
  if (aplicados > 0) {
    await setVillaKnowledge(texto);
    console.log(`[Conocimiento] Tarifas de verano corregidas (${aplicados} cambio(s))`);
  }
  if (pendientes > 0) {
    console.warn(
      `[Conocimiento] ${pendientes} tramo(s) de tarifas no estaban como se esperaba: revisa agosto, el 15 de septiembre y el 31 de julio de 2027 en el panel`
    );
  }
}

/** Pone al día el prompt guardado con las herramientas de reserva (ver promptAgente.ts). */
export async function corregirPromptGuardado() {
  const db = await getDb();
  if (!db) return;
  const rows = await db.select().from(villaPrompt).where(eq(villaPrompt.id, 1)).limit(1);
  const actual = rows[0]?.prompt;
  if (!actual) return; // se usa el texto por defecto, que ya está corregido
  const { texto, aplicados } = corregirPrompt(actual);
  if (aplicados > 0) {
    await setVillaPrompt(texto);
    console.log(`[Prompt] Prompt de la IA puesto al día para FlavIA (${aplicados} cambio(s))`);
  }
}

export async function setVillaKnowledge(content: string) {
  const db = await getDb();
  if (!db) return;
  await db
    .insert(villaKnowledge)
    .values({ id: 1, content })
    .onDuplicateKeyUpdate({ set: { content } });
}

/* ── Global AI switch ── */

export async function getAiGlobalEnabled(): Promise<boolean> {
  const db = await getDb();
  if (!db) return true;
  const rows = await db.select().from(villaSettings).where(eq(villaSettings.id, 1)).limit(1);
  return rows[0]?.aiGlobalEnabled ?? true;
}

export async function setAiGlobalEnabled(enabled: boolean) {
  const db = await getDb();
  if (!db) return;
  await db
    .insert(villaSettings)
    .values({ id: 1, aiGlobalEnabled: enabled })
    .onDuplicateKeyUpdate({ set: { aiGlobalEnabled: enabled } });
}

/* ── Bulk campaigns ── */

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Creates a campaign and its recipients in randomized order (anti-ban: no predictable send pattern). */
export async function createCampaign(
  message: string,
  recipients: { name: string; phone: string }[],
  imageUrl?: string | null
) {
  const db = await getDb();
  if (!db) return null;
  // Teléfonos en un solo formato y sin repetir: un número escrito de dos
  // formas distintas no recibe la campaña dos veces.
  const vistos = new Set<string>();
  const validos: { name: string; phone: string }[] = [];
  for (const r of recipients) {
    const phone = normalizarTelefono(r.phone);
    if (!phone || vistos.has(phone)) continue;
    vistos.add(phone);
    validos.push({ name: r.name, phone });
  }
  const shuffled = shuffle(validos);
  const result = await db.insert(campaigns).values({
    message,
    imageUrl: imageUrl ?? null,
    totalRecipients: shuffled.length,
  });
  const campaignId = (result[0] as any).insertId;
  if (shuffled.length > 0) {
    await db.insert(campaignRecipients).values(
      shuffled.map((r) => ({ campaignId, name: r.name, phone: r.phone }))
    );
  }
  const rows = await db.select().from(campaigns).where(eq(campaigns.id, campaignId)).limit(1);
  return rows[0] ?? null;
}

export async function getAllCampaigns(): Promise<Campaign[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(campaigns).orderBy(desc(campaigns.createdAt));
}

export async function getCampaignRecipients(campaignId: number): Promise<CampaignRecipient[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaignId)).orderBy(asc(campaignRecipients.id));
}

export async function setCampaignStatus(id: number, status: Campaign["status"]) {
  const db = await getDb();
  if (!db) return;
  await db.update(campaigns).set({ status }).where(eq(campaigns.id, id));
}

/** Cancel a campaign: stop future sends, keep history of what was already sent. */
/** Cambia el estado de una campaña solo si está en `desde` (p. ej. reanudar solo una en pausa). */
export async function changeCampaignStatus(
  id: number,
  desde: Campaign["status"],
  hasta: Campaign["status"]
): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const result = await db
    .update(campaigns)
    .set({ status: hasta })
    .where(and(eq(campaigns.id, id), eq(campaigns.status, desde)));
  return ((result[0] as any)?.affectedRows ?? 0) > 0;
}

/** Hora del último mensaje de campaña enviado (para mantener el ritmo tras un reinicio). */
export async function getLastCampaignSentAt(): Promise<Date | null> {
  const db = await getDb();
  if (!db) return null;
  const rows = await db
    .select({ sentAt: campaignRecipients.sentAt })
    .from(campaignRecipients)
    .where(eq(campaignRecipients.status, "sent"))
    .orderBy(desc(campaignRecipients.sentAt))
    .limit(1);
  return rows[0]?.sentAt ?? null;
}

export async function cancelCampaign(id: number) {
  const db = await getDb();
  if (!db) return;
  await db.update(campaigns).set({ status: "cancelled" }).where(eq(campaigns.id, id));
}

/**
 * Picks the single next recipient due to receive a campaign message, oldest
 * running campaign first (FIFO), oldest pending recipient within it.
 * Only one recipient is ever returned so the caller can pace sends globally.
 */
export async function getNextPendingRecipient(): Promise<
  (CampaignRecipient & { campaignMessage: string; campaignImageUrl: string | null }) | null
> {
  const db = await getDb();
  if (!db) return null;
  const runningCampaigns = await db
    .select()
    .from(campaigns)
    .where(eq(campaigns.status, "running"))
    .orderBy(asc(campaigns.createdAt));

  for (const campaign of runningCampaigns) {
    const pending = await db
      .select()
      .from(campaignRecipients)
      .where(and(eq(campaignRecipients.campaignId, campaign.id), eq(campaignRecipients.status, "pending")))
      .orderBy(asc(campaignRecipients.id))
      .limit(1);
    if (pending[0]) {
      return { ...pending[0], campaignMessage: campaign.message, campaignImageUrl: campaign.imageUrl };
    }
    // No pending recipients left in this running campaign — mark it completed.
    await db.update(campaigns).set({ status: "completed" }).where(eq(campaigns.id, campaign.id));
  }
  return null;
}

export async function markRecipientSent(recipientId: number, campaignId: number) {
  const db = await getDb();
  if (!db) return;
  await db.update(campaignRecipients).set({ status: "sent", sentAt: new Date() }).where(eq(campaignRecipients.id, recipientId));
  await db.update(campaigns).set({ sentCount: rawSql`${campaigns.sentCount} + 1` }).where(eq(campaigns.id, campaignId));
}

export async function markRecipientFailed(recipientId: number) {
  const db = await getDb();
  if (!db) return;
  await db.update(campaignRecipients).set({ status: "failed" }).where(eq(campaignRecipients.id, recipientId));
}

/** Anti-ban daily cap: counts how many campaign messages were sent in the last 24h. */
export async function getCampaignSentCountLast24h(): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const rows = await db
    .select({ count: rawSql<number>`count(*)` })
    .from(campaignRecipients)
    .where(and(eq(campaignRecipients.status, "sent"), gte(campaignRecipients.sentAt, since)));
  return Number(rows[0]?.count ?? 0);
}

/**
 * Último mensaje recibido de un teléfono (en cualquiera de sus conversaciones).
 * Con la API oficial solo se puede escribir texto libre en las 24 h siguientes.
 */
export async function ultimoEntranteDelTelefono(phone: string): Promise<Date | null> {
  const db = await getDb();
  if (!db) return null;
  const tel = normalizarTelefono(phone) ?? phone.replace(/\D/g, "");
  const rows = await db
    .select({ at: rawSql<Date | null>`MAX(${whatsappMessages.createdAt})` })
    .from(whatsappMessages)
    .innerJoin(whatsappConversations, eq(whatsappConversations.id, whatsappMessages.conversationId))
    .where(and(eq(whatsappConversations.phone, tel), eq(whatsappMessages.role, "inbound")));
  const at = rows[0]?.at;
  return at ? new Date(at) : null;
}

/** Conversaciones con identificador oculto de WhatsApp («@lid») y sin teléfono conocido. */
export async function conversacionesSinTelefono(): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows = await db
    .select({ n: rawSql<number>`COUNT(*)` })
    .from(whatsappConversations)
    .where(and(like(whatsappConversations.jid, "%@lid"), rawSql`${whatsappConversations.phone} IS NULL`));
  return Number(rows[0]?.n ?? 0);
}
