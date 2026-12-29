// server/stripeAjustes.ts
// Puesta en marcha de Stripe desde el panel: comprobar la cuenta y crear el
// aviso de pago (webhook) sin que el dueño tenga que copiar su secreto a mano.
// El secreto de firma se guarda en la base (tabla configuracion); si existe la
// variable STRIPE_WEBHOOK_SECRET, manda la variable.

import { eq } from "drizzle-orm";
import { getDb } from "./db";
import { configuracion } from "../drizzle/schema";
import { sufijoQueCabe } from "./stripe";

const API = "https://api.stripe.com/v1";
const CLAVE_SECRETO = "stripe_webhook_secret";
const CLAVE_ULTIMO_AVISO = "stripe_ultimo_aviso";
const CLAVE_ID_AVISO = "stripe_webhook_id";

async function db0Guardar(clave: string, valor: string) {
  const db = await getDb();
  if (!db) return;
  await db.insert(configuracion).values({ clave, valor }).onDuplicateKeyUpdate({ set: { valor } });
}

async function idAvisoGuardado(): Promise<string | null> {
  const db = await getDb();
  if (!db) return null;
  const f = await db.select({ valor: configuracion.valor }).from(configuracion).where(eq(configuracion.clave, CLAVE_ID_AVISO)).limit(1);
  return f[0]?.valor ?? null;
}
export const EVENTOS_WEBHOOK = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.expired",
] as const;

function urlWebhook(): string {
  const base = (process.env.PUBLIC_URL?.trim() || "https://villacampito.com").replace(/\/+$/, "");
  return `${base}/api/stripe/webhook`;
}

let secretoEnMemoria: { valor: string | null; hasta: number } | null = null;

/** Secreto de firma del aviso de Stripe: la variable de Railway o el guardado en la base. */
export async function secretoWebhookStripe(): Promise<string | null> {
  const env = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (env) return env;
  return secretoGuardado();
}

/** Todos los secretos válidos (variable y guardado en la base): vale la firma con cualquiera. */
export async function secretosWebhookStripe(): Promise<string[]> {
  const env = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  const guardado = await secretoGuardado().catch(() => null);
  return Array.from(new Set([env, guardado].filter((x): x is string => !!x)));
}

/** Apunta la hora del último aviso de Stripe con firma válida (se ve en el panel). */
export async function apuntarAvisoStripe(): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const valor = new Date().toISOString();
  await db.insert(configuracion).values({ clave: CLAVE_ULTIMO_AVISO, valor }).onDuplicateKeyUpdate({ set: { valor } });
}

async function secretoGuardado(): Promise<string | null> {
  if (secretoEnMemoria && secretoEnMemoria.hasta > Date.now()) return secretoEnMemoria.valor;
  const db = await getDb();
  if (!db) return null;
  const filas = await db.select({ valor: configuracion.valor }).from(configuracion).where(eq(configuracion.clave, CLAVE_SECRETO)).limit(1);
  const valor = filas[0]?.valor?.trim() || null;
  secretoEnMemoria = { valor, hasta: Date.now() + 60_000 };
  return valor;
}

async function guardarSecreto(valor: string) {
  const db = await getDb();
  if (!db) throw new Error("La base de datos no está disponible");
  await db
    .insert(configuracion)
    .values({ clave: CLAVE_SECRETO, valor })
    .onDuplicateKeyUpdate({ set: { valor } });
  secretoEnMemoria = null;
}

async function stripe<T>(metodo: "GET" | "POST" | "DELETE", ruta: string, cuerpo?: URLSearchParams): Promise<T> {
  const clave = process.env.STRIPE_SECRET_KEY?.trim();
  if (!clave) throw new Error("Falta la clave de Stripe (variable STRIPE_SECRET_KEY en Railway)");
  const res = await fetch(`${API}${ruta}`, {
    method: metodo,
    headers: {
      Authorization: `Bearer ${clave}`,
      ...(cuerpo ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    body: cuerpo?.toString(),
    signal: AbortSignal.timeout(20_000),
  });
  const datos = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) throw new Error(`Stripe ${res.status}: ${datos?.error?.message ?? "error desconocido"}`);
  return datos as T;
}

type Endpoint = { id: string; url: string; status: string; enabled_events: string[] };

async function endpointsDeLaWeb(): Promise<Endpoint[]> {
  const lista = await stripe<{ data: Endpoint[] }>("GET", "/webhook_endpoints?limit=100");
  return (lista.data ?? []).filter((e) => e.url === urlWebhook());
}

export type EstadoStripe = {
  clave: boolean;
  modo: "real" | "pruebas" | null;
  cuenta: { nombre: string | null; cobrosActivos: boolean; pagosActivos: boolean; datosCompletos: boolean; extracto: string | null } | null;
  aviso: { enStripe: boolean; activo: boolean; eventosCompletos: boolean; secreto: "variable" | "panel" | null; ultimo: string | null };
  error: string | null;
};

export async function estadoStripe(): Promise<EstadoStripe> {
  const clave = process.env.STRIPE_SECRET_KEY?.trim() || "";
  const secretoVar = !!process.env.STRIPE_WEBHOOK_SECRET?.trim();
  const secreto = secretoVar ? "variable" : (await secretoWebhookStripe().catch(() => null)) ? "panel" : null;
  const estado: EstadoStripe = {
    clave: !!clave,
    modo: !clave ? null : /^(sk|rk)_live_/.test(clave) ? "real" : "pruebas",
    cuenta: null,
    aviso: { enStripe: false, activo: false, eventosCompletos: false, secreto, ultimo: null },
    error: null,
  };
  const db = await getDb();
  if (db) {
    const f = await db.select({ valor: configuracion.valor }).from(configuracion).where(eq(configuracion.clave, CLAVE_ULTIMO_AVISO)).limit(1).catch(() => []);
    estado.aviso.ultimo = f[0]?.valor ?? null;
  }
  if (!clave) return estado;
  try {
    const c = await stripe<any>("GET", "/account");
    estado.cuenta = {
      nombre: c?.settings?.dashboard?.display_name || c?.business_profile?.name || null,
      cobrosActivos: !!c?.charges_enabled,
      pagosActivos: !!c?.payouts_enabled,
      datosCompletos: !!c?.details_submitted,
      extracto: null,
    };
    const prefijo =
      c?.settings?.card_payments?.statement_descriptor_prefix ||
      String(c?.settings?.payments?.statement_descriptor ?? "").slice(0, 10) ||
      null;
    const sufijo = sufijoQueCabe(prefijo ? String(prefijo).trim() : null);
    estado.cuenta.extracto = prefijo && sufijo ? `${String(prefijo).trim()}* ${sufijo}` : null;
  } catch (err: any) {
    estado.error = String(err?.message ?? err);
  }
  try {
    const eps = await endpointsDeLaWeb();
    const ep = eps.find((e) => e.status === "enabled") ?? eps[0];
    if (ep) {
      estado.aviso.enStripe = true;
      estado.aviso.activo = ep.status === "enabled";
      estado.aviso.eventosCompletos =
        ep.enabled_events.includes("*") || EVENTOS_WEBHOOK.every((ev) => ep.enabled_events.includes(ev));
    }
  } catch (err: any) {
    // Una clave restringida puede no poder leer los avisos: no tapa el estado de la cuenta.
    estado.error = estado.error ?? String(err?.message ?? err);
  }
  return estado;
}

/**
 * Crea en Stripe el aviso de pago de la web y guarda su secreto de firma.
 * Stripe solo da el secreto al crearlo: si ya había uno y no tenemos su secreto,
 * se borra y se crea otro.
 */
export async function crearWebhookStripe(): Promise<{ ok: boolean; creado: boolean; error?: string }> {
  try {
    const existentes = await endpointsDeLaWeb();
    // Solo se da por bueno si el aviso existente es el que creó el panel (su id
    // guardado): con un secreto de otro aviso, las firmas no valdrían.
    const idGuardado = await idAvisoGuardado();
    const bueno = existentes.find(
      (e) => e.id === idGuardado && e.status === "enabled" && EVENTOS_WEBHOOK.every((ev) => e.enabled_events.includes(ev))
    );
    if (bueno && (await secretoGuardado())) return { ok: true, creado: false };
    if (process.env.STRIPE_WEBHOOK_SECRET?.trim() && existentes.length) {
      return {
        ok: false,
        creado: false,
        error: "Ya hay un aviso en Stripe y su secreto está en la variable STRIPE_WEBHOOK_SECRET: revísalo en Stripe en vez de crear otro.",
      };
    }
    const cuerpo = new URLSearchParams();
    cuerpo.append("url", urlWebhook());
    cuerpo.append("description", "Villa Campito: confirmar reservas pagadas");
    EVENTOS_WEBHOOK.forEach((ev, i) => cuerpo.append(`enabled_events[${i}]`, ev));
    const nuevo = await stripe<{ id: string; secret?: string }>("POST", "/webhook_endpoints", cuerpo);
    if (!nuevo.secret) throw new Error("Stripe no ha devuelto el secreto del aviso");
    await guardarSecreto(nuevo.secret);
    await db0Guardar(CLAVE_ID_AVISO, nuevo.id);
    // Los avisos anteriores a la misma dirección sobran (no tenemos su secreto).
    for (const viejo of existentes) {
      await stripe("DELETE", `/webhook_endpoints/${encodeURIComponent(viejo.id)}`).catch((err) =>
        console.warn("[Stripe] No se ha podido borrar un aviso antiguo:", err?.message ?? err)
      );
    }
    console.log(`[Stripe] Aviso de pago creado: ${nuevo.id}`);
    return { ok: true, creado: true };
  } catch (err: any) {
    return { ok: false, creado: false, error: String(err?.message ?? err) };
  }
}
