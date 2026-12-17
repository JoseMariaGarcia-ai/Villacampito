import { useState, useEffect } from "react";
import { trpc } from "@/lib/trpc";
import { X, CalendarCheck } from "lucide-react";

const POPUP_DELAY_MS = 5_000; // 5 seconds
const CLAVE_CERRADA = "villacampito-oferta-cerrada";

export default function OfferPopup() {
  const [visible, setVisible] = useState(false);

  const { data } = trpc.offers.getActive.useQuery(undefined, {
    refetchOnWindowFocus: false,
    staleTime: 60_000,
  });

  const offer = data?.offer;
  const offerId = offer?.id;

  // Depende del id (no del objeto, que cambia en cada recarga de datos) y no
  // vuelve a salir en la misma visita si ya se cerró.
  useEffect(() => {
    if (offerId == null) return;
    try {
      if (sessionStorage.getItem(CLAVE_CERRADA) === String(offerId)) return;
    } catch {
      /* sin almacenamiento: se enseña igual */
    }

    const timer = setTimeout(() => {
      // No se pone encima del formulario de reserva u otro diálogo abierto.
      if (document.querySelector('[role="dialog"][data-state="open"]')) return;
      setVisible(true);
    }, POPUP_DELAY_MS);

    return () => clearTimeout(timer);
  }, [offerId]);

  const handleClose = () => {
    setVisible(false);
    try {
      if (offerId != null) sessionStorage.setItem(CLAVE_CERRADA, String(offerId));
    } catch {
      /* da igual */
    }
  };

  if (!visible || !offer) return null;

  const hasImage = !!offer.imageUrl;

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={offer.title}
      onKeyDown={(e) => e.key === "Escape" && handleClose()}
    >
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/50 backdrop-blur-sm animate-in fade-in duration-300"
        onClick={handleClose}
      />

      {/* Popup — sized to fit 600x600 image */}
      <div
        className={`relative bg-white rounded-2xl shadow-2xl overflow-hidden animate-in zoom-in-95 fade-in duration-300 w-full ${
          hasImage ? "max-w-[900px]" : "max-w-md"
        }`}
      >
        {/* Close button */}
        <button
          onClick={handleClose}
          className="absolute top-3 right-3 p-1.5 rounded-full bg-white/90 hover:bg-white transition-colors z-10 shadow-sm"
          aria-label="Cerrar"
        >
          <X className="w-4 h-4 text-gray-600" />
        </button>

        {/* Layout: horizontal on desktop, stacked on mobile */}
        <div className={hasImage ? "flex flex-col sm:flex-row" : ""}>
          {/* Left: text content */}
          <div className={`p-6 ${hasImage ? "sm:flex-1 flex flex-col justify-center" : ""}`}>
            {/* Top accent bar (only if no image) */}
            {!hasImage && (
              <div className="h-1.5 bg-gradient-to-r from-[oklch(0.72_0.15_60)] to-[oklch(0.65_0.18_40)] -mx-6 -mt-6 mb-5 rounded-t-2xl" />
            )}


            {/* Title */}
            <h3 className="text-xl font-bold text-gray-900 mb-2">
              {offer.title}
            </h3>

            {/* Discount badge */}
            {offer.discount && (
              <div className="inline-block mb-3 px-4 py-1.5 bg-gradient-to-r from-[oklch(0.72_0.15_60)] to-[oklch(0.65_0.18_40)] text-white text-sm font-bold rounded-lg">
                {offer.discount}
              </div>
            )}

            {/* Description */}
            <p className="text-gray-600 text-sm leading-relaxed mb-5">
              {offer.description}
            </p>

            {/* CTA buttons */}
            <div className="flex gap-3">
              <a
                href="/#reservar"
                onClick={(e) => {
                  e.preventDefault();
                  handleClose();
                  document.getElementById("reservar")?.scrollIntoView({ behavior: "smooth" });
                }}
                autoFocus
                className="flex-1 flex items-center justify-center gap-2 py-3 bg-[oklch(0.72_0.15_60)] hover:bg-[oklch(0.66_0.15_60)] text-white rounded-xl font-semibold text-sm transition-colors"
              >
                <CalendarCheck className="w-4 h-4" />
                Reservar
              </a>
              <button
                onClick={handleClose}
                className="px-4 py-3 border border-gray-200 text-gray-600 hover:bg-gray-50 rounded-xl font-medium text-sm transition-colors"
              >
                Cerrar
              </button>
            </div>
          </div>

          {/* Right: image 600x600 */}
          {hasImage && (
            <div className="order-first sm:order-last shrink-0 bg-gray-50">
              <img
                src={offer.imageUrl!}
                alt={offer.title}
                className="w-full h-64 sm:w-[300px] sm:h-[300px] object-contain"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
