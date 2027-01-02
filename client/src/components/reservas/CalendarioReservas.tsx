/*
 * CalendarioReservas — Villa Campito
 * Calendario con el precio de cada día. Se toca el día de entrada y el último
 * día de la estancia, se ve el precio al momento y se reserva y paga.
 * Los precios salen de shared/tarifas.ts (los mismos que cobra el servidor).
 */

import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, MessageCircle, CalendarCheck, Info, Tag } from "lucide-react";
import { trpc } from "@/lib/trpc";
import {
  cotizar,
  etiquetaDia,
  diaSemana,
  sumarDias,
  diasEntre,
  minimoDelDia,
  textoMinimo,
  temporadaDe,
  fechaLarga,
  miles,
  euros,
  HORA_ENTRADA,
  HORA_SALIDA,
  type AjusteDia,
  type Puente,
  puenteDe,
  type Cotizacion,
} from "@shared/tarifas";
import { ofertaMasDias, type OfertaDias, type OpcionDias } from "@shared/ofertasDias";
import FormularioReserva from "./FormularioReserva";
import { enlaceWhatsappConsulta } from "./whatsappReserva";

const MESES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
const DIAS_CABECERA = ["LU", "MA", "MI", "JU", "VI", "SA", "DO"];


function pad(n: number) {
  return String(n).padStart(2, "0");
}

/** Días del mes con huecos delante para empezar en lunes. */
function celdasMes(anio: number, mes: number): Array<string | null> {
  const primero = `${anio}-${pad(mes)}-01`;
  const hueco = (diaSemana(primero) + 6) % 7;
  const total = new Date(anio, mes, 0).getDate();
  const celdas: Array<string | null> = Array.from({ length: hueco }, () => null);
  for (let d = 1; d <= total; d++) celdas.push(`${anio}-${pad(mes)}-${pad(d)}`);
  return celdas;
}

/**
 * Al tocar el primer día se propone ya la estancia mínima: la semana entera en
 * agosto (si es lunes), el fin de semana de 2 días en temporada alta o el mínimo
 * que haya puesto el dueño a ese día.
 */
function finPropuesto(
  dia: string,
  especiales: ReadonlySet<string>,
  ajustes: ReadonlyMap<string, AjusteDia>,
  ocupados: ReadonlySet<string> = new Set(),
  puentes: readonly Puente[] = []
): string {
  const fin = finMinimo(dia, especiales, ajustes, puentes);
  // Nunca se propone una estancia que pise un día reservado.
  for (let d = dia; d <= fin; d = sumarDias(d, 1)) if (ocupados.has(d)) return dia;
  return fin;
}

function finMinimo(
  dia: string,
  especiales: ReadonlySet<string>,
  ajustes: ReadonlyMap<string, AjusteDia>,
  puentes: readonly Puente[] = []
): string {
  const minimo = minimoDelDia(dia, especiales, ajustes, puentes);
  if (minimo <= 1) return dia;
  if (puenteDe(dia, puentes)) return sumarDias(dia, minimo - 1);
  // La semana de agosto solo si se empieza en lunes; el fin de semana solo desde viernes o sábado.
  const ds = diaSemana(dia);
  const aMano = !!ajustes.get(dia)?.minimo || !!ajustes.get(dia)?.incluir?.length;
  if (minimo === 7 && ds !== 1 && !aMano) return dia;
  if (minimo === 2 && ds === 0 && !aMano) return dia;
  return sumarDias(dia, minimo - 1);
}

export default function CalendarioReservas() {
  const { data, isLoading, isError, refetch } = trpc.reservas.disponibilidad.useQuery(undefined, {
    staleTime: 30_000,
  });

  const hoy = new Date();
  const [mes, setMes] = useState(hoy.getMonth() + 1);
  const [anio, setAnio] = useState(hoy.getFullYear());
  // Al cargar, se abre en el mes del primer día que se puede reservar (el último día
  // del mes, «mañana» ya es el mes siguiente).
  const [mesAjustado, setMesAjustado] = useState(false);
  const [inicio, setInicio] = useState<string | null>(null);
  const [fin, setFin] = useState<string | null>(null);
  const [completo, setCompleto] = useState(false);
  /** Día que se tocó para empezar: de él salen las ofertas de más días. */
  const [ancla, setAncla] = useState<string | null>(null);
  const [formAbierto, setFormAbierto] = useState(false);

  const ocupados = useMemo(() => new Set(data?.ocupados ?? []), [data]);
  const especiales = useMemo(() => new Set(data?.especiales ?? []), [data]);
  const ajustes = useMemo(
    () =>
      new Map<string, AjusteDia>(
        (data?.ajustes ?? []).map((a) => [a.fecha, { precio: a.precio, minimo: a.minimo, incluir: a.incluir ?? null }])
      ),
    [data]
  );
  const puentes = useMemo<Puente[]>(() => (data?.puentes ?? []) as Puente[], [data]);
  const primerDia = data?.primerDiaReservable ?? "9999-12-31";
  useEffect(() => {
    if (mesAjustado || !data?.primerDiaReservable) return;
    setMesAjustado(true);
    setAnio(Number(data.primerDiaReservable.slice(0, 4)));
    setMes(Number(data.primerDiaReservable.slice(5, 7)));
  }, [data, mesAjustado]);

  const cotizacion: Cotizacion | null = useMemo(() => {
    if (!inicio || !fin || !data) return null;
    return cotizar(inicio, fin, { ocupados, especiales, primerDiaReservable: primerDia, ajustes, puentes });
  }, [inicio, fin, data, ocupados, especiales, primerDia, ajustes, puentes]);

  if (isLoading) {
    return (
      <div className="bg-white border border-[oklch(0.9_0.005_250)] p-5 sm:p-6 flex items-center justify-center min-h-[320px]">
        <Loader2 className="w-6 h-6 animate-spin text-[oklch(0.5_0.01_250)]" />
      </div>
    );
  }
  if (isError || !data) {
    return (
      <div className="bg-white border border-[oklch(0.9_0.005_250)] p-5 sm:p-6 min-h-[200px] flex flex-col items-center justify-center gap-3 text-center text-sm text-[oklch(0.4_0.01_250)]">
        No se ha podido cargar la disponibilidad.
        <button onClick={() => refetch()} className="underline">Reintentar</button>
        <span>o escríbenos por WhatsApp al 640 723 374.</span>
      </div>
    );
  }

  const celdas = celdasMes(anio, mes);
  const ctxCot = { ocupados, especiales, primerDiaReservable: primerDia, ajustes, puentes };
  /** Un día libre sirve si alguna estancia con él como entrada o como último día es válida. */
  const sirve = (dia: string): boolean => {
    // Agosto: sirve si su semana de lunes a lunes está libre.
    const lunes = lunesDeAgosto(dia);
    if (lunes) return cotizar(lunes, sumarDias(lunes, 6), ctxCot).tipo === "precio";
    if (cotizar(dia, finPropuesto(dia, especiales, ajustes, ocupados, puentes), ctxCot).tipo !== "no_disponible") return true;
    for (let k = 1; k <= 6; k++) {
      const desde = sumarDias(dia, -k);
      if (desde < primerDia || ocupados.has(desde)) break;
      if (cotizar(desde, dia, ctxCot).tipo === "precio") return true;
    }
    // También como día de en medio (p. ej. un mínimo de 3 días con reservas a los lados).
    for (let k = 1; k <= 5; k++) {
      const desde = sumarDias(dia, -k);
      if (desde < primerDia || ocupados.has(desde)) break;
      for (let j = 1; k + j <= 6; j++) {
        const hasta = sumarDias(dia, j);
        if (ocupados.has(hasta)) break;
        if (cotizar(desde, hasta, ctxCot).tipo === "precio") return true;
      }
    }
    return false;
  };
  const anterior = () => (mes === 1 ? (setMes(12), setAnio(anio - 1)) : setMes(mes - 1));
  const siguiente = () => (mes === 12 ? (setMes(1), setAnio(anio + 1)) : setMes(mes + 1));
  const mesPrimerDia = primerDia.slice(0, 7);
  const esMesActualOAnterior = `${anio}-${pad(mes)}` <= mesPrimerDia;

  /** Agosto (solo semanas): el lunes de la semana de ese día. */
  const lunesDeAgosto = (dia: string): string | null => {
    if (!temporadaDe(dia)?.precios.soloSemanas || especiales.has(dia)) return null;
    // Si el dueño lo deja alquilar solo, se comporta como un día normal.
    const aj = ajustes.get(dia);
    if (aj?.minimo === 1 && aj.precio != null) return null;
    const lunes = sumarDias(dia, -((diaSemana(dia) + 6) % 7));
    return lunes >= primerDia && temporadaDe(lunes)?.precios.soloSemanas ? lunes : null;
  };

  const tocarDia = (dia: string) => {
    // Segundo toque sobre el mismo día: se queda la propuesta (no se recorta por debajo del mínimo).
    if (inicio && !completo && dia === inicio) {
      setCompleto(true);
      return;
    }
    // Agosto con una semana empezada (o entrando antes de agosto): el último día se
    // lleva al domingo de esa semana.
    if (
      inicio &&
      !completo &&
      dia > inicio &&
      lunesDeAgosto(dia) !== null &&
      (lunesDeAgosto(inicio) === inicio || !temporadaDe(inicio)?.precios.soloSemanas)
    ) {
      const domingo = sumarDias(dia, (7 - diaSemana(dia)) % 7);
      if (!diasEntre(inicio, domingo).some((d) => ocupados.has(d))) {
        setFin(domingo);
        setCompleto(true);
        return;
      }
    }
    const cruzaReservado = !!inicio && dia > inicio && diasEntre(inicio, dia).some((d) => ocupados.has(d));
    if (!inicio || completo || dia < inicio || cruzaReservado) {
      // Agosto: la estancia empieza el lunes de esa semana.
      const lunes = lunesDeAgosto(dia);
      let entrada = lunes && !diasEntre(lunes, sumarDias(lunes, 6)).some((d) => ocupados.has(d)) ? lunes : dia;
      // Día que obliga a incluir otros anteriores (p. ej. el domingo de la MotoGP):
      // la entrada se adelanta al primero de ellos, si están libres.
      const obligatorios = ajustes.get(dia)?.incluir ?? [];
      const primero = obligatorios.length ? [...obligatorios].sort()[0] : null;
      if (primero && primero < entrada && !diasEntre(primero, dia).some((d) => ocupados.has(d))) entrada = primero;
      setInicio(entrada);
      setAncla(dia);
      const finMin = finPropuesto(entrada, especiales, ajustes, ocupados, puentes);
      setFin(finMin < dia ? dia : finMin);
      setCompleto(false);
      return;
    }
    setFin(dia);
    setCompleto(true);
  };

  // Oferta de más días: 2 o más días entre semana con descuento, o los precios del
  // fin de semana. Sale del día que se tocó y sigue a la vista mientras lo elegido
  // sea ese día o una de sus opciones.
  const ofertaAncla = ancla && inicio && fin ? ofertaMasDias(ancla, ancla, ctxCot, [inicio, fin]) : null;
  const oferta =
    ofertaAncla && ((inicio === ancla && fin === ancla) || ofertaAncla.opciones.some((o) => o.actual))
      ? ofertaAncla
      : inicio && fin
        ? ofertaMasDias(inicio, fin, ctxCot)
        : null;
  const elegirOpcion = (o: OpcionDias) => {
    if (!ancla && inicio) setAncla(inicio);
    setInicio(o.primero);
    setFin(o.ultimo);
    setCompleto(true);
    // Si la opción empieza en otro mes (un jueves día 1 → miércoles y jueves), se va a ese mes.
    setAnio(Number(o.primero.slice(0, 4)));
    setMes(Number(o.primero.slice(5, 7)));
  };

  const limpiar = () => {
    setAncla(null);
    setInicio(null);
    setFin(null);
    setCompleto(false);
  };

  return (
    <div className="bg-white border border-[oklch(0.9_0.005_250)] p-4 sm:p-6">
      {/* Mes */}
      <div className="flex items-center justify-between mb-4">
        <button
          onClick={anterior}
          disabled={esMesActualOAnterior}
          className="p-2 hover:bg-[oklch(0.97_0.005_80)] transition-colors rounded disabled:opacity-30"
          aria-label="Mes anterior"
        >
          <ChevronLeft className="w-5 h-5 text-[oklch(0.28_0.07_245)]" />
        </button>
        <h4 className="font-heading text-lg font-semibold text-[oklch(0.28_0.07_245)]">
          {MESES[mes - 1]} {anio}
        </h4>
        <button onClick={siguiente} className="p-2 hover:bg-[oklch(0.97_0.005_80)] transition-colors rounded" aria-label="Mes siguiente">
          <ChevronRight className="w-5 h-5 text-[oklch(0.28_0.07_245)]" />
        </button>
      </div>

      <div className="grid grid-cols-7 gap-1 mb-1">
        {DIAS_CABECERA.map((d) => (
          <div key={d} className="text-center text-[10px] font-bold text-[oklch(0.5_0.01_250)] uppercase py-1">
            {d}
          </div>
        ))}
      </div>

      {/* Días */}
      <div className="grid grid-cols-7 gap-1">
        {celdas.map((dia, i) => {
          if (!dia) return <div key={`h${i}`} />;
          const numero = Number(dia.slice(8));
          const pasado = dia < primerDia;
          const ocupado = ocupados.has(dia);
          const seleccionado = !!inicio && !!fin && dia >= inicio && dia <= fin;
          const extremo = dia === inicio || dia === fin;
          const et = etiquetaDia(dia, especiales, ajustes, puentes);
          const libreSinUso = !pasado && !ocupado && !sirve(dia);
          const texto = pasado
            ? ""
            : ocupado
            ? "reservado"
            : libreSinUso
            ? "no disp."
            : et.tipo === "precio"
              ? `${miles(et.importe)}€${et.minimo ? ` ·${et.minimo}d` : ""}`
              : et.tipo === "puente"
              ? `puente ·${et.minimo}n`
              : et.tipo === "minimo2"
              ? `mín ${et.minimo ?? 2}`
              : et.tipo === "semana"
              ? "semana"
              : "consulta";
          const desactivado = pasado || ocupado || libreSinUso;
          return (
            <button
              key={dia}
              type="button"
              disabled={desactivado}
              onClick={() => tocarDia(dia)}
              aria-pressed={seleccionado}
              aria-label={`${fechaLarga(dia)}${ocupado ? ", reservado" : texto ? `, ${texto}` : ""}`}
              className={`flex flex-col items-center justify-center rounded py-1.5 min-h-[46px] sm:min-h-[52px] border transition-colors ${
                ocupado
                  ? "bg-red-100 border-red-200 text-red-700 cursor-not-allowed"
                  : pasado
                  ? "border-transparent text-[oklch(0.78_0.01_250)] cursor-not-allowed"
                  : libreSinUso
                  ? "bg-gray-100 border-gray-200 text-gray-400 cursor-not-allowed"
                  : extremo
                  ? "bg-[oklch(0.28_0.07_245)] border-[oklch(0.28_0.07_245)] text-white"
                  : seleccionado
                  ? "bg-[oklch(0.28_0.07_245)]/15 border-[oklch(0.28_0.07_245)]/30 text-[oklch(0.28_0.07_245)]"
                  : "bg-green-50 border-green-200 text-green-900 hover:bg-green-100"
              }`}
            >
              <span className="text-sm font-semibold leading-none">{numero}</span>
              {texto && (
                <span
                  className={`mt-1 text-[9px] sm:text-[10px] leading-none ${
                    extremo
                      ? "text-white/85"
                      : ocupado
                      ? "text-red-600 font-semibold text-[8px] sm:text-[10px]"
                      : libreSinUso
                      ? "text-gray-400"
                      : et.tipo === "consultar"
                      ? "text-[oklch(0.6_0.12_60)]"
                      : "text-green-700 font-medium"
                  }`}
                >
                  {texto}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Leyenda */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-4 pt-3 border-t border-[oklch(0.9_0.005_250)] text-[11px] text-[oklch(0.45_0.01_250)]">
        <span className="flex items-center gap-1.5">
          <span className="w-3.5 h-3.5 rounded-sm bg-green-50 border border-green-300" /> Libre (precio por día)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-3.5 h-3.5 rounded-sm bg-red-100 border border-red-300" /> Reservado
        </span>
        <span>mín 2: fin de semana de 2 días</span>
        {Array.from(ajustes.values()).some((a) => (a.minimo ?? 0) > 1) && <span>«·Nd»: mínimo N días</span>}
        {puentes.length > 0 && <span>puente ·Nn: precio según las noches (mínimo N)</span>}
        <span>semana: de lunes a lunes</span>
        <span>consulta: precio especial</span>
      </div>

      {/* Resumen */}
      <div className="mt-4">
        {!inicio ? (
          <p className="flex items-start gap-2 text-sm text-[oklch(0.4_0.01_250)] bg-[oklch(0.97_0.005_80)] p-3">
            <Info className="w-4 h-4 mt-0.5 shrink-0 text-[oklch(0.72_0.15_60)]" />
            Elige en el calendario tus días: toca el día de entrada y después el último día de tu estancia.
          </p>
        ) : (
          <ResumenSeleccion
            aviso={inicio ? textoMinimo(inicio, especiales, ajustes, puentes) : null}
            oferta={oferta}
            onElegir={elegirOpcion}
            cotizacion={cotizacion}
            completo={completo}
            onReservar={() => setFormAbierto(true)}
            pagoOnline={data.pagoOnline}
            onLimpiar={limpiar}
          />
        )}
      </div>

      {cotizacion?.tipo === "precio" && (
        <FormularioReserva
          abierto={formAbierto}
          onCerrar={() => setFormAbierto(false)}
          cotizacion={cotizacion}
          pagoOnline={data.pagoOnline}
          onFechasOcupadas={() => {
            setFormAbierto(false);
            limpiar();
            refetch();
          }}
        />
      )}
    </div>
  );
}

/** Recuadro con las opciones de más días (cada botón elige esa estancia). */
function OfertaMasDias({ oferta, onElegir }: { oferta: OfertaDias; onElegir: (o: OpcionDias) => void }) {
  return (
    <div className="mb-3 border-2 border-[oklch(0.72_0.15_60)] bg-[oklch(0.72_0.15_60)]/10 p-3" role="note" aria-live="polite">
      <p className="flex items-center gap-2 font-heading font-semibold text-sm text-[oklch(0.35_0.08_60)]">
        <Tag className="w-4 h-4 shrink-0 text-[oklch(0.72_0.15_60)]" />
        {oferta.titulo}
      </p>
      <p className="mt-1 text-xs text-[oklch(0.4_0.01_250)]">{oferta.texto}</p>
      <div className="mt-2 grid gap-1.5">
        {oferta.opciones.map((o) => (
          <button
            key={`${o.primero}-${o.ultimo}`}
            type="button"
            onClick={() => onElegir(o)}
            aria-pressed={o.actual}
            className={`flex items-center justify-between gap-2 px-3 py-2 text-left text-sm border transition-colors ${
              o.actual
                ? "bg-[oklch(0.28_0.07_245)] border-[oklch(0.28_0.07_245)] text-white"
                : "bg-white border-[oklch(0.72_0.15_60)]/50 text-[oklch(0.28_0.07_245)] hover:bg-[oklch(0.72_0.15_60)]/15"
            }`}
          >
            <span>
              {o.etiqueta}
              {o.actual && <span className="ml-1 text-xs opacity-80">· tu selección</span>}
            </span>
            <span className="whitespace-nowrap font-semibold">
              {euros(o.importe)}
              <span className={`block text-[10px] font-normal text-right ${o.actual ? "text-white/80" : "text-[oklch(0.5_0.01_250)]"}`}>
                {euros(o.porDia)}/día
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function ResumenSeleccion({
  pagoOnline,
  aviso,
  oferta,
  onElegir,
  cotizacion,
  completo,
  onReservar,
  onLimpiar,
}: {
  pagoOnline: boolean;
  aviso: string | null;
  oferta: OfertaDias | null;
  onElegir: (o: OpcionDias) => void;
  cotizacion: Cotizacion | null;
  completo: boolean;
  onReservar: () => void;
  onLimpiar: () => void;
}) {
  if (!cotizacion) return null;
  const n = cotizacion.dias.length;
  // El aviso del mínimo, salvo que el mensaje de abajo ya diga lo mismo.
  // Si la selección ya no vale, su motivo (en rojo) dice lo mismo: no se repite.
  const avisoVisible = aviso && cotizacion.tipo !== "no_disponible" ? aviso : null;
  return (
    <div className="border border-[oklch(0.9_0.005_250)] p-4">
      {oferta && <OfertaMasDias oferta={oferta} onElegir={onElegir} />}
      {avisoVisible && (
        <p className="mb-3 flex items-start gap-2 text-sm text-[oklch(0.35_0.06_60)] bg-[oklch(0.72_0.15_60)]/10 border border-[oklch(0.72_0.15_60)]/30 p-2.5">
          <Info className="w-4 h-4 mt-0.5 shrink-0 text-[oklch(0.72_0.15_60)]" />
          {avisoVisible}
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 text-sm">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-wide text-[oklch(0.5_0.01_250)]">Entrada</p>
          <p className="font-medium text-[oklch(0.28_0.07_245)] first-letter:uppercase">{fechaLarga(cotizacion.entrada).replace(/ de \d{4}$/, "")}</p>
          <p className="text-xs text-[oklch(0.5_0.01_250)]">desde las {HORA_ENTRADA}</p>
        </div>
        <div>
          <p className="text-[10px] font-bold uppercase tracking-wide text-[oklch(0.5_0.01_250)]">Salida</p>
          <p className="font-medium text-[oklch(0.28_0.07_245)] first-letter:uppercase">{fechaLarga(cotizacion.salida).replace(/ de \d{4}$/, "")}</p>
          <p className="text-xs text-[oklch(0.5_0.01_250)]">hasta las {HORA_SALIDA}</p>
        </div>
      </div>

      {cotizacion.tipo === "precio" ? (
        <>
          <div className="flex items-end justify-between mt-4 pt-3 border-t border-[oklch(0.9_0.005_250)]">
            <div className="text-sm text-[oklch(0.4_0.01_250)]">
              {cotizacion.concepto}
              <span className="block text-xs text-[oklch(0.55_0.01_250)]">
                {cotizacion.concepto === `${n} días` ? "" : `${n} día${n === 1 ? "" : "s"}`}
                {(cotizacion.concepto === `${n} días` ? "" : " · ") +
                  (completo ? "toca un día para empezar otra selección" : "toca otro día para cambiar la salida")}
              </span>
            </div>
            <p className="font-heading text-2xl font-bold text-[oklch(0.28_0.07_245)] whitespace-nowrap">{euros(cotizacion.importe)}</p>
          </div>
          {pagoOnline ? (
            <button
              type="button"
              onClick={onReservar}
              className="mt-4 w-full flex items-center justify-center gap-2 py-3.5 bg-[oklch(0.72_0.15_60)] hover:bg-[oklch(0.66_0.15_60)] text-white font-heading font-semibold uppercase tracking-wide text-sm transition-colors"
            >
              <CalendarCheck className="w-5 h-5" />
              Reservar · {euros(cotizacion.importe)}
            </button>
          ) : (
            // Mientras no esté activo el pago online (falta la clave de Stripe).
            <div className="mt-4">
              <p className="text-sm text-[oklch(0.4_0.01_250)]">
                La reserva con pago online estará activa muy pronto. Mientras tanto, escríbenos por WhatsApp con estas
                fechas y te la confirmamos.
              </p>
              <a
                href={enlaceWhatsappConsulta(cotizacion)}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-3 w-full flex items-center justify-center gap-2 py-3.5 bg-[#25D366] hover:bg-[#20BD5A] text-white font-heading font-semibold uppercase tracking-wide text-sm transition-colors"
              >
                <MessageCircle className="w-5 h-5" />
                Reservar por WhatsApp
              </a>
            </div>
          )}
        </>
      ) : (
        <div className="mt-4 pt-3 border-t border-[oklch(0.9_0.005_250)]">
          <p className={`text-sm ${cotizacion.tipo === "no_disponible" ? "text-red-600" : "text-[oklch(0.4_0.01_250)]"}`}>
            {cotizacion.motivo}
          </p>
          {cotizacion.tipo === "consultar" && (
            <a
              href={enlaceWhatsappConsulta(cotizacion)}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-3 w-full flex items-center justify-center gap-2 py-3.5 bg-[#25D366] hover:bg-[#20BD5A] text-white font-heading font-semibold uppercase tracking-wide text-sm transition-colors"
            >
              <MessageCircle className="w-5 h-5" />
              Pedir precio por WhatsApp
            </a>
          )}
        </div>
      )}
      <button type="button" onClick={onLimpiar} className="mt-3 w-full text-xs text-[oklch(0.5_0.01_250)] underline">
        Elegir otras fechas
      </button>
    </div>
  );
}
