/*
 * Reserva — página de vuelta del pago (/reserva/:codigo).
 * Comprueba el pago con el servidor y enseña el vale de la reserva (imprimible),
 * con horario, normas y contacto. El enlace es secreto (código de 32 caracteres).
 */

import { useEffect, useRef, useState } from "react";
import { useParams } from "wouter";
import { CheckCircle2, Loader2, Phone, XCircle, Mail, MessageCircle, Printer } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { euros, fechaLarga, HORA_ENTRADA, HORA_SALIDA } from "@shared/tarifas";
import {
  NORMAS,
  AVISO_NORMAS,
  TEXTO_RESERVA_FIRME,
  TEXTO_INSTRUCCIONES,
  WHATSAPP_VILLA,
  WHATSAPP_VILLA_TEXTO,
} from "@shared/normas";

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

  const montadaEn = useRef(Date.now());
  const estado = trpc.reservas.estado.useQuery(
    { codigo, sessionId },
    {
      enabled: /^[0-9a-f]{32}$/.test(codigo) && (!cancelada || cancelar.isSuccess || cancelar.isError),
      // Mientras el pago se confirma, se vuelve a mirar cada 3 s.
      // Pasado el primer minuto se espacia (no tiene sentido preguntar a Stripe cada 3 s).
      refetchInterval: (q) => (q.state.data?.estado === "pendiente" ? (Date.now() - montadaEn.current > 60_000 ? 30_000 : 3000) : false),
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
  const codigoValido = /^[0-9a-f]{32}$/.test(codigo);
  const esperando =
    (codigoValido && estado.isPending) || (r?.estado === "pendiente" && !cancelada && !esperaAgotada);

  return (
    <div className="min-h-screen bg-[oklch(0.97_0.005_80)] flex items-start sm:items-center justify-center p-3 sm:p-4 print:bg-white print:p-0">
      <div className="bg-white border border-[oklch(0.9_0.005_250)] max-w-lg w-full p-5 sm:p-8 my-4 print:border-0 print:my-0 print:p-2">
        <a href="/" className="font-heading text-sm font-bold text-[oklch(0.28_0.07_245)] print:hidden">Villa Campito</a>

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
          <Vale r={r} />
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
              Hemos recibido tu pago, pero tenemos que revisar un detalle de la reserva antes de confirmártela. Te
              escribimos o te llamamos hoy mismo para solucionarlo (cambiar las fechas o devolverte el dinero).
            </p>
            <a href={`https://wa.me/${WHATSAPP_VILLA}`} className="underline text-sm mt-4 inline-block">Escríbenos por WhatsApp</a>
          </div>
        ) : r.estado === "anulada" ? (
          <div className="pt-6">
            <h1 className="font-heading text-xl font-bold text-[oklch(0.28_0.07_245)]">Reserva anulada</h1>
            <p className="mt-3 text-sm text-[oklch(0.4_0.01_250)]">
              Esta reserva se ha anulado. Si tienes cualquier duda sobre ella o sobre el pago, escríbenos.
            </p>
            <a href={`https://wa.me/${WHATSAPP_VILLA}`} className="underline text-sm mt-4 inline-block">Escríbenos por WhatsApp</a>
          </div>
        ) : (
          <div className="pt-6">
            <h1 className="font-heading text-xl font-bold text-[oklch(0.28_0.07_245)]">No se ha completado el pago</h1>
            <p className="mt-3 text-sm text-[oklch(0.4_0.01_250)]">La reserva no se ha hecho y no se te ha cobrado nada. Puedes volver a intentarlo cuando quieras.</p>
            <a href="/#reservar" className="mt-6 block text-center py-3 bg-[oklch(0.72_0.15_60)] text-white font-heading font-semibold uppercase tracking-wide text-sm">
              Volver al calendario
            </a>
          </div>
        )}
      </div>
    </div>
  );
}

type DatosVale = {
  localizador: string;
  nombre: string;
  nombrePila: string;
  personas: number | null;
  entrada: string;
  salida: string;
  dias: number;
  importe: number;
  concepto: string;
  correo: string | null;
  telefono: string;
};

function Vale({ r }: { r: DatosVale }) {
  const fila = (etiqueta: string, valor: React.ReactNode) => (
    <div className="flex justify-between gap-4 py-2 border-b border-dashed border-[oklch(0.88_0.02_70)] last:border-0">
      <span className="text-[oklch(0.5_0.01_250)] text-sm shrink-0">{etiqueta}</span>
      <span className="text-right font-semibold text-[oklch(0.28_0.07_245)] text-sm min-w-0 [overflow-wrap:anywhere]">{valor}</span>
    </div>
  );
  return (
    <div className="pt-4">
      <div className="flex items-center gap-3 mb-4">
        <CheckCircle2 className="w-10 h-10 text-[#25D366] shrink-0 print:hidden" />
        <div>
          <h1 className="font-heading text-xl sm:text-2xl font-bold text-[oklch(0.28_0.07_245)]">
            ¡Reserva confirmada, {r.nombrePila}!
          </h1>
          <p className="text-sm text-[oklch(0.45_0.01_250)]">Gracias por elegir Villa Campito.</p>
        </div>
      </div>

      {/* Vale */}
      <div className="border-2 border-dashed border-[oklch(0.72_0.15_60)]">
        <div className="bg-[oklch(0.28_0.07_245)] text-white px-4 py-3 flex items-center justify-between [print-color-adjust:exact] [-webkit-print-color-adjust:exact]">
          <div>
            <p className="text-[10px] uppercase tracking-[0.2em] opacity-80">Vale de reserva</p>
            <p className="font-heading text-lg font-bold">Villa Campito</p>
            <p className="text-[11px] opacity-80">El Puerto de Santa María</p>
          </div>
          <p className="font-mono font-bold text-base">{r.localizador}</p>
        </div>
        <div className="px-4 py-2">
          {fila("Nombre", r.nombre)}
          {fila(
            "Entrada",
            <>
              <span className="first-letter:uppercase inline-block">{fechaLarga(r.entrada)}</span>
              <br />
              <span className="font-normal">a partir de las {HORA_ENTRADA} h</span>
            </>
          )}
          {fila(
            "Salida",
            <>
              <span className="first-letter:uppercase inline-block">{fechaLarga(r.salida)}</span>
              <br />
              <span className="font-normal">antes de las {HORA_SALIDA} h</span>
            </>
          )}
          {r.personas != null && fila("Personas", r.personas)}
          {fila(
            "Importe pagado",
            <>
              {euros(r.importe)} <span className="font-normal text-[oklch(0.5_0.01_250)]">({r.concepto})</span>
            </>
          )}
        </div>
      </div>

      {/* Confirmación enviada */}
      <div className="mt-4 text-sm text-[oklch(0.35_0.01_250)] bg-[oklch(0.97_0.005_80)] p-3 space-y-2">
        <p className="flex items-start gap-2">
          <Mail className="w-4 h-4 mt-0.5 shrink-0 text-[oklch(0.72_0.15_60)]" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            Te llegará esta confirmación por WhatsApp (al {r.telefono})
            {r.correo ? <> y por correo (a {r.correo})</> : null}.
          </span>
        </p>
        <p className="flex items-start gap-2">
          <Phone className="w-4 h-4 mt-0.5 shrink-0 text-[oklch(0.72_0.15_60)]" />
          <span>{TEXTO_INSTRUCCIONES}</span>
        </p>
      </div>

      {/* Normas */}
      <h2 className="mt-5 mb-2 font-heading text-base font-bold text-[oklch(0.28_0.07_245)]">Normas de la casa</h2>
      <ul className="space-y-1.5 text-[13px] print:text-[11px] print:space-y-0.5 text-[oklch(0.4_0.01_250)] leading-snug">
        {NORMAS.map((n) => (
          <li key={n.titulo}>
            <strong className="text-[oklch(0.28_0.07_245)]">{n.titulo}:</strong> {n.texto}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-[oklch(0.5_0.01_250)]">{AVISO_NORMAS}</p>
      <p className="mt-3 text-sm font-semibold text-[oklch(0.28_0.07_245)]">{TEXTO_RESERVA_FIRME}</p>

      <p className="mt-4 text-sm text-center text-[oklch(0.28_0.07_245)] break-inside-avoid">
        ¿Alguna duda? Escríbenos por WhatsApp al{" "}
        <a href={`https://wa.me/${WHATSAPP_VILLA}`} className="font-bold text-[#16a34a] underline whitespace-nowrap">
          {WHATSAPP_VILLA_TEXTO}
        </a>
      </p>

      <div className="mt-5 grid grid-cols-2 gap-2 print:hidden">
        <button
          type="button"
          onClick={() => window.print()}
          className="flex items-center justify-center gap-2 px-2 py-3 border border-[oklch(0.28_0.07_245)] text-[oklch(0.28_0.07_245)] font-heading font-semibold uppercase tracking-wide text-xs"
        >
          <Printer className="w-4 h-4" /> Guardar / imprimir
        </button>
        <a
          href={`https://wa.me/${WHATSAPP_VILLA}`}
          className="flex items-center justify-center gap-2 py-3 bg-[#25D366] text-white font-heading font-semibold uppercase tracking-wide text-xs"
        >
          <MessageCircle className="w-4 h-4" /> WhatsApp
        </a>
      </div>
      <a href="/" className="mt-2 block text-center py-3 text-sm text-[oklch(0.45_0.01_250)] underline print:hidden">
        Volver a la web
      </a>
    </div>
  );
}
