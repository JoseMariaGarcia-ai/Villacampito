/*
 * PuentesPanel — panel /admin, pestaña Reservas
 * Puentes y eventos con precio según las noches que se reserven dentro de ellos
 * (p. ej. Pilar: mínimo 2 noches; 2 noches 560 €, 3 noches 660 €, 4 noches 800 €).
 * La web, el cobro y FlavIA usan estos precios al momento.
 */

import { useState } from "react";
import { Loader2, Pencil, Trash2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { fechaCorta, preciosDelPuente, type Puente } from "@shared/tarifas";

/** «2=560, 3=660» → {"2": 560, "3": 660} (null si algo no se entiende). */
export function preciosDeTexto(texto: string): Record<string, number> | null {
  const out: Record<string, number> = {};
  const trozos = texto.split(/[,;\n]+/).map((t) => t.trim()).filter(Boolean);
  if (!trozos.length) return null;
  for (const t of trozos) {
    const m = t.match(/^(\d{1,2})\s*(?:noches?)?\s*[=:]\s*([\d.]+)\s*€?$/i);
    if (!m) return null;
    const precio = Number(m[2].replace(/\./g, ""));
    if (!Number.isInteger(precio) || precio <= 0) return null;
    out[String(Number(m[1]))] = precio;
  }
  return out;
}

function textoDePrecios(p: Readonly<Record<string, number>>): string {
  return Object.keys(p)
    .map(Number)
    .sort((a, b) => a - b)
    .map((n) => `${n}=${p[String(n)]}`)
    .join(", ");
}

const VACIO = { id: undefined as number | undefined, nombre: "", desde: "", hasta: "", minimo: "2", precios: "2=560, 3=660" };

export default function PuentesPanel({ password }: { password: string }) {
  const utils = trpc.useUtils();
  const puentesQ = trpc.reservas.puentes.useQuery({ password });
  const [form, setForm] = useState(VACIO);
  const [aviso, setAviso] = useState<string | null>(null);
  const refrescar = () => {
    utils.reservas.puentes.invalidate();
    utils.reservas.disponibilidad.invalidate();
  };
  const guardar = trpc.reservas.guardarPuente.useMutation({
    onSuccess: () => {
      refrescar();
      setForm(VACIO);
      setAviso("Guardado.");
    },
  });
  const borrar = trpc.reservas.borrarPuente.useMutation({ onSuccess: refrescar });

  const enviar = () => {
    setAviso(null);
    const precios = preciosDeTexto(form.precios);
    if (!precios) return setAviso("Escribe los precios así: 2=560, 3=660, 4=800");
    if (!form.nombre.trim() || !form.desde || !form.hasta) return setAviso("Falta el nombre o las fechas.");
    guardar.mutate({
      password,
      id: form.id,
      nombre: form.nombre.trim(),
      desde: form.desde,
      hasta: form.hasta,
      minimo: Number(form.minimo) || 2,
      precios,
    });
  };

  const puentes = (puentesQ.data?.puentes ?? []) as Puente[];
  const campo = "border border-[oklch(0.85_0.005_250)] px-2 py-1.5 text-sm w-full";

  return (
    <section className="border border-[oklch(0.9_0.005_250)] bg-white p-4">
      <h3 className="text-sm font-semibold mb-1">Puentes y eventos (precio según noches)</h3>
      <p className="text-xs text-[oklch(0.45_0.01_250)] mb-3">
        El precio es el total de las noches que se reserven dentro del puente. Las noches de fuera del puente van a su
        precio normal. Si hay que incluir días concretos (p. ej. viernes y sábado), ponlo además en «Precios por día».
      </p>

      {puentesQ.isLoading ? (
        <Loader2 className="w-4 h-4 animate-spin" />
      ) : puentes.length === 0 ? (
        <p className="text-xs mb-3">No hay puentes.</p>
      ) : (
        <ul className="mb-4 divide-y divide-[oklch(0.93_0.005_250)]">
          {puentes.map((p) => (
            <li key={p.id} className="py-2 flex items-start justify-between gap-2 text-sm">
              <div>
                <div className="font-medium">{p.nombre}</div>
                <div className="text-xs text-[oklch(0.45_0.01_250)]">
                  Del {fechaCorta(p.desde)} al {fechaCorta(p.hasta)} · mínimo {p.minimo} noches · {preciosDelPuente(p)}
                </div>
              </div>
              <div className="flex gap-2 shrink-0">
                <button
                  aria-label="Editar"
                  onClick={() =>
                    setForm({ id: p.id, nombre: p.nombre, desde: p.desde, hasta: p.hasta, minimo: String(p.minimo), precios: textoDePrecios(p.precios) })
                  }
                >
                  <Pencil className="w-4 h-4" />
                </button>
                <button
                  aria-label="Quitar"
                  onClick={() => {
                    if (p.id && confirm(`¿Quitar «${p.nombre}»?`)) borrar.mutate({ password, id: p.id });
                  }}
                >
                  <Trash2 className="w-4 h-4 text-red-600" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-xs">
          Nombre
          <input className={campo} value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} placeholder="Puente del Pilar" />
        </label>
        <label className="text-xs">
          Mínimo de noches
          <input className={campo} type="number" min={1} max={14} value={form.minimo} onChange={(e) => setForm({ ...form, minimo: e.target.value })} />
        </label>
        <label className="text-xs">
          Primera noche
          <input className={campo} type="date" value={form.desde} onChange={(e) => setForm({ ...form, desde: e.target.value })} />
        </label>
        <label className="text-xs">
          Última noche
          <input className={campo} type="date" value={form.hasta} onChange={(e) => setForm({ ...form, hasta: e.target.value })} />
        </label>
        <label className="text-xs sm:col-span-2">
          Precio total según noches
          <input className={campo} value={form.precios} onChange={(e) => setForm({ ...form, precios: e.target.value })} placeholder="2=560, 3=660, 4=800" />
        </label>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button onClick={enviar} disabled={guardar.isPending} className="bg-[oklch(0.25_0.01_250)] text-white text-sm px-4 py-2">
          {guardar.isPending ? "Guardando…" : form.id ? "Guardar cambios" : "Añadir puente"}
        </button>
        {form.id && (
          <button className="text-sm underline" onClick={() => setForm(VACIO)}>
            Cancelar
          </button>
        )}
        {(aviso || guardar.error || borrar.error) && (
          <span className={`text-xs ${guardar.error || borrar.error ? "text-red-600" : ""}`}>{guardar.error?.message || borrar.error?.message || aviso}</span>
        )}
      </div>
    </section>
  );
}
