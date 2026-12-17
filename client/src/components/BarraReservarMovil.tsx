/*
 * BarraReservarMovil — Villa Campito
 * En el móvil, barra fija abajo con «Reservar» en cuanto se baja de la portada.
 * Se esconde mientras se ve el calendario de reservas.
 */

import { useEffect, useState } from "react";
import { CalendarCheck } from "lucide-react";

export default function BarraReservarMovil() {
  const [pasadaPortada, setPasadaPortada] = useState(false);
  const [calendarioVisible, setCalendarioVisible] = useState(false);

  useEffect(() => {
    const onScroll = () => setPasadaPortada(window.scrollY > window.innerHeight * 0.6);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const el = document.getElementById("reservar");
    if (!el || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(([e]) => setCalendarioVisible(e.isIntersecting), { threshold: 0.15 });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const visible = pasadaPortada && !calendarioVisible;

  return (
    <div
      className={`barra-reservar-movil sm:hidden fixed inset-x-0 bottom-0 z-[9998] p-2 bg-white/95 backdrop-blur border-t border-[oklch(0.9_0.005_250)] transition-transform duration-300 ${
        visible ? "translate-y-0" : "translate-y-full"
      }`}
      style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}
      aria-hidden={!visible}
    >
      <a
        href="#reservar"
        tabIndex={visible ? 0 : -1}
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("reservar")?.scrollIntoView({ behavior: "smooth" });
        }}
        className="flex items-center justify-center gap-2 w-full py-3 bg-[oklch(0.72_0.15_60)] text-white font-heading font-semibold uppercase tracking-wide text-sm"
      >
        <CalendarCheck className="w-5 h-5" />
        Reservar · ver precios y fechas
      </a>
    </div>
  );
}
