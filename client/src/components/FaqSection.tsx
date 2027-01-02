/*
 * FaqSection — Villa Campito
 * Preguntas frecuentes: reservas, pago, horarios, normas y la casa.
 */

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { HORA_ENTRADA, HORA_SALIDA } from "@shared/tarifas";
import {
  CAPACIDAD_PERSONAS,
  TEXTO_INSTRUCCIONES,
  TEXTO_RESERVA_FIRME,
  WHATSAPP_VILLA,
  WHATSAPP_VILLA_TEXTO,
} from "@shared/normas";

const irAReservar = (e: React.MouseEvent) => {
  e.preventDefault();
  document.querySelector("#reservar")?.scrollIntoView({ behavior: "smooth" });
};

const PREGUNTAS: Array<{ p: string; r: React.ReactNode }> = [
  {
    p: "¿Cómo reservo?",
    r: (
      <>
        En el{" "}
        <a href="#reservar" onClick={irAReservar} className="underline font-medium">
          calendario de reservas
        </a>{" "}
        toca el día de entrada y el último día de tu estancia: verás el precio al momento. Rellena tu nombre, teléfono,
        correo y número de personas, acepta las normas y paga con tarjeta. En un minuto tienes la reserva hecha.
      </>
    ),
  },
  {
    p: "¿Cómo se paga? ¿Es seguro?",
    r: "Con tarjeta, en la página de pago de Stripe, la plataforma de pagos que usan millones de empresas. Nosotros no vemos ni guardamos los datos de tu tarjeta.",
  },
  {
    p: "¿Cómo sé que mi reserva está confirmada?",
    r: "Nada más pagar verás tu vale de reserva en pantalla y te llegará la confirmación por WhatsApp y por correo, con las fechas, el horario, el importe y las normas de la casa.",
  },
  {
    p: "¿A qué hora es la entrada y la salida?",
    r: `La entrada es a partir de las ${HORA_ENTRADA} h y la salida antes de las ${HORA_SALIDA} h del día siguiente a tu último día. Si necesitas otro horario, pregúntanos.`,
  },
  {
    p: "¿Cómo recojo las llaves?",
    r: TEXTO_INSTRUCCIONES,
  },
  {
    p: "¿Puedo cancelar y recuperar el dinero?",
    r: TEXTO_RESERVA_FIRME + " Por eso, antes de pagar, te pedimos que confirmes que estás de acuerdo.",
  },
  {
    p: "¿Hay un mínimo de días?",
    r: "Depende de la temporada. En temporada alta el fin de semana es de 2 días como mínimo (viernes y sábado, sábado y domingo o de viernes a domingo) y en agosto se reserva por semanas completas, de lunes a lunes. El calendario te lo indica al elegir el día.",
  },
  {
    p: "¿Hay descuentos?",
    r: "Sí: si reservas 2 o más días entre semana (de lunes a jueves), esos días tienen un 20 % de descuento. En las estancias de más de 7 días (fuera de agosto), la primera semana va a su precio y las noches a partir de la octava tienen un 20 % de descuento. En agosto, de lunes a lunes: semana 3.500 €, quincena 6.500 €, 3 semanas 9.500 € y 4 semanas 12.000 €. El calendario te da el precio final al momento.",
  },
  {
    p: "¿Cuántas personas pueden alojarse?",
    r: `Hasta ${CAPACIDAD_PERSONAS} personas durmiendo. De día pueden estar hasta 15 personas disfrutando de las instalaciones (piscina, barbacoa…).`,
  },
  {
    p: "¿Hay que dejar fianza?",
    r: "Solo si los inquilinos tienen menos de 30 años: 500 € de fianza a la entrada, para garantizar el cumplimiento de las normas y posibles deterioros.",
  },
  {
    p: "¿Se admiten mascotas?",
    r: "Sí, se admiten mascotas.",
  },
  {
    p: "¿Se pueden hacer fiestas o traer música?",
    r: "No se permiten fiestas que molesten a los vecinos ni traer aparatos de sonido: la villa tiene su propio equipo de música, limitado en volumen. Sí se permiten reuniones de familia y amigos para disfrutar de la piscina y la barbacoa.",
  },
  {
    p: "¿Hay aparcamiento, wifi y aire acondicionado?",
    r: "Sí: garaje privado, wifi, aire acondicionado y calefacción, y ventiladores en todas las habitaciones.",
  },
  {
    p: "¿Por qué algunas fechas dicen «consulta»?",
    r: "Son fechas con precio especial que aún no tienen precio publicado (por ejemplo, eventos cuya fecha todavía no se ha anunciado). Los puentes, Semana Santa, Navidad, Fin de Año y los eventos con precio se reservan directamente en el calendario. Para la consulta, escríbenos por WhatsApp y te damos el precio al momento.",
  },
  {
    p: "Tengo otra duda",
    r: (
      <>
        Escríbenos por WhatsApp al{" "}
        <a href={`https://wa.me/${WHATSAPP_VILLA}`} target="_blank" rel="noopener noreferrer" className="underline font-semibold text-[#16a34a]">
          {WHATSAPP_VILLA_TEXTO}
        </a>{" "}
        y te contestamos enseguida.
      </>
    ),
  },
];

export default function FaqSection() {
  return (
    <section id="preguntas" className="section-padding bg-white">
      <div className="container max-w-3xl">
        <div className="mb-10">
          <div className="flex items-center gap-3 mb-4">
            <span className="w-10 h-[2px] bg-[oklch(0.72_0.15_60)]" />
            <span className="text-[oklch(0.72_0.15_60)] text-sm font-medium uppercase tracking-[0.15em]">Dudas</span>
          </div>
          <h2 className="font-heading text-3xl sm:text-4xl font-bold text-[oklch(0.28_0.07_245)]">Preguntas frecuentes</h2>
        </div>
        <Accordion type="single" collapsible className="border-t border-[oklch(0.9_0.005_250)]">
          {PREGUNTAS.map((q, i) => (
            <AccordionItem key={q.p} value={`p${i}`} className="border-[oklch(0.9_0.005_250)]">
              <AccordionTrigger className="text-left text-base font-semibold text-[oklch(0.28_0.07_245)] hover:no-underline py-4">
                {q.p}
              </AccordionTrigger>
              <AccordionContent className="text-[15px] text-[oklch(0.42_0.01_250)] leading-relaxed">{q.r}</AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </div>
    </section>
  );
}
