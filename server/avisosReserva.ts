// server/avisosReserva.ts
// Aviso al dueño de cada reserva pagada: correo (Resend) y WhatsApp.
// Variables:
//   RESEND_API_KEY      clave de Resend (sin ella no se manda correo)
//   AVISO_EMAIL         correo del dueño que recibe los avisos
//   RESEND_FROM         remitente (por defecto "Villa Campito <info@villacampito.com>")
//   RESEND_REPLY_TO     a dónde van las respuestas (por defecto info@villacampito.com,
//                       que Cloudflare Email Routing reenvía al correo del dueño)
//                       (el dominio tiene que estar verificado en Resend)
//   AVISO_WHATSAPP      teléfono del dueño para el WhatsApp (por defecto 34629541073)

import { fechaLarga, euros, HORA_ENTRADA, HORA_SALIDA } from "../shared/tarifas";
import {
  NORMAS,
  AVISO_NORMAS,
  TEXTO_RESERVA_FIRME,
  TEXTO_INSTRUCCIONES,
  TEXTO_DUDAS,
  WHATSAPP_VILLA,
  WHATSAPP_VILLA_TEXTO,
} from "../shared/normas";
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
  lineas.push(`Reserva ${localizador(r)}`);
  return lineas;
}

type Correo = { para: string[]; asunto: string; texto: string; html: string; responderA?: string | null };

export async function enviarCorreo(c: Correo): Promise<boolean> {
  const clave = process.env.RESEND_API_KEY?.trim();
  if (!clave || c.para.length === 0) {
    console.warn("[Avisos] Correo sin enviar: falta RESEND_API_KEY o el destinatario");
    return false;
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${clave}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.RESEND_FROM?.trim() || "Villa Campito <info@villacampito.com>",
        to: c.para,
        reply_to: c.responderA || process.env.RESEND_REPLY_TO?.trim() || "info@villacampito.com",
        subject: c.asunto,
        text: c.texto,
        html: c.html,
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

/** Correo al dueño (AVISO_EMAIL, admite varios separados por comas). */
export async function enviarCorreoAviso(asunto: string, lineas: string[], responderA?: string | null): Promise<boolean> {
  const para = (process.env.AVISO_EMAIL ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (para.length === 0) {
    console.warn("[Avisos] Correo al dueño sin enviar: falta AVISO_EMAIL");
    return false;
  }
  return enviarCorreo({
    para,
    responderA, // al contestar el aviso se le escribe al cliente
    asunto,
    texto: lineas.join("\n"),
    html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6"><h2 style="margin:0 0 12px">${escaparHtml(asunto)}</h2>${lineas
      .map((l) => `<div>${escaparHtml(l)}</div>`)
      .join("")}</div>`,
  });
}

/* ── Confirmación al cliente (vale de la reserva) ── */

type DatosVale = Pick<
  Reserva,
  "id" | "codigo" | "nombre" | "telefono" | "email" | "personas" | "entrada" | "salida" | "dias" | "importeCent" | "concepto"
>;

/** Número de reserva que se le da al cliente. */
export function localizador(r: Pick<Reserva, "id">): string {
  return `VC-${String(r.id).padStart(4, "0")}`;
}

export function urlVale(r: Pick<Reserva, "codigo">): string {
  const base = (process.env.PUBLIC_URL?.trim() || "https://villacampito.com").replace(/\/+$/, "");
  return `${base}/reserva/${r.codigo}`;
}

/** Texto del WhatsApp de confirmación al cliente. */
export function textoWhatsappCliente(r: DatosVale): string {
  const nombre = r.nombre.trim().split(/\s+/)[0];
  return [
    `✅ *Reserva confirmada · Villa Campito*`,
    "",
    `Hola ${nombre}, ¡gracias por tu reserva! Este es tu comprobante:`,
    "",
    `🔖 Reserva: *${localizador(r)}*`,
    `➡️ Entrada: ${fechaLarga(r.entrada)} a partir de las *${HORA_ENTRADA} h*`,
    `⬅️ Salida: ${fechaLarga(r.salida)} antes de las *${HORA_SALIDA} h*`,
    `👥 Personas: ${r.personas ?? "-"}`,
    `💶 Importe pagado: ${euros(r.importeCent / 100)} (${r.concepto})`,
    "",
    `📞 ${TEXTO_INSTRUCCIONES}`,
    "",
    "*Normas de la casa*",
    ...NORMAS.map((n) => `• ${n.titulo}: ${n.texto}`),
    AVISO_NORMAS,
    "",
    TEXTO_RESERVA_FIRME,
    "",
    `Tu vale de reserva: ${urlVale(r)}`,
    TEXTO_DUDAS,
  ].join("\n");
}

/** Correo-vale de confirmación al cliente. */
export function correoVale(r: DatosVale): { asunto: string; texto: string; html: string } {
  const nombre = escaparHtml(r.nombre.trim().split(/\s+/)[0]);
  const fila = (etiqueta: string, valor: string) =>
    `<tr><td style="padding:6px 0;color:#6b7280;font-size:13px;width:38%">${etiqueta}</td><td style="padding:6px 0;color:#1e3a5f;font-weight:bold;font-size:15px">${valor}</td></tr>`;
  const html = `<!doctype html><html><body style="margin:0;background:#f5f3ee;padding:24px 12px;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb">
<tr><td style="background:#1e3a5f;padding:22px 24px;color:#ffffff">
  <div style="font-size:12px;letter-spacing:2px;text-transform:uppercase;opacity:.8">Vale de reserva</div>
  <div style="font-size:26px;font-weight:bold;margin-top:4px">Villa Campito</div>
  <div style="font-size:13px;opacity:.85;margin-top:2px">El Puerto de Santa María</div>
</td></tr>
<tr><td style="padding:22px 24px">
  <p style="margin:0 0 6px;font-size:16px;color:#1e3a5f">Hola ${nombre}, ¡tu reserva está confirmada!</p>
  <p style="margin:0 0 16px;font-size:14px;color:#4b5563">Guarda este correo: es tu comprobante.</p>
  <div style="border:2px dashed #e0a23b;padding:14px 16px;margin-bottom:18px">
    <table role="presentation" width="100%" style="border-collapse:collapse">
      ${fila("Reserva", localizador(r))}
      ${fila("Nombre", escaparHtml(r.nombre))}
      ${fila("Entrada", `${escaparHtml(fechaLarga(r.entrada))}<br><span style="font-weight:normal">a partir de las ${HORA_ENTRADA} h</span>`)}
      ${fila("Salida", `${escaparHtml(fechaLarga(r.salida))}<br><span style="font-weight:normal">antes de las ${HORA_SALIDA} h</span>`)}
      ${fila("Personas", String(r.personas ?? "-"))}
      ${fila("Importe pagado", `${escaparHtml(euros(r.importeCent / 100))} <span style="font-weight:normal;color:#6b7280">(${escaparHtml(r.concepto)})</span>`)}
    </table>
  </div>
  <p style="margin:0 0 14px;padding:12px 14px;background:#fdf6e9;color:#1e3a5f;font-size:14px">📞 ${TEXTO_INSTRUCCIONES}</p>
  <h3 style="margin:18px 0 8px;font-size:15px;color:#1e3a5f">Normas de la casa</h3>
  <ul style="margin:0;padding-left:18px;color:#374151;font-size:13px;line-height:1.55">
    ${NORMAS.map((n) => `<li><strong>${escaparHtml(n.titulo)}:</strong> ${escaparHtml(n.texto)}</li>`).join("")}
  </ul>
  <p style="margin:10px 0 0;font-size:12px;color:#6b7280">${AVISO_NORMAS}</p>
  <p style="margin:14px 0 0;font-size:13px;color:#1e3a5f"><strong>${TEXTO_RESERVA_FIRME}</strong></p>
  <p style="margin:18px 0 0;text-align:center">
    <a href="${urlVale(r)}" style="display:inline-block;background:#e0a23b;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px">Ver mi vale de reserva</a>
  </p>
  <p style="margin:18px 0 0;font-size:14px;color:#1e3a5f;text-align:center">¿Dudas? Escríbenos por WhatsApp al
    <a href="https://wa.me/${WHATSAPP_VILLA}" style="color:#16a34a;font-weight:bold">${WHATSAPP_VILLA_TEXTO}</a></p>
</td></tr>
</table></body></html>`;
  return {
    asunto: `Reserva confirmada ${localizador(r)} · Villa Campito`,
    texto: textoWhatsappCliente(r).replace(/\*/g, ""),
    html,
  };
}

/**
 * Manda al cliente su confirmación (vale) por WhatsApp y por correo.
 * `yaEnviado` dice qué canal ya salió para no repetirlo en los reintentos.
 */
export async function confirmarAlCliente(
  r: DatosVale,
  yaEnviado: { wa: boolean; email: boolean } = { wa: false, email: false }
): Promise<{ wa: boolean; email: boolean }> {
  const { enviarAvisoWhatsapp } = await import("./whatsapp.service");
  const correo = correoVale(r);
  const [wa, email] = await Promise.all([
    yaEnviado.wa ? Promise.resolve(true) : enviarAvisoWhatsapp(r.telefono, textoWhatsappCliente(r), { guardarEnChat: true }),
    yaEnviado.email || !r.email
      ? Promise.resolve(yaEnviado.email)
      : enviarCorreo({ para: [r.email], asunto: correo.asunto, texto: correo.texto, html: correo.html }),
  ]);
  return { wa, email };
}

/**
 * Reserva pagada que no se puede dar por buena (días ocupados entretanto o un
 * importe que no cuadra): se le dice al cliente que su pago ha llegado y que el
 * propietario le contacta, para que no se quede sin saber nada.
 */
export async function avisarClienteConflicto(r: DatosVale): Promise<{ wa: boolean; email: boolean }> {
  const { enviarAvisoWhatsapp } = await import("./whatsapp.service");
  const texto = [
    `Hola ${r.nombre.trim().split(/\s+/)[0]}, hemos recibido tu pago de ${euros(r.importeCent / 100)} para Villa Campito (reserva ${localizador(r)}).`,
    "Antes de confirmártela tenemos que revisar un detalle de las fechas. El propietario te escribe o te llama hoy mismo para dejarlo resuelto (cambiar de fechas o devolverte el pago, como prefieras).",
    "Disculpa las molestias.",
  ].join("\n\n");
  const [wa, email] = await Promise.all([
    enviarAvisoWhatsapp(r.telefono, texto, { guardarEnChat: true }).catch(() => false),
    r.email
      ? enviarCorreo({
          para: [r.email],
          asunto: `Hemos recibido tu pago · Villa Campito (${localizador(r)})`,
          texto,
          html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6">${texto
            .split("\n\n")
            .map((p) => `<p>${escaparHtml(p)}</p>`)
            .join("")}</div>`,
        })
      : Promise.resolve(false),
  ]);
  return { wa, email };
}

/** Manda el aviso de una reserva pagada por correo y por WhatsApp. */
export async function avisarReservaPagada(r: Reserva, extra?: string): Promise<{ correo: boolean; whatsapp: boolean }> {
  const lineas = lineasAviso(r);
  if (extra) lineas.unshift(extra);
  const asunto = `Nueva reserva: ${r.nombre}, ${fechaLarga(r.entrada)}`;
  const { enviarAvisoWhatsapp } = await import("./whatsapp.service");
  const [correo, whatsapp] = await Promise.all([
    enviarCorreoAviso(asunto, lineas, r.email),
    enviarAvisoWhatsapp(
      process.env.AVISO_WHATSAPP?.trim() || WHATSAPP_DUENO_POR_DEFECTO,
      [`🏡 *Nueva reserva en Villa Campito*`, "", ...lineas].join("\n")
    ),
  ]);
  return { correo, whatsapp };
}

/**
 * El cliente quiere reservar por WhatsApp y el pago online no está activo (o no
 * se ha podido abrir): se avisa al dueño con los datos para que le escriba él.
 */
export async function avisarSolicitudReservaWhatsapp(d: {
  nombre: string;
  telefono: string;
  email: string;
  personas: number;
  entrada: string;
  salida: string;
  importe: number;
  motivo: string;
}): Promise<boolean> {
  const lineas = [
    d.motivo,
    `Nombre: ${d.nombre}`,
    `Teléfono: +${d.telefono}`,
    `Entrada: ${fechaLarga(d.entrada)} a las ${HORA_ENTRADA}`,
    `Salida: ${fechaLarga(d.salida)} a las ${HORA_SALIDA}`,
    `Importe: ${euros(d.importe)} (sin pagar)`,
    `Personas: ${d.personas}`,
    `Correo: ${d.email}`,
  ];
  const asunto = `Quiere reservar por WhatsApp: ${d.nombre}, ${fechaLarga(d.entrada)}`;
  const { enviarAvisoWhatsapp } = await import("./whatsapp.service");
  const [correo, whatsapp] = await Promise.all([
    enviarCorreoAviso(asunto, lineas, d.email),
    enviarAvisoWhatsapp(
      process.env.AVISO_WHATSAPP?.trim() || WHATSAPP_DUENO_POR_DEFECTO,
      [`📲 *Solicitud de reserva por WhatsApp*`, "", ...lineas].join("\n")
    ),
  ]);
  return correo || whatsapp;
}

/** Aviso general al dueño por correo y WhatsApp (sincronización, conflictos…). */
export async function avisarDueno(asunto: string, lineas: string[]): Promise<boolean> {
  const { enviarAvisoWhatsapp } = await import("./whatsapp.service");
  const [correo, whatsapp] = await Promise.all([
    enviarCorreoAviso(asunto, lineas),
    enviarAvisoWhatsapp(process.env.AVISO_WHATSAPP?.trim() || WHATSAPP_DUENO_POR_DEFECTO, [`*${asunto}*`, "", ...lineas].join("\n")),
  ]);
  return correo || whatsapp;
}
