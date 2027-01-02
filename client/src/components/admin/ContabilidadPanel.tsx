/*
 * ContabilidadPanel — panel /admin, pestaña Contabilidad
 * Lo alquilado por meses (según el día de entrada) y el total del año. Al pinchar
 * un mes salen las reservas: nombre, teléfono, importe y canal (web, Booking,
 * Airbnb, Vrbo o directa). Las reservas que no se pagan en la web se apuntan a
 * mano; las noches de Booking, Vrbo o bloqueadas a mano sin apunte salen como
 * pendientes. El listado se descarga en PDF entre dos fechas.
 */

import { useState } from "react";
import { FileDown, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { fechaCorta, miles } from "@shared/tarifas";

const MESES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
export const NOMBRE_CANAL: Record<string, string> = {
  web: "Web",
  booking: "Booking",
  airbnb: "Airbnb",
  vrbo: "Vrbo",
  directo: "Directo",
  otro: "Otro",
  propio: "Uso propio",
};
const COLOR_CANAL: Record<string, string> = {
  web: "bg-blue-100 text-blue-800",
  booking: "bg-indigo-100 text-indigo-800",
  airbnb: "bg-rose-100 text-rose-800",
  vrbo: "bg-amber-100 text-amber-800",
  directo: "bg-green-100 text-green-800",
  otro: "bg-gray-100 text-gray-700",
  propio: "bg-stone-100 text-stone-600",
};

export function euros(n: number): string {
  const entero = Math.round(n * 100) / 100;
  const [e, d] = entero.toFixed(2).split(".");
  return `${miles(Number(e))}${d === "00" ? "" : `,${d}`} €`;
}

/** «34679787615» → «+34 679 787 615». */
export function telefonoLegible(t: string | null): string {
  if (!t) return "";
  const d = t.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("34")) return `+34 ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8)}`;
  // Con prefijo de país (11 cifras o más) se le pone el «+»; si no, tal cual.
  return /^\d{11,}$/.test(t) ? `+${t}` : t;
}

type Linea = {
  clave: string;
  apunteId: number | null;
  canal: string;
  nombre: string;
  telefono: string | null;
  importe: number;
  entrada: string;
  salida: string | null;
  notas: string | null;
  bizum: number | null;
  efectivo: number | null;
  mes: string;
  mesContable: string | null;
};

type Formulario = {
  id?: number;
  nombre: string;
  telefono: string;
  importe: string;
  canal: "booking" | "airbnb" | "vrbo" | "directo" | "otro" | "propio";
  entrada: string;
  salida: string;
  notas: string;
  bizum: string;
  efectivo: string;
  mesContable: string;
};

const VACIO: Formulario = { nombre: "", telefono: "", importe: "", canal: "booking", entrada: "", salida: "", notas: "", bizum: "", efectivo: "", mesContable: "" };

/** «1.250,50» → 1250.5; vacío → null. */
function numero(t: string): number | null {
  const limpio = t.trim().replace(/\s|€/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".");
  if (!limpio) return null;
  const n = Number(limpio);
  return Number.isFinite(n) ? n : NaN;
}

function pagosDirecta(l: { bizum: number | null; efectivo: number | null }): string {
  const partes: string[] = [];
  if (l.bizum != null) partes.push(`Bizum ${euros(l.bizum)} (al reservar)`);
  if (l.efectivo != null) partes.push(`efectivo ${euros(l.efectivo)} (a la entrada)`);
  return partes.join(" · ");
}

function ultimoDiaMes(mes: string): string {
  const [a, m] = mes.split("-").map(Number);
  return `${mes}-${String(new Date(a, m, 0).getDate()).padStart(2, "0")}`;
}

/** Descarga el listado en PDF (la librería se carga solo al pulsar). */
async function descargarPdf(lineas: Linea[], desde: string, hasta: string) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const doc = new jsPDF();
  doc.setFontSize(16);
  doc.text("Villa Campito — Contabilidad de reservas", 14, 18);
  doc.setFontSize(10);
  doc.text(`Del ${fechaCorta(desde)} al ${fechaCorta(hasta)} (según el día de entrada o el mes en que cuenta)`, 14, 25);
  const total = lineas.reduce((a, l) => a + l.importe, 0);
  autoTable(doc, {
    startY: 30,
    head: [["Entrada", "Salida", "Nombre", "Teléfono", "Canal", "Bizum / efectivo", "Importe"]],
    body: lineas.map((l) => [
      fechaCorta(l.entrada),
      l.salida ? fechaCorta(l.salida) : "",
      l.mesContable && l.mesContable !== l.entrada.slice(0, 7)
        ? `${l.nombre} (cuenta en ${MESES[Number(l.mesContable.slice(5, 7)) - 1].toLowerCase()})`
        : l.nombre,
      telefonoLegible(l.telefono),
      NOMBRE_CANAL[l.canal] ?? l.canal,
      l.bizum != null || l.efectivo != null
        ? `${l.bizum != null ? euros(l.bizum) : "—"} / ${l.efectivo != null ? euros(l.efectivo) : "—"}`
        : "",
      euros(l.importe),
    ]),
    foot: [["", "", "", "", "", "Total", euros(total)]],
    styles: { fontSize: 9 },
    headStyles: { fillColor: [40, 60, 100] },
    footStyles: { fillColor: [235, 235, 240], textColor: 20, fontStyle: "bold" },
    columnStyles: { 6: { halign: "right" } },
  });
  // Resumen por canal.
  const porCanal = new Map<string, number>();
  for (const l of lineas) porCanal.set(l.canal, (porCanal.get(l.canal) ?? 0) + l.importe);
  const y = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 40;
  autoTable(doc, {
    startY: y + 8,
    head: [["Canal", "Reservas", "Importe"]],
    body: Array.from(porCanal.entries()).map(([c, imp]) => [
      NOMBRE_CANAL[c] ?? c,
      String(lineas.filter((l) => l.canal === c).length),
      euros(imp),
    ]),
    styles: { fontSize: 9 },
    headStyles: { fillColor: [40, 60, 100] },
    columnStyles: { 2: { halign: "right" } },
    tableWidth: 100,
  });
  doc.save(`villacampito-contabilidad-${desde}-a-${hasta}.pdf`);
}

/** Ticks redondos para el eje: 0, 500, 1.000… */
function ticksEje(maximo: number): number[] {
  const bruto = Math.max(maximo, 1) / 4;
  const pot = 10 ** Math.floor(Math.log10(bruto));
  const paso = [1, 2, 2.5, 5, 10].map((f) => f * pot).find((v) => v >= bruto) ?? bruto;
  // El último tick siempre llega al máximo (si no, la columna más alta se sale).
  const out: number[] = [0];
  while (out[out.length - 1] < maximo || out.length < 2) out.push(out[out.length - 1] + paso);
  return out;
}

function etiquetaEje(v: number): string {
  return v >= 10000 ? `${Math.round(v / 1000)}K` : miles(v);
}

type MesGrafica = { mes: string; importe: number; reservas: number; porCanal: Record<string, number> };

/**
 * Columnas por meses con el importe (una sola serie: sin leyenda). Se etiqueta solo el
 * mes más alto; el resto, al pasar el ratón o tocar. Pinchar una columna abre el mes.
 */
function GraficaMeses({
  meses,
  anterior,
  anio,
  seleccionado,
  onElegir,
}: {
  meses: MesGrafica[];
  /** Importe de cada mes del año anterior (para comparar). */
  anterior: number[];
  anio: number;
  seleccionado: string | null;
  onElegir: (mes: string) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640;
  const H = 240;
  const izq = 44;
  const der = 8;
  const arriba = 22;
  const abajo = 26;
  const maxImporte = Math.max(0, ...meses.map((m) => m.importe), ...anterior);
  const hayAnterior = anterior.some((v) => v > 0);
  const ticks = ticksEje(maxImporte);
  const tope = ticks[ticks.length - 1] || 1;
  const banda = (W - izq - der) / 12;
  const ancho = Math.min(hayAnterior ? 16 : 24, hayAnterior ? banda * 0.36 : banda * 0.6);
  const hueco = 2;
  const y = (v: number) => arriba + (H - arriba - abajo) * (1 - v / tope);
  const base = y(0);
  const maxActual = Math.max(0, ...meses.map((m) => m.importe));
  const iMax = maxActual > 0 ? meses.findIndex((m) => m.importe === maxActual) : -1;
  const columna = (x: number, top: number) => {
    const h = base - top;
    if (h <= 0) return "";
    const r = Math.min(4, h, ancho / 2);
    return `M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + ancho - r} Q${x + ancho},${top} ${x + ancho},${top + r} V${base} Z`;
  };
  const h = hover != null ? meses[hover] : null;
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="Importe de las reservas por meses">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={izq} x2={W - der} y1={y(t)} y2={y(t)} stroke="#e5e7eb" strokeWidth={1} />
            <text x={izq - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill="#6b7280">
              {etiquetaEje(t)}
            </text>
          </g>
        ))}
        {meses.map((m, i) => {
          const grupo = hayAnterior ? ancho * 2 + hueco : ancho;
          const xAnt = izq + banda * i + (banda - grupo) / 2;
          const x = hayAnterior ? xAnt + ancho + hueco : xAnt;
          const activo = seleccionado === m.mes || hover === i;
          const atenuar = seleccionado && !activo ? 0.45 : 1;
          return (
            <g key={m.mes}>
              {hayAnterior && <path d={columna(xAnt, y(anterior[i] ?? 0))} fill="#b8c0cc" opacity={atenuar} />}
              <path d={columna(x, y(m.importe))} fill="#257de0" opacity={atenuar} />
              {i === iMax && (
                <text x={x + ancho / 2} y={y(m.importe) - 6} textAnchor="middle" fontSize={11} fontWeight={600} fill="#1f2937">
                  {euros(m.importe)}
                </text>
              )}
              <text x={izq + banda * i + banda / 2} y={H - 8} textAnchor="middle" fontSize={11} fill={activo ? "#111827" : "#6b7280"} fontWeight={activo ? 600 : 400}>
                {MESES[i].slice(0, 3)}
              </text>
              {/* Zona para pasar el ratón o tocar: toda la franja del mes. */}
              <rect
                x={izq + banda * i}
                y={arriba}
                width={banda}
                height={H - arriba}
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
                onClick={() => onElegir(m.mes)}
              >
                <title>{`${MESES[i]} ${anio}: ${euros(m.importe)}${hayAnterior ? ` · ${anio - 1}: ${euros(anterior[i] ?? 0)}` : ""}`}</title>
              </rect>
            </g>
          );
        })}
      </svg>
      {hayAnterior && (
        <div className="flex gap-4 text-xs text-gray-600 mt-1 ml-11">
          <span className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm" style={{ background: "#257de0" }} /> {anio}
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm" style={{ background: "#b8c0cc" }} /> {anio - 1}
          </span>
        </div>
      )}
      {h && hover != null && (
        <div
          className="pointer-events-none absolute top-0 -translate-x-1/2 rounded-lg border bg-white px-3 py-2 text-xs shadow-md"
          style={{ left: `${((izq + banda * hover + banda / 2) / W) * 100}%` }}
        >
          <div className="font-semibold text-gray-800">
            {MESES[hover]} {anio}: {euros(h.importe)}
          </div>
          <div className="text-gray-500">{h.reservas} {h.reservas === 1 ? "reserva" : "reservas"}</div>
          {hayAnterior && (
            <div className="text-gray-500">
              {anio - 1}: {euros(anterior[hover] ?? 0)}
              {(anterior[hover] ?? 0) > 0 && (
                <span className={h.importe >= (anterior[hover] ?? 0) ? "text-green-700" : "text-red-700"}>
                  {" "}
                  ({h.importe >= (anterior[hover] ?? 0) ? "+" : "−"}
                  {Math.abs(Math.round(((h.importe - (anterior[hover] ?? 0)) / (anterior[hover] ?? 1)) * 100))} %)
                </span>
              )}
            </div>
          )}
          {Object.entries(h.porCanal).map(([c, imp]) => (
            <div key={c} className="text-gray-600">
              {NOMBRE_CANAL[c] ?? c}: {euros(imp)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function ContabilidadPanel({ password }: { password: string }) {
  const utils = trpc.useUtils();
  const [anio, setAnio] = useState(new Date().getFullYear());
  const [mes, setMes] = useState<string | null>(null);
  const [form, setForm] = useState<Formulario | null>(null);
  const [avisoForm, setAvisoForm] = useState<string | null>(null);
  const [pdfDesde, setPdfDesde] = useState(`${new Date().getFullYear()}-01-01`);
  const [pdfHasta, setPdfHasta] = useState(`${new Date().getFullYear()}-12-31`);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfCargando, setPdfCargando] = useState(false);

  const resumenQ = trpc.reservas.contabilidad.useQuery({ password, anio });
  const lineasQ = trpc.reservas.contabilidadLineas.useQuery(
    { password, desde: mes ? `${mes}-01` : "2000-01-01", hasta: mes ? ultimoDiaMes(mes) : "2000-01-01" },
    { enabled: !!mes }
  );
  const refrescar = () => {
    utils.reservas.contabilidad.invalidate();
    utils.reservas.contabilidadLineas.invalidate();
  };
  const guardar = trpc.reservas.guardarApunte.useMutation({
    onSuccess: () => {
      refrescar();
      setForm(null);
    },
  });
  const borrar = trpc.reservas.borrarApunte.useMutation({ onSuccess: refrescar });

  const enviar = () => {
    if (!form) return;
    const directa = form.canal === "directo";
    const propio = form.canal === "propio";
    const bizum = directa ? numero(form.bizum) : null;
    const efectivo = directa ? numero(form.efectivo) : null;
    const importe = propio ? 0 : directa && (bizum != null || efectivo != null) ? (bizum ?? 0) + (efectivo ?? 0) : numero(form.importe) ?? NaN;
    setAvisoForm(null);
    if (!form.nombre.trim() || !form.entrada) return setAvisoForm("Falta el nombre o el día de entrada.");
    if (!propio && (Number.isNaN(bizum) || Number.isNaN(efectivo) || !(importe > 0))) return setAvisoForm("Revisa el importe.");
    guardar.mutate({
      mesContable: form.mesContable || null,
      bizum,
      efectivo,
      password,
      id: form.id,
      nombre: form.nombre,
      telefono: form.telefono || null,
      importe,
      canal: form.canal,
      entrada: form.entrada,
      salida: form.salida || null,
      notas: form.notas || null,
    });
  };

  const pdf = async () => {
    setPdfError(null);
    if (!pdfDesde || !pdfHasta || pdfHasta < pdfDesde) return setPdfError("Elige bien las fechas.");
    setPdfCargando(true);
    try {
      const r = await utils.reservas.contabilidadLineas.fetch({ password, desde: pdfDesde, hasta: pdfHasta });
      await descargarPdf((r.lineas as Linea[]).filter((l) => l.canal !== "propio"), pdfDesde, pdfHasta);
    } catch (e) {
      setPdfError(e instanceof Error ? e.message : "No se ha podido crear el PDF.");
    } finally {
      setPdfCargando(false);
    }
  };

  const r = resumenQ.data;
  const campo = "border border-gray-300 rounded-lg px-2 py-1.5 text-sm w-full";
  const maximo = Math.max(1, ...(r?.meses.map((m) => m.importe) ?? [1]));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-gray-800">Contabilidad</h2>
          <p className="text-sm text-gray-500">Importe de las reservas por meses (según el día de entrada)</p>
        </div>
        <div className="flex items-center gap-2">
          <button className="px-2 py-1 border rounded-lg" onClick={() => { setAnio(anio - 1); setMes(null); }} aria-label="Año anterior">‹</button>
          <span className="font-semibold w-14 text-center">{anio}</span>
          <button className="px-2 py-1 border rounded-lg" onClick={() => { setAnio(anio + 1); setMes(null); }} aria-label="Año siguiente">›</button>
        </div>
      </div>

      {resumenQ.isLoading ? (
        <Loader2 className="w-5 h-5 animate-spin" />
      ) : resumenQ.error ? (
        <p className="text-sm text-red-600">{resumenQ.error.message}</p>
      ) : r ? (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div className="rounded-xl bg-[oklch(0.28_0.07_245)] text-white p-4">
              <div className="text-xs opacity-80">Total {anio}</div>
              <div className="text-2xl font-bold">{euros(r.total)}</div>
              <div className="text-xs opacity-80">
                {r.reservas} reservas
                {r.usoPropio > 0 && ` · ${r.usoPropio} de uso propio`}
                {r.anterior.total > 0 && ` · ${anio - 1}: ${euros(r.anterior.total)}`}
              </div>
            </div>
            <div className="rounded-xl bg-gray-50 border p-4">
              <div className="text-xs text-gray-500">Llevamos hasta hoy</div>
              <div className="text-2xl font-bold text-gray-800">{euros(r.hastaHoy)}</div>
              <div className="text-xs text-gray-500">entradas ya pasadas</div>
            </div>
            <div className="rounded-xl bg-gray-50 border p-4 col-span-2 sm:col-span-1">
              <div className="text-xs text-gray-500 mb-1">Por canal</div>
              {Object.keys(r.porCanal).length === 0 ? (
                <div className="text-sm text-gray-400">Sin reservas</div>
              ) : (
                Object.entries(r.porCanal).map(([c, imp]) => (
                  <div key={c} className="flex justify-between text-sm">
                    <span>{NOMBRE_CANAL[c] ?? c}</span>
                    <span className="font-medium">{euros(imp)}</span>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="border rounded-xl p-3">
            <h3 className="text-sm font-semibold text-gray-700 mb-1">Importe por meses ({anio})</h3>
            <GraficaMeses meses={r.meses} anterior={r.anterior.meses} anio={anio} seleccionado={mes} onElegir={(m) => setMes(mes === m ? null : m)} />
          </div>

          <div className="border rounded-xl divide-y">
            {r.meses.map((m, i) => (
              <button
                key={m.mes}
                onClick={() => setMes(mes === m.mes ? null : m.mes)}
                className={`w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-gray-50 ${mes === m.mes ? "bg-blue-50" : ""}`}
              >
                <span className="w-24 text-sm font-medium">{MESES[i]}</span>
                <span className="flex-1 h-2 bg-gray-100 rounded">
                  <span className="block h-2 rounded bg-[#257de0]" style={{ width: `${(m.importe / maximo) * 100}%` }} />
                </span>
                <span className="w-20 text-xs text-gray-500 text-right">{m.reservas ? `${m.reservas} res.` : ""}</span>
                <span className="w-24 text-sm font-semibold text-right">{m.importe ? euros(m.importe) : "—"}</span>
              </button>
            ))}
            <div className="flex items-center justify-between px-4 py-2.5 bg-gray-50 font-bold text-sm">
              <span>Total {anio}</span>
              <span>{euros(r.total)}</span>
            </div>
          </div>
        </>
      ) : null}

      {mes && (
        <div className="border rounded-xl p-4">
          <h3 className="font-semibold mb-3">Reservas de {MESES[Number(mes.slice(5, 7)) - 1].toLowerCase()} de {mes.slice(0, 4)}</h3>
          {lineasQ.isLoading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (lineasQ.data?.lineas ?? []).length === 0 ? (
            <p className="text-sm text-gray-500">No hay reservas este mes.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-gray-500 border-b">
                    <th className="py-1.5 pr-2">Fechas</th>
                    <th className="py-1.5 pr-2">Nombre</th>
                    <th className="py-1.5 pr-2">Teléfono</th>
                    <th className="py-1.5 pr-2">Canal</th>
                    <th className="py-1.5 pr-2 text-right">Importe</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {(lineasQ.data!.lineas as Linea[]).map((l) => (
                    <tr key={l.clave} className="border-b last:border-0 align-top">
                      <td className="py-2 pr-2 whitespace-nowrap">
                        {fechaCorta(l.entrada)}
                        {l.salida ? ` → ${fechaCorta(l.salida)}` : ""}
                      </td>
                      <td className="py-2 pr-2">
                        {l.nombre}
                        {(l.bizum != null || l.efectivo != null) && <div className="text-xs text-gray-500">{pagosDirecta(l)}</div>}
                        {l.notas && <div className="text-xs text-gray-500">{l.notas}</div>}
                        {l.mesContable && l.mesContable !== l.entrada.slice(0, 7) && (
                          <div className="text-xs text-gray-500">Cuenta en {MESES[Number(l.mesContable.slice(5, 7)) - 1].toLowerCase()}</div>
                        )}
                      </td>
                      <td className="py-2 pr-2 whitespace-nowrap">
                        {l.telefono ? <a className="underline" href={`tel:${telefonoLegible(l.telefono).replace(/\s/g, "")}`}>{telefonoLegible(l.telefono)}</a> : "—"}
                      </td>
                      <td className="py-2 pr-2">
                        <span className={`px-2 py-0.5 rounded-full text-xs ${COLOR_CANAL[l.canal] ?? ""}`}>{NOMBRE_CANAL[l.canal] ?? l.canal}</span>
                      </td>
                      <td className="py-2 pr-2 text-right font-medium whitespace-nowrap">{l.canal === "propio" ? "—" : euros(l.importe)}</td>
                      <td className="py-2 whitespace-nowrap text-right">
                        {l.apunteId != null && (
                          <>
                            <button
                              aria-label="Editar"
                              className="p-1"
                              onClick={() =>
                                setForm({
                                  id: l.apunteId!,
                                  nombre: l.nombre,
                                  telefono: l.telefono ?? "",
                                  importe: String(l.importe).replace(".", ","),
                                  canal: (l.canal as Formulario["canal"]) ?? "otro",
                                  entrada: l.entrada,
                                  salida: l.salida ?? "",
                                  notas: l.notas ?? "",
                                  bizum: l.bizum != null ? String(l.bizum).replace(".", ",") : "",
                                  efectivo: l.efectivo != null ? String(l.efectivo).replace(".", ",") : "",
                                  mesContable: l.mesContable ?? "",
                                })
                              }
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <button
                              aria-label="Borrar"
                              className="p-1"
                              onClick={() => {
                                if (confirm(`¿Borrar la reserva de ${l.nombre}?`)) borrar.mutate({ password, id: l.apunteId! });
                              }}
                            >
                              <Trash2 className="w-4 h-4 text-red-600" />
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {r && r.pendientes.length > 0 && (
        <div className="border border-amber-300 bg-amber-50 rounded-xl p-4">
          <h3 className="font-semibold text-amber-900 mb-1">Reservas sin datos</h3>
          <p className="text-xs text-amber-900 mb-2">
            Estas noches están ocupadas por Booking, Vrbo o bloqueadas a mano, pero aún no tienen nombre ni importe. Pulsa para rellenarlas.
          </p>
          <div className="flex flex-wrap gap-2">
            {r.pendientes.map((p) => (
              <button
                key={`${p.canal}-${p.entrada}`}
                className="text-xs border border-amber-400 bg-white rounded-full px-3 py-1 hover:bg-amber-100"
                onClick={() => setForm({ ...VACIO, canal: p.canal === "directo" ? "directo" : p.canal, entrada: p.entrada, salida: p.salida })}
              >
                {NOMBRE_CANAL[p.canal]}: {fechaCorta(p.entrada)} → {fechaCorta(p.salida)} ({p.noches} {p.noches === 1 ? "noche" : "noches"})
              </button>
            ))}
          </div>
        </div>
      )}

      {form ? (
        <div className="border rounded-xl p-4 space-y-3">
          <h3 className="font-semibold">{form.id ? "Cambiar reserva" : "Añadir reserva (Booking, Airbnb, Vrbo, directa…)"}</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-xs">
              Nombre
              <input className={campo} value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} />
            </label>
            <label className="text-xs">
              Teléfono
              <input className={campo} value={form.telefono} onChange={(e) => setForm({ ...form, telefono: e.target.value })} inputMode="tel" />
            </label>
            {form.canal === "propio" ? (
              <p className="text-sm text-gray-600 sm:col-span-2">Uso propio o días cerrados: sin importe. Las noches dejan de salir como «sin datos» y no cuentan en el total.</p>
            ) : form.canal === "directo" ? (
              <div className="grid grid-cols-2 gap-2 sm:col-span-2">
                <label className="text-xs">
                  Bizum al reservar (€)
                  <input className={campo} value={form.bizum} onChange={(e) => setForm({ ...form, bizum: e.target.value })} inputMode="decimal" placeholder="260" />
                </label>
                <label className="text-xs">
                  Efectivo a la entrada (€)
                  <input className={campo} value={form.efectivo} onChange={(e) => setForm({ ...form, efectivo: e.target.value })} inputMode="decimal" placeholder="300" />
                </label>
                <p className="text-sm col-span-2">
                  Total de la reserva:{" "}
                  <strong>{euros(((numero(form.bizum) || 0) as number) + ((numero(form.efectivo) || 0) as number))}</strong>
                  <span className="text-xs text-gray-500"> (si no pones Bizum ni efectivo, usa el importe de abajo)</span>
                </p>
                {!form.bizum.trim() && !form.efectivo.trim() && (
                  <label className="text-xs col-span-2">
                    Importe total (€)
                    <input className={campo} value={form.importe} onChange={(e) => setForm({ ...form, importe: e.target.value })} inputMode="decimal" />
                  </label>
                )}
              </div>
            ) : (
              <label className="text-xs">
                Importe (€)
                <input className={campo} value={form.importe} onChange={(e) => setForm({ ...form, importe: e.target.value })} inputMode="decimal" placeholder="560" />
              </label>
            )}
            <label className="text-xs">
              Canal
              <select className={campo} value={form.canal} onChange={(e) => setForm({ ...form, canal: e.target.value as Formulario["canal"] })}>
                <option value="booking">Booking</option>
                <option value="airbnb">Airbnb</option>
                <option value="vrbo">Vrbo</option>
                <option value="directo">Directo (Bizum, efectivo, transferencia…)</option>
                <option value="otro">Otro</option>
                <option value="propio">Uso propio / cerrado (sin cobro)</option>
              </select>
            </label>
            <label className="text-xs">
              Entrada
              <input className={campo} type="date" value={form.entrada} onChange={(e) => setForm({ ...form, entrada: e.target.value })} />
            </label>
            <label className="text-xs">
              Salida
              <input className={campo} type="date" value={form.salida} onChange={(e) => setForm({ ...form, salida: e.target.value })} />
            </label>
            <label className="text-xs">
              Cuenta en el mes (opcional; si no, el de la entrada)
              <input className={campo} type="month" value={form.mesContable} onChange={(e) => setForm({ ...form, mesContable: e.target.value })} />
            </label>
            <label className="text-xs">
              Notas (opcional)
              <input className={campo} value={form.notas} onChange={(e) => setForm({ ...form, notas: e.target.value })} placeholder="Quiere cuna…" />
            </label>
          </div>
          <div className="flex items-center gap-3">
            <button onClick={enviar} disabled={guardar.isPending} className="bg-[oklch(0.28_0.07_245)] text-white text-sm px-4 py-2 rounded-lg">
              {guardar.isPending ? "Guardando…" : "Guardar"}
            </button>
            <button className="text-sm underline" onClick={() => setForm(null)}>
              Cancelar
            </button>
            {(avisoForm || guardar.error) && <span className="text-xs text-red-600">{avisoForm ?? guardar.error?.message}</span>}
          </div>
        </div>
      ) : (
        <button onClick={() => setForm({ ...VACIO })} className="flex items-center gap-2 text-sm border rounded-lg px-3 py-2 hover:bg-gray-50">
          <Plus className="w-4 h-4" /> Añadir reserva a mano
        </button>
      )}

      <div className="border rounded-xl p-4">
        <h3 className="font-semibold mb-2">Descargar listado en PDF</h3>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs">
            Desde
            <input className={campo} type="date" value={pdfDesde} onChange={(e) => setPdfDesde(e.target.value)} />
          </label>
          <label className="text-xs">
            Hasta
            <input className={campo} type="date" value={pdfHasta} onChange={(e) => setPdfHasta(e.target.value)} />
          </label>
          <button onClick={pdf} disabled={pdfCargando} className="flex items-center gap-2 bg-[oklch(0.28_0.07_245)] text-white text-sm px-4 py-2 rounded-lg">
            {pdfCargando ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />} Descargar PDF
          </button>
        </div>
        {pdfError && <p className="text-xs text-red-600 mt-2">{pdfError}</p>}
      </div>
    </div>
  );
}
