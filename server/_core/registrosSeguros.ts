// server/_core/registrosSeguros.ts
// libsignal (la librería de cifrado que usa Baileys) escribe con console.info
// y console.warn el contenido de cada sesión de cifrado, incluidas las claves
// privadas («Closing session: SessionEntry {… privKey …}»). Esos textos
// acabarían en los registros de Railway: se cambian por una línea corta.

const PREFIJOS_CON_CLAVES = [
  "Closing session",
  "Opening session",
  "Removing old closed session",
  "Session already closed",
  "Migrating session",
];

export function contieneClavesDeSesion(args: unknown[]): boolean {
  const primero = args[0];
  return typeof primero === "string" && PREFIJOS_CON_CLAVES.some((p) => primero.startsWith(p));
}

let instalado = false;

export function silenciarRegistrosDeClaves() {
  if (instalado) return;
  instalado = true;
  for (const metodo of ["info", "warn", "log"] as const) {
    const original = console[metodo].bind(console);
    console[metodo] = (...args: unknown[]) => {
      if (contieneClavesDeSesion(args)) {
        original(`[libsignal] ${String(args[0]).replace(/:\s*$/, "")} (detalle oculto)`);
        return;
      }
      original(...args);
    };
  }
}
