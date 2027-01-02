// server/whatsappMeta.ts
// WhatsApp por la API oficial de Meta (WhatsApp Cloud API), en modo
// COEXISTENCIA: el número de la villa sigue en la app WhatsApp Business del
// móvil y, a la vez, el programa recibe y envía por la API.
//
// - Conexión: el botón «Conectar WhatsApp» del panel abre el registro integrado
//   de Meta (Embedded Signup) con la app «Villa Campito»; al terminar, el
//   servidor canjea el código por un token, guarda los identificadores y da de
//   alta la app en la cuenta de WhatsApp (avisos). Un token permanente de
//   usuario del sistema en la variable META_WA_TOKEN manda sobre el guardado.
// - Avisos (webhook): /api/whatsapp-meta/webhook, con la firma de Meta
//   comprobada con el secreto de la app (META_WA_APP_SECRET, solo en Railway).
// - Mientras no se active «Usar la API oficial» en el panel, WhatsApp está
//   parado; los avisos de Meta se guardan igual para poder comprobarlo.

import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import { eq, inArray } from "drizzle-orm";
import { getDb } from "./db";
import { configuracion } from "../drizzle/schema";

const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION?.trim() || "v24.0"}`;
const TIEMPO_MS = 20_000;

/** Identificadores públicos de la app de Meta (no son secretos). */
export const META_APP_ID = process.env.META_WA_APP_ID?.trim() || "1652097806164581";
export const META_CONFIG_ID = process.env.META_WA_CONFIG_ID?.trim() || "1684193739247516";

const C = {
  token: "wa_meta_token",
  telefonoId: "wa_meta_phone_id",
  wabaId: "wa_meta_waba_id",
  numero: "wa_meta_numero",
  activo: "wa_meta_activo",
  verificar: "wa_meta_verify_token",
  ultimoAviso: "wa_meta_ultimo_aviso",
  conectadoAt: "wa_meta_conectado_at",
} as const;

async function leer(claves: string[]): Promise<Record<string, string | null>> {
  const db = await getDb();
  const out: Record<string, string | null> = {};
  if (!db) return out;
  const filas = await db.select().from(configuracion).where(inArray(configuracion.clave, claves));
  for (const f of filas) out[f.clave] = f.valor ?? null;
  return out;
}

async function guardar(clave: string, valor: string | null) {
  const db = await getDb();
  if (!db) throw new Error("La base de datos no está disponible");
  await db.insert(configuracion).values({ clave, valor }).onDuplicateKeyUpdate({ set: { valor } });
}

function secretoApp(): string | null {
  return process.env.META_WA_APP_SECRET?.trim() || null;
}

type Ajustes = { token: string | null; telefonoId: string | null; wabaId: string | null; activo: boolean; numero: string | null };
let cache: { valor: Ajustes; hasta: number } | null = null;

export async function ajustesMeta(forzar = false): Promise<Ajustes> {
  if (!forzar && cache && cache.hasta > Date.now()) return cache.valor;
  const v = await leer([C.token, C.telefonoId, C.wabaId, C.activo, C.numero]).catch(() => ({}) as Record<string, string | null>);
  const valor: Ajustes = {
    token: process.env.META_WA_TOKEN?.trim() || v[C.token] || null,
    telefonoId: process.env.META_WA_PHONE_ID?.trim() || v[C.telefonoId] || null,
    wabaId: v[C.wabaId] || null,
    activo: v[C.activo] === "1",
    numero: v[C.numero] || null,
  };
  cache = { valor, hasta: Date.now() + 30_000 };
  return valor;
}

/** ¿Se envía y recibe por la API oficial? (conectada y activada en el panel) */
export async function usarMeta(): Promise<boolean> {
  const a = await ajustesMeta();
  return a.activo && !!a.token && !!a.telefonoId;
}

/** Versión sin esperar (con lo último leído), para comprobaciones rápidas. */
export function usarMetaCache(): boolean {
  const a = cache?.valor;
  return !!a && a.activo && !!a.token && !!a.telefonoId;
}

async function graph(ruta: string, opciones: { metodo?: "GET" | "POST"; cuerpo?: unknown; token?: string | null } = {}) {
  const res = await fetch(`${GRAPH}/${ruta}`, {
    method: opciones.metodo ?? "GET",
    headers: {
      ...(opciones.token ? { Authorization: `Bearer ${opciones.token}` } : {}),
      ...(opciones.cuerpo ? { "Content-Type": "application/json" } : {}),
    },
    body: opciones.cuerpo ? JSON.stringify(opciones.cuerpo) : undefined,
    signal: AbortSignal.timeout(TIEMPO_MS),
  });
  const datos: any = await res.json().catch(() => ({}));
  if (!res.ok || datos?.error) {
    const e = datos?.error;
    const err: any = new Error(e?.error_user_msg || e?.message || `Meta respondió ${res.status}`);
    err.codigo = e?.code;
    err.subcodigo = e?.error_subcode;
    throw err;
  }
  return datos;
}

/** Clave para que Meta compruebe la dirección de los avisos (se crea la primera vez). */
export async function tokenVerificacion(): Promise<string> {
  const v = (await leer([C.verificar]))[C.verificar];
  if (v) return v;
  const nuevo = randomBytes(18).toString("hex");
  await guardar(C.verificar, nuevo);
  return nuevo;
}

export function urlAvisos(): string {
  const base = (process.env.PUBLIC_URL?.trim() || "https://villacampito.com").replace(/\/+$/, "");
  return `${base}/api/whatsapp-meta/webhook`;
}

/**
 * Final del registro integrado: canjea el código por un token, guarda los
 * identificadores y da de alta la app en la cuenta de WhatsApp para recibir los
 * avisos. Con coexistencia, pide además a Meta la sincronización de contactos.
 */
export async function completarRegistro(datos: { code: string; wabaId?: string | null; telefonoId?: string | null }): Promise<{ ok: boolean; error?: string; numero?: string | null }> {
  const secreto = secretoApp();
  if (!secreto) return { ok: false, error: "Falta el secreto de la app (META_WA_APP_SECRET) en Railway." };
  const idValido = (x: string | null | undefined) => !!x && /^\d{5,25}$/.test(x);
  try {
    const canje = await graph(
      `oauth/access_token?client_id=${encodeURIComponent(META_APP_ID)}&client_secret=${encodeURIComponent(secreto)}&code=${encodeURIComponent(datos.code)}`
    );
    const token: string | undefined = canje?.access_token;
    if (!token) return { ok: false, error: "Meta no ha devuelto el token." };
    // Cuenta de WhatsApp: la que dio la ventana o, si no llegó, la que autoriza el token.
    let wabaId = idValido(datos.wabaId) ? datos.wabaId! : null;
    if (!wabaId) {
      const dbg = await graph(`debug_token?input_token=${encodeURIComponent(token)}`, { token: `${META_APP_ID}|${secreto}` });
      const alcances: any[] = dbg?.data?.granular_scopes ?? [];
      const ids = alcances.find((a) => a?.scope === "whatsapp_business_management")?.target_ids ?? [];
      wabaId = ids.length === 1 ? String(ids[0]) : null;
    }
    if (!wabaId) return { ok: false, error: "No se sabe qué cuenta de WhatsApp se ha conectado. Vuelve a intentarlo." };
    // El número tiene que ser de esa cuenta.
    const numeros = await graph(`${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name`, { token });
    const lista: any[] = Array.isArray(numeros?.data) ? numeros.data : [];
    const info = idValido(datos.telefonoId)
      ? lista.find((n) => String(n?.id) === datos.telefonoId)
      : lista.length === 1
        ? lista[0]
        : null;
    if (!info?.id) return { ok: false, error: "El número conectado no aparece en la cuenta de WhatsApp. Vuelve a intentarlo." };
    const telefonoId = String(info.id);
    // Se guarda antes de dar de alta los avisos: si eso falla, se reintenta al activar.
    await guardar(C.token, token);
    await guardar(C.telefonoId, telefonoId);
    await guardar(C.wabaId, wabaId);
    await guardar(C.numero, info?.display_phone_number ?? null);
    await guardar(C.conectadoAt, new Date().toISOString());
    cache = null;
    await graph(`${wabaId}/subscribed_apps`, { metodo: "POST", token }).catch((err) =>
      console.warn("[WhatsApp Meta] Alta de avisos pendiente (se reintenta al activar):", err?.message ?? err)
    );
    datos = { ...datos, telefonoId };
    // Coexistencia: contactos de la app del móvil (Meta solo lo permite en las 24 h siguientes).
    await graph(`${telefonoId}/smb_app_data`, {
      metodo: "POST",
      token,
      cuerpo: { messaging_product: "whatsapp", sync_type: "smb_app_state_sync" },
    }).catch((err) => console.warn("[WhatsApp Meta] Sincronización de contactos no disponible:", err?.message ?? err));
    console.log(`[WhatsApp Meta] Número conectado por la API oficial: ${info?.display_phone_number ?? telefonoId}`);
    return { ok: true, numero: info?.display_phone_number ?? null };
  } catch (err: any) {
    console.error("[WhatsApp Meta] No se ha podido completar el registro:", err?.message ?? err);
    return { ok: false, error: String(err?.message ?? err).slice(0, 300) };
  }
}

/** Activa o desactiva el envío y la recepción por la API oficial (Baileys ya no existe: sin ella no sale nada por WhatsApp). */
export async function activarMeta(activo: boolean): Promise<{ ok: boolean; error?: string }> {
  const a = await ajustesMeta(true);
  if (activo && (!a.token || !a.telefonoId)) return { ok: false, error: "Primero hay que conectar el número con «Conectar WhatsApp»." };
  if (activo && !secretoApp()) return { ok: false, error: "Falta el secreto de la app (META_WA_APP_SECRET) en Railway." };
  if (activo && a.wabaId) {
    try {
      await graph(`${a.wabaId}/subscribed_apps`, { metodo: "POST", token: a.token });
    } catch (err: any) {
      return { ok: false, error: `Meta no deja dar de alta los avisos: ${String(err?.message ?? err).slice(0, 200)}` };
    }
  }
  await guardar(C.activo, activo ? "1" : "0");
  await ajustesMeta(true);
  return { ok: true };
}

export async function estadoMeta() {
  const a = await ajustesMeta(true);
  const v = await leer([C.ultimoAviso, C.conectadoAt]).catch(() => ({}) as Record<string, string | null>);
  return {
    appId: META_APP_ID,
    configId: META_CONFIG_ID,
    conectado: !!a.token && !!a.telefonoId,
    activo: a.activo && !!a.token && !!a.telefonoId,
    numero: a.numero,
    tokenPermanente: !!process.env.META_WA_TOKEN?.trim(),
    secretoApp: !!secretoApp(),
    urlAvisos: urlAvisos(),
    tokenVerificacion: await tokenVerificacion().catch(() => null),
    ultimoAviso: v[C.ultimoAviso] ?? null,
    conectadoAt: v[C.conectadoAt] ?? null,
    conversacionesSinTelefono: await import("./whatsapp.db").then((m) => m.conversacionesSinTelefono()).catch(() => 0),
  };
}

/**
 * Identificador interno del mensaje dentro del wamid de Meta (el mismo que ve
 * Baileys como key.id). Se guarda ese para que un mismo mensaje no cuente dos
 * veces si se cambia de canal. Si no se puede sacar, se usa el wamid entero.
 */
export function idInternoDeWamid(wamid: string): string {
  if (!wamid.startsWith("wamid.")) return wamid;
  try {
    const bytes = Buffer.from(wamid.slice(6).replace(/-/g, "+").replace(/_/g, "/"), "base64");
    let encontrado: string | null = null;
    for (let i = 0; i < bytes.length - 2; i++) {
      if (bytes[i] !== 0x12 && bytes[i] !== 0x18 && bytes[i] !== 0x1a) continue;
      const largo = bytes[i + 1];
      if (largo < 12 || largo > 40 || i + 2 + largo > bytes.length) continue;
      const trozo = bytes.subarray(i + 2, i + 2 + largo).toString("latin1");
      if (/^[0-9A-F]+$/.test(trozo)) encontrado = trozo;
    }
    return encontrado ?? wamid;
  } catch {
    return wamid;
  }
}

/* ── Envío ─────────────────────────────────────────────────────────────── */

/** Error de Meta por estar fuera de las 24 h desde el último mensaje del cliente. */
export function esFueraDeVentana(err: any): boolean {
  return err?.codigo === 131047 || /24 hours|re-engagement|131047/i.test(String(err?.message ?? ""));
}

/** Envía un texto por la API oficial. Devuelve el identificador del mensaje (wamid). */
export async function enviarTextoMeta(telefono: string, texto: string): Promise<string> {
  const a = await ajustesMeta();
  if (!a.token || !a.telefonoId) throw new Error("La API oficial de WhatsApp no está conectada");
  const to = telefono.replace(/\D/g, "");
  if (!to) throw new Error("Teléfono no válido");
  const r = await graph(`${a.telefonoId}/messages`, {
    metodo: "POST",
    token: a.token,
    cuerpo: { messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { body: texto.slice(0, 4096), preview_url: true } },
  });
  const id = r?.messages?.[0]?.id;
  if (!id) throw new Error("Meta no ha devuelto el identificador del mensaje");
  return idInternoDeWamid(String(id));
}

/** ¿Se le puede escribir texto libre? (el cliente ha escrito en las últimas 24 h) */
export async function dentroDeVentana(telefono: string): Promise<boolean> {
  const { ultimoEntranteDelTelefono } = await import("./whatsapp.db");
  const ultimo = await ultimoEntranteDelTelefono(telefono).catch(() => null);
  // Un poco de margen: Meta cuenta las 24 h desde su hora de recepción.
  return !!ultimo && Date.now() - ultimo.getTime() < 23.5 * 3_600_000;
}

let avisoTokenDia: string | null = null;
/** Token caducado o sin permisos (error 190/200): se avisa al dueño una vez al día. */
export async function avisarSiTokenMalo(err: any): Promise<void> {
  if (err?.codigo !== 190 && err?.codigo !== 200 && err?.codigo !== 10) return;
  const dia = new Date().toISOString().slice(0, 10);
  if (avisoTokenDia === dia) return;
  avisoTokenDia = dia;
  const { avisarDueno } = await import("./avisosReserva");
  await avisarDueno("⚠️ WhatsApp (API oficial) sin acceso", [
    `Meta rechaza el acceso del programa: ${String(err?.message ?? err).slice(0, 200)}`,
    "Mientras tanto FlavIA no puede contestar por WhatsApp. Hay que poner un token nuevo (variable META_WA_TOKEN) o volver a conectar desde el panel.",
  ]).catch(() => false);
}

/* ── Avisos (webhook) ──────────────────────────────────────────────────── */

/** Comprueba la firma X-Hub-Signature-256 del aviso con el secreto de la app. */
export function firmaValida(cuerpo: Buffer, firma: string | undefined): boolean {
  const secreto = secretoApp();
  if (!secreto || !firma?.startsWith("sha256=")) return false;
  const esperada = createHmac("sha256", secreto).update(cuerpo).digest("hex");
  const a = Buffer.from(firma.slice(7));
  const b = Buffer.from(esperada);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function apuntarAviso() {
  await guardar(C.ultimoAviso, new Date().toISOString()).catch(() => undefined);
}

const ETIQUETAS: Record<string, string> = {
  image: "[imagen]",
  video: "[vídeo]",
  audio: "[audio]",
  voice: "[audio]",
  document: "[documento]",
  sticker: "[sticker]",
  location: "[ubicación]",
  contacts: "[contacto]",
};

/** Texto de un mensaje de la API (o su etiqueta si es un adjunto sin texto). */
export function textoMensajeMeta(m: any): string {
  if (!m) return "";
  if (m.type === "text") return String(m.text?.body ?? "");
  if (m.type === "button") return String(m.button?.text ?? "");
  if (m.type === "interactive") return String(m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? "");
  const caption = m[m.type]?.caption;
  if (caption) return String(caption);
  return ETIQUETAS[m.type] ?? "";
}

export type EventoMeta =
  | { tipo: "cliente"; telefono: string; nombre: string | null; texto: string; id: string; segundos: number | null; numeroNegocio: string | null }
  | { tipo: "humano"; telefono: string; texto: string; id: string; segundos: number | null }
  | { tipo: "fallido"; telefono: string; id: string; codigo: number | null; motivo: string };

/**
 * Extrae del aviso de Meta los mensajes de clientes («messages») y los que ha
 * escrito una persona desde la app del móvil («smb_message_echoes»). Los
 * estados de entrega, el historial y los contactos sincronizados se ignoran.
 */
export function eventosDelAviso(cuerpo: any, telefonoIdPropio: string | null): EventoMeta[] {
  const out: EventoMeta[] = [];
  if (cuerpo?.object !== "whatsapp_business_account") return out;
  for (const entrada of Array.isArray(cuerpo.entry) ? cuerpo.entry : []) {
    for (const cambio of Array.isArray(entrada?.changes) ? entrada.changes : []) {
      const v = cambio?.value ?? {};
      // Solo los avisos del número de la villa.
      const idNumero = v?.metadata?.phone_number_id ? String(v.metadata.phone_number_id) : null;
      if (telefonoIdPropio && idNumero && idNumero !== telefonoIdPropio) continue;
      if (cambio?.field === "messages") {
        const nombres = new Map<string, string>();
        for (const c of Array.isArray(v.contacts) ? v.contacts : []) {
          if (c?.wa_id && c?.profile?.name) nombres.set(String(c.wa_id), String(c.profile.name));
        }
        for (const m of Array.isArray(v.messages) ? v.messages : []) {
          const telefono = String(m?.from ?? "").replace(/\D/g, "");
          const texto = textoMensajeMeta(m);
          if (!telefono || !m?.id || !texto) {
            console.warn(`[WhatsApp Meta] Mensaje no atendido (tipo ${m?.type ?? "?"}, ${telefono ? "con" : "sin"} teléfono)`);
            continue;
          }
          out.push({
            tipo: "cliente",
            telefono,
            nombre: nombres.get(String(m.from)) ?? null,
            texto,
            id: idInternoDeWamid(String(m.id)),
            segundos: Number(m.timestamp) || null,
            numeroNegocio: v?.metadata?.display_phone_number ?? null,
          });
        }
        // Mensajes nuestros que Meta no ha podido entregar (p. ej. fuera de las 24 h).
        for (const st of Array.isArray(v.statuses) ? v.statuses : []) {
          if (st?.status !== "failed" || !st?.id) continue;
          const e = Array.isArray(st.errors) ? st.errors[0] : null;
          out.push({
            tipo: "fallido",
            telefono: String(st.recipient_id ?? "").replace(/\D/g, ""),
            id: idInternoDeWamid(String(st.id)),
            codigo: e?.code != null ? Number(e.code) : null,
            motivo: String(e?.title ?? e?.message ?? "sin detalle").slice(0, 200),
          });
        }
      } else if (cambio?.field === "smb_message_echoes") {
        for (const m of Array.isArray(v.message_echoes) ? v.message_echoes : []) {
          const telefono = String(m?.to ?? "").replace(/\D/g, "");
          const texto = textoMensajeMeta(m);
          if (!telefono || !m?.id || !texto) continue;
          out.push({ tipo: "humano", telefono, texto, id: idInternoDeWamid(String(m.id)), segundos: Number(m.timestamp) || null });
        }
      }
    }
  }
  return out;
}

export async function telefonoIdPropio(): Promise<string | null> {
  return (await ajustesMeta()).telefonoId;
}

export async function borrarConexionMeta(): Promise<void> {
  const db = await getDb();
  if (!db) return;
  for (const clave of [C.token, C.telefonoId, C.wabaId, C.numero, C.activo, C.conectadoAt]) {
    await db.delete(configuracion).where(eq(configuracion.clave, clave));
  }
  cache = null;
}
