/*
 * PricingSection — Villa Campito
 * Design: Accordion pricing by season + calendario de reservas con precios.
 */

import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { ChevronDown, CalendarDays, Euro, AlertTriangle } from "lucide-react";
import CalendarioReservas from "@/components/reservas/CalendarioReservas";
import { ANIOS_CON_TARIFAS, tablaTarifas } from "@shared/tarifas";

/* ─── Tarifas: salen de shared/tarifas.ts (la misma fuente que usa el cobro) ─── */
type BloqueTarifa = ReturnType<typeof tablaTarifas>[number];
const PRICING_BY_YEAR: Record<number, BloqueTarifa[]> = Object.fromEntries(
  ANIOS_CON_TARIFAS.map((anio) => [anio, tablaTarifas(anio)])
);

/* ─── Accordion Item ─── */
function PricingAccordion({ block, index }: { block: BloqueTarifa; index: number }) {
  const [open, setOpen] = useState(false);

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "-50px" }}
      transition={{ duration: 0.5, delay: index * 0.05 }}
      className="bg-white border border-[oklch(0.9_0.005_250)] overflow-hidden"
    >
      <button
        onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between gap-3 px-5 py-4 hover:bg-[oklch(0.98_0.003_80)] transition-colors cursor-pointer"
        aria-expanded={open}
      >
        <div className="flex items-center gap-3">
          <Euro className="w-4 h-4 text-[oklch(0.72_0.15_60)] flex-shrink-0" />
          <h3 className="font-heading text-base font-bold text-[oklch(0.28_0.07_245)] text-left">
            {block.period}
          </h3>
        </div>
        <ChevronDown
          className={`w-5 h-5 text-[oklch(0.5_0.01_250)] transition-transform duration-300 flex-shrink-0 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.3, ease: "easeInOut" }}
            className="overflow-hidden"
          >
            <div className="border-t border-[oklch(0.9_0.005_250)]">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-[oklch(0.9_0.005_250)]">
                      <th className="text-left px-5 py-2.5 font-semibold text-[oklch(0.5_0.01_250)] uppercase text-[10px] tracking-wide">
                        Concepto
                      </th>
                      <th className="text-right px-5 py-2.5 font-semibold text-[oklch(0.5_0.01_250)] uppercase text-[10px] tracking-wide">
                        Precio
                      </th>
                      <th className="text-right px-5 py-2.5 font-semibold text-[oklch(0.5_0.01_250)] uppercase text-[10px] tracking-wide hidden sm:table-cell">
                        Nota
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row) => (
                      <tr key={row.type} className="border-b border-[oklch(0.95_0.005_250)] last:border-0 hover:bg-[oklch(0.98_0.003_80)] transition-colors">
                        <td className="px-5 py-3 text-[oklch(0.28_0.07_245)] font-medium text-sm">
                          {row.type}
                          {row.note && (
                            <span className="block sm:hidden text-xs font-normal text-[oklch(0.5_0.01_250)] mt-0.5">
                              {row.note}
                            </span>
                          )}
                        </td>
                        <td className="px-5 py-3 text-right font-bold text-[oklch(0.28_0.07_245)] text-sm">
                          {row.price}
                        </td>
                        <td className="px-5 py-3 text-right text-[oklch(0.5_0.01_250)] text-xs hidden sm:table-cell">
                          {row.note}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

/* ─── Main Component ─── */
export default function PricingSection() {
  // El año en curso (o el último con tarifas publicadas). Desde noviembre se
  // enseña ya el año siguiente, que es el que se está reservando.
  const [year, setYear] = useState(() => {
    const hoy = new Date();
    const actual = hoy.getMonth() >= 10 && PRICING_BY_YEAR[hoy.getFullYear() + 1] ? hoy.getFullYear() + 1 : hoy.getFullYear();
    if (PRICING_BY_YEAR[actual]) return actual;
    const anios = Object.keys(PRICING_BY_YEAR).map(Number).sort((a, b) => a - b);
    return anios.find((a) => a > actual) ?? anios[anios.length - 1];
  });
  const pricingData = PRICING_BY_YEAR[year];

  return (
    <section id="tarifas" className="section-padding bg-[oklch(0.97_0.005_80)]">
      <div className="container">
        {/* Header */}
        <div className="mb-14">
          <div className="flex items-center gap-3 mb-4">
            <span className="w-10 h-[2px] bg-[oklch(0.72_0.15_60)]" />
            <span className="text-[oklch(0.72_0.15_60)] text-sm font-medium uppercase tracking-[0.15em]">
              Tarifas y disponibilidad
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-4 mb-4">
            <h2 className="font-heading text-3xl sm:text-4xl font-bold text-[oklch(0.28_0.07_245)]">
              Precios
            </h2>
            <div className="flex gap-2" role="tablist" aria-label="Seleccionar año de tarifas">
              {ANIOS_CON_TARIFAS.map((y) => (
                <button
                  key={y}
                  type="button"
                  role="tab"
                  aria-selected={year === y}
                  onClick={() => setYear(y)}
                  className={`px-6 py-3 text-xl sm:text-2xl font-heading font-bold border-2 transition-colors ${
                    year === y
                      ? "bg-[oklch(0.28_0.07_245)] text-white border-[oklch(0.28_0.07_245)]"
                      : "bg-white text-[oklch(0.28_0.07_245)] border-[oklch(0.9_0.005_250)] hover:border-[oklch(0.72_0.15_60)]"
                  }`}
                >
                  {y}
                </button>
              ))}
            </div>
          </div>
          <p className="text-[oklch(0.5_0.01_250)] text-lg max-w-2xl leading-relaxed">
            Elige tus días en el calendario: los libres salen en verde con su precio y los reservados en rojo.
          </p>
        </div>

        <div className="grid lg:grid-cols-5 gap-10 lg:gap-14">
          {/* Pricing Accordion */}
          <div className="lg:col-span-3 space-y-3">
            {pricingData.map((block, idx) => (
              <PricingAccordion key={`${year}-${block.period}`} block={block} index={idx} />
            ))}

            {/* Special note */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: "-50px" }}
              transition={{ duration: 0.5, delay: 0.3 }}
              className="bg-[oklch(0.72_0.15_60)]/10 border border-[oklch(0.72_0.15_60)]/30 p-5 flex items-start gap-3"
            >
              <AlertTriangle className="w-5 h-5 text-[oklch(0.72_0.15_60)] flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-heading font-bold text-[oklch(0.28_0.07_245)] text-sm mb-1">
                  Puentes y fechas especiales
                </p>
                <p className="text-[oklch(0.5_0.01_250)] text-sm leading-relaxed">
                  Los puentes, Semana Santa, Navidad, Fin de Año, Feria, Mundial de Motociclismo y Puro Latino tienen precios propios y mínimo de noches: los verás al elegir las fechas en el calendario. En los puentes el precio es por el total de noches (por ejemplo, 2 noches 560 € y 3 noches 660 €). Si alguna fecha dice «consulta», escríbenos por WhatsApp.
                </p>
              </div>
            </motion.div>
          </div>

          {/* Calendar */}
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, margin: "-50px" }}
            transition={{ duration: 0.5, delay: 0.2 }}
            // En el móvil el calendario de reservas va antes que las tablas.
            className="lg:col-span-2 order-first lg:order-none"
          >
            <div id="reservar" className="scroll-mt-24">
              <div className="flex items-center gap-3 mb-4">
                <CalendarDays className="w-5 h-5 text-[oklch(0.72_0.15_60)]" />
                <h3 className="font-heading text-lg font-bold text-[oklch(0.28_0.07_245)]">
                  Reserva online
                </h3>
              </div>
              <CalendarioReservas />
            </div>
          </motion.div>
        </div>
      </div>
    </section>
  );
}
