// server/contabilidad.ts
// Contabilidad del panel: lo que se lleva alquilado por meses (según el día de
// entrada) y el detalle de cada reserva: nombre, teléfono, importe y canal.
// - Web: reservas pagadas con tarjeta (tabla reservas).
// - Booking, Vrbo, directas u otras: apuntes a mano (el calendario de Booking y
//   Vrbo no trae ni nombres ni importes). Las noches de Booking, Vrbo y las
//   bloqueadas a mano que aún no tienen apunte salen como «pendientes».

import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { getDb } from "./db";
import { reservas, contabilidadApuntes, calendarioExterno, occupiedDates } from "../drizzle/schema";
import { inArray } from "drizzle-orm";
import { diasEntre, esFechaValida, sumarDias } from "../shared/tarifas";
import { hoyEnMadrid, normalizarTelefono } from "./whatsappUtil";

export const CANALES = ["web", "booking", "airbnb", "vrbo", "directo", "otro", "propio"] as const;
export type Canal = (typeof CANALES)[number];
export const CANALES_APUNTE = ["booking", "airbnb", "vrbo", "directo", "otro", "propio"] as const;
/** «propio» = uso propio o días cerrados sin cobro: cubre las noches, pero no suma ni cuenta como reserva. */
export const SIN_COBRO = "propio";

export type LineaContabilidad = {
  /** «web-12» o «apunte-3». */
  clave: string;
  apunteId: number | null;
  canal: Canal;
  nombre: string;
  telefono: string | null;
  importe: number;
  entrada: string;
  salida: string | null;
  notas: string | null;
  /** Reservas directas: señal por Bizum y efectivo a la entrada. */
  bizum: number | null;
  efectivo: number | null;
  /** Mes en que cuenta (AAAA-MM). */
  mes: string;
  /** Mes puesto a mano (solo apuntes), si no es el de la entrada. */
  mesContable: string | null;
};

/** Líneas cuyo mes de contabilidad cae entre desde y hasta (incluidos), ordenadas por entrada. */
export async function lineasContabilidad(desde: string, hasta: string): Promise<LineaContabilidad[]> {
  const db = await getDb();
  if (!db) return [];
  const [web, apuntes] = await Promise.all([
    db
      .select()
      .from(reservas)
      .where(and(inArray(reservas.estado, ["pagada", "conflicto"]), gte(reservas.entrada, desde), lte(reservas.entrada, hasta))),
    db
      .select()
      .from(contabilidadApuntes)
      .where(
        and(
          gte(sql`COALESCE(CONCAT(${contabilidadApuntes.mesContable}, '-01'), ${contabilidadApuntes.entrada})`, desde.slice(0, 7) + "-01"),
          lte(sql`COALESCE(CONCAT(${contabilidadApuntes.mesContable}, '-01'), ${contabilidadApuntes.entrada})`, hasta)
        )
      ),
  ]);
  const lineas: LineaContabilidad[] = [
    ...web.map((r) => ({
      clave: `web-${r.id}`,
      apunteId: null,
      canal: "web" as Canal,
      nombre: r.nombre,
      telefono: r.telefono,
      importe: r.importeCent / 100,
      entrada: r.entrada,
      salida: r.salida,
      notas: `Reserva VC-${String(r.id).padStart(4, "0")}${r.estado === "conflicto" ? " (cobrada, con conflicto de fechas por resolver)" : ""}`,
      bizum: null,
      efectivo: null,
      mes: r.entrada.slice(0, 7),
      mesContable: null,
    })),
    ...apuntes.map((a) => ({
      clave: `apunte-${a.id}`,
      apunteId: a.id,
      canal: ((CANALES as readonly string[]).includes(a.canal) ? a.canal : "otro") as Canal,
      nombre: a.nombre,
      telefono: a.telefono,
      importe: a.importeCent / 100,
      entrada: a.entrada,
      salida: a.salida,
      notas: a.notas,
      bizum: a.bizumCent != null ? a.bizumCent / 100 : null,
      efectivo: a.efectivoCent != null ? a.efectivoCent / 100 : null,
      mes: a.mesContable ?? a.entrada.slice(0, 7),
      mesContable: a.mesContable,
    })),
  ].filter((l) => {
    // Con «cuenta en el mes», la fecha que cuenta es el día 1 de ese mes.
    const f = l.mesContable ? `${l.mesContable}-01` : l.entrada;
    return f >= desde && f <= hasta;
  });
  return lineas.sort((a, b) => a.entrada.localeCompare(b.entrada) || a.nombre.localeCompare(b.nombre));
}

export type MesContabilidad = { mes: string; importe: number; reservas: number; porCanal: Record<string, number> };

/** Importe por meses de un año, y total del año. */
export async function resumenAnio(anio: number) {
  let lineas = await lineasContabilidad(`${anio}-01-01`, `${anio}-12-31`);
  const meses: MesContabilidad[] = Array.from({ length: 12 }, (_, i) => ({
    mes: `${anio}-${String(i + 1).padStart(2, "0")}`,
    importe: 0,
    reservas: 0,
    porCanal: {},
  }));
  const usoPropio = lineas.filter((l) => l.canal === SIN_COBRO).length;
  lineas = lineas.filter((l) => l.canal !== SIN_COBRO);
  for (const l of lineas) {
    const m = meses[Number(l.mes.slice(5, 7)) - 1];
    if (!m) continue;
    m.importe += l.importe;
    m.reservas++;
    m.porCanal[l.canal] = (m.porCanal[l.canal] ?? 0) + l.importe;
  }
  const porCanal: Record<string, number> = {};
  for (const l of lineas) porCanal[l.canal] = (porCanal[l.canal] ?? 0) + l.importe;
  const hoy = hoyEnMadrid().iso;
  const hastaHoy = lineas.filter((l) => (l.mesContable ? `${l.mesContable}-01` : l.entrada) <= hoy).reduce((a, l) => a + l.importe, 0);
  return {
    anio,
    meses: meses.map((m) => ({ ...m, importe: redondear(m.importe) })),
    total: redondear(lineas.reduce((a, l) => a + l.importe, 0)),
    hastaHoy: redondear(hastaHoy),
    reservas: lineas.length,
    usoPropio,
    porCanal,
  };
}

function redondear(n: number) {
  return Math.round(n * 100) / 100;
}

/* ── Apuntes a mano ── */

export type DatosApunte = {
  nombre: string;
  telefono?: string | null;
  importe: number;
  canal: (typeof CANALES_APUNTE)[number];
  entrada: string;
  salida?: string | null;
  notas?: string | null;
  /** Solo en las directas: señal por Bizum y efectivo a la entrada (el importe es la suma). */
  bizum?: number | null;
  efectivo?: number | null;
  /** AAAA-MM; vacío = el mes de la entrada. */
  mesContable?: string | null;
};

/** En las directas con Bizum o efectivo, el importe es la suma de los dos. */
export function importeDelApunte(d: DatosApunte): number {
  if (d.canal === SIN_COBRO) return 0;
  if (d.canal === "directo" && (d.bizum != null || d.efectivo != null)) return (d.bizum ?? 0) + (d.efectivo ?? 0);
  return d.importe;
}

function validar(d: DatosApunte): string | null {
  if (!d.nombre.trim()) return "Falta el nombre.";
  if ((d.bizum != null && !(d.bizum >= 0)) || (d.efectivo != null && !(d.efectivo >= 0))) return "El Bizum o el efectivo no son válidos.";
  if (!esFechaValida(d.entrada)) return "La fecha de entrada no es válida.";
  if (d.salida && (!esFechaValida(d.salida) || d.salida <= d.entrada)) return "La salida tiene que ser posterior a la entrada.";
  if (d.mesContable && !/^\d{4}-(0[1-9]|1[0-2])$/.test(d.mesContable)) return "El mes de la contabilidad no es válido.";
  const importe = importeDelApunte(d);
  if (d.canal !== SIN_COBRO && (!(importe > 0) || importe > 1_000_000)) return "El importe no es válido.";
  return null;
}

function valores(d: DatosApunte) {
  const tel = d.telefono?.trim() ? normalizarTelefono(d.telefono) || d.telefono.trim() : null;
  return {
    nombre: d.nombre.trim().slice(0, 200),
    telefono: tel ? tel.slice(0, 30) : null,
    importeCent: Math.round(importeDelApunte(d) * 100),
    canal: d.canal,
    bizumCent: d.canal === "directo" && d.bizum != null ? Math.round(d.bizum * 100) : null,
    efectivoCent: d.canal === "directo" && d.efectivo != null ? Math.round(d.efectivo * 100) : null,
    entrada: d.entrada,
    salida: d.salida || null,
    mesContable: d.mesContable && d.mesContable !== d.entrada.slice(0, 7) ? d.mesContable : null,
    notas: d.notas?.trim() ? d.notas.trim().slice(0, 300) : null,
  };
}

async function dbObligatoria() {
  const db = await getDb();
  if (!db) throw new Error("La base de datos no está disponible");
  return db;
}

export async function crearApunte(d: DatosApunte): Promise<string | null> {
  const error = validar(d);
  if (error) return error;
  const db = await dbObligatoria();
  await db.insert(contabilidadApuntes).values(valores(d));
  return null;
}

export async function editarApunte(id: number, d: DatosApunte): Promise<string | null> {
  const error = validar(d);
  if (error) return error;
  const db = await dbObligatoria();
  const existe = await db.select({ id: contabilidadApuntes.id }).from(contabilidadApuntes).where(eq(contabilidadApuntes.id, id)).limit(1);
  if (!existe.length) return "Ese apunte ya no existe.";
  await db.update(contabilidadApuntes).set(valores(d)).where(eq(contabilidadApuntes.id, id));
  return null;
}

export async function borrarApunte(id: number) {
  const db = await dbObligatoria();
  await db.delete(contabilidadApuntes).where(eq(contabilidadApuntes.id, id));
}

/* ── Reservas de Booking, Vrbo o bloqueadas a mano que aún no tienen apunte ── */

export type Pendiente = { canal: "booking" | "vrbo" | "directo"; entrada: string; salida: string; noches: number };

/** Agrupa noches sueltas en estancias seguidas: [primera noche, día de salida]. */
export function agruparNoches(fechas: string[]): Array<{ entrada: string; salida: string; noches: number }> {
  const orden = Array.from(new Set(fechas.filter(esFechaValida))).sort();
  const out: Array<{ entrada: string; salida: string; noches: number }> = [];
  for (const f of orden) {
    const ultimo = out[out.length - 1];
    if (ultimo && ultimo.salida === f) {
      ultimo.salida = sumarDias(f, 1);
      ultimo.noches++;
    } else out.push({ entrada: f, salida: sumarDias(f, 1), noches: 1 });
  }
  return out;
}

/**
 * Noches de Booking, Vrbo o bloqueadas a mano (desde hace un año) que no cubre ningún
 * apunte (de cualquier canal) ni una reserva pagada en la web, agrupadas en estancias.
 */
export async function pendientesDeApuntar(): Promise<Pendiente[]> {
  const db = await getDb();
  if (!db) return [];
  const desde = sumarDias(hoyEnMadrid().iso, -365);
  const [externos, manuales, apuntes, web] = await Promise.all([
    db.select().from(calendarioExterno).where(gte(calendarioExterno.fecha, desde)).catch(() => []),
    db.select().from(occupiedDates).where(gte(occupiedDates.date, desde)).catch(() => []),
    db.select().from(contabilidadApuntes).where(gte(contabilidadApuntes.entrada, sumarDias(desde, -60))).catch(() => []),
    db
      .select({ entrada: reservas.entrada, salida: reservas.salida })
      .from(reservas)
      .where(and(inArray(reservas.estado, ["pagada", "conflicto"]), gte(reservas.salida, desde)))
      .catch(() => []),
  ]);
  const cubiertas = new Set<string>();
  const cubrir = (entrada: string, salida: string | null) => {
    if (!esFechaValida(entrada)) return;
    const fin = salida && esFechaValida(salida) && salida > entrada ? sumarDias(salida, -1) : entrada;
    for (const d of diasEntre(entrada, fin)) cubiertas.add(d);
  };
  for (const a of apuntes) cubrir(a.entrada, a.salida);
  for (const r of web) cubrir(r.entrada, r.salida);
  const grupos: Pendiente[] = [];
  const vistas = new Set<string>();
  for (const canal of ["booking", "vrbo"] as const) {
    const noches = externos.filter((e) => e.origen === canal && !cubiertas.has(e.fecha)).map((e) => e.fecha);
    noches.forEach((n) => vistas.add(n));
    for (const g of agruparNoches(noches)) grupos.push({ canal, ...g });
  }
  // Las bloqueadas a mano que no vienen ya de Booking o Vrbo.
  const manualesLibres = manuales.map((m) => m.date).filter((d) => !cubiertas.has(d) && !vistas.has(d));
  for (const g of agruparNoches(manualesLibres)) grupos.push({ canal: "directo", ...g });
  return grupos.sort((a, b) => a.entrada.localeCompare(b.entrada));
}

export async function ultimosApuntes(limite = 20) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(contabilidadApuntes).orderBy(desc(contabilidadApuntes.createdAt)).limit(limite).catch(() => []);
}
