// server/baileys.service.ts
// WhatsApp connection via Baileys.
// Auth state is persisted in MySQL so Railway deploys don't need a QR rescan.
// When a message arrives:
//   1. Save it to DB
//   2. If AI is enabled (global + per-conversation) and nobody has answered
//      by hand in the last 30 minutes, call Claude Sonnet
//   3. Send Claude's reply back via WhatsApp and save it to DB

import type { WASocket } from "@whiskeysockets/baileys";
import {
  getOrCreateConversation,
  saveMessage,
  updateConversationPreview,
  getAiGlobalEnabled,
  getSession,
  saveSession,
  deleteSession,
  deleteAllSessions,
  pauseConversationAi,
  getConversationByJid,
  getLastInboundMessageId,
  existsMessageWithWaId,
  getConversationByPhone,
  respuestasIAHoy,
  mensajesSinRespuesta,
  pausarIAPorTelefono,
} from "./whatsapp.db";
import { avisarDueno } from "./avisosReserva";
import { esChatIndividual, telefonoDelChat } from "./whatsappUtil";
import {
  MINUTOS_PAUSA_HUMANA,
  iaEnPausa,
  nuevoIdPropio,
  esMensajeHumanoDesdeMovil,
  textoDelMensaje,
} from "./pausaHumana";
import { generateReply, type RespuestaIA } from "./claude.service";
import { cancelarReservaPendiente } from "./reservas";
import { createClientIfNotExists, getDb } from "./db";
import { usarMeta, usarMetaCache, enviarTextoMeta, esFueraDeVentana, dentroDeVentana, avisarSiTokenMalo } from "./whatsappMeta";

const AUTH_KEY_PREFIX = "baileys-auth-";

// Give up auto-reconnecting after this many consecutive failures and require
// a manual "Reconectar" click instead. Without this cap, a persistent
// failure (e.g. WhatsApp temporarily blocking this server's connection
// attempts) causes an infinite retry loop that hammers WhatsApp's servers
// non-stop — which itself can prolong or trigger such a block.
const MAX_AUTO_RECONNECT_ATTEMPTS = 3;

// Delay before an ordinary auto-reconnect. This used to be 60s "so the QR had
// time to be scanned", but a close event means the QR is already dead (the
// socket that issued it is gone), so waiting only leaves the panel showing
// "Desconectado" for a minute. The thing that *looked* like the QR refreshing
// too fast was the stale-socket loop fixed below, not this delay.
const RECONNECT_DELAY_MS = 15_000;

// With a saved, working session a drop is almost always WhatsApp closing the
// socket (428 Connection Terminated, 503 stream errors) and the right answer is
// to come back with the same credentials. Those reconnects never give up: they
// back off from RECONNECT_DELAY_MS up to this ceiling so a long outage costs at
// most one attempt every 10 minutes instead of leaving us offline until
// someone opens the panel.
const SESSION_RECONNECT_MAX_DELAY_MS = 10 * 60_000;

// 500 "Stream Errored (ack)" is reported by Baileys as badSession, but in
// practice it is a transient stream error: on 18/11 and 24/11 wiping the creds
// on the first one unlinked a perfectly good session and forced a new QR. Only
// treat the session as dead after this many 500s in a row with no successful
// "open" in between.
const BAD_SESSION_WIPE_AFTER = 3;

// If Baileys has emitted neither a QR nor "open" nor "close" this long after
// the socket was created, consider the attempt hung and tear it down.
const START_WATCHDOG_MS = 90_000;

// While the admin panel is open and polling `status`, allow it to kick a new
// connection attempt at most this often when we are sitting idle/disconnected.
const PANEL_KICKSTART_MIN_INTERVAL_MS = 60_000;

export type ConnectionStatus = "disconnected" | "connecting" | "open";

let sock: WASocket | null = null;
let qrCode: string | null = null;
let connectionStatus: ConnectionStatus = "disconnected";
let statusMessage: string | null = null;
let consecutiveFailures = 0;
let hasStoredSession = false;
let lastDisconnectCode: number | null = null;
// Reconnects in a row with stored creds since the last "open" (drives backoff).
let sessionReconnectAttempts = 0;
// 500s in a row since the last "open".
let badSessionStreak = 0;

// In-flight start, if any. Duplicate callers await/return this instead of
// creating a second socket.
let startPromise: Promise<WASocket | null> | null = null;
// Bumped by every start and by resetBaileysSession(); an in-flight start that
// observes a newer generation after an await aborts instead of finishing.
let startGeneration = 0;
let lastStartAt = 0;
let reconnectTimer: NodeJS.Timeout | null = null;
let watchdogTimer: NodeJS.Timeout | null = null;

export function getConnectionStatus() {
  return connectionStatus;
}

export function getCurrentQR() {
  return qrCode;
}

/** @deprecated kept for router compatibility — QR image is now rendered client-side */
export function getCurrentQRImage() {
  return null;
}

/** Extra detail for the admin panel (shown under the status badge). */
export function getStatusDetails() {
  return {
    message: statusMessage,
    hasStoredSession,
    lastDisconnectCode,
    consecutiveFailures,
  };
}

export function getSocket() {
  return sock;
}

/* ── Auth write serialisation ──────────────────────────────────────────────
 * Baileys fires `creds.update` and `keys.set` from async event handlers, so
 * two upserts of the same row can be in flight at once on different pool
 * connections, with no ordering guarantee — the older write can win. We chain
 * writes per key so they apply in emission order, and keep the set of pending
 * writes so a reconnect can flush them before re-reading creds from MySQL.
 */
const pendingAuthWrites = new Map<string, Promise<void>>();

function enqueueAuthWrite(id: string, fn: () => Promise<void>): Promise<void> {
  const prev = pendingAuthWrites.get(id) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  pendingAuthWrites.set(id, next);
  next.finally(() => {
    if (pendingAuthWrites.get(id) === next) pendingAuthWrites.delete(id);
  }).catch(() => undefined);
  return next;
}

async function flushAuthWrites() {
  // Writes may enqueue more writes while we wait, so loop until drained.
  while (pendingAuthWrites.size > 0) {
    await Promise.allSettled(Array.from(pendingAuthWrites.values()));
  }
}

/** DB-backed auth state adapter for Baileys */
async function makeDbAuthState(logger: unknown, generation: number) {
  const { initAuthCreds, BufferJSON, makeCacheableSignalKeyStore } = await import("@whiskeysockets/baileys");
  const KEY_PREFIX = AUTH_KEY_PREFIX;

  // Without a DB, saveSession() silently drops every write. Pairing can then
  // never complete: WhatsApp forces a reconnect (515) right after the scan,
  // and the fresh socket would come up with brand-new creds the phone has
  // never seen. Better to refuse to start with a clear message.
  if (!(await getDb())) {
    throw new Error("DATABASE_URL no está configurada: no se puede persistir la sesión de WhatsApp");
  }

  // Baileys keys contain Uint8Array/Buffer values (noiseKey.public, etc).
  // Plain JSON.stringify/parse loses that structure, so we must use
  // Baileys' own BufferJSON replacer/reviver to round-trip them correctly.
  const readData = async (id: string) => {
    const row = await getSession(KEY_PREFIX + id);
    if (!row) return null;
    try {
      return JSON.parse(row.data, BufferJSON.reviver);
    } catch (err) {
      console.error(`[Baileys] Stored auth entry "${id}" is corrupt, ignoring:`, err);
      return null;
    }
  };

  const writeData = (id: string, data: unknown) => {
    // A socket that has been superseded (reset / newer start) must not write
    // its state back — it would resurrect creds we just wiped.
    if (generation !== startGeneration) return Promise.resolve();
    const serialized = JSON.stringify(data, BufferJSON.replacer);
    return enqueueAuthWrite(id, () => saveSession(KEY_PREFIX + id, serialized));
  };

  const removeData = (id: string) => {
    if (generation !== startGeneration) return Promise.resolve();
    return enqueueAuthWrite(id, () => deleteSession(KEY_PREFIX + id));
  };

  // If there's no saved session yet (first run), generate fresh initial
  // credentials — Baileys needs a valid creds object, not null.
  const savedCreds = await readData("creds");
  // A partial/corrupt creds row (see saveCreds below for how that used to
  // happen) is worse than none: Baileys would try to log in with an identity
  // the phone doesn't know. Only accept a row that has the core key material.
  const creds =
    savedCreds && savedCreds.noiseKey && savedCreds.signedIdentityKey && savedCreds.signedPreKey
      ? savedCreds
      : initAuthCreds();
  if (savedCreds && creds !== savedCreds) {
    console.warn("[Baileys] Stored creds are incomplete — starting a fresh pairing instead");
  }

  const rawKeyStore = {
    get: async (type: string, ids: string[]) => {
      const data: Record<string, unknown> = {};
      await Promise.all(
        ids.map(async (id) => {
          const val = await readData(`${type}-${id}`);
          if (val) data[id] = val;
        })
      );
      return data;
    },
    set: async (data: Record<string, Record<string, unknown>>) => {
      await Promise.all(
        Object.entries(data).flatMap(([type, ids]) =>
          Object.entries(ids).map(([id, val]) =>
            val ? writeData(`${type}-${id}`, val) : removeData(`${type}-${id}`)
          )
        )
      );
    },
  };

  return {
    state: {
      creds,
      // Wraps our raw DB-backed store with Baileys' recommended in-memory
      // cache layer — avoids redundant DB round-trips for the same signal
      // key during a single decrypt/encrypt cycle, matching the pattern
      // used by useMultiFileAuthState internally.
      keys: makeCacheableSignalKeyStore(rawKeyStore as any, logger as any),
    },
    // IMPORTANT: `creds.update` carries only the *changed fields* (e.g.
    // `{ me, account, platform }` on pair-success, or `{ nextPreKeyId: 31 }`).
    // Baileys applies that patch to the `creds` object in place before we
    // run, so we must persist the full `creds` object — not the event
    // payload. The previous version saved the payload, which left a partial
    // object in the DB; after the forced reconnect that follows every scan,
    // the socket came up with broken creds and the phone stayed stuck on
    // "Iniciando sesión…".
    saveCreds: () => writeData("creds", creds),
  };
}

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function clearWatchdog() {
  if (watchdogTimer) {
    clearTimeout(watchdogTimer);
    watchdogTimer = null;
  }
}

/**
 * Reconnect with the stored credentials, backing off but never giving up.
 * Does not touch consecutiveFailures, so startBaileys() is never paused.
 */
function scheduleSessionReconnect(reason: string) {
  const delay = Math.min(
    RECONNECT_DELAY_MS * 2 ** sessionReconnectAttempts,
    SESSION_RECONNECT_MAX_DELAY_MS
  );
  sessionReconnectAttempts++;
  statusMessage = `${reason} — reconectando con la sesión guardada…`;
  console.log(`[Baileys] Reconnecting with stored session in ${Math.round(delay / 1000)}s (attempt ${sessionReconnectAttempts})`);
  scheduleReconnect(delay);
}

function scheduleReconnect(delayMs: number) {
  clearReconnectTimer();
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startBaileys().catch((err) => console.error("[Baileys] Scheduled reconnect failed:", err));
  }, delayMs);
}

/**
 * Detach our listeners and close a socket we no longer care about. Detaching
 * first matters: `end()` emits a final `connection.update { close }`, and if
 * our handler were still attached it would count a failure and schedule a
 * reconnect that tears down the *new* socket a few seconds later (this was
 * the loop that kept killing fresh QRs / half-finished pairings).
 */
function discardSocket(s: WASocket) {
  try {
    s.ev.removeAllListeners("connection.update");
    s.ev.removeAllListeners("creds.update");
    s.ev.removeAllListeners("messages.upsert");
  } catch {
    // ignore
  }
  try {
    s.end(undefined);
  } catch {
    // ignore errors closing a stale socket
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });
}

/** Wipe stored Baileys credentials so the next startBaileys() gets a fresh QR pairing */
/**
 * Con la API oficial activada: cierra la conexión de Baileys sin borrar la
 * sesión (si se vuelve a Baileys, reconecta sin escanear otra vez).
 */
export async function pararBaileys() {
  startGeneration++;
  clearReconnectTimer();
  clearWatchdog();
  if (startPromise) await startPromise.catch(() => undefined);
  const old = sock;
  sock = null;
  if (old) discardSocket(old);
  await flushAuthWrites();
  connectionStatus = "disconnected";
  statusMessage = "Desactivado: WhatsApp va por la API oficial de Meta";
  qrCode = null;
}

export async function resetBaileysSession() {
  // Invalidate any in-flight start first, and wait for it to notice, so it
  // can't finish after we wipe the DB and write the old creds straight back.
  startGeneration++;
  clearReconnectTimer();
  clearWatchdog();
  if (startPromise) await startPromise.catch(() => undefined);

  const old = sock;
  sock = null;
  if (old) {
    if (connectionStatus === "open") {
      // Properly unlink from the phone when we can, so the dead session does
      // not linger in "Dispositivos vinculados" (each one takes up a slot).
      try {
        await withTimeout(old.logout(), 5_000, "logout");
      } catch {
        // not connected / already closed — fall through to a plain close
      }
    }
    discardSocket(old);
  }
  await flushAuthWrites();
  await deleteAllSessions(AUTH_KEY_PREFIX);
  connectionStatus = "disconnected";
  statusMessage = "Sesión reseteada";
  qrCode = null;
  consecutiveFailures = 0;
  sessionReconnectAttempts = 0;
  badSessionStreak = 0;
  hasStoredSession = false;
  lastDisconnectCode = null;
  console.log("[Baileys] Session reset — credentials wiped");
}

export async function startBaileys(isManual = false): Promise<WASocket | null> {
  // Con la API oficial activada, Baileys no se conecta (el número va por Meta).
  if (await usarMeta().catch(() => false)) {
    console.log("[Baileys] API oficial de WhatsApp activada: Baileys no se conecta");
    return null;
  }
  // Prevent overlapping connection attempts (startup racing with a panel
  // click, two clicks, a reconnect timer firing during a manual start…).
  // Each unclosed socket consumes a WhatsApp linked-device slot even if never
  // fully authenticated, so there must only ever be one in flight.
  if (startPromise) {
    console.log("[Baileys] Start already in progress, joining it");
    return startPromise;
  }

  // A manual click (from the admin panel) always resets the failure count —
  // the user is explicitly asking us to try again.
  if (isManual) consecutiveFailures = 0;

  if (consecutiveFailures >= MAX_AUTO_RECONNECT_ATTEMPTS) {
    console.log(
      `[Baileys] ${consecutiveFailures} consecutive failures reached — pausing auto-reconnect. ` +
      `Use "Reconectar" or "Resetear sesión" in the admin panel to try again.`
    );
    connectionStatus = "disconnected";
    statusMessage = "Reconexión automática en pausa tras varios fallos — pulsa Reconectar";
    return sock;
  }

  startPromise = doStart().finally(() => {
    startPromise = null;
  });
  return startPromise;
}

async function doStart(): Promise<WASocket | null> {
  const gen = ++startGeneration;
  lastStartAt = Date.now();
  clearReconnectTimer();
  clearWatchdog();

  // Tear down any previous socket *before* anything else so it can't keep
  // feeding events into module state while we build the new one.
  if (sock) {
    const old = sock;
    sock = null;
    discardSocket(old);
  }

  connectionStatus = "connecting";
  statusMessage = "Iniciando conexión…";
  qrCode = null;

  try {
    const {
      default: makeWASocket,
      fetchLatestBaileysVersion,
    } = await import("@whiskeysockets/baileys");

    // Make sure every pending creds/keys write from the previous socket has
    // landed before we read creds back. Right after a QR scan WhatsApp forces
    // a reconnect (515) within milliseconds of emitting the new creds; reading
    // the DB before that write completes would restart with stale creds.
    await flushAuthWrites();
    if (gen !== startGeneration) return null;

    let version: [number, number, number] | undefined;
    try {
      // Never let this hang the whole start: it's a plain HTTPS fetch of a
      // JSON file on GitHub and previously had no timeout at all.
      const result = await fetchLatestBaileysVersion({ timeout: 10_000 });
      version = result.version;
      console.log("[Baileys] WA version:", version, result.isLatest ? "(latest)" : "(fallback)");
    } catch (err) {
      // Fall back to the version baked into the library rather than a
      // hard-coded one that will silently go stale.
      console.warn("[Baileys] fetchLatestBaileysVersion failed, using library default:", (err as Error)?.message);
    }
    if (gen !== startGeneration) return null;

    const pinoLogger = (await import("pino")).default({
      level: process.env.BAILEYS_LOG_LEVEL || "warn",
    });

    console.log("[Baileys] Loading auth state...");
    const authState = await makeDbAuthState(pinoLogger, gen);
    if (gen !== startGeneration) return null;

    const creds: any = authState.state.creds;
    hasStoredSession = !!(creds?.registered || creds?.me?.id);
    console.log(`[Baileys] Auth loaded — ${hasStoredSession ? "restoring saved session" : "no session, will request QR"}`);

    console.log("[Baileys] Creating socket...");
    const s = makeWASocket({
      ...(version ? { version } : {}),
      auth: authState.state,
      logger: pinoLogger as any,
      // [os, browser, version] — "Chrome" maps to a known platform type;
      // the os string is free text and is what shows up on the phone.
      browser: ["Villa Campito", "Chrome", "1.0.0"],
      connectTimeoutMs: 30_000,
      defaultQueryTimeoutMs: 60_000,
      keepAliveIntervalMs: 20_000,
      // We don't need the chat history on the server, and the initial
      // app-state/history sync is the phase most prone to stalling right
      // after pairing. Skip it entirely.
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      // If the linked device reports itself "online", WhatsApp stops sending
      // push notifications to the owner's phone. Keep the phone behaving
      // normally.
      markOnlineOnConnect: false,
      generateHighQualityLinkPreview: false,
      getMessage: async () => undefined,
    });
    sock = s;
    attachHandlers(s, authState.saveCreds);

    watchdogTimer = setTimeout(() => {
      watchdogTimer = null;
      if (s !== sock || connectionStatus !== "connecting" || qrCode) return;
      console.error(`[Baileys] No QR/open/close within ${START_WATCHDOG_MS}ms — treating attempt as hung`);
      sock = null;
      discardSocket(s);
      connectionStatus = "disconnected";
      statusMessage = "La conexión se quedó colgada sin generar QR";
      if (hasStoredSession) {
        scheduleSessionReconnect("La conexión se quedó colgada");
        return;
      }
      consecutiveFailures++;
      if (consecutiveFailures < MAX_AUTO_RECONNECT_ATTEMPTS) scheduleReconnect(RECONNECT_DELAY_MS);
    }, START_WATCHDOG_MS);

    console.log("[Baileys] Socket created, waiting for QR or connection...");
    return s;
  } catch (err) {
    console.error("[Baileys] Failed to start:", err);
    connectionStatus = "disconnected";
    statusMessage = `Error al iniciar: ${(err as Error)?.message ?? err}`;
    consecutiveFailures++;
    // Sin reintento, WhatsApp quedaría caído hasta que alguien abriera el panel.
    if (gen === startGeneration && !reconnectTimer) {
      if (hasStoredSession) scheduleSessionReconnect("Error al iniciar");
      else if (consecutiveFailures < MAX_AUTO_RECONNECT_ATTEMPTS) scheduleReconnect(RECONNECT_DELAY_MS);
    }
    return null;
  }
}

function attachHandlers(s: WASocket, saveCreds: () => Promise<void>) {
  // Persist credentials on every update. (Errors must not become unhandled
  // rejections inside Baileys' event loop.)
  s.ev.on("creds.update", () => {
    if (s !== sock) return;
    saveCreds().catch((err) => console.error("[Baileys] Failed to persist creds:", err));
  });

  s.ev.on("connection.update", (update) => {
    // Un error aquí (p. ej. la base de datos caída al borrar la sesión) no
    // puede quedar sin capturar: tumbaría el proceso entero.
    manejarConexion(s, update).catch((err) => {
      console.error("[Baileys] Error procesando connection.update:", err);
      if (s === sock && connectionStatus !== "open" && !reconnectTimer) {
        scheduleSessionReconnect("Error al procesar la conexión");
      }
    });
  });

  attachMessageHandler(s);
}

async function manejarConexion(s: WASocket, update: any) {
    // Events from a socket we already replaced must not touch shared state.
    if (s !== sock) return;

    const { connection, lastDisconnect, qr, isNewLogin, isOnline, receivedPendingNotifications } = update;

    console.log(
      `[Baileys] connection.update: connection=${connection} qr=${qr ? "present" : "none"} ` +
      `isNewLogin=${isNewLogin} isOnline=${isOnline} receivedPendingNotifications=${receivedPendingNotifications}`
    );

    if (qr) {
      clearWatchdog();
      qrCode = qr;
      connectionStatus = "connecting";
      statusMessage = "Escanea el código QR";
      console.log("[Baileys] QR code ready — scan with WhatsApp");
    }

    if (connection === "connecting") {
      connectionStatus = "connecting";
    }

    if (isNewLogin) {
      // Phone scanned the QR and pairing succeeded; WhatsApp will now close
      // the socket with 515 and expect an immediate reconnect. Hide the QR
      // so nobody scans a code that is already consumed.
      qrCode = null;
      hasStoredSession = true;
      statusMessage = "QR escaneado — completando vinculación…";
      console.log("[Baileys] Pairing succeeded, expecting restart from WhatsApp");
    }

    if (connection === "open") {
      clearWatchdog();
      qrCode = null;
      connectionStatus = "open";
      statusMessage = null;
      consecutiveFailures = 0;
      sessionReconnectAttempts = 0;
      badSessionStreak = 0;
      hasStoredSession = true;
      lastDisconnectCode = null;
      console.log("[Baileys] Connected to WhatsApp");
    }

    if (connection === "close") {
      clearWatchdog();
      // The QR belonged to this (now dead) socket — never leave it on screen.
      qrCode = null;
      connectionStatus = "disconnected";
      const err: any = lastDisconnect?.error;
      const statusCode: number | undefined = err?.output?.statusCode;
      lastDisconnectCode = statusCode ?? null;
      console.log(`[Baileys] Disconnected. statusCode=${statusCode} error=${err?.message}`);

      const { DisconnectReason } = await import("@whiskeysockets/baileys");
      if (s !== sock) return; // replaced while we awaited

      switch (statusCode) {
        case DisconnectReason.restartRequired: {
          // Expected, normal step right after a successful QR scan: not a
          // failure, and it must be answered *immediately* — the phone shows
          // "Iniciando sesión…" and gives up if the device doesn't come back
          // within a short window. Waiting 60s here is exactly what made the
          // pairing fail after scanning.
          statusMessage = "Reiniciando conexión tras vincular…";
          consecutiveFailures = 0; // pairing worked — this is progress, not a failure
          await flushAuthWrites();
          scheduleReconnect(500);
          break;
        }
        case DisconnectReason.badSession: {
          badSessionStreak++;
          if (hasStoredSession && badSessionStreak < BAD_SESSION_WIPE_AFTER) {
            await flushAuthWrites();
            console.warn(
              `[Baileys] 500 (${err?.message}) — keeping stored credentials ` +
              `(${badSessionStreak}/${BAD_SESSION_WIPE_AFTER} in a row before wiping)`
            );
            scheduleSessionReconnect(`Desconectado (${statusCode})`);
            break;
          }
          // Repeated 500s right after reconnecting: the creds really are bad.
          console.warn(`[Baileys] Session invalid (${statusCode}) ${badSessionStreak} times in a row — wiping stored credentials`);
          statusMessage = "Sesión caducada en el teléfono — generando nuevo QR…";
          await flushAuthWrites();
          await deleteAllSessions(AUTH_KEY_PREFIX);
          hasStoredSession = false;
          consecutiveFailures = 0;
          sessionReconnectAttempts = 0;
          badSessionStreak = 0;
          scheduleReconnect(2_000);
          break;
        }
        case DisconnectReason.loggedOut:
        case DisconnectReason.multideviceMismatch: {
          // The stored credentials are dead (device unlinked from the phone,
          // or corrupt). Reconnecting with them would just fail again, so
          // wipe them and come back up asking for a fresh QR.
          console.warn(`[Baileys] Session invalid (${statusCode}) — wiping stored credentials`);
          statusMessage = "Sesión caducada en el teléfono — generando nuevo QR…";
          await flushAuthWrites();
          await deleteAllSessions(AUTH_KEY_PREFIX);
          hasStoredSession = false;
          consecutiveFailures = 0;
          sessionReconnectAttempts = 0;
          badSessionStreak = 0;
          scheduleReconnect(2_000);
          break;
        }
        case DisconnectReason.forbidden: {
          // WhatsApp refused this account/IP outright. Retrying automatically
          // only makes a temporary block longer.
          statusMessage = "WhatsApp ha rechazado la conexión (403). No se reintentará automáticamente.";
          console.error("[Baileys] 403 forbidden from WhatsApp — not retrying automatically");
          break;
        }
        case DisconnectReason.connectionReplaced: {
          // Another process is using the same credentials — typically the
          // previous Railway container still running during a deploy, or a
          // second replica. Back off generously; if we retry at once the two
          // instances keep kicking each other out.
          consecutiveFailures++;
          statusMessage = "Otra instancia del servidor está usando esta sesión de WhatsApp (440)";
          console.error("[Baileys] 440 connection replaced — another instance has this session");
          if (consecutiveFailures < MAX_AUTO_RECONNECT_ATTEMPTS) scheduleReconnect(120_000);
          break;
        }
        default: {
          if (hasStoredSession) {
            // 428 / 503 / 408 with a good session: WhatsApp dropped the socket.
            scheduleSessionReconnect(`Desconectado (${statusCode ?? "sin código"})`);
            break;
          }
          consecutiveFailures++;
          const qrExpired = !hasStoredSession && statusCode === DisconnectReason.timedOut;
          const base = qrExpired
            ? "El QR caducó sin escanearse"
            : `Desconectado (${statusCode ?? "sin código"})`;
          if (consecutiveFailures < MAX_AUTO_RECONNECT_ATTEMPTS) {
            statusMessage = base;
            scheduleReconnect(RECONNECT_DELAY_MS);
          } else {
            console.log(
              `[Baileys] Giving up auto-reconnect after ${consecutiveFailures} consecutive failures. ` +
              `Click "Reconectar" or "Resetear sesión" in the admin panel to try again manually.`
            );
            statusMessage = `${base} — reconexión automática en pausa, pulsa Reconectar`;
          }
        }
      }
    }
}

function attachMessageHandler(s: WASocket) {
  // Handle incoming messages. Cada mensaje se procesa por su cuenta y nunca
  // deja una promesa rechazada sin capturar.
  s.ev.on("messages.upsert", ({ messages: msgs, type }) => {
    if (s !== sock) return;
    for (const msg of msgs) {
      procesarMensaje(msg, type).catch((err) => console.error("[Baileys] Error processing message:", err));
    }
  });
}

/** Mensajes recibidos durante un corte: se contestan si tienen menos de esto. */
const RESPONDER_RECIBIDOS_SIN_CONEXION_MS = 30 * 60_000;
/** Espera antes de contestar, por si el cliente manda varios mensajes seguidos. */
const ESPERA_AGRUPAR_MS = 4_000;
/** Si Claude falla, un segundo intento pasado este tiempo. */
const REINTENTO_CLAUDE_MS = 20_000;

const ETIQUETA_ADJUNTO = /^\[(imagen|vídeo|audio|documento|sticker|ubicación|contacto)\]$/;

function esperar(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function segundosDelMensaje(msg: any): number | null {
  const crudo = msg?.messageTimestamp;
  if (crudo == null) return null;
  const n = typeof crudo?.toNumber === "function" ? crudo.toNumber() : Number(crudo);
  return Number.isFinite(n) ? n : null;
}

function esDuplicado(err: any): boolean {
  return err?.code === "ER_DUP_ENTRY" || err?.cause?.code === "ER_DUP_ENTRY";
}

async function procesarMensaje(msg: any, type: string) {
  if (!msg.message) return;
  // Con la API oficial activada, los mensajes llegan por los avisos de Meta.
  if (usarMetaCache()) return;

  // Una persona ha escrito desde el móvil (o WhatsApp Web): se guarda en el
  // chat y la IA se calla 30 minutos en esa conversación.
  if (msg.key?.fromMe) {
    if (type === "notify" || type === "append") await registrarMensajeHumanoDesdeMovil(msg, type);
    return;
  }

  const jid: string | undefined = msg.key?.remoteJid;
  // Solo chats individuales: nunca grupos, estados ni canales.
  if (!jid || !esChatIndividual(jid)) return;

  // «notify» = en directo; «append» = recibido mientras el servidor estaba
  // desconectado (despliegue o corte): se atiende si es reciente.
  if (type !== "notify" && type !== "append") return;
  {
    // También los «notify»: tras un corte largo pueden llegar mensajes de hace horas.
    const ts = segundosDelMensaje(msg);
    if (type === "append" && !ts) return;
    if (ts && Date.now() - ts * 1000 > RESPONDER_RECIBIDOS_SIN_CONEXION_MS) return;
  }

  const body = textoDelMensaje(msg.message);
  if (!body) return;

  const telefono = telefonoDelChat(msg.key);
  const pushName = msg.pushName || telefono || jid.split("@")[0];
  await atenderMensajeCliente({ jid, telefono, nombre: pushName, body, waId: msg.key.id ?? undefined });
}

/**
 * Mensaje de un cliente (llegue por Baileys o por la API oficial): se guarda,
 * se apunta el cliente y, si toca, contesta la IA.
 */
export async function atenderMensajeCliente(m: { jid: string; telefono: string | null; nombre: string; body: string; waId?: string }) {
  const { jid, telefono, nombre, body } = m;
  const conversation = await getOrCreateConversation(jid, nombre, telefono ?? undefined);
  let mensajeId: number | null;
  try {
    mensajeId = await saveMessage(conversation.id, "inbound", body, m.waId);
  } catch (err) {
    if (esDuplicado(err)) return; // ya recibido y atendido antes
    throw err;
  }
  await updateConversationPreview(conversation.id, body, true);

  // Al directorio de clientes solo con un teléfono de verdad (no el número
  // interno «@lid» de WhatsApp, que no sirve para las campañas).
  if (telefono) await createClientIfNotExists({ name: nombre, phone: telefono });

  // Un audio, una foto sin texto…: lo atiende una persona desde el panel.
  if (ETIQUETA_ADJUNTO.test(body)) return;

  encolarRespuesta(conversation.jid ?? jid, conversation.id, mensajeId, body);
}

/* ── Canal de envío: API oficial de Meta (si está activada) o Baileys ── */

/** ¿Hay por dónde enviar ahora mismo? */
function canalConectado(): boolean {
  return usarMetaCache() || connectionStatus === "open";
}

/** Teléfono al que escribir por la API oficial para un chat (los «@lid» no son teléfonos). */
async function telefonoParaEnviar(jid: string): Promise<string> {
  if (jid.endsWith("@s.whatsapp.net")) return jid.split("@")[0];
  const conv = await getConversationByJid(jid);
  if (conv?.phone) return conv.phone;
  throw new Error("Este chat no tiene teléfono: no se le puede escribir por la API oficial");
}

/**
 * Envía un texto por el canal activo. Devuelve el identificador del mensaje.
 * Con la API oficial y `comprobarVentana`, falla si el cliente no ha escrito en
 * las últimas 24 h (Meta aceptaría el envío pero no lo entregaría).
 */
async function enviarTextoCanal(jid: string, texto: string, opciones: { comprobarVentana?: boolean } = {}): Promise<string> {
  if (await usarMeta()) {
    const telefono = await telefonoParaEnviar(jid);
    if (opciones.comprobarVentana && !(await dentroDeVentana(telefono))) {
      const err: any = new Error("fuera de las 24 horas");
      err.codigo = 131047;
      throw err;
    }
    try {
      return await enviarTextoMeta(telefono, texto);
    } catch (err) {
      await avisarSiTokenMalo(err).catch(() => undefined);
      throw err;
    }
  }
  const s = sock;
  if (!s || connectionStatus !== "open") throw new Error("WhatsApp no está conectado");
  const messageId = nuevoIdPropio();
  await s.sendMessage(jid, { text: texto }, { messageId });
  return messageId;
}

/* Una respuesta de la IA a la vez por conversación. */
const colaPorChat = new Map<string, Promise<void>>();
/** Intentos de contestar a cada mensaje del cliente (para el repaso de respuestas perdidas). */
const intentosPorMensaje = new Map<number, number>();
/** Tope de respuestas de la IA por conversación y día (evita un gasto sin límite). */
const MAX_RESPUESTAS_IA_DIA = 40;
const topeAvisado = new Set<string>();

function encolarRespuesta(jid: string, conversationId: number, mensajeId: number | null, body: string) {
  if (mensajeId != null) intentosPorMensaje.set(mensajeId, (intentosPorMensaje.get(mensajeId) ?? 0) + 1);
  const anterior = colaPorChat.get(jid) ?? Promise.resolve();
  const siguiente: Promise<void> = anterior
    .then(() => responderConIA(jid, conversationId, mensajeId, body))
    .catch((err) => console.error(`[Baileys] La IA no ha podido contestar en ${jid}:`, err))
    .finally(() => {
      if (colaPorChat.get(jid) === siguiente) colaPorChat.delete(jid);
    });
  colaPorChat.set(jid, siguiente);
}

/**
 * Repaso de respuestas perdidas (un despliegue durante la espera, Claude caído,
 * WhatsApp desconectado al enviar): los mensajes de los últimos 30 minutos que
 * siguen sin respuesta se vuelven a poner en cola, como mucho 2 veces cada uno;
 * si aun así no salen, se avisa al dueño.
 */
const avisadosSinRespuesta = new Set<number>();
export async function repasarMensajesSinRespuesta(): Promise<void> {
  await usarMeta().catch(() => false);
  if (!canalConectado()) return;
  const pendientes = await mensajesSinRespuesta(60_000, RESPONDER_RECIBIDOS_SIN_CONEXION_MS);
  for (const p of pendientes) {
    if (colaPorChat.has(p.jid)) continue;
    const intentos = intentosPorMensaje.get(p.mensajeId) ?? 0;
    if (intentos < 2) {
      encolarRespuesta(p.jid, p.conversationId, p.mensajeId, p.body);
      continue;
    }
    if (avisadosSinRespuesta.has(p.mensajeId)) continue;
    // Si la IA está en pausa o apagada, no es un fallo: lo lleva una persona.
    const conv = await getConversationByJid(p.jid);
    if (!conv || !conv.aiEnabled || !(await getAiGlobalEnabled()) || iaEnPausa(conv.aiPausedUntil)) continue;
    if ((await respuestasIAHoy(p.conversationId)) >= MAX_RESPUESTAS_IA_DIA) continue;
    avisadosSinRespuesta.add(p.mensajeId);
    await avisarDueno("Un mensaje de WhatsApp se ha quedado sin respuesta", [
      `FlavIA no ha podido contestar a ${conv.phone ?? p.jid.split("@")[0]}: «${p.body.slice(0, 200)}».`,
      "Contesta tú desde el panel → WhatsApp o desde el móvil.",
    ]).catch(() => false);
  }
}

/** ¿Sigue siendo este el último mensaje del cliente y puede contestar la IA? */
async function puedeContestar(jid: string, conversationId: number, mensajeId: number | null): Promise<boolean> {
  // Si el cliente ha escrito algo después, contesta el turno de ese último
  // mensaje (Claude ve todos juntos en el historial): una sola respuesta.
  if (mensajeId != null) {
    const ultimo = await getLastInboundMessageId(conversationId);
    if (ultimo != null && ultimo !== mensajeId) return false;
  }
  const conv = await getConversationByJid(jid);
  if (!conv || !conv.aiEnabled || !(await getAiGlobalEnabled())) return false;
  if (iaEnPausa(conv.aiPausedUntil)) {
    console.log(`[Baileys] IA en pausa en ${conv.phone ?? jid}: ha contestado una persona hace menos de ${MINUTOS_PAUSA_HUMANA} min`);
    return false;
  }
  return true;
}

async function responderConIA(jid: string, conversationId: number, mensajeId: number | null, body: string) {
  await esperar(ESPERA_AGRUPAR_MS);
  if (!(await puedeContestar(jid, conversationId, mensajeId))) return;
  if ((await respuestasIAHoy(conversationId)) >= MAX_RESPUESTAS_IA_DIA) {
    console.warn(`[Baileys] Tope de ${MAX_RESPUESTAS_IA_DIA} respuestas de la IA hoy en ${jid}: contesta una persona`);
    const claveTope = `${conversationId}|${new Date().toISOString().slice(0, 10)}`;
    if (!topeAvisado.has(claveTope)) {
      if (topeAvisado.size > 500) topeAvisado.clear();
      topeAvisado.add(claveTope);
      await avisarDueno("FlavIA ha dejado de contestar en un chat", [
        `La conversación ${jid.split("@")[0]} ha llegado hoy a ${MAX_RESPUESTAS_IA_DIA} respuestas de la IA y FlavIA deja de contestar ahí hasta mañana.`,
        "Míralo en el panel → WhatsApp y contesta tú si hace falta.",
      ]).catch(() => false);
    }
    return;
  }

  let respuesta: RespuestaIA;
  try {
    respuesta = await generateReply(conversationId, body);
  } catch (err) {
    console.error(`[Baileys] Claude ha fallado en ${jid}, se reintenta en ${REINTENTO_CLAUDE_MS / 1000} s:`, err);
    await esperar(REINTENTO_CLAUDE_MS);
    if (!(await puedeContestar(jid, conversationId, mensajeId))) return;
    respuesta = await generateReply(conversationId, body);
  }
  const reply = respuesta.texto;
  // Reserva preparada en ESTE turno: si el mensaje con su enlace no llega a
  // salir (por lo que sea, también un error), sus días se sueltan.
  const reservaNueva = respuesta.reserva?.nueva ? respuesta.reserva : null;
  let enviado = false;
  try {
    // Mientras Claude pensaba pudo contestar una persona o escribir otra vez el cliente.
    // Con una reserva preparada el enlace se manda igual si el cliente ha seguido
    // escribiendo (lo ve el turno siguiente), pero no si ha intervenido una persona.
    if (!(await puedeContestar(jid, conversationId, respuesta.reserva ? null : mensajeId))) {
      console.log(`[Baileys] Respuesta de la IA descartada en ${jid}: la conversación ha seguido`);
      return;
    }
    // Se envía con la conexión ACTUAL (puede haberse reconectado mientras tanto).
    let messageId: string;
    try {
      messageId = await enviarTextoCanal(jid, reply);
    } catch (err: any) {
      console.warn(`[WhatsApp] Respuesta de la IA sin enviar en ${jid}:`, err?.message ?? err);
      return;
    }
    enviado = true;
    await saveMessage(conversationId, "outbound_ai", reply, messageId);
    await updateConversationPreview(conversationId, reply, false);
  } finally {
    if (reservaNueva && !enviado) await cancelarReservaPendiente(reservaNueva.codigo).catch(() => undefined);
  }
}

/**
 * Mensaje escrito por una persona desde el móvil: se guarda en el chat como
 * «manual» y la IA de esa conversación se calla MINUTOS_PAUSA_HUMANA minutos.
 */
/**
 * Mensaje escrito por una persona desde la app del móvil (llegue por Baileys o
 * por la API oficial): se guarda como «manual» y la IA se calla en ese chat.
 */
export async function registrarMensajeHumano(m: { jid: string; telefono: string | null; texto: string; waId?: string }) {
  if (m.waId && (await existsMessageWithWaId(m.waId))) return;
  const conversation = await getOrCreateConversation(m.jid, undefined, m.telefono ?? undefined);
  await pauseConversationAi(conversation.id, MINUTOS_PAUSA_HUMANA);
  if (conversation.phone) await pausarIAPorTelefono(conversation.phone, MINUTOS_PAUSA_HUMANA).catch(() => undefined);
  try {
    await saveMessage(conversation.id, "outbound_manual", m.texto, m.waId);
  } catch (err) {
    if (!esDuplicado(err)) throw err;
  }
  await updateConversationPreview(conversation.id, m.texto, false);
  console.log(`[WhatsApp] Respuesta manual desde el móvil en ${conversation.phone ?? m.jid}: IA en pausa ${MINUTOS_PAUSA_HUMANA} min`);
}

async function registrarMensajeHumanoDesdeMovil(msg: any, tipo: string) {
  const jid: string | null | undefined = msg.key?.remoteJid;
  if (
    !esMensajeHumanoDesdeMovil({
      fromMe: msg.key?.fromMe,
      tipo,
      id: msg.key?.id,
      jid,
      timestampSeg: segundosDelMensaje(msg),
      message: msg.message,
    })
  ) {
    return;
  }
  try {
    // Tras un reinicio, el eco de un mensaje que mandó el propio programa ya
    // está guardado con su id: no es de una persona.
    if (msg.key.id && (await existsMessageWithWaId(msg.key.id))) return;
    if (!esChatIndividual(jid)) return;
    const telefono = telefonoDelChat(msg.key);
    // También si es el dueño quien empieza la conversación con un número nuevo.
    const conversation = await getOrCreateConversation(jid!, undefined, telefono ?? undefined);
    const texto = textoDelMensaje(msg.message);
    await pauseConversationAi(conversation.id, MINUTOS_PAUSA_HUMANA);
    // El mismo cliente puede tener otra conversación con otro identificador de WhatsApp.
    if (conversation.phone) await pausarIAPorTelefono(conversation.phone, MINUTOS_PAUSA_HUMANA).catch(() => undefined);
    try {
      await saveMessage(conversation.id, "outbound_manual", texto, msg.key.id ?? undefined);
    } catch (err) {
      if (!esDuplicado(err)) throw err;
    }
    await updateConversationPreview(conversation.id, texto, false);
    console.log(`[Baileys] Respuesta manual desde el móvil en ${conversation.phone ?? jid}: IA en pausa ${MINUTOS_PAUSA_HUMANA} min`);
  } catch (err) {
    console.error("[Baileys] Error registrando un mensaje manual desde el móvil:", err);
  }
}

/**
 * Called by the admin panel's `status` poll. If we're idle (disconnected, no
 * attempt in flight, no reconnect scheduled) start one, so that opening the
 * panel always produces a QR / reconnect attempt without needing a click —
 * previously, once the auto-reconnect cap was hit (which happens ~7 minutes
 * after boot if nobody scans), the panel just showed "Desconectado" forever.
 * Rate-limited, and never after an explicit 403 from WhatsApp.
 */
export function kickstartIfIdle() {
  if (usarMetaCache()) return;
  if (connectionStatus !== "disconnected") return;
  if (startPromise || reconnectTimer) return;
  if (lastDisconnectCode === 403) return;
  if (Date.now() - lastStartAt < PANEL_KICKSTART_MIN_INTERVAL_MS) return;
  console.log("[Baileys] Admin panel is open and we are idle — starting connection");
  startBaileys(true).catch((err) => console.error("[Baileys] Kickstart failed:", err));
}

/** Send a manual message from the /admin panel */
export async function sendManualMessage(jid: string, text: string): Promise<string> {
  try {
    return await enviarTextoCanal(jid, text, { comprobarVentana: true });
  } catch (err: any) {
    if (esFueraDeVentana(err)) {
      throw new Error("Han pasado más de 24 horas desde el último mensaje del cliente: WhatsApp solo deja escribirle con una plantilla aprobada.");
    }
    throw err;
  }
}

/**
 * Envía un WhatsApp desde el número de la villa (avisos internos, p. ej. una
 * reserva nueva al dueño). Devuelve false si WhatsApp no está conectado o
 * falla el envío; nunca lanza.
 */
export async function enviarAvisoWhatsapp(
  telefono: string,
  texto: string,
  opciones: { guardarEnChat?: boolean } = {}
): Promise<boolean> {
  const tel = telefono.replace(/\D/g, "");
  let messageId: string;
  try {
    messageId = await enviarTextoCanal(`${tel}@s.whatsapp.net`, texto, { comprobarVentana: true });
  } catch (err: any) {
    // Fuera de las 24 h: hasta tener plantillas aprobadas, ese aviso va solo por correo.
    console.error("[Avisos] No se ha podido enviar el WhatsApp:", err?.message ?? err);
    return false;
  }
  // El vale de la reserva queda en la conversación del cliente: así FlavIA y
  // el panel ven que ya se le ha confirmado.
  if (opciones.guardarEnChat) {
    try {
      const conv = (await getConversationByPhone(tel)) ?? (await getOrCreateConversation(`${tel}@s.whatsapp.net`, undefined, tel));
      if (conv) {
        await saveMessage(conv.id, "outbound_ai", texto, messageId);
        await updateConversationPreview(conv.id, texto, false);
      }
    } catch (err) {
      console.error("[Avisos] WhatsApp enviado pero no guardado en la conversación:", err);
    }
  }
  return true;
}

/**
 * Sends a one-off test message (optionally with an image) to a single phone
 * number, bypassing the campaign queue/pacing entirely — used from the
 * Campaigns panel to verify a message looks right before a bulk send.
 */
export async function sendTestMessage(phone: string, text: string, imageUrl?: string) {
  if (await usarMeta()) {
    throw new Error("Con la API oficial, las campañas saldrán con plantillas aprobadas por Meta (aún no están listas).");
  }
  if (!sock || connectionStatus !== "open") {
    throw new Error("WhatsApp no está conectado");
  }
  const jid = `${phone}@s.whatsapp.net`;
  if (imageUrl) {
    const { readStoredFile } = await import("./storage");
    const imageBuffer = await readStoredFile(imageUrl);
    await sock.sendMessage(jid, { image: imageBuffer, caption: text }, { messageId: nuevoIdPropio() });
  } else {
    await sock.sendMessage(jid, { text }, { messageId: nuevoIdPropio() });
  }
}

/* ── Bulk campaign processor ──────────────────────────────────────────────
 * Anti-ban strategy for mass sends:
 *   1. Randomized delay between messages, centered on ~2 minutes (90-150s),
 *      instead of a fixed interval that looks robotic to WhatsApp.
 *   2. Recipients are shuffled at campaign creation (see whatsapp.db.ts),
 *      so sends don't follow a predictable list order.
 *   3. Extra "batch pause" of 5-10 minutes every 25 messages, mimicking a
 *      human taking a break rather than a script running non-stop.
 *   4. Daily send cap — refuses to send once DAILY_CAMPAIGN_LIMIT is hit
 *      in a rolling 24h window, resuming automatically the next day.
 *   5. Only sends within business hours (9:00-22:00, Europe/Madrid) —
 *      outside that window sends are held and retried on the next tick.
 *   6. Only sends while the WhatsApp socket is actually connected.
 */

const CAMPAIGN_MIN_GAP_MS = 90_000;
const CAMPAIGN_MAX_GAP_MS = 150_000;
const CAMPAIGN_BATCH_SIZE = 25;
const CAMPAIGN_BATCH_PAUSE_MIN_MS = 5 * 60_000;
const CAMPAIGN_BATCH_PAUSE_MAX_MS = 10 * 60_000;
const DAILY_CAMPAIGN_LIMIT = 300;
const SENDING_HOUR_START = 9;
const SENDING_HOUR_END = 22;
const CAMPAIGN_TIMEZONE = "Europe/Madrid";

let campaignNextAllowedAt = 0;
let campaignSentSinceBatch = 0;
/** Ya enviados pero sin poder apuntarlo en la base de datos: no se reenvían. */
const enviadosSinApuntar = new Set<number>();
let ritmoRecuperado = false;
let campaignProcessorStarted = false;
let campaignTickRunning = false;

function randomBetween(min: number, max: number) {
  return min + Math.random() * (max - min);
}

function isWithinSendingHours(): boolean {
  const hour = Number(
    new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: false, timeZone: CAMPAIGN_TIMEZONE }).format(new Date())
  );
  return hour >= SENDING_HOUR_START && hour < SENDING_HOUR_END;
}

async function processCampaignQueue() {
  // A slow send (large image, flaky link) can outlast the 15s interval; don't
  // let two ticks pick the same pending recipient and double-send.
  if (campaignTickRunning) return;
  // Con la API oficial las campañas tienen que salir con plantillas aprobadas por
  // Meta (aún no montadas): mientras tanto quedan en espera, sin perder nada.
  if (await usarMeta().catch(() => false)) return;
  campaignTickRunning = true;
  try {
    const {
      getNextPendingRecipient,
      markRecipientSent,
      markRecipientFailed,
      getCampaignSentCountLast24h,
      getLastCampaignSentAt,
      changeCampaignStatus,
    } = await import("./whatsapp.db");

    // Tras un reinicio el ritmo se calcula desde el último envío real, para
    // no mandar el siguiente al instante.
    if (!ritmoRecuperado) {
      const ultimo = await getLastCampaignSentAt();
      ritmoRecuperado = true;
      if (ultimo) {
        campaignNextAllowedAt = Math.max(
          campaignNextAllowedAt,
          ultimo.getTime() + randomBetween(CAMPAIGN_MIN_GAP_MS, CAMPAIGN_MAX_GAP_MS)
        );
      }
    }

    if (Date.now() < campaignNextAllowedAt) return;
    const s = sock;
    if (!s || connectionStatus !== "open") return;
    if (!isWithinSendingHours()) return;

    const sentToday = await getCampaignSentCountLast24h();
    if (sentToday >= DAILY_CAMPAIGN_LIMIT) return;

    const recipient = await getNextPendingRecipient();
    if (!recipient) return;

    // Enviado en una vuelta anterior y sin apuntar: solo se apunta.
    if (enviadosSinApuntar.has(recipient.id)) {
      await markRecipientSent(recipient.id, recipient.campaignId);
      enviadosSinApuntar.delete(recipient.id);
      return;
    }

    const jid = `${recipient.phone}@s.whatsapp.net`;

    let imageBuffer: Buffer | null = null;
    if (recipient.campaignImageUrl) {
      try {
        // Read the actual image bytes and send them embedded in the message
        // (not a URL) so it arrives as a photo, not a download link.
        const { readStoredFile } = await import("./storage");
        imageBuffer = await readStoredFile(recipient.campaignImageUrl);
      } catch (err) {
        // Sin la imagen no se envía a nadie: se pausa la campaña en vez de
        // marcar como fallidos a todos los que quedan.
        console.error(`[Campaign] No se puede leer la imagen de la campaña ${recipient.campaignId}; se pausa:`, err);
        await changeCampaignStatus(recipient.campaignId, "running", "paused");
        return;
      }
    }

    let enviado = false;
    try {
      const messageId = nuevoIdPropio();
      if (imageBuffer) {
        await s.sendMessage(jid, { image: imageBuffer, caption: recipient.campaignMessage }, { messageId });
      } else {
        await s.sendMessage(jid, { text: recipient.campaignMessage }, { messageId });
      }
      enviado = true;
      console.log(`[Campaign] Sent to ${recipient.phone} (campaign ${recipient.campaignId})`);
      // Si el cliente contesta, la IA tiene que saber qué se le mandó.
      const conv = await getConversationByJid(jid).catch(() => null);
      if (conv) {
        await saveMessage(conv.id, "outbound_manual", recipient.campaignMessage, messageId).catch(() => undefined);
      }
    } catch (err) {
      console.error(`[Campaign] Failed to send to ${recipient.phone}:`, err);
    }

    try {
      if (enviado) await markRecipientSent(recipient.id, recipient.campaignId);
      else await markRecipientFailed(recipient.id);
    } catch (err) {
      if (enviado) enviadosSinApuntar.add(recipient.id);
      console.error(`[Campaign] No se ha podido apuntar el envío a ${recipient.phone}:`, err);
    }

    campaignSentSinceBatch++;
    if (campaignSentSinceBatch >= CAMPAIGN_BATCH_SIZE) {
      campaignSentSinceBatch = 0;
      campaignNextAllowedAt = Date.now() + randomBetween(CAMPAIGN_BATCH_PAUSE_MIN_MS, CAMPAIGN_BATCH_PAUSE_MAX_MS);
      console.log("[Campaign] Batch pause triggered to mimic human sending pattern");
    } else {
      campaignNextAllowedAt = Date.now() + randomBetween(CAMPAIGN_MIN_GAP_MS, CAMPAIGN_MAX_GAP_MS);
    }
  } catch (err) {
    console.error("[Campaign] Processor error:", err);
  } finally {
    campaignTickRunning = false;
  }
}

/** Starts the interval that paces campaign sends. Safe to call once at server startup. */
export function startCampaignProcessor() {
  if (campaignProcessorStarted) return;
  campaignProcessorStarted = true;
  setInterval(processCampaignQueue, 15_000);
  console.log("[Campaign] Processor started");
}
