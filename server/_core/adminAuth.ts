// server/_core/adminAuth.ts
// Comprobación de la contraseña del panel /admin, en un solo sitio.
//
// - La contraseña sale SOLO de la variable ADMIN_PASSWORD (no hay valor por
//   defecto en el código: el repositorio es público). También se acepta la
//   variable con espacios alrededor del nombre (« ADMIN_PASSWORD»), que es
//   como quedó guardada en Railway.
// - La contraseña antigua que estuvo escrita en el repositorio se rechaza
//   siempre (se compara por su huella SHA-256, sin volver a escribirla).
// - Límite de intentos: 10 fallos desde la misma IP en 15 minutos bloquean esa
//   IP 15 minutos.

import { createHash, timingSafeEqual } from "crypto";

/** SHA-256 de la contraseña que estuvo publicada en el repositorio. */
const HUELLA_CONTRASENA_PUBLICADA = "7284225daa9efdc9d57d8a06ddc85636c8cb26d960243da1b07ac3b961ec4b14";

const MAX_FALLOS = 10;
const VENTANA_MS = 15 * 60_000;
const BLOQUEO_MS = 15 * 60_000;

function sha256(texto: string): Buffer {
  return createHash("sha256").update(texto, "utf8").digest();
}

/** Lee la contraseña de las variables de entorno (también con el nombre mal escrito). */
export function leerContrasenaAdmin(env: NodeJS.ProcessEnv = process.env): string | null {
  let valor = env.ADMIN_PASSWORD;
  if (valor == null) {
    const clave = Object.keys(env).find((k) => k.trim() === "ADMIN_PASSWORD");
    if (clave) valor = env[clave];
  }
  const limpio = (valor ?? "").trim();
  return limpio ? limpio : null;
}

export type EstadoContrasena = "ok" | "sin_configurar" | "publicada";

export function estadoContrasenaAdmin(contrasena = leerContrasenaAdmin()): EstadoContrasena {
  if (!contrasena) return "sin_configurar";
  if (sha256(contrasena).toString("hex") === HUELLA_CONTRASENA_PUBLICADA) return "publicada";
  return "ok";
}

/* ── Límite de intentos por IP ── */

type Registro = { fallos: number; desde: number; bloqueadoHasta: number };
const intentos = new Map<string, Registro>();

function registro(ip: string, ahora: number): Registro {
  let r = intentos.get(ip);
  if (!r || (ahora - r.desde > VENTANA_MS && r.bloqueadoHasta <= ahora)) {
    r = { fallos: 0, desde: ahora, bloqueadoHasta: 0 };
    intentos.set(ip, r);
  }
  return r;
}

function podar(ahora: number) {
  if (intentos.size < 1000) return;
  for (const [ip, r] of Array.from(intentos)) {
    if (r.bloqueadoHasta <= ahora && ahora - r.desde > VENTANA_MS) intentos.delete(ip);
  }
}

export type ResultadoAcceso =
  | { ok: true }
  | { ok: false; codigo: "UNAUTHORIZED" | "TOO_MANY_REQUESTS" | "PRECONDITION_FAILED"; mensaje: string };

/** Comprueba la contraseña enviada por `ip`. */
export function comprobarAccesoAdmin(
  enviada: unknown,
  ip: string | undefined,
  ahora = Date.now(),
  contrasena = leerContrasenaAdmin()
): ResultadoAcceso {
  const estado = estadoContrasenaAdmin(contrasena);
  if (estado !== "ok") {
    return {
      ok: false,
      codigo: "PRECONDITION_FAILED",
      mensaje:
        estado === "sin_configurar"
          ? "El panel está bloqueado: falta la variable ADMIN_PASSWORD en el servidor."
          : "El panel está bloqueado: la contraseña es la antigua, que era pública. Cámbiala en la variable ADMIN_PASSWORD del servidor.",
    };
  }
  const clave = ip || "desconocida";
  podar(ahora);
  const r = registro(clave, ahora);
  if (r.bloqueadoHasta > ahora) {
    return { ok: false, codigo: "TOO_MANY_REQUESTS", mensaje: "Demasiados intentos fallidos. Espera 15 minutos." };
  }
  const correcta =
    typeof enviada === "string" && timingSafeEqual(sha256(enviada), sha256(contrasena!));
  if (correcta) return { ok: true };
  r.fallos++;
  if (r.fallos >= MAX_FALLOS) {
    r.bloqueadoHasta = ahora + BLOQUEO_MS;
    console.warn(`[Admin] ${r.fallos} contraseñas incorrectas desde ${clave}: bloqueada 15 min`);
  }
  return { ok: false, codigo: "UNAUTHORIZED", mensaje: "Contraseña incorrecta" };
}

/** Solo para pruebas. */
export function _reiniciarIntentos() {
  intentos.clear();
}
