// server/whatsappUtil.ts
// Funciones puras de apoyo para WhatsApp y la IA (sin base de datos ni red),
// para poder probarlas.

const ZONA = "Europe/Madrid";

/**
 * Teléfono en formato internacional, solo dígitos (34XXXXXXXXX).
 * Un móvil o fijo español de 9 cifras recibe el 34 delante. Devuelve null si
 * no parece un teléfono.
 */
export function normalizarTelefono(crudo: string | null | undefined): string | null {
  if (!crudo) return null;
  let d = String(crudo).replace(/[^\d+]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  else if (d.startsWith("00")) d = d.slice(2);
  d = d.replace(/\D/g, "");
  if (/^[6789]\d{8}$/.test(d)) d = "34" + d;
  if (d.length < 10 || d.length > 15) return null;
  return d;
}

/** Solo se contesta a chats individuales (no grupos, estados ni canales). */
export function esChatIndividual(jid: string | null | undefined): boolean {
  return !!jid && (jid.endsWith("@s.whatsapp.net") || jid.endsWith("@lid"));
}

/**
 * Teléfono real del contacto. Con los identificadores «@lid» de WhatsApp el
 * número del chat no es el teléfono: entonces se usa el que Baileys manda
 * aparte (senderPn / remoteJidAlt), si viene.
 */
export function telefonoDelChat(key: Record<string, any> | null | undefined): string | null {
  if (!key) return null;
  const jid: string | undefined = key.remoteJid;
  if (jid?.endsWith("@s.whatsapp.net")) return normalizarTelefono(jid.split("@")[0]);
  const alternativo: string | undefined = key.senderPn || key.remoteJidAlt || key.participantPn;
  if (alternativo && alternativo.endsWith("@s.whatsapp.net")) {
    return normalizarTelefono(alternativo.split("@")[0]);
  }
  return null;
}

/** Fecha de hoy en Madrid: «AAAA-MM-DD» y un texto legible para la IA. */
export function hoyEnMadrid(ahora = new Date()): { iso: string; texto: string } {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: ZONA,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(ahora);
  const texto = new Intl.DateTimeFormat("es-ES", {
    timeZone: ZONA,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(ahora);
  return { iso: partes, texto };
}

/** Fechas ocupadas de hoy en adelante, ordenadas y sin repetir. */
export function fechasOcupadasFuturas(fechas: string[], hoyIso: string): string[] {
  return Array.from(new Set(fechas.filter((f) => /^\d{4}-\d{2}-\d{2}$/.test(f) && f >= hoyIso))).sort();
}

export type MensajeClaude = { role: "user" | "assistant"; content: string };

/**
 * Historial para la API de Anthropic: el primero tiene que ser del cliente,
 * sin mensajes vacíos, y el mensaje que se contesta no se repite si ya está
 * guardado como último mensaje del cliente.
 */
export function prepararHistorialClaude(historial: MensajeClaude[], entrante: string): MensajeClaude[] {
  const limpio = historial.filter((m) => m.content && m.content.trim());
  while (limpio.length && limpio[0].role !== "user") limpio.shift();
  const ultimo = limpio[limpio.length - 1];
  if (ultimo?.role === "user" && ultimo.content.trim() === entrante.trim()) return limpio;
  // El mensaje ya está guardado, pero detrás hay un saliente automático (p. ej. un
  // vale): se mueve al final en vez de repetirlo.
  const ultimoDelCliente = [...limpio].reverse().find((m) => m.role === "user");
  if (ultimoDelCliente && ultimoDelCliente.content.trim() === entrante.trim()) {
    limpio.splice(limpio.lastIndexOf(ultimoDelCliente), 1);
  }
  limpio.push({ role: "user", content: entrante });
  while (limpio.length && limpio[0].role !== "user") limpio.shift();
  return limpio;
}
