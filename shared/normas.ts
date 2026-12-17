// shared/normas.ts
// Normas de la casa y datos de contacto: los usa la web (sección de normas y
// preguntas frecuentes), el vale de la reserva y los mensajes de confirmación.

export const WHATSAPP_VILLA = "34640723374";
export const WHATSAPP_VILLA_TEXTO = "640 723 374";
export const CAPACIDAD_PERSONAS = 8;

export const NORMAS: Array<{ titulo: string; texto: string }> = [
  {
    titulo: "Normativa de ruidos",
    texto: "Se debe cumplir en todo momento con las normativas referentes a ruidos y emisiones acústicas municipales.",
  },
  {
    titulo: "Aparatos de sonido",
    texto: "Prohibido introducir en la villa cualquier aparato de sonido. La villa cuenta con uno propio limitado en volumen.",
  },
  {
    titulo: "Reuniones familiares",
    texto: "Se permiten reuniones familiares y de amigos para el disfrute de la piscina, solárium, barbacoas y demás instalaciones.",
  },
  {
    titulo: "Fiestas",
    texto: "Está totalmente prohibido cualquier tipo de fiesta que perturbe la convivencia vecinal.",
  },
  {
    titulo: "Capacidad",
    texto: "Capacidad para 8 personas durmiendo. Puede haber hasta un máximo de 15 personas disfrutando de las instalaciones.",
  },
  {
    titulo: "Horarios",
    texto: "Check-in: 14:00 h — Check-out: 10:00 h. Consultar la posibilidad de otros horarios.",
  },
  {
    titulo: "Limpieza a la salida",
    texto: "La propiedad hay que dejarla recogida a la salida y sin basura.",
  },
  {
    titulo: "Fianza",
    texto: "Inquilinos de menos de 30 años: 500€ de fianza para garantizar el cumplimiento de las normas y posibles deterioros.",
  },
];

export const AVISO_NORMAS =
  "El incumplimiento de estas normas puede suponer la pérdida total o parcial de la fianza depositada.";

export const TEXTO_RESERVA_FIRME = "La reserva es firme y, una vez reservada, no hay posibilidad de devolución.";
export const TEXTO_INSTRUCCIONES =
  "El día antes de tu llegada te llamaremos o te escribiremos por WhatsApp con las instrucciones de entrada.";
export const TEXTO_DUDAS = `Para cualquier duda, escríbenos por WhatsApp al ${WHATSAPP_VILLA_TEXTO}.`;
