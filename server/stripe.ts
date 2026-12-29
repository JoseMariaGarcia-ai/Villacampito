// server/stripe.ts
// Cobro con Stripe Checkout, llamando a la API REST directamente (sin SDK).
// Variables: STRIPE_SECRET_KEY (sk_… o una clave restringida rk_…) y
// STRIPE_WEBHOOK_SECRET (whsec_…, del endpoint /api/stripe/webhook).

import { createHmac, timingSafeEqual } from "crypto";

const API = "https://api.stripe.com/v1";

export function stripeConfigurado(): boolean {
  return !!process.env.STRIPE_SECRET_KEY?.trim();
}

/** Aplana un objeto al formato de formulario de Stripe (a[b][0][c]=x). */
export function aFormulario(obj: Record<string, unknown>, prefijo = ""): URLSearchParams {
  const out = new URLSearchParams();
  const meter = (clave: string, valor: unknown) => {
    if (valor === undefined || valor === null) return;
    if (Array.isArray(valor)) {
      valor.forEach((v, i) => meter(`${clave}[${i}]`, v));
    } else if (typeof valor === "object") {
      for (const [k, v] of Object.entries(valor as Record<string, unknown>)) meter(`${clave}[${k}]`, v);
    } else {
      out.append(clave, String(valor));
    }
  };
  for (const [k, v] of Object.entries(obj)) meter(prefijo ? `${prefijo}[${k}]` : k, v);
  return out;
}

async function llamar<T>(metodo: "GET" | "POST", ruta: string, cuerpo?: Record<string, unknown>, idempotencia?: string): Promise<T> {
  const clave = process.env.STRIPE_SECRET_KEY?.trim();
  if (!clave) throw new Error("Stripe no está configurado (falta STRIPE_SECRET_KEY)");
  const res = await fetch(`${API}${ruta}`, {
    method: metodo,
    headers: {
      Authorization: `Bearer ${clave}`,
      ...(cuerpo ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...(idempotencia ? { "Idempotency-Key": idempotencia } : {}),
    },
    body: cuerpo ? aFormulario(cuerpo).toString() : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const datos = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) {
    throw new Error(`Stripe ${res.status}: ${datos?.error?.message ?? "error desconocido"}`);
  }
  return datos as T;
}

export type SesionCheckout = {
  id: string;
  url: string | null;
  payment_status: "paid" | "unpaid" | "no_payment_required";
  status: "open" | "complete" | "expired";
  amount_total: number | null;
  currency: string | null;
  payment_intent: string | null;
  client_reference_id: string | null;
  metadata: Record<string, string>;
};

/** Texto del extracto del cliente para los cobros de la villa (detrás del prefijo de la cuenta). */
const SUFIJO_EXTRACTO = "VILLACAMPITO";
/** Stripe admite como mucho 22 caracteres en total: prefijo + "* " + sufijo. */
const MAX_DESCRIPTOR = 22;

let prefijoCuenta: { valor: string | null; hasta: number } | null = null;

/** Prefijo corto del extracto configurado en la cuenta de Stripe (caché de 1 h). */
async function prefijoExtracto(): Promise<string | null> {
  if (prefijoCuenta && prefijoCuenta.hasta > Date.now()) return prefijoCuenta.valor;
  try {
    const c = await llamar<any>("GET", "/account");
    const prefijo =
      c?.settings?.card_payments?.statement_descriptor_prefix ||
      String(c?.settings?.payments?.statement_descriptor ?? "").slice(0, 10) ||
      null;
    prefijoCuenta = { valor: prefijo ? String(prefijo).trim() : null, hasta: Date.now() + 3_600_000 };
  } catch (err) {
    console.warn("[Stripe] No se ha podido leer el prefijo del extracto:", err);
    prefijoCuenta = { valor: null, hasta: Date.now() + 300_000 };
  }
  return prefijoCuenta.valor;
}

/**
 * Sufijo para el extracto que cabe con el prefijo de la cuenta: «PREFIJO* VILLACAMPITO»
 * en 22 caracteres. Sin prefijo conocido no se pone (un sufijo que no cabe haría
 * fallar el pago).
 */
export function sufijoQueCabe(prefijo: string | null, sufijo = SUFIJO_EXTRACTO): string | null {
  if (!prefijo) return null;
  const sitio = MAX_DESCRIPTOR - prefijo.length - 2;
  if (sitio < 4) return null;
  const recortado = sufijo.slice(0, sitio).trim();
  return recortado.length >= 4 ? recortado : null;
}

export async function crearSesionCheckout(p: {
  reservaId: number;
  importeCent: number;
  descripcion: string;
  urlOk: string;
  urlCancelar: string;
  email?: string | null;
  expiraEnSeg: number;
}): Promise<SesionCheckout> {
  const sufijo = sufijoQueCabe(await prefijoExtracto());
  const crear = (conSufijo: boolean) => llamar<SesionCheckout>(
    "POST",
    "/checkout/sessions",
    {
      mode: "payment",
      locale: "es",
      // Solo tarjeta (incluye Apple Pay y Google Pay): cobro inmediato, nada de pagos diferidos.
      payment_method_types: ["card"],
      client_reference_id: String(p.reservaId),
      metadata: { reservaId: String(p.reservaId) },
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "eur",
            unit_amount: p.importeCent,
            product_data: { name: p.descripcion },
          },
        },
      ],
      payment_intent_data: {
        description: p.descripcion,
        metadata: { reservaId: String(p.reservaId) },
        // En el extracto del cliente: «PREFIJO DE LA CUENTA* VILLACAMPITO».
        statement_descriptor_suffix: conSufijo && sufijo ? sufijo : undefined,
      },
      customer_email: p.email || undefined,
      success_url: p.urlOk,
      cancel_url: p.urlCancelar,
      expires_at: Math.floor(Date.now() / 1000) + p.expiraEnSeg,
    },
    conSufijo && sufijo ? `reserva-${p.reservaId}` : `reserva-${p.reservaId}-sin-sufijo`
  );
  if (!sufijo) return crear(false);
  try {
    return await crear(true);
  } catch (err: any) {
    // Si Stripe no acepta el sufijo, el cliente paga igual (sin él).
    if (/statement_descriptor/i.test(String(err?.message ?? ""))) {
      console.warn("[Stripe] Sufijo del extracto rechazado; se abre el pago sin él:", err?.message);
      return crear(false);
    }
    throw err;
  }
}

export function leerSesionCheckout(id: string): Promise<SesionCheckout> {
  return llamar<SesionCheckout>("GET", `/checkout/sessions/${encodeURIComponent(id)}`);
}

export function caducarSesionCheckout(id: string): Promise<SesionCheckout> {
  return llamar<SesionCheckout>("POST", `/checkout/sessions/${encodeURIComponent(id)}/expire`, {});
}

/**
 * Comprueba la firma «Stripe-Signature» de un aviso (webhook).
 * Formato: t=<segundos>,v1=<hmac sha256 hex de "t.cuerpo">[,v1=…]
 */
export function firmaWebhookValida(
  cuerpo: string,
  cabecera: string | undefined,
  secreto: string,
  ahoraSeg = Math.floor(Date.now() / 1000),
  toleranciaSeg = 300
): boolean {
  if (!cabecera || !secreto) return false;
  const partes = cabecera.split(",").map((p) => p.trim().split("="));
  const t = Number(partes.find(([k]) => k === "t")?.[1]);
  const firmas = partes.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!Number.isFinite(t) || firmas.length === 0) return false;
  if (Math.abs(ahoraSeg - t) > toleranciaSeg) return false;
  const esperada = createHmac("sha256", secreto).update(`${t}.${cuerpo}`, "utf8").digest();
  return firmas.some((f) => {
    const b = Buffer.from(f ?? "", "hex");
    return b.length === esperada.length && timingSafeEqual(b, esperada);
  });
}
