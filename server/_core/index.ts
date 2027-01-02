import "dotenv/config";
import express from "express";
import { createServer } from "http";
import net from "net";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { comprobarAccesoAdmin, estadoContrasenaAdmin } from "./adminAuth";
import { silenciarRegistrosDeClaves } from "./registrosSeguros";
import { firmaWebhookValida } from "../stripe";
import {
  confirmarPagoDeSesion,
  caducarReservaDeSesion,
  sembrarFechasEspeciales,
  repasarReservasPendientes,
} from "../reservas";
import { serveStatic, setupVite } from "./vite";
import { storagePut, UPLOADS_DIR } from "../storage";
import { startBaileys, startCampaignProcessor, repasarMensajesSinRespuesta } from "../baileys.service";
import multer from "multer";
import mysql, { type Connection } from "mysql2/promise";

// La librería de cifrado de WhatsApp escribe en consola las claves de cada
// sesión (incluidas las privadas): no deben acabar en los registros.
silenciarRegistrosDeClaves();

process.on("unhandledRejection", (err) => {
  console.error("[Proceso] Promesa rechazada sin capturar:", err);
});
process.on("uncaughtException", (err) => {
  console.error("[Proceso] Excepción sin capturar, se reinicia:", err);
  process.exit(1);
});

async function conectarConReintentos(url: string): Promise<Connection> {
  let ultimo: unknown;
  for (let intento = 1; intento <= 6; intento++) {
    try {
      return await mysql.createConnection(url);
    } catch (err) {
      ultimo = err;
      console.error(`[DB] No se pudo conectar (intento ${intento}/6):`, (err as Error)?.message ?? err);
      await new Promise((r) => setTimeout(r, 5_000));
    }
  }
  throw ultimo;
}

async function runMigrations() {
  if (!process.env.DATABASE_URL) return;
  let conn: Connection | null = null;
  try {
    console.log("[DB] Running migrations...");
    conn = await conectarConReintentos(process.env.DATABASE_URL);
    const stmts = [
      `CREATE TABLE IF NOT EXISTS \`whatsappSessions\` (
        \`id\` VARCHAR(64) NOT NULL PRIMARY KEY,
        \`data\` TEXT NOT NULL,
        \`updatedAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE IF NOT EXISTS \`whatsappConversations\` (
        \`id\` INT AUTO_INCREMENT NOT NULL PRIMARY KEY,
        \`jid\` VARCHAR(64) NOT NULL UNIQUE,
        \`name\` VARCHAR(200),
        \`phone\` VARCHAR(30),
        \`aiEnabled\` BOOLEAN NOT NULL DEFAULT TRUE,
        \`unreadCount\` INT NOT NULL DEFAULT 0,
        \`lastMessageAt\` TIMESTAMP NULL,
        \`lastMessagePreview\` VARCHAR(300),
        \`createdAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE IF NOT EXISTS \`whatsappMessages\` (
        \`id\` INT AUTO_INCREMENT NOT NULL PRIMARY KEY,
        \`conversationId\` INT NOT NULL,
        \`role\` ENUM('inbound','outbound_manual','outbound_ai') NOT NULL,
        \`body\` TEXT NOT NULL,
        \`waMessageId\` VARCHAR(128) UNIQUE,
        \`status\` ENUM('sent','delivered','read','failed') DEFAULT 'sent',
        \`createdAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE IF NOT EXISTS \`villaPrompt\` (
        \`id\` INT NOT NULL DEFAULT 1 PRIMARY KEY,
        \`prompt\` TEXT NOT NULL,
        \`updatedAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE IF NOT EXISTS \`villaKnowledge\` (
        \`id\` INT NOT NULL DEFAULT 1 PRIMARY KEY,
        \`content\` TEXT NOT NULL,
        \`updatedAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE IF NOT EXISTS \`villaSettings\` (
        \`id\` INT NOT NULL DEFAULT 1 PRIMARY KEY,
        \`aiGlobalEnabled\` BOOLEAN NOT NULL DEFAULT TRUE,
        \`updatedAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE IF NOT EXISTS \`occupiedDates\` (
        \`id\` INT AUTO_INCREMENT NOT NULL PRIMARY KEY,
        \`date\` VARCHAR(10) NOT NULL UNIQUE,
        \`note\` TEXT,
        \`createdAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE IF NOT EXISTS \`offers\` (
        \`id\` INT AUTO_INCREMENT NOT NULL PRIMARY KEY,
        \`title\` VARCHAR(200) NOT NULL,
        \`description\` TEXT NOT NULL,
        \`discount\` VARCHAR(100),
        \`imageUrl\` TEXT,
        \`active\` BOOLEAN NOT NULL DEFAULT FALSE,
        \`createdAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE IF NOT EXISTS \`clients\` (
        \`id\` INT AUTO_INCREMENT NOT NULL PRIMARY KEY,
        \`name\` VARCHAR(200) NOT NULL,
        \`phone\` VARCHAR(30) NOT NULL,
        \`createdAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE IF NOT EXISTS \`campaigns\` (
        \`id\` INT AUTO_INCREMENT NOT NULL PRIMARY KEY,
        \`message\` TEXT NOT NULL,
        \`imageUrl\` TEXT,
        \`status\` ENUM('running','paused','completed','cancelled') NOT NULL DEFAULT 'running',
        \`totalRecipients\` INT NOT NULL,
        \`sentCount\` INT NOT NULL DEFAULT 0,
        \`createdAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE IF NOT EXISTS \`campaignRecipients\` (
        \`id\` INT AUTO_INCREMENT NOT NULL PRIMARY KEY,
        \`campaignId\` INT NOT NULL,
        \`name\` VARCHAR(200),
        \`phone\` VARCHAR(30) NOT NULL,
        \`status\` ENUM('pending','sent','failed') NOT NULL DEFAULT 'pending',
        \`sentAt\` TIMESTAMP NULL,
        \`createdAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
    ];
    for (const sql of stmts) {
      await conn.execute(sql);
    }
    // Column added after the campaigns table already existed in some deployments —
    // add it defensively, ignoring the "duplicate column" error if it's already there.
    try {
      await conn.execute("ALTER TABLE `campaigns` ADD COLUMN `imageUrl` TEXT");
    } catch (err: any) {
      if (err?.code !== "ER_DUP_FIELDNAME") throw err;
    }
    // Reservas online (shared/tarifas.ts + server/reservas.ts).
    await conn.execute(`CREATE TABLE IF NOT EXISTS \`reservas\` (
      \`id\` INT AUTO_INCREMENT NOT NULL PRIMARY KEY,
      \`codigo\` VARCHAR(40) NOT NULL UNIQUE,
      \`nombre\` VARCHAR(200) NOT NULL,
      \`telefono\` VARCHAR(30) NOT NULL,
      \`email\` VARCHAR(200) NULL,
      \`personas\` INT NULL,
      \`entrada\` VARCHAR(10) NOT NULL,
      \`salida\` VARCHAR(10) NOT NULL,
      \`dias\` INT NOT NULL,
      \`importeCent\` INT NOT NULL,
      \`concepto\` VARCHAR(100) NOT NULL,
      \`estado\` ENUM('pendiente','pagada','cancelada','expirada','conflicto') NOT NULL DEFAULT 'pendiente',
      \`aceptaNormas\` BOOLEAN NOT NULL DEFAULT FALSE,
      \`stripeSessionId\` VARCHAR(255) NULL,
      \`stripePaymentIntent\` VARCHAR(255) NULL,
      \`pagadaAt\` TIMESTAMP NULL,
      \`avisadaAt\` TIMESTAMP NULL,
      \`createdAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updatedAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`);
    // Confirmación al cliente (vale por correo y WhatsApp), con reintento.
    for (const col of ["confirmacionWaAt", "confirmacionEmailAt"]) {
      try {
        await conn.execute(`ALTER TABLE \`reservas\` ADD COLUMN \`${col}\` TIMESTAMP NULL`);
      } catch (err: any) {
        if (err?.code !== "ER_DUP_FIELDNAME") throw err;
      }
    }
    // Conversación de WhatsApp desde la que la preparó FlavIA.
    try {
      await conn.execute("ALTER TABLE `reservas` ADD COLUMN `conversacionWa` INT NULL");
    } catch (err: any) {
      if (err?.code !== "ER_DUP_FIELDNAME") throw err;
    }
    await conn.execute(`CREATE TABLE IF NOT EXISTS \`reservaDias\` (
      \`fecha\` VARCHAR(10) NOT NULL PRIMARY KEY,
      \`reservaId\` INT NOT NULL,
      \`expiraAt\` TIMESTAMP NULL
    )`);
    await conn.execute(`CREATE TABLE IF NOT EXISTS \`fechasEspeciales\` (
      \`fecha\` VARCHAR(10) NOT NULL PRIMARY KEY,
      \`motivo\` VARCHAR(100) NULL
    )`);
    await conn.execute(`CREATE TABLE IF NOT EXISTS \`diaAjustes\` (
      \`fecha\` VARCHAR(10) NOT NULL PRIMARY KEY,
      \`precio\` INT NULL,
      \`minimo\` INT NULL,
      \`incluir\` VARCHAR(200) NULL
    )`);
    try {
      await conn.execute("ALTER TABLE `diaAjustes` ADD COLUMN `incluir` VARCHAR(200) NULL");
    } catch (err: any) {
      if (err?.code !== "ER_DUP_FIELDNAME") throw err;
    }
    await conn.execute(`CREATE TABLE IF NOT EXISTS \`contabilidadApuntes\` (
      \`id\` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      \`nombre\` VARCHAR(200) NOT NULL,
      \`telefono\` VARCHAR(30) NULL,
      \`importeCent\` INT NOT NULL,
      \`canal\` VARCHAR(20) NOT NULL,
      \`bizumCent\` INT NULL,
      \`efectivoCent\` INT NULL,
      \`entrada\` VARCHAR(10) NOT NULL,
      \`salida\` VARCHAR(10) NULL,
      \`mesContable\` VARCHAR(7) NULL,
      \`notas\` VARCHAR(300) NULL,
      \`createdAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX \`porEntrada\` (\`entrada\`)
    )`);
    await conn.execute(`CREATE TABLE IF NOT EXISTS \`puentes\` (
      \`id\` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      \`nombre\` VARCHAR(100) NOT NULL,
      \`desde\` VARCHAR(10) NOT NULL,
      \`hasta\` VARCHAR(10) NOT NULL,
      \`minimo\` INT NOT NULL DEFAULT 2,
      \`precios\` VARCHAR(300) NOT NULL
    )`);
    // Sincronización con Booking por iCal.
    await conn.execute(`CREATE TABLE IF NOT EXISTS \`calendarioExterno\` (
      \`fecha\` VARCHAR(10) NOT NULL,
      \`origen\` VARCHAR(20) NOT NULL,
      \`resumen\` VARCHAR(200) NULL,
      \`vistoDesde\` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`fecha\`, \`origen\`),
      INDEX \`porOrigen\` (\`origen\`, \`fecha\`)
    )`);
    // Tablas creadas antes de Vrbo: la misma noche puede venir de varios canales.
    try {
      await conn.execute("ALTER TABLE `calendarioExterno` ADD COLUMN `vistoDesde` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP");
    } catch (err: any) {
      if (err?.code !== "ER_DUP_FIELDNAME") throw err;
    }
    {
      const [pk] = (await conn.execute(
        "SELECT COUNT(*) AS n FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'calendarioExterno' AND CONSTRAINT_NAME = 'PRIMARY'"
      )) as any;
      if (Number(pk?.[0]?.n ?? 0) === 1) {
        await conn.execute("ALTER TABLE `calendarioExterno` DROP PRIMARY KEY, ADD PRIMARY KEY (`fecha`, `origen`)");
      }
    }
    try {
      await conn.execute("ALTER TABLE `calendarioExterno` ADD INDEX `porOrigen` (`origen`, `fecha`)");
    } catch (err: any) {
      if (err?.code !== "ER_DUP_KEYNAME") throw err;
    }
    await conn.execute(`CREATE TABLE IF NOT EXISTS \`sincronizaciones\` (
      \`id\` VARCHAR(20) NOT NULL PRIMARY KEY,
      \`url\` TEXT NULL,
      \`tokenExport\` VARCHAR(64) NULL,
      \`ultimaSyncAt\` TIMESTAMP NULL,
      \`ultimoIntentoAt\` TIMESTAMP NULL,
      \`ultimoError\` VARCHAR(500) NULL,
      \`dias\` INT NULL,
      \`avisoErrorAt\` TIMESTAMP NULL,
      \`conflictosAvisados\` TEXT NULL,
      \`copiasRevisadasAt\` TIMESTAMP NULL,
      \`exportPedidoAt\` TIMESTAMP NULL,
      \`caidaHuella\` VARCHAR(64) NULL,
      \`lecturaAjenaAt\` TIMESTAMP NULL,
      \`lecturaPropiaAt\` TIMESTAMP NULL
    )`);
    for (const columna of [
      "`copiasRevisadasAt` TIMESTAMP NULL",
      "`exportPedidoAt` TIMESTAMP NULL",
      "`caidaHuella` VARCHAR(64) NULL",
      "`lecturaAjenaAt` TIMESTAMP NULL",
      "`lecturaPropiaAt` TIMESTAMP NULL",
    ]) {
      try {
        await conn.execute(`ALTER TABLE \`sincronizaciones\` ADD COLUMN ${columna}`);
      } catch (e: any) {
        if (e?.code !== "ER_DUP_FIELDNAME") console.warn("[DB] sincronizaciones:", e?.message ?? e);
      }
    }
    await conn.execute(`CREATE TABLE IF NOT EXISTS \`configuracion\` (
      \`clave\` VARCHAR(64) NOT NULL PRIMARY KEY,
      \`valor\` TEXT NULL,
      \`actualizadoAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`);
    await conn.execute(`CREATE TABLE IF NOT EXISTS \`bookingCopias\` (
      \`fecha\` VARCHAR(10) NOT NULL PRIMARY KEY,
      \`creadoAt\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);

    // Pausa de la IA cuando una persona contesta a mano (30 min).
    try {
      await conn.execute("ALTER TABLE `whatsappConversations` ADD COLUMN `aiPausedUntil` TIMESTAMP NULL");
    } catch (err: any) {
      if (err?.code !== "ER_DUP_FIELDNAME") throw err;
    }
    // Baileys signal-key ids can exceed 64 chars once the prefix is added
    // (e.g. "baileys-auth-sender-key-<group>@g.us::<user>@lid::0"), which in
    // strict MySQL makes the INSERT fail and breaks message decryption; and
    // TEXT (64KB) is tight for app-state sync blobs. MODIFY is idempotent.
    await conn.execute("ALTER TABLE `whatsappSessions` MODIFY `id` VARCHAR(191) NOT NULL");
    await conn.execute("ALTER TABLE `whatsappSessions` MODIFY `data` MEDIUMTEXT NOT NULL");
    console.log("[DB] Migrations complete.");
  } catch (err) {
    // Sin el esquema completo el panel solo daría errores: mejor salir con
    // error para que Railway reinicie el servicio.
    console.error("[DB] Migration error:", err);
    throw err;
  } finally {
    await conn?.end().catch(() => undefined);
  }
}

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(startPort: number = 3000): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

async function startServer() {
  const app = express();
  const server = createServer(app);
  // Railway pone un proxy delante: la IP real del visitante es la que añade él.
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    if (process.env.NODE_ENV === "production") res.setHeader("Strict-Transport-Security", "max-age=31536000");
    next();
  });
  // Aviso de Stripe: necesita el cuerpo tal cual para comprobar la firma,
  // así que va ANTES de express.json().
  app.post("/api/stripe/webhook", express.raw({ type: "*/*", limit: "1mb" }), async (req, res) => {
    const { secretosWebhookStripe, apuntarAvisoStripe } = await import("../stripeAjustes");
    const secretos = await secretosWebhookStripe().catch(() => [] as string[]);
    const cuerpo = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
    const firma = req.headers["stripe-signature"] as string | undefined;
    if (!secretos.some((s) => firmaWebhookValida(cuerpo, firma, s))) {
      res.status(400).json({ error: "Firma no válida" });
      return;
    }
    apuntarAvisoStripe().catch(() => undefined);
    try {
      const evento = JSON.parse(cuerpo);
      const sesion = evento?.data?.object;
      if (!sesion || typeof sesion !== "object") {
        res.json({ received: true });
        return;
      }
      if (evento?.type === "checkout.session.completed" || evento?.type === "checkout.session.async_payment_succeeded") {
        await confirmarPagoDeSesion(sesion);
      } else if (evento?.type === "checkout.session.expired") {
        await caducarReservaDeSesion(sesion);
      }
      res.json({ received: true });
    } catch (err) {
      // 500 → Stripe lo reintenta más tarde.
      console.error("[Stripe] Error procesando el aviso:", err);
      res.status(500).json({ error: "Error procesando el aviso" });
    }
  });

  // Avisos de WhatsApp por la API oficial de Meta: la firma se comprueba sobre el
  // cuerpo tal cual llega, así que también va antes de express.json().
  app.get("/api/whatsapp-meta/webhook", async (req, res) => {
    try {
      const { tokenVerificacion } = await import("../whatsappMeta");
      const token = String(req.query["hub.verify_token"] ?? "");
      const esperado = await tokenVerificacion();
      if (req.query["hub.mode"] === "subscribe" && token && token === esperado) {
        res.status(200).type("text/plain").send(String(req.query["hub.challenge"] ?? ""));
        return;
      }
    } catch (err) {
      console.error("[WhatsApp Meta] Comprobación del aviso:", err);
    }
    res.sendStatus(403);
  });
  app.post("/api/whatsapp-meta/webhook", express.raw({ type: "*/*", limit: "2mb" }), async (req, res) => {
    try {
      const m = await import("../whatsappMeta");
      const cuerpo = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
      if (!m.firmaValida(cuerpo, req.headers["x-hub-signature-256"] as string | undefined)) {
        res.sendStatus(401);
        return;
      }
      await m.apuntarAviso();
      const datos = JSON.parse(cuerpo.toString("utf8"));
      // Hasta activar «Usar la API oficial» en el panel los mensajes siguen por
      // Baileys: aquí solo se comprueba que los avisos llegan.
      if (!(await m.usarMeta())) {
        res.sendStatus(200);
        return;
      }
      const eventos = m.eventosDelAviso(datos, await m.telefonoIdPropio());
      const { atenderMensajeCliente, registrarMensajeHumano } = await import("../baileys.service");
      const { getConversationByPhone } = await import("../whatsapp.db");
      const { avisarDueno } = await import("../avisosReserva");
      // Se guarda todo ANTES de contestar a Meta: si algo falla, Meta reintenta
      // (los repetidos se descartan por su identificador). La IA va en cola aparte.
      for (const e of eventos) {
        if (e.tipo === "fallido") {
          console.warn(`[WhatsApp Meta] Mensaje no entregado a ${e.telefono}: ${e.codigo ?? "?"} ${e.motivo}`);
          await avisarDueno("Un WhatsApp no se ha podido entregar", [
            `Meta no ha entregado un mensaje a ${e.telefono}: ${e.motivo}${e.codigo === 131047 ? " (han pasado más de 24 horas desde su último mensaje)" : ""}.`,
            "Si era importante, escríbele tú desde el móvil o por correo.",
          ]).catch(() => false);
          continue;
        }
        const antiguedad = e.segundos ? Date.now() - e.segundos * 1000 : 0;
        // Cliente: más de 30 min (reintentos de Meta tras un corte) no se contesta.
        // Persona desde el móvil: más de 5 min no pausa la IA desde ahora.
        if (antiguedad > (e.tipo === "cliente" ? 30 : 5) * 60_000) continue;
        const conv = await getConversationByPhone(e.telefono);
        const jid = conv?.jid ?? `${e.telefono}@s.whatsapp.net`;
        if (e.tipo === "cliente") {
          await atenderMensajeCliente({ jid, telefono: e.telefono, nombre: e.nombre || e.telefono, body: e.texto, waId: e.id });
        } else {
          await registrarMensajeHumano({ jid, telefono: e.telefono, texto: e.texto, waId: e.id });
        }
      }
      res.sendStatus(200);
    } catch (err) {
      console.error("[WhatsApp Meta] Aviso no procesado:", err);
      if (!res.headersSent) res.sendStatus(500);
    }
  });

  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ limit: "1mb", extended: true }));

  // Serve locally-stored uploads (offer images, etc.)
  app.use("/uploads", express.static(UPLOADS_DIR));

  if (estadoContrasenaAdmin() !== "ok") {
    console.error(
      "[Admin] El panel /admin está BLOQUEADO: falta la variable ADMIN_PASSWORD o tiene la contraseña antigua, que era pública."
    );
  }

  // La contraseña se comprueba ANTES de recibir el fichero.
  const exigirAdminSubida: express.RequestHandler = (req, res, next) => {
    const r = comprobarAccesoAdmin(req.headers["x-admin-password"], req.ip);
    if (!r.ok) {
      res.status(r.codigo === "TOO_MANY_REQUESTS" ? 429 : 401).json({ error: r.mensaje });
      return;
    }
    next();
  };
  const EXTENSION_POR_TIPO: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
  };
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    fileFilter: (_req, file, cb) => cb(null, file.mimetype in EXTENSION_POR_TIPO),
  });

  // Image upload endpoint for offers
  app.post("/api/upload/offer-image", exigirAdminSubida, upload.single("image"), async (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: "Falta la imagen (JPG, PNG, WEBP o GIF)" });
        return;
      }
      const suffix = Math.random().toString(36).substring(2, 10);
      const ext = EXTENSION_POR_TIPO[req.file.mimetype];
      const key = `offers/offer-${Date.now()}-${suffix}.${ext}`;
      const { url } = await storagePut(key, req.file.buffer, req.file.mimetype);
      res.json({ url });
    } catch (err) {
      console.error("[Upload] Error:", err);
      res.status(500).json({ error: "Upload failed" });
    }
  });

  // Image upload endpoint for WhatsApp bulk campaigns
  app.post("/api/upload/campaign-image", exigirAdminSubida, upload.single("image"), async (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: "Falta la imagen (JPG, PNG, WEBP o GIF)" });
        return;
      }
      const suffix = Math.random().toString(36).substring(2, 10);
      const ext = EXTENSION_POR_TIPO[req.file.mimetype];
      const key = `campaigns/campaign-${Date.now()}-${suffix}.${ext}`;
      const { url } = await storagePut(key, req.file.buffer, req.file.mimetype);
      res.json({ url });
    } catch (err) {
      console.error("[Upload] Error:", err);
      res.status(500).json({ error: "Upload failed" });
    }
  });

  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
      // El panel manda las consultas por POST para que la contraseña no vaya en la URL.
      allowMethodOverride: true,
    })
  );
  // Un fichero subido o una ruta de la API que no existe es un 404, no la web.
  // Calendario de la web para Booking («Importar calendario»): reservas pagadas y días cerrados.
  app.get("/api/calendario/:clave.ics", async (req, res) => {
    try {
      const { calendarioParaBooking } = await import("../sincronizacionBooking");
      const ics = /^[0-9a-f]{48}$/.test(req.params.clave) ? await calendarioParaBooking(req.params.clave, String(req.headers["user-agent"] ?? "")) : null;
      if (!ics) {
        res.status(404).type("text/plain").send("No encontrado");
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      res.type("text/calendar; charset=utf-8").send(ics);
    } catch (err) {
      console.error("[Booking] No se ha podido generar el calendario:", err);
      res.status(500).type("text/plain").send("Error");
    }
  });

  app.use(["/api", "/uploads"], (_req, res) => {
    res.status(404).json({ error: "No encontrado" });
  });
  // Errores de Express (p. ej. imagen de más de 10 MB): respuesta JSON.
  app.use(((err, _req, res, next) => {
    if (res.headersSent) return next(err);
    const demasiadoGrande = err?.code === "LIMIT_FILE_SIZE" || err?.type === "entity.too.large";
    if (!demasiadoGrande) console.error("[HTTP] Error:", err);
    res
      .status(demasiadoGrande ? 413 : 500)
      .json({ error: demasiadoGrande ? "El fichero es demasiado grande (máx. 10 MB)" : "Error del servidor" });
  }) as express.ErrorRequestHandler);
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const preferredPort = parseInt(process.env.PORT || "3000");
  // En producción hay que escuchar justo en PORT: es el que enruta Railway.
  const port = process.env.NODE_ENV === "production" ? preferredPort : await findAvailablePort(preferredPort);

  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }

  server.listen(port, () => {
    console.log(`Server running on http://localhost:${port}/`);
    // Start WhatsApp connection (non-blocking)
    startBaileys().catch((err) =>
      console.error("[Baileys] Failed to start:", err)
    );
    startCampaignProcessor();
    // Reservas: fechas especiales por defecto y repaso de las no pagadas.
    sembrarFechasEspeciales().catch((err) => console.error("[Reservas] Fechas especiales:", err));
    // Repaso de las no pagadas: también al poco de arrancar (no esperar 5 minutos).
    const repasar = () => repasarReservasPendientes().catch((err) => console.error("[Reservas] Repaso:", err));
    setTimeout(repasar, 60_000);
    setInterval(repasar, 5 * 60_000);
    // Mensajes de WhatsApp que se han quedado sin respuesta (p. ej. por un despliegue).
    setInterval(() => {
      repasarMensajesSinRespuesta().catch((err) => console.error("[Baileys] Repaso de mensajes sin respuesta:", err));
    }, 60_000);
    // Calendario de Booking: al arrancar (con margen) y cada 15 minutos.
    // Booking y Vrbo (los canales conectados).
    const leerBooking = () =>
      import("../sincronizacionBooking")
        .then((m) => m.sincronizarTodos())
        .catch((err) => console.error("[Calendarios] Sincronización:", err));
    setTimeout(leerBooking, 30_000);
    setInterval(leerBooking, 15 * 60_000);
  });
}

runMigrations()
  .then(async () => {
    // Tarifas de verano corregidas en la base de conocimiento de la IA.
    const { corregirTarifasConocimiento } = await import("../whatsapp.db");
    await corregirTarifasConocimiento().catch((err) =>
      console.error("[Conocimiento] No se han podido corregir las tarifas:", err)
    );
    // Prompt de la IA puesto al día con las herramientas de reserva (FlavIA).
    const { corregirPromptGuardado } = await import("../whatsapp.db");
    await corregirPromptGuardado().catch((err) => console.error("[Prompt] No se ha podido poner al día:", err));
  })
  .then(() => startServer())
  .catch((err) => {
    console.error("[Arranque] El servidor no ha podido arrancar:", err);
    process.exit(1);
  });
