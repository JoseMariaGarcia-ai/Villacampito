// Enlaces de WhatsApp con el mensaje ya escrito (al número de la villa).
import { fechaLarga, euros, HORA_ENTRADA, HORA_SALIDA, type Cotizacion } from "@shared/tarifas";
import { WHATSAPP_VILLA } from "@shared/normas";
export { WHATSAPP_VILLA };

function fechaSinAnio(f: string) {
  return fechaLarga(f).replace(/ de \d{4}$/, "");
}

/** Para fechas sin precio online: pide precio con las fechas elegidas. */
export function enlaceWhatsappConsulta(c: Cotizacion): string {
  const texto = [
    "Hola, quiero reservar Villa Campito:",
    `Entrada: ${fechaSinAnio(c.entrada)} (${c.entrada.slice(0, 4)}) a las ${HORA_ENTRADA}`,
    `Salida: ${fechaSinAnio(c.salida)} (${c.salida.slice(0, 4)}) a las ${HORA_SALIDA}`,
    "¿Qué precio tendría?",
  ].join("\n");
  return `https://wa.me/${WHATSAPP_VILLA}?text=${encodeURIComponent(texto)}`;
}

/** Cuando el pago online no está activo: la reserva entera por WhatsApp. */
export function enlaceWhatsappReserva(
  c: Extract<Cotizacion, { tipo: "precio" }>,
  datos: { nombre: string; telefono: string; email?: string; personas?: string }
): string {
  const lineas = [
    "Hola, quiero reservar Villa Campito:",
    `Nombre: ${datos.nombre}`,
    `Teléfono: ${datos.telefono}`,
    `Entrada: ${fechaSinAnio(c.entrada)} (${c.entrada.slice(0, 4)}) a las ${HORA_ENTRADA}`,
    `Salida: ${fechaSinAnio(c.salida)} (${c.salida.slice(0, 4)}) a las ${HORA_SALIDA}`,
    `${c.concepto}: ${euros(c.importe)}`,
  ];
  if (datos.personas) lineas.push(`Personas: ${datos.personas}`);
  if (datos.email) lineas.push(`Correo: ${datos.email}`);
  lineas.push("He leído y acepto las normas de la casa.");
  return `https://wa.me/${WHATSAPP_VILLA}?text=${encodeURIComponent(lineas.join("\n"))}`;
}
