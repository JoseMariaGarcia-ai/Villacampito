/*
 * ReservasPanel — panel /admin
 * Reservas online (pagadas, pendientes, canceladas) y fechas con precio
 * especial, que no se reservan online sino por WhatsApp.
 */

import { useState } from "react";
import { Loader2, Trash2, Send, Star, UserCheck, RefreshCw, Copy, Link2, CreditCard } from "lucide-react";
import { trpc } from "@/lib/trpc";
import PreciosPorDia from "./PreciosPorDia";
import PuentesPanel from "./PuentesPanel";
import { diasEntre, euros, fechaCorta, esFechaValida, sumarDias } from "@shared/tarifas";

const localizador = (id: number) => `VC-${String(id).padStart(4, "0")}`;

const ESTADO: Record<string, { texto: string; clase: string }> = {
  pagada: { texto: "Pagada", clase: "bg-green-100 text-green-700" },
  pendiente: { texto: "Pagando…", clase: "bg-amber-100 text-amber-700" },
  conflicto: { texto: "Pagada · REVISAR (fechas o importe)", clase: "bg-red-100 text-red-700" },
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

      <ConexionStripe password={password} />
      <SincronizacionBooking password={password} canal="booking" />
      <SincronizacionBooking password={password} canal="vrbo" />

      <PuentesPanel password={password} />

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

function fechaHora(iso: string): string {
  return new Date(iso).toLocaleString("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/** Estado de Stripe (cobro de las reservas) y botón para crear el aviso de pago. */
function ConexionStripe({ password }: { password: string }) {
  const utils = trpc.useUtils();
  const estado = trpc.reservas.estadoStripe.useQuery({ password }, { refetchOnWindowFocus: false });
  const crear = trpc.reservas.crearWebhookStripe.useMutation({ onSettled: () => utils.reservas.estadoStripe.invalidate() });
  const e = estado.data;
  const fila = (ok: boolean, texto: string) => (
    <p className={ok ? "text-green-700" : "text-amber-700"}>
      {ok ? "✓" : "•"} {texto}
    </p>
  );
  return (
    <section>
      <h2 className="font-semibold text-gray-800 mb-1 flex items-center gap-2">
        <CreditCard className="w-4 h-4 text-[#635bff]" /> Cobro con Stripe
      </h2>
      {estado.isLoading ? (
        <Loader2 className="w-5 h-5 animate-spin text-gray-400" />
      ) : !e ? (
        <p className="text-sm text-red-600">No se ha podido leer el estado de Stripe.</p>
      ) : (
        <div className="border border-gray-200 rounded-lg p-3 text-sm space-y-1">
          {fila(e.clave, e.clave ? `Clave puesta (${e.modo === "real" ? "cobros reales" : "modo de pruebas: no cobra de verdad"})` : "Falta la clave: ponla en Railway como STRIPE_SECRET_KEY")}
          {e.cuenta && (
            <>
              {fila(e.cuenta.cobrosActivos, e.cuenta.cobrosActivos ? `Cuenta lista para cobrar${e.cuenta.nombre ? ` (${e.cuenta.nombre})` : ""}` : "La cuenta aún no puede cobrar: termina de activarla en Stripe")}
              {fila(e.cuenta.pagosActivos, e.cuenta.pagosActivos ? "Transferencias a tu banco activas" : "Falta la cuenta bancaria para recibir el dinero")}
              {fila(!!e.cuenta.extracto, e.cuenta.extracto ? `En el extracto del cliente: «${e.cuenta.extracto}»` : "Sin sufijo en el extracto (falta el descriptor abreviado en Stripe)")}
            </>
          )}
          {e.clave &&
            fila(
              e.aviso.enStripe && e.aviso.activo && e.aviso.eventosCompletos && !!e.aviso.secreto,
              e.aviso.enStripe && e.aviso.secreto ? "Aviso de pago creado" : "Falta el aviso de pago (pulsa el botón)"
            )}
          {e.clave && e.aviso.enStripe && e.aviso.secreto && (
            <p className="text-xs text-gray-500">
              {e.aviso.ultimo ? `Último aviso recibido de Stripe: ${fechaHora(e.aviso.ultimo)}` : "Aún no ha llegado ningún aviso de Stripe (llega al haber pagos)."}
            </p>
          )}
          {e.error && <p className="text-xs text-red-600">{e.error}</p>}
          {e.clave && !(e.aviso.enStripe && e.aviso.secreto) && (
            <button
              type="button"
              onClick={() => crear.mutate({ password })}
              disabled={crear.isPending}
              className="mt-2 bg-[#635bff] text-white px-3 py-1.5 rounded-lg text-sm disabled:opacity-50"
            >
              {crear.isPending ? "Creando…" : "Crear el aviso de pago en Stripe"}
            </button>
          )}
          {crear.error && <p className="text-xs text-red-600">{crear.error.message}</p>}
        </div>
      )}
    </section>
  );
}

const CANALES_TEXTO = {
  booking: {
    nombre: "Booking",
    otro: "Vrbo",
    color: "text-[#003580]",
    exportar: "En la extranet de Booking: Tarifas y disponibilidad → Sincronizar calendarios → Exportar calendario. Copia la dirección y pégala aquí.",
    importar: "En Booking: Sincronizar calendarios → Importar calendario. Pega esta dirección (es privada: no la compartas).",
    ejemplo: "https://ical.booking.com/v1/export?t=…",
  },
  vrbo: {
    nombre: "Vrbo",
    otro: "Booking",
    color: "text-[#1e3f8a]",
    exportar: "En Vrbo: Calendario → Importar / Exportar calendario → Exportar calendario. Copia la dirección y pégala aquí.",
    importar: "En Vrbo: Calendario → Importar / Exportar calendario → Importar calendario. Pega esta dirección (es privada y distinta de la de Booking: no uses la de Booking en Vrbo).",
    ejemplo: "https://www.vrbo.com/icalendar/…",
  },
} as const;

/** Conectar el calendario con Booking o con Vrbo (iCal en los dos sentidos). */
function SincronizacionBooking({ password, canal = "booking" }: { password: string; canal?: "booking" | "vrbo" }) {
  const t = CANALES_TEXTO[canal];
  const utils = trpc.useUtils();
  const estado = trpc.reservas.sincronizacion.useQuery({ password, canal }, { refetchInterval: 60_000 });
  const refrescar = () => {
    utils.reservas.sincronizacion.invalidate();
    utils.reservas.disponibilidad.invalidate();
    utils.calendar.getOccupiedDates.invalidate();
  };
  const guardar = trpc.reservas.guardarBooking.useMutation({
    onSuccess: () => {
      setUrl("");
      refrescar();
    },
    onError: refrescar,
  });
  const sincronizar = trpc.reservas.sincronizarBooking.useMutation({
    onSuccess: () => {
      refrescar();
      setTimeout(() => sincronizar.reset(), 6000);
    },
    onError: refrescar,
  });
  const mantener = trpc.reservas.mantenerCopiasBooking.useMutation({ onSuccess: refrescar, onError: refrescar });
  const [url, setUrl] = useState("");
  const [copiado, setCopiado] = useState(false);
  const e = estado.data;

  const copiar = async () => {
    if (!e?.urlExport) return;
    try {
      await navigator.clipboard.writeText(e.urlExport);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2000);
    } catch {
      /* el texto se puede copiar a mano */
    }
  };
  const error = guardar.error?.message || sincronizar.error?.message || mantener.error?.message;

  return (
    <section>
      <h2 className="font-semibold text-gray-800 mb-1 flex items-center gap-2">
        <Link2 className={`w-4 h-4 ${t.color}`} /> Sincronización con {t.nombre}
      </h2>
      <p className="text-sm text-gray-500 mb-3">
        Los días ocupados en {t.nombre} se cierran solos en la web (se revisa cada 15 minutos) y las reservas y cierres de
        la web se cierran en {t.nombre}. Con los dos conectados, la web le pasa también a {t.nombre} los días ocupados en{" "}
        {t.otro}, como respaldo.
      </p>
      {estado.isLoading ? (
        <Loader2 className="w-5 h-5 animate-spin text-gray-400" />
      ) : (
        <div className="space-y-4">
          <div className="border border-gray-200 rounded-lg p-3">
            <p className="text-sm font-medium text-gray-800">1. De {t.nombre} a la web</p>
            {e?.conectado ? (
              <div className="mt-1 text-sm text-gray-600 space-y-1">
                <p>
                  Conectado: <span className="font-mono text-xs break-all">{e.urlBooking}</span>
                </p>
                <p>
                  {e.ultimaSync ? `Última lectura: ${fechaHora(e.ultimaSync)} · ${e.dias ?? 0} noches ocupadas en ${t.nombre}` : "Aún no se ha leído."}
                </p>
                {e.ultimoError && <p className="text-red-600">Último error: {e.ultimoError}</p>}
                {e.leidaPorOtra && (
                  <p className="text-xs text-red-700 bg-red-50 border border-red-100 rounded p-2">
                    {t.otro} está usando la dirección de {t.nombre} de la web. En {t.otro}, sustitúyela por la dirección
                    «De la web a {t.otro}» (en su apartado) y borra la de {t.nombre}.
                  </p>
                )}
                <p className="text-xs text-gray-500">
                  {e.leeSuDireccion
                    ? `Respaldo activo: ${t.nombre} lee su dirección de la web, así que la web le pasa también a ${t.otro} las noches de ${t.nombre}.`
                    : `Respaldo en espera: la web aún no ha visto a ${t.nombre} leer su propia dirección, así que no le pasa a ${t.otro} las noches de ${t.nombre} (${t.otro} las recibe igual si importa el calendario de ${t.nombre} directamente).`}
                </p>
                {canal === "vrbo" && e.proximasNoches.length > 0 && (
                  <p className="text-xs text-gray-500">Próximas noches ocupadas en Vrbo: {e.proximasNoches.slice(0, 20).map((f) => fechaCorta(f)).join(", ")}</p>
                )}
                {e.copias.length > 0 && (
                  <div className="mt-2 rounded-lg bg-blue-50 border border-blue-100 p-2 text-xs text-gray-700">
                    <p>
                      Estos días los tenías cerrados a mano y Booking también los tiene ocupados:{" "}
                      {e.copias.map((f) => fechaCorta(f)).join(", ")}. Se toman como copia de Booking: no se le mandan
                      y se abrirán solos en la web cuando Booking los libere.
                    </p>
                    <button
                      type="button"
                      disabled={mantener.isPending}
                      onClick={() => {
                        if (window.confirm("¿Dejar esos días cerrados en la web aunque Booking los libere?")) mantener.mutate({ password });
                      }}
                      className="mt-1 underline text-[#003580] disabled:opacity-50"
                    >
                      Son cierres míos: mantenerlos cerrados
                    </button>
                  </div>
                )}
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => sincronizar.mutate({ password, canal })}
                    disabled={sincronizar.isPending}
                    className="inline-flex items-center gap-1.5 bg-[oklch(0.28_0.07_245)] text-white px-3 py-1.5 rounded-lg text-sm disabled:opacity-50"
                  >
                    <RefreshCw className={`w-4 h-4 ${sincronizar.isPending ? "animate-spin" : ""}`} /> Leer {t.nombre} ahora
                  </button>
                  <button
                    type="button"
                    disabled={guardar.isPending}
                    onClick={() => {
                      if (window.confirm(`¿Desconectar ${t.nombre}? Sus días dejarán de cerrarse en la web.`)) guardar.mutate({ password, canal, url: null });
                    }}
                    className="text-sm text-gray-500 underline disabled:opacity-50"
                  >
                    Desconectar
                  </button>
                </div>
              </div>
            ) : (
              <p className="mt-1 text-sm text-gray-500">{t.exportar}</p>
            )}
            <form
              onSubmit={(ev) => {
                ev.preventDefault();
                if (url.trim()) guardar.mutate({ password, canal, url: url.trim() });
              }}
              className="mt-2 flex flex-col sm:flex-row gap-2"
            >
              <input
                value={url}
                onChange={(ev) => setUrl(ev.target.value)}
                placeholder={t.ejemplo}
                className="flex-1 border border-gray-200 rounded-lg px-3 py-2 text-sm"
              />
              <button
                type="submit"
                disabled={!url.trim() || guardar.isPending}
                className="bg-[oklch(0.28_0.07_245)] text-white px-4 py-2 rounded-lg text-sm disabled:opacity-50"
              >
                {guardar.isPending ? "Conectando…" : e?.conectado ? "Cambiar" : "Conectar"}
              </button>
            </form>
          </div>

          <div className="border border-gray-200 rounded-lg p-3">
            <p className="text-sm font-medium text-gray-800">2. De la web a {t.nombre}</p>
            <p className="mt-1 text-sm text-gray-500">{t.importar}</p>
            {e?.urlExport && (
              <div className="mt-2 flex flex-col sm:flex-row gap-2">
                <input readOnly value={e.urlExport} onFocus={(ev) => ev.currentTarget.select()} className="flex-1 border border-gray-200 rounded-lg px-3 py-2 text-xs font-mono bg-gray-50" />
                <button type="button" onClick={copiar} className="inline-flex items-center justify-center gap-1.5 border border-gray-300 px-3 py-2 rounded-lg text-sm">
                  <Copy className="w-4 h-4" /> {copiado ? "Copiada" : "Copiar"}
                </button>
              </div>
            )}
          </div>
          {error && <p className="text-xs text-red-600">{error}</p>}
          {sincronizar.data && (
            <p className={`text-xs ${sincronizar.data.aviso ? "text-amber-700" : "text-green-700"}`}>
              Leído: {sincronizar.data.dias} noches ocupadas en {t.nombre}.{sincronizar.data.aviso ? ` ${sincronizar.data.aviso}` : ""}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
