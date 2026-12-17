/*
 * ReservasPanel — panel /admin
 * Reservas online (pagadas, pendientes, canceladas) y fechas con precio
 * especial, que no se reservan online sino por WhatsApp.
 */

import { useState } from "react";
import { Loader2, Trash2, Send, Star, UserCheck } from "lucide-react";
import { trpc } from "@/lib/trpc";
import PreciosPorDia from "./PreciosPorDia";
import { diasEntre, euros, fechaCorta, esFechaValida, sumarDias } from "@shared/tarifas";

const localizador = (id: number) => `VC-${String(id).padStart(4, "0")}`;

const ESTADO: Record<string, { texto: string; clase: string }> = {
  pagada: { texto: "Pagada", clase: "bg-green-100 text-green-700" },
  pendiente: { texto: "Pagando…", clase: "bg-amber-100 text-amber-700" },
  conflicto: { texto: "Pagada · FECHAS OCUPADAS", clase: "bg-red-100 text-red-700" },
  cancelada: { texto: "Cancelada", clase: "bg-gray-100 text-gray-500" },
  expirada: { texto: "Sin pagar", clase: "bg-gray-100 text-gray-500" },
};

export default function ReservasPanel({ password }: { password: string }) {
  const [verTodas, setVerTodas] = useState(false);
  const utils = trpc.useUtils();
  const lista = trpc.reservas.listar.useQuery({ password }, { refetchInterval: 30_000 });
  const anular = trpc.reservas.anular.useMutation({ onSuccess: () => utils.reservas.listar.invalidate() });
  const reenviar = trpc.reservas.reenviarAviso.useMutation();
  const reenviarCliente = trpc.reservas.reenviarConfirmacion.useMutation();

  const reservas = (lista.data?.reservas ?? []).filter(
    (r) => verTodas || r.estado === "pagada" || r.estado === "conflicto" || r.estado === "pendiente"
  );

  return (
    <div className="flex flex-col gap-8">
      <section>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-semibold text-gray-800">Reservas online</h2>
          <label className="flex items-center gap-2 text-sm text-gray-500">
            <input type="checkbox" checked={verTodas} onChange={(e) => setVerTodas(e.target.checked)} />
            Ver también las no pagadas
          </label>
        </div>

        {lista.isLoading ? (
          <Loader2 className="w-5 h-5 animate-spin text-gray-400" />
        ) : reservas.length === 0 ? (
          <p className="text-sm text-gray-500">Todavía no hay reservas online.</p>
        ) : (
          <div className="flex flex-col divide-y divide-gray-100 border border-gray-100 rounded-lg">
            {reservas.map((r) => {
              const e = ESTADO[r.estado] ?? ESTADO.cancelada;
              return (
                <div key={r.id} className="p-3 flex flex-col sm:flex-row sm:items-center gap-2 justify-between">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-800">
                      {r.nombre} · <a href={`https://wa.me/${r.telefono}`} target="_blank" rel="noopener noreferrer" className="text-green-700">+{r.telefono}</a>
                    </p>
                    <p className="text-xs text-gray-500">
                      Entrada {fechaCorta(r.entrada)} 14:00 · Salida {fechaCorta(r.salida)} 10:00 · {r.concepto} ·{" "}
                      <strong>{euros(r.importeCent / 100)}</strong>
                      {r.personas ? ` · ${r.personas} pers.` : ""}
                      {r.email ? ` · ${r.email}` : ""}
                    </p>
                    {r.estado === "pagada" && (
                      <p className="text-[11px] text-gray-400">
                        {localizador(r.id)} · Vale al cliente: WhatsApp {r.confirmacionWaAt ? "✓" : "pendiente"} · correo{" "}
                        {r.confirmacionEmailAt ? "✓" : "pendiente"}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className={`text-xs px-2 py-1 rounded-full ${e.clase}`}>{e.texto}</span>
                    {(r.estado === "pagada" || r.estado === "conflicto") && (
                      <button
                        onClick={() => reenviar.mutate({ password, id: r.id })}
                        disabled={reenviar.isPending}
                        className="p-2 rounded-lg text-gray-400 hover:bg-gray-100"
                        aria-label="Volver a mandar el aviso"
                        title="Volver a mandar el aviso"
                      >
                        <Send className="w-4 h-4" />
                      </button>
                    )}
                    {r.estado === "pagada" && (
                      <button
                        onClick={() => reenviarCliente.mutate({ password, id: r.id })}
                        disabled={reenviarCliente.isPending}
                        className="p-2 rounded-lg text-gray-400 hover:bg-gray-100"
                        aria-label="Volver a mandar la confirmación al cliente"
                        title="Volver a mandar la confirmación (vale) al cliente"
                      >
                        <UserCheck className="w-4 h-4" />
                      </button>
                    )}
                    {r.estado !== "cancelada" && r.estado !== "expirada" && (
                      <button
                        onClick={() => {
                          if (
                            window.confirm(
                              `¿Anular la reserva de ${r.nombre}? Se liberan sus días en el calendario. El dinero NO se devuelve desde aquí (se hace en Stripe).`
                            )
                          ) {
                            anular.mutate({ password, id: r.id });
                          }
                        }}
                        className="p-2 rounded-lg text-gray-400 hover:bg-red-50 hover:text-red-500"
                        aria-label="Anular reserva"
                        title="Anular reserva"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {reenviar.isSuccess && (
          <p className="mt-2 text-xs text-gray-500">
            Aviso reenviado: correo {reenviar.data.correo ? "✓" : "✗ (falta configurar Resend)"} · WhatsApp {reenviar.data.whatsapp ? "✓" : "✗"}
          </p>
        )}
        {reenviarCliente.isSuccess && (
          <p className="mt-1 text-xs text-gray-500">
            Confirmación al cliente: WhatsApp {reenviarCliente.data.wa ? "✓" : "✗ (WhatsApp desconectado)"} · correo{" "}
            {reenviarCliente.data.email ? "✓" : "✗ (falta configurar Resend)"}
          </p>
        )}
        {(reenviar.error || reenviarCliente.error || anular.error) && (
          <p className="mt-1 text-xs text-red-600">{(reenviar.error || reenviarCliente.error || anular.error)?.message}</p>
        )}
      </section>

      <PreciosPorDia password={password} />

      <FechasEspeciales password={password} />
    </div>
  );
}

function FechasEspeciales({ password }: { password: string }) {
  const utils = trpc.useUtils();
  const lista = trpc.reservas.especiales.useQuery({ password });
  const marcar = trpc.reservas.marcarEspeciales.useMutation({
    onSuccess: () => {
      utils.reservas.especiales.invalidate();
      utils.reservas.disponibilidad.invalidate();
      setDesde("");
      setHasta("");
      setMotivo("");
    },
  });
  const quitar = trpc.reservas.quitarEspeciales.useMutation({
    onSuccess: () => {
      utils.reservas.especiales.invalidate();
      utils.reservas.disponibilidad.invalidate();
    },
  });
  const [desde, setDesde] = useState("");
  const [hasta, setHasta] = useState("");
  const [motivo, setMotivo] = useState("");

  const anadir = (e: React.FormEvent) => {
    e.preventDefault();
    const fin = hasta || desde;
    if (!esFechaValida(desde) || !esFechaValida(fin) || fin < desde) return;
    marcar.mutate({ password, fechas: diasEntre(desde, fin), motivo: motivo.trim() || undefined });
  };

  // Agrupa días seguidos con el mismo motivo: «24/12 – 26/12 · Navidad».
  const grupos: Array<{ desde: string; hasta: string; motivo: string | null; fechas: string[] }> = [];
  for (const f of lista.data?.fechas ?? []) {
    const ultimo = grupos[grupos.length - 1];
    if (ultimo && ultimo.motivo === f.motivo && sumarDias(ultimo.hasta, 1) === f.fecha) {
      ultimo.hasta = f.fecha;
      ultimo.fechas.push(f.fecha);
    } else {
      grupos.push({ desde: f.fecha, hasta: f.fecha, motivo: f.motivo, fechas: [f.fecha] });
    }
  }

  return (
    <section>
      <h2 className="font-semibold text-gray-800 mb-1 flex items-center gap-2">
        <Star className="w-4 h-4 text-amber-500" /> Fechas con precio especial
      </h2>
      <p className="text-sm text-gray-500 mb-3">
        Estos días no se pueden reservar online: el cliente ve «consulta» y te escribe por WhatsApp. Añade aquí la Feria,
        el Mundial de Motociclismo, Puro Latino, puentes…
      </p>
      <form onSubmit={anadir} className="flex flex-col sm:flex-row sm:items-end gap-2 mb-3">
        <label className="flex flex-col text-xs text-gray-500 gap-1">
          Desde
          <input type="date" value={desde} onChange={(e) => setDesde(e.target.value)} className="border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-800" />
        </label>
        <label className="flex flex-col text-xs text-gray-500 gap-1">
          Hasta (si es más de un día)
          <input type="date" value={hasta} min={desde || undefined} onChange={(e) => setHasta(e.target.value)} className="border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-800" />
        </label>
        <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Motivo (Feria, puente…)" maxLength={100} className="flex-1 border border-gray-200 rounded-lg px-3 py-2 text-sm" />
        <button type="submit" disabled={!desde || marcar.isPending} className="bg-[oklch(0.28_0.07_245)] text-white px-4 py-2 rounded-lg text-sm disabled:opacity-50">
          Añadir
        </button>
      </form>
      <div className="flex flex-wrap gap-2">
        {grupos.map((g) => (
          <span key={g.desde} className="inline-flex items-center gap-1.5 bg-amber-50 border border-amber-200 text-amber-800 text-xs px-2.5 py-1 rounded-full">
            {fechaCorta(g.desde)}
            {g.hasta !== g.desde ? ` – ${fechaCorta(g.hasta)}` : ""}
            {g.motivo ? ` · ${g.motivo}` : ""}
            <button
              onClick={() => quitar.mutate({ password, fechas: g.fechas })}
              className="ml-1 text-amber-600 hover:text-red-600"
              aria-label={`Quitar ${fechaCorta(g.desde)}`}
            >
              ×
            </button>
          </span>
        ))}
      </div>
    </section>
  );
}
