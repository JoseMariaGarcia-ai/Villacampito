// server/avisosReserva.ts
// Aviso al dueño de cada reserva pagada: correo (Resend) y WhatsApp.
// Variables:
//   RESEND_API_KEY      clave de Resend (sin ella no se manda correo)
//   AVISO_EMAIL         correo del dueño que recibe los avisos
//   RESEND_FROM         remitente, p. ej. "Villa Campito <reservas@villacampito.com>"
//                       (el dominio tiene que estar verificado en Resend)
//   AVISO_WHATSAPP      teléfono del dueño para el WhatsApp (por defecto 34629541073)

import { fechaLarga, euros, HORA_ENTRADA, HORA_SALIDA } from "../shared/tarifas";
import type { Reserva } from "../drizzle/schema";

const WHATSAPP_DUENO_POR_DEFECTO = "34629541073";

function escaparHtml(t: string): string {
  return t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Líneas del aviso: nombre, teléfono, entrada, salida e importe (y lo demás si lo hay). */
export function lineasAviso(r: Pick<Reserva, "nombre" | "telefono" | "email" | "personas" | "entrada" | "salida" | "dias" | "importeCent" | "concepto" | "id">): string[] {
  const lineas = [
    `Nombre: ${r.nombre}`,
    `Teléfono: +${r.telefono}`,
    `Entrada: ${fechaLarga(r.entrada)} a las ${HORA_ENTRADA}`,
    `Salida: ${fechaLarga(r.salida)} a las ${HORA_SALIDA}`,
    `Importe: ${euros(r.importeCent / 100)} (pagado)`,
    `Tarifa: ${r.concepto} · ${r.dias} día${r.dias === 1 ? "" : "s"}`,
  ];
  if (r.personas) lineas.push(`Personas: ${r.personas}`);
  if (r.email) lineas.push(`Correo: ${r.email}`);
  lineas.push(`Reserva nº ${r.id}`);
  return lineas;
}

export async function enviarCorreoAviso(asunto: string, lineas: string[]): Promise<boolean> {
  const clave = process.env.RESEND_API_KEY?.trim();
  const para = process.env.AVISO_EMAIL?.trim();
  if (!clave || !para) {
    console.warn("[Avisos] Correo sin enviar: falta RESEND_API_KEY o AVISO_EMAIL");
    return false;
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${clave}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.RESEND_FROM?.trim() || "Villa Campito <reservas@villacampito.com>",
        to: para.split(",").map((x) => x.trim()).filter(Boolean),
        subject: asunto,
        text: lineas.join("\n"),
        html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6"><h2 style="margin:0 0 12px">${escaparHtml(asunto)}</h2>${lineas
          .map((l) => `<div>${escaparHtml(l)}</div>`)
          .join("")}</div>`,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      console.error(`[Avisos] Resend respondió ${res.status}: ${(await res.text()).slice(0, 300)}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[Avisos] No se ha podido enviar el correo:", err);
    return false;
  }
}

/** Manda el aviso de una reserva pagada por correo y por WhatsApp. */
export async function avisarReservaPagada(r: Reserva, extra?: string): Promise<{ correo: boolean; whatsapp: boolean }> {
  const lineas = lineasAviso(r);
  if (extra) lineas.unshift(extra);
  const asunto = `Nueva reserva: ${r.nombre}, ${fechaLarga(r.entrada)}`;
  const { enviarAvisoWhatsapp } = await import("./baileys.service");
  const [correo, whatsapp] = await Promise.all([
    enviarCorreoAviso(asunto, lineas),
    enviarAvisoWhatsapp(
      process.env.AVISO_WHATSAPP?.trim() || WHATSAPP_DUENO_POR_DEFECTO,
      [`🏡 *Nueva reserva en Villa Campito*`, "", ...lineas].join("\n")
    ),
  ]);
  return { correo, whatsapp };
}
