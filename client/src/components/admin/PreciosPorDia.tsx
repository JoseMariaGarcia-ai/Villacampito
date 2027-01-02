/*
 * PreciosPorDia — panel /admin, pestaña Reservas
 * Calendario para pinchar uno o varios días y ponerles un precio propio o
 * decir si se alquilan solos o con un mínimo de días. El calendario de la web
 * y el cobro usan estos ajustes al momento.
 */

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, Pencil } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { diaSemana, etiquetaDia, fechaCorta, miles, type AjusteDia, type Puente } from "@shared/tarifas";

/** «7/5/2027, 8/5/2027» → ["2027-05-07", "2027-05-08"] (null si algún día no es válido). */
function diasDeTexto(texto: string): string[] | null {
  const trozos = texto.split(/[,;\s]+/).map((t) => t.trim()).filter(Boolean);
  const out: string[] = [];
  for (const t of trozos) {
    const m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/) || t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const [a, b, c] = m.slice(1).map(Number);
    const [anio, mes, dia] = t.includes("/") ? [c, b, a] : [a, b, c];
    const d = new Date(Date.UTC(anio, mes - 1, dia));
    if (d.getUTCMonth() !== mes - 1 || d.getUTCDate() !== dia) return null;
    out.push(`${anio}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`);
  }
  return Array.from(new Set(out)).sort();
}

function textoDeDias(dias: readonly string[] | null | undefined): string {
  return (dias ?? []).map((d) => d.split("-").reverse().map((x, i) => (i < 2 ? String(Number(x)) : x)).join("/")).join(", ");
}

const MESES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
const CABECERA = ["LU", "MA", "MI", "JU", "VI", "SA", "DO"];

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function celdasMes(anio: number, mes: number): Array<string | null> {
  const primero = `${anio}-${pad(mes)}-01`;
  const hueco = (diaSemana(primero) + 6) % 7;
  const total = new Date(anio, mes, 0).getDate();
  const celdas: Array<string | null> = Array.from({ length: hueco }, () => null);
  for (let d = 1; d <= total; d++) celdas.push(`${anio}-${pad(mes)}-${pad(d)}`);
  return celdas;
}

export default function PreciosPorDia({ password }: { password: string }) {
  const utils = trpc.useUtils();
  const ajustesQ = trpc.reservas.ajustes.useQuery({ password });
  const especialesQ = trpc.reservas.especiales.useQuery({ password });
  const ocupadosQ = trpc.calendar.getOccupiedDates.useQuery();
  const puentesQ = trpc.reservas.puentes.useQuery({ password });
  const puentes = (puentesQ.data?.puentes ?? []) as Puente[];
  const refrescar = () => {
    utils.reservas.ajustes.invalidate();
    utils.reservas.disponibilidad.invalidate();
  };
  const guardar = trpc.reservas.guardarAjustes.useMutation({ onSuccess: () => { refrescar(); setSeleccion([]); } });
  const quitar = trpc.reservas.quitarAjustes.useMutation({ onSuccess: () => { refrescar(); setSeleccion([]); } });

  const hoy = new Date();
  const [mes, setMes] = useState(hoy.getMonth() + 1);
  const [anio, setAnio] = useState(hoy.getFullYear());
  const [seleccion, setSeleccion] = useState<string[]>([]);
  const [precio, setPrecio] = useState("");
  const [minimo, setMinimo] = useState("");
  // Con varios días, solo se cambia lo que se toca (lo demás se queda como esté en cada día).
  const [tocadoPrecio, setTocadoPrecio] = useState(false);
  const [tocadoMinimo, setTocadoMinimo] = useState(false);
  const [incluir, setIncluir] = useState("");
  const [tocadoIncluir, setTocadoIncluir] = useState(false);

  const ajustes = useMemo(
    () =>
      new Map<string, AjusteDia>(
        (ajustesQ.data?.ajustes ?? []).map((a) => [a.fecha, { precio: a.precio, minimo: a.minimo, incluir: a.incluir ?? null }])
      ),
    [ajustesQ.data]
  );
  const especiales = useMemo(() => new Set((especialesQ.data?.fechas ?? []).map((f) => f.fecha)), [especialesQ.data]);
  const ocupados = useMemo(
    () => new Set([...(ocupadosQ.data?.dates ?? []), ...(ocupadosQ.data?.booking ?? [])]),
    [ocupadosQ.data]
  );

  const tocar = (dia: string) => {
    const nueva = seleccion.includes(dia) ? seleccion.filter((d) => d !== dia) : [...seleccion, dia].sort();
    setSeleccion(nueva);
    setTocadoPrecio(false);
    setTocadoMinimo(false);
    setTocadoIncluir(false);
    // Con un solo día, se rellena con lo que ya tenga.
    if (nueva.length === 1) {
      const a = ajustes.get(nueva[0]);
      setPrecio(a?.precio != null ? String(a.precio) : "");
      setMinimo(a?.minimo != null ? String(a.minimo) : "");
      setIncluir(textoDeDias(a?.incluir));
    } else {
      setPrecio("");
      setMinimo("");
      setIncluir("");
    }
  };

  const precioNum = precio.trim() === "" ? null : Number(precio.replace(",", "."));
  const precioValido = precioNum == null || (Number.isInteger(precioNum) && precioNum >= 1 && precioNum <= 50000);
  const minimoNum = minimo === "" ? null : Number(minimo);
  const incluirDias = incluir.trim() === "" ? [] : diasDeTexto(incluir);

  const anterior = () => (mes === 1 ? (setMes(12), setAnio(anio - 1)) : setMes(mes - 1));
  const siguiente = () => (mes === 12 ? (setMes(1), setAnio(anio + 1)) : setMes(mes + 1));

  if (ajustesQ.isLoading) return <Loader2 className="w-5 h-5 animate-spin text-gray-400" />;

  return (
    <section>
      <h2 className="font-semibold text-gray-800 mb-1 flex items-center gap-2">
        <Pencil className="w-4 h-4 text-[oklch(0.28_0.07_245)]" /> Precio y mínimo de días por día
      </h2>
      <p className="text-sm text-gray-500 mb-3">
        Pincha uno o varios días y cambia su precio o di si se alquila solo o con un mínimo de días. Los días con
        cambios salen con un punto naranja. Lo que no toques sigue la tabla de tarifas. Si cambias el precio de un día
        que tiene precio en la tabla, la diferencia se suma o se resta y se mantienen los packs de fin de semana, la
        semana y el descuento entre semana. Para alquilar días sueltos en agosto (o cambiar otra norma), selecciona esos días,
        ponles precio y elige «Sí, se puede alquilar solo».
      </p>

      <div className="border border-gray-100 rounded-lg p-3">
        <div className="flex items-center justify-between mb-2">
          <button onClick={anterior} className="p-2 rounded hover:bg-gray-100" aria-label="Mes anterior">
            <ChevronLeft className="w-5 h-5" />
          </button>
          <span className="font-semibold text-gray-800">
            {MESES[mes - 1]} {anio}
          </span>
          <button onClick={siguiente} className="p-2 rounded hover:bg-gray-100" aria-label="Mes siguiente">
            <ChevronRight className="w-5 h-5" />
          </button>
        </div>
        <div className="grid grid-cols-7 gap-1 mb-1">
          {CABECERA.map((d) => (
            <div key={d} className="text-center text-[10px] font-bold text-gray-400">
              {d}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {celdasMes(anio, mes).map((dia, i) => {
            if (!dia) return <div key={`h${i}`} />;
            const et = etiquetaDia(dia, especiales, ajustes, puentes);
            const a = ajustes.get(dia);
            const sel = seleccion.includes(dia);
            const ocupado = ocupados.has(dia);
            const texto =
              et.tipo === "precio"
                ? `${miles(et.importe)}€`
                : et.tipo === "puente"
                ? "puente"
                : et.tipo === "minimo2"
                ? "mín 2"
                : et.tipo === "semana"
                ? "semana"
                : et.tipo === "sin_tarifa"
                ? "—"
                : "consulta";
            const minimoTexto = a?.minimo === 1 ? "solo" : a?.minimo ? `mín ${a.minimo}` : et.tipo === "precio" && et.minimo ? `mín ${et.minimo}` : "";
            return (
              <button
                key={dia}
                type="button"
                onClick={() => tocar(dia)}
                aria-pressed={sel}
                className={`relative flex flex-col items-center justify-center rounded py-1 min-h-[52px] text-xs transition-colors ${
                  sel ? "text-white" : ocupado ? "bg-red-50 text-red-400" : "hover:bg-gray-100 text-gray-800"
                }`}
                style={sel ? { backgroundColor: "oklch(0.28 0.07 245)" } : undefined}
              >
                {a && <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-orange-500" />}
                <span className="font-semibold text-sm leading-none">{Number(dia.slice(8))}</span>
                <span className={`mt-1 text-[9px] leading-none ${sel ? "text-white/85" : "text-gray-500"}`}>{texto}</span>
                {minimoTexto && <span className={`text-[9px] leading-none ${sel ? "text-white/85" : "text-orange-600"}`}>{minimoTexto}</span>}
              </button>
            );
          })}
        </div>
      </div>

      {seleccion.length > 0 && (
        <div className="mt-3 border border-orange-200 bg-orange-50/50 rounded-lg p-3 flex flex-col gap-3">
          <p className="text-sm text-gray-700">
            {seleccion.length === 1 ? `Día ${fechaCorta(seleccion[0])}` : `${seleccion.length} días seleccionados`}
          </p>
          {seleccion.length > 1 && (
            <p className="text-xs text-gray-500">
              Solo se cambia en los {seleccion.length} días lo que toques aquí; lo demás se queda como esté en cada día.
            </p>
          )}
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-xs text-gray-500">
              Precio por día (€) — vacío = el de la tabla
              <input
                inputMode="numeric"
                value={precio}
                onChange={(e) => {
                  setPrecio(e.target.value.replace(/[^\d]/g, ""));
                  setTocadoPrecio(true);
                }}
                placeholder="Como en la tabla"
                className="border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-800 bg-white"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-gray-500">
              ¿Se alquila solo?
              <select
                value={minimo}
                onChange={(e) => {
                  setMinimo(e.target.value);
                  setTocadoMinimo(true);
                }}
                className="border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-800 bg-white"
              >
                <option value="">Como en la tabla</option>
                <option value="1">Sí, se puede alquilar solo</option>
                {[2, 3, 4, 5, 6, 7].map((n) => (
                  <option key={n} value={n}>
                    Solo junto con otros: mínimo {n} días
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="flex flex-col gap-1 text-xs text-gray-500">
            La reserva tiene que incluir estos días (opcional, separados por comas: 7/5/2027, 8/5/2027)
            <input
              value={incluir}
              onChange={(e) => {
                setIncluir(e.target.value);
                setTocadoIncluir(true);
              }}
              placeholder="Sin obligación"
              className="border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-800 bg-white"
            />
          </label>
          {incluirDias == null && <p className="text-xs text-red-600">Escribe los días como 7/5/2027, separados por comas.</p>}
          {minimoNum === 1 && precioNum == null && (
            <p className="text-xs text-orange-700">
              Ojo: si en la tabla ese día no tiene precio suelto (fin de semana en temporada alta), pon un precio; si
              no, el cliente verá «consulta».
            </p>
          )}
          {!precioValido && <p className="text-xs text-red-600">El precio tiene que ser un número entero de euros.</p>}
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() =>
                guardar.mutate({
                  password,
                  fechas: seleccion,
                  // Con un día se guarda tal cual; con varios, solo lo que se ha tocado.
                  precio: seleccion.length === 1 || tocadoPrecio ? precioNum : undefined,
                  minimo: seleccion.length === 1 || tocadoMinimo ? minimoNum : undefined,
                  incluir: seleccion.length === 1 || tocadoIncluir ? incluirDias ?? null : undefined,
                })
              }
              disabled={
                !precioValido ||
                incluirDias == null ||
                guardar.isPending ||
                (seleccion.length > 1 && !tocadoPrecio && !tocadoMinimo && !tocadoIncluir)
              }
              className="px-4 py-2 rounded-lg text-sm text-white disabled:opacity-50"
              style={{ backgroundColor: "oklch(0.28 0.07 245)" }}
            >
              Guardar
            </button>
            {seleccion.some((d) => ajustes.has(d)) && (
              <button
                onClick={() => quitar.mutate({ password, fechas: seleccion })}
                disabled={quitar.isPending}
                className="px-4 py-2 rounded-lg text-sm border border-gray-200 bg-white text-gray-700"
              >
                Volver a la tabla
              </button>
            )}
            <button onClick={() => setSeleccion([])} className="px-4 py-2 rounded-lg text-sm text-gray-500">
              Cancelar
            </button>
          </div>
          {(guardar.error || quitar.error) && (
            <p className="text-xs text-red-600">{(guardar.error || quitar.error)?.message}</p>
          )}
        </div>
      )}
    </section>
  );
}
