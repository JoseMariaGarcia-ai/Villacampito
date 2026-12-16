/*
 * Reserva — página de vuelta del pago (/reserva/:codigo).
 * Comprueba el pago con el servidor y enseña la confirmación.
 */

import { useEffect, useRef, useState } from "react";
import { useParams } from "wouter";
import { CheckCircle2, Clock, Loader2, Phone, XCircle } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { euros, fechaLarga, HORA_ENTRADA, HORA_SALIDA } from "@shared/tarifas";

const WHATSAPP_VILLA = "34640723374";

export default function Reserva() {
  const { codigo = "" } = useParams<{ codigo: string }>();
  const params = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
  const sessionId = params.get("session_id") ?? undefined;
  const cancelada = params.get("cancelada") === "1";

  const cancelar = trpc.reservas.cancelar.useMutation();
  const yaCancelada = useRef(false);
  useEffect(() => {
    if (cancelada && !yaCancelada.current && /^[0-9a-f]{32}$/.test(codigo)) {
      yaCancelada.current = true;
      cancelar.mutate({ codigo });
    }
  }, [cancelada, codigo]);

  const estado = trpc.reservas.estado.useQuery(
    { codigo, sessionId },
    {
      enabled: /^[0-9a-f]{32}$/.test(codigo) && (!cancelada || cancelar.isSuccess || cancelar.isError),
      // Mientras el pago se confirma, se vuelve a mirar cada 3 s.
      refetchInterval: (q) => (q.state.data?.estado === "pendiente" ? 3000 : false),
      retry: 1,
    }
  );

  const r = estado.data;

  // Si tras un minuto el pago sigue sin confirmarse, se deja de esperar.
  const [esperaAgotada, setEsperaAgotada] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setEsperaAgotada(true), 60_000);
    return () => clearTimeout(t);
  }, []);
  const esperando = estado.isLoading || (r?.estado === "pendiente" && !cancelada && !esperaAgotada);

  return (
    <div className="min-h-screen bg-[oklch(0.97_0.005_80)] flex items-center justify-center p-4">
      <div className="bg-white border border-[oklch(0.9_0.005_250)] max-w-md w-full p-6 sm:p-8">
        <a href="/" className="font-heading text-sm font-bold text-[oklch(0.28_0.07_245)]">Villa Campito</a>

        {esperando ? (
          <div className="py-12 flex flex-col items-center gap-3 text-center text-[oklch(0.4_0.01_250)]">
            <Loader2 className="w-8 h-8 animate-spin" />
            <p>Comprobando el pago…</p>
          </div>
        ) : estado.isError || !r ? (
          <div className="py-10 text-center">
            <XCircle className="w-12 h-12 text-red-500 mx-auto mb-3" />
            <p className="text-[oklch(0.28_0.07_245)]">No encontramos esa reserva.</p>
            <a href={`https://wa.me/${WHATSAPP_VILLA}`} className="underline text-sm mt-3 inline-block">Escríbenos por WhatsApp</a>
          </div>
        ) : r.estado === "pagada" ? (
          <div className="pt-6">
            <CheckCircle2 className="w-14 h-14 text-[#25D366] mb-3" />
            <h1 className="font-heading text-2xl font-bold text-[oklch(0.28_0.07_245)]">¡Reserva confirmada, {r.nombre}!</h1>
            <p className="text-[oklch(0.45_0.01_250)] mt-1">Gracias por elegir Villa Campito.</p>

            <div className="mt-6 space-y-2 text-sm text-[oklch(0.28_0.07_245)] bg-[oklch(0.97_0.005_80)] p-4">
              <p className="flex items-start gap-2">
                <Clock className="w-4 h-4 mt-0.5 shrink-0 text-[oklch(0.72_0.15_60)]" />
                <span>
                  <strong>Entrada:</strong> <span className="first-letter:uppercase inline-block">{fechaLarga(r.entrada)}</span> a las {HORA_ENTRADA} h
                  <br />
                  <strong>Salida:</strong> <span className="first-letter:uppercase inline-block">{fechaLarga(r.salida)}</span> a las {HORA_SALIDA} h
                </span>
              </p>
              <p className="pt-2 border-t border-[oklch(0.9_0.005_250)] flex justify-between">
                <span>{r.concepto}</span>
                <strong>{euros(r.importe)} pagados</strong>
              </p>
            </div>

            <p className="mt-5 flex items-start gap-2 text-sm text-[oklch(0.4_0.01_250)]">
              <Phone className="w-4 h-4 mt-0.5 shrink-0 text-[oklch(0.72_0.15_60)]" />
              El día antes de tu llegada te llamaremos o te escribiremos por WhatsApp con las instrucciones de entrada.
            </p>
            <p className="mt-3 text-xs text-[oklch(0.55_0.01_250)]">
              La reserva es firme y no admite devolución. Si tienes cualquier duda, escríbenos al{" "}
              <a href={`https://wa.me/${WHATSAPP_VILLA}`} className="underline">640 723 374</a>.
            </p>
            <a href="/" className="mt-6 block text-center py-3 bg-[oklch(0.28_0.07_245)] text-white font-heading font-semibold uppercase tracking-wide text-sm">
              Volver a la web
            </a>
          </div>
        ) : r.estado === "pendiente" ? (
          <div className="pt-6">
            <h1 className="font-heading text-xl font-bold text-[oklch(0.28_0.07_245)]">Aún no nos consta el pago</h1>
            <p className="mt-3 text-sm text-[oklch(0.4_0.01_250)]">
              Si lo has completado, en unos minutos te llegará la confirmación y te escribiremos. Si no, puedes volver a
              intentarlo desde el calendario.
            </p>
            <a href={`https://wa.me/${WHATSAPP_VILLA}`} className="underline text-sm mt-4 inline-block">Escríbenos por WhatsApp</a>
          </div>
        ) : r.estado === "conflicto" ? (
          <div className="pt-6">
            <h1 className="font-heading text-xl font-bold text-[oklch(0.28_0.07_245)]">Pago recibido</h1>
            <p className="mt-3 text-sm text-[oklch(0.4_0.01_250)]">
              Hemos recibido tu pago, pero esas fechas se han ocupado mientras pagabas. Te llamamos enseguida para
              solucionarlo (cambiar las fechas o devolverte el dinero).
            </p>
            <a href={`https://wa.me/${WHATSAPP_VILLA}`} className="underline text-sm mt-4 inline-block">Escríbenos por WhatsApp</a>
          </div>
        ) : (
          <div className="pt-6">
            <h1 className="font-heading text-xl font-bold text-[oklch(0.28_0.07_245)]">No se ha completado el pago</h1>
            <p className="mt-3 text-sm text-[oklch(0.4_0.01_250)]">La reserva no se ha hecho y no se te ha cobrado nada. Puedes volver a intentarlo cuando quieras.</p>
            <a href="/#tarifas" className="mt-6 block text-center py-3 bg-[oklch(0.72_0.15_60)] text-white font-heading font-semibold uppercase tracking-wide text-sm">
              Volver al calendario
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
