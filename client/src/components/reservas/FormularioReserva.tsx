/*
 * FormularioReserva — Villa Campito
 * Nombre, teléfono, correo y personas (máx. 8), aceptación de las normas y pago con Stripe.
 * Si el pago online aún no está activo, la reserva se envía por WhatsApp.
 */

import { useState } from "react";
import { Loader2, Lock, Clock, Phone, MessageCircle, Mail } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { trpc } from "@/lib/trpc";
import { euros, fechaLarga, HORA_ENTRADA, HORA_SALIDA, type Cotizacion } from "@shared/tarifas";
import { CAPACIDAD_PERSONAS, TEXTO_INSTRUCCIONES } from "@shared/normas";
import { enlaceWhatsappReserva } from "./whatsappReserva";

type Props = {
  abierto: boolean;
  onCerrar: () => void;
  cotizacion: Extract<Cotizacion, { tipo: "precio" }>;
  pagoOnline: boolean;
  /** Alguien se adelantó: se cierra y se recarga el calendario. */
  onFechasOcupadas: () => void;
};

const CAMPO =
  "w-full px-3.5 py-3 bg-[oklch(0.97_0.005_80)] border border-[oklch(0.9_0.005_250)] text-[oklch(0.28_0.07_245)] text-base focus:border-[oklch(0.72_0.15_60)] focus:outline-none";
const ETIQUETA = "block text-xs font-semibold text-[oklch(0.5_0.01_250)] uppercase tracking-wide mb-1.5";

function sinAnio(f: string) {
  return fechaLarga(f).replace(/ de \d{4}$/, "");
}

export default function FormularioReserva({ abierto, onCerrar, cotizacion, pagoOnline, onFechasOcupadas }: Props) {
  const [nombre, setNombre] = useState("");
  const [telefono, setTelefono] = useState("");
  const [email, setEmail] = useState("");
  const [personas, setPersonas] = useState("");
  const [acepta, setAcepta] = useState(false);
  const [error, setError] = useState("");

  const utils = trpc.useUtils();
  const crear = trpc.reservas.crear.useMutation({
    onSuccess: ({ url }) => {
      window.location.href = url;
    },
    onError: (e) => {
      setError(e.message);
      if (e.data?.code === "CONFLICT") {
        // Precio, mínimo o disponibilidad cambiados: se recarga el calendario.
        utils.reservas.disponibilidad.invalidate();
        if (/ocupado|reservar alguno/i.test(e.message)) setTimeout(onFechasOcupadas, 2500);
      }
    },
  });

  const enviar = (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (nombre.trim().length < 2) return setError("Escribe tu nombre.");
    if (telefono.replace(/\D/g, "").length < 9) return setError("Escribe tu teléfono.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError("Escribe tu correo: te mandaremos ahí la confirmación.");
    if (!personas) return setError("Elige cuántas personas sois.");
    if (!acepta) return setError("Marca la casilla de las normas para continuar.");

    if (!pagoOnline) {
      window.open(
        enlaceWhatsappReserva(cotizacion, { nombre: nombre.trim(), telefono: telefono.trim(), email: email.trim(), personas }),
        "_blank"
      );
      return;
    }
    crear.mutate({
      primerDia: cotizacion.dias[0],
      ultimoDia: cotizacion.dias[cotizacion.dias.length - 1],
      nombre: nombre.trim(),
      telefono: telefono.trim(),
      email: email.trim(),
      personas: Number(personas),
      aceptaNormas: true,
      importeVisto: cotizacion.importe,
    });
  };

  return (
    <Dialog open={abierto} onOpenChange={(o) => !o && !crear.isPending && onCerrar()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg rounded-none p-5 sm:p-6">
        <DialogHeader>
          <DialogTitle className="font-heading text-xl text-[oklch(0.28_0.07_245)]">Reserva Villa Campito</DialogTitle>
          <DialogDescription className="sr-only">Datos para reservar y pagar la estancia</DialogDescription>
        </DialogHeader>

        {/* Resumen */}
        <div className="bg-[oklch(0.97_0.005_80)] p-4 text-sm text-[oklch(0.28_0.07_245)]">
          <div className="flex items-start gap-2">
            <Clock className="w-4 h-4 mt-0.5 shrink-0 text-[oklch(0.72_0.15_60)]" />
            <div>
              <p className="first-letter:uppercase">
                <strong>Entrada:</strong> {sinAnio(cotizacion.entrada)} a las <strong>{HORA_ENTRADA} h</strong>
              </p>
              <p className="first-letter:uppercase">
                <strong>Salida:</strong> {sinAnio(cotizacion.salida)} a las <strong>{HORA_SALIDA} h</strong>
              </p>
            </div>
          </div>
          <div className="flex items-center justify-between mt-3 pt-3 border-t border-[oklch(0.9_0.005_250)]">
            <span>{cotizacion.concepto}</span>
            <span className="font-heading text-xl font-bold">{euros(cotizacion.importe)}</span>
          </div>
        </div>

        <form onSubmit={enviar} className="space-y-4 mt-1">
          <div>
            <label htmlFor="reserva-nombre" className={ETIQUETA}>Nombre *</label>
            <input id="reserva-nombre" className={CAMPO} value={nombre} onChange={(e) => setNombre(e.target.value)} autoComplete="name" maxLength={200} />
          </div>
          <div>
            <label htmlFor="reserva-telefono" className={ETIQUETA}>Teléfono *</label>
            <input
              id="reserva-telefono"
              className={CAMPO}
              value={telefono}
              onChange={(e) => setTelefono(e.target.value)}
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="600 000 000"
              maxLength={40}
            />
          </div>
          <div>
            <label htmlFor="reserva-email" className={ETIQUETA}>Correo *</label>
            <input
              id="reserva-email"
              className={CAMPO}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder="tucorreo@ejemplo.com"
              maxLength={200}
            />
          </div>
          <div>
            <label htmlFor="reserva-personas" className={ETIQUETA}>Número de personas *</label>
            <select id="reserva-personas" className={CAMPO} value={personas} onChange={(e) => setPersonas(e.target.value)}>
              <option value="">Elige (máximo {CAPACIDAD_PERSONAS})</option>
              {Array.from({ length: CAPACIDAD_PERSONAS }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n} {n === 1 ? "persona" : "personas"}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-[oklch(0.55_0.01_250)]">
              La villa es para {CAPACIDAD_PERSONAS} personas como máximo.
            </p>
          </div>

          <div className="space-y-2 text-sm text-[oklch(0.4_0.01_250)] bg-[oklch(0.97_0.005_80)] p-3">
            <p className="flex items-start gap-2">
              <Mail className="w-4 h-4 mt-0.5 shrink-0 text-[oklch(0.72_0.15_60)]" />
              Al reservar te llegará la confirmación (tu vale de reserva) por WhatsApp y por correo.
            </p>
            <p className="flex items-start gap-2">
              <Phone className="w-4 h-4 mt-0.5 shrink-0 text-[oklch(0.72_0.15_60)]" />
              {TEXTO_INSTRUCCIONES}
            </p>
          </div>

          <label className="flex items-start gap-3 p-3 border border-[oklch(0.9_0.005_250)] cursor-pointer">
            <input type="checkbox" checked={acepta} onChange={(e) => setAcepta(e.target.checked)} className="mt-1 w-5 h-5 shrink-0 accent-[oklch(0.72_0.15_60)]" />
            <span className="text-sm text-[oklch(0.28_0.07_245)] leading-relaxed">
              He leído las{" "}
              <a href="/#normas" target="_blank" rel="noopener noreferrer" className="underline font-medium">normas de la casa</a>{" "}
              y estoy de acuerdo. Entiendo que <strong>la reserva es firme y una vez reservada no hay posibilidad de devolución</strong>.
              <span className="block text-xs text-[oklch(0.5_0.01_250)] mt-1">Inquilinos menores de 30 años: fianza de 500 € a la entrada.</span>
            </span>
          </label>

          {error && <p className="text-sm text-red-600" role="alert">{error}</p>}

          {pagoOnline ? (
            <button
              type="submit"
              disabled={crear.isPending}
              className="w-full flex items-center justify-center gap-2 py-4 bg-[oklch(0.72_0.15_60)] hover:bg-[oklch(0.66_0.15_60)] disabled:opacity-70 text-white font-heading font-semibold uppercase tracking-wide text-sm transition-colors"
            >
              {crear.isPending ? <Loader2 className="w-5 h-5 animate-spin" /> : <Lock className="w-4 h-4" />}
              Pagar {euros(cotizacion.importe)} y reservar
            </button>
          ) : (
            <button
              type="submit"
              className="w-full flex items-center justify-center gap-2 py-4 bg-[#25D366] hover:bg-[#20BD5A] text-white font-heading font-semibold uppercase tracking-wide text-sm transition-colors"
            >
              <MessageCircle className="w-5 h-5" />
              Enviar reserva por WhatsApp
            </button>
          )}
          {pagoOnline && (
            <p className="text-center text-xs text-[oklch(0.55_0.01_250)]">Pago seguro con tarjeta a través de Stripe.</p>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}
