import { boolean, index, int, mediumtext, mysqlEnum, mysqlTable, primaryKey, text, timestamp, varchar } from "drizzle-orm/mysql-core";

/**
 * Legacy user table from the original Manus OAuth template.
 * Not used anywhere in this project anymore (the /admin panel uses a
 * password from ADMIN_PASSWORD, not user accounts). Kept as-is to avoid an
 * extra migration; safe to remove in the future if you don't need it.
 */
export const users = mysqlTable("users", {
  /**
   * Surrogate primary key. Auto-incremented numeric value managed by the database.
   * Use this for relations between tables.
   */
  id: int("id").autoincrement().primaryKey(),
  /** Former OAuth identifier (openId). Unique per user. */
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

/**
 * Occupied dates for the availability calendar.
 * Each row represents a single occupied date.
 */
export const occupiedDates = mysqlTable("occupiedDates", {
  id: int("id").autoincrement().primaryKey(),
  /** Date string in YYYY-MM-DD format */
  date: varchar("date", { length: 10 }).notNull().unique(),
  /** Optional note about the reservation */
  note: text("note"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type OccupiedDate = typeof occupiedDates.$inferSelect;
export type InsertOccupiedDate = typeof occupiedDates.$inferInsert;

/**
 * Offers/promotions that can be displayed as popups on the public website.
 * Only one offer should be active at a time.
 */
export const offers = mysqlTable("offers", {
  id: int("id").autoincrement().primaryKey(),
  /** Offer title (e.g., "Oferta Especial Verano") */
  title: varchar("title", { length: 200 }).notNull(),
  /** Offer description / details */
  description: text("description").notNull(),
  /** Discount text (e.g., "20% descuento", "50€ menos") */
  discount: varchar("discount", { length: 100 }),
  /** Optional image URL (stored in S3) */
  imageUrl: text("imageUrl"),
  /** Whether this offer is currently active and shown as popup */
  active: boolean("active").default(false).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Offer = typeof offers.$inferSelect;
export type InsertOffer = typeof offers.$inferInsert;

/**
 * Client contacts book, manually managed from /admin.
 */
export const clients = mysqlTable("clients", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 200 }).notNull(),
  phone: varchar("phone", { length: 30 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type Client = typeof clients.$inferSelect;
export type InsertClient = typeof clients.$inferInsert;

/* ── WhatsApp / Baileys ── */

/**
 * Baileys auth state persisted in DB so Railway deploys don't require
 * re-scanning the QR code.
 */
export const whatsappSessions = mysqlTable("whatsappSessions", {
  // 191 so long Baileys key ids (sender-key-<group>::<user>@lid::0) fit; kept
  // in sync with the raw ALTER in server/_core/index.ts runMigrations().
  id: varchar("id", { length: 191 }).primaryKey(),
  data: mediumtext("data").notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

/**
 * One row per WhatsApp contact/group conversation.
 */
export const whatsappConversations = mysqlTable("whatsappConversations", {
  id: int("id").autoincrement().primaryKey(),
  /** WhatsApp JID, e.g. "34600000000@s.whatsapp.net" */
  jid: varchar("jid", { length: 64 }).notNull().unique(),
  /** Contact display name */
  name: varchar("name", { length: 200 }),
  /** Phone number in international format */
  phone: varchar("phone", { length: 30 }),
  /** Whether AI auto-reply is enabled for this conversation */
  aiEnabled: boolean("aiEnabled").default(true).notNull(),
  /** La IA no contesta hasta esta hora porque una persona ha respondido a mano */
  aiPausedUntil: timestamp("aiPausedUntil"),
  /** Number of unread messages */
  unreadCount: int("unreadCount").default(0).notNull(),
  /** Timestamp of the last message in this conversation */
  lastMessageAt: timestamp("lastMessageAt"),
  /** Preview of the last message */
  lastMessagePreview: varchar("lastMessagePreview", { length: 300 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type WhatsappConversation = typeof whatsappConversations.$inferSelect;

/**
 * Individual messages within a conversation.
 */
export const whatsappMessages = mysqlTable("whatsappMessages", {
  id: int("id").autoincrement().primaryKey(),
  conversationId: int("conversationId").notNull(),
  /** "inbound" = received from client, "outbound_manual" = sent by admin,
   *  "outbound_ai" = sent by Claude */
  role: mysqlEnum("role", ["inbound", "outbound_manual", "outbound_ai"]).notNull(),
  body: text("body").notNull(),
  /** WhatsApp message ID for deduplication */
  waMessageId: varchar("waMessageId", { length: 128 }).unique(),
  /** Whether the message was delivered/read */
  status: mysqlEnum("status", ["sent", "delivered", "read", "failed"]).default("sent"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type WhatsappMessage = typeof whatsappMessages.$inferSelect;

/* ── Claude AI configuration ── */

/**
 * System prompt for Claude. Single row, always id=1.
 * Editable from /admin.
 */
export const villaPrompt = mysqlTable("villaPrompt", {
  id: int("id").primaryKey().default(1),
  prompt: text("prompt").notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

/**
 * Villa knowledge base — shown to Claude as context in every conversation.
 * Single row, always id=1. Editable from /admin.
 */
export const villaKnowledge = mysqlTable("villaKnowledge", {
  id: int("id").primaryKey().default(1),
  content: text("content").notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

/**
 * Global AI on/off switch. Single row, always id=1.
 */
export const villaSettings = mysqlTable("villaSettings", {
  id: int("id").primaryKey().default(1),
  /** Master switch: if false, AI won't reply to any conversation */
  aiGlobalEnabled: boolean("aiGlobalEnabled").default(true).notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

/* ── Bulk WhatsApp campaigns ── */

/**
 * A bulk-send campaign: one message sent to a list of recipients,
 * throttled by the campaign processor to avoid WhatsApp bans
 * (see server/baileys.service.ts sendNextCampaignMessage).
 */
export const campaigns = mysqlTable("campaigns", {
  id: int("id").autoincrement().primaryKey(),
  message: text("message").notNull(),
  /** Optional image sent together with the message as a single WhatsApp media message */
  imageUrl: text("imageUrl"),
  status: mysqlEnum("status", ["running", "paused", "completed", "cancelled"]).default("running").notNull(),
  totalRecipients: int("totalRecipients").notNull(),
  sentCount: int("sentCount").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type Campaign = typeof campaigns.$inferSelect;

/**
 * One row per recipient of a campaign. Order is randomized at creation
 * time (not client list order) as part of the anti-ban strategy.
 */
export const campaignRecipients = mysqlTable("campaignRecipients", {
  id: int("id").autoincrement().primaryKey(),
  campaignId: int("campaignId").notNull(),
  name: varchar("name", { length: 200 }),
  phone: varchar("phone", { length: 30 }).notNull(),
  status: mysqlEnum("status", ["pending", "sent", "failed"]).default("pending").notNull(),
  sentAt: timestamp("sentAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type CampaignRecipient = typeof campaignRecipients.$inferSelect;
/* ── Reservas online ── */

/**
 * Una reserva hecha en la web. Se crea «pendiente» al ir a pagar y pasa a
 * «pagada» cuando Stripe confirma el cobro.
 */
export const reservas = mysqlTable("reservas", {
  id: int("id").autoincrement().primaryKey(),
  /** Código para la página de confirmación (no adivinable). */
  codigo: varchar("codigo", { length: 40 }).notNull().unique(),
  nombre: varchar("nombre", { length: 200 }).notNull(),
  telefono: varchar("telefono", { length: 30 }).notNull(),
  email: varchar("email", { length: 200 }),
  personas: int("personas"),
  /** Primer día de estancia (entrada a las 14:00), AAAA-MM-DD. */
  entrada: varchar("entrada", { length: 10 }).notNull(),
  /** Día de salida (a las 10:00), AAAA-MM-DD. */
  salida: varchar("salida", { length: 10 }).notNull(),
  dias: int("dias").notNull(),
  /** Importe en céntimos de euro. */
  importeCent: int("importeCent").notNull(),
  concepto: varchar("concepto", { length: 100 }).notNull(),
  estado: mysqlEnum("estado", ["pendiente", "pagada", "cancelada", "expirada", "conflicto"]).default("pendiente").notNull(),
  aceptaNormas: boolean("aceptaNormas").default(false).notNull(),
  stripeSessionId: varchar("stripeSessionId", { length: 255 }),
  stripePaymentIntent: varchar("stripePaymentIntent", { length: 255 }),
  pagadaAt: timestamp("pagadaAt"),
  avisadaAt: timestamp("avisadaAt"),
  /** Confirmación (vale) enviada al cliente por WhatsApp y por correo. */
  confirmacionWaAt: timestamp("confirmacionWaAt"),
  confirmacionEmailAt: timestamp("confirmacionEmailAt"),
  /** Conversación de WhatsApp desde la que la preparó FlavIA (si la hubo). */
  conversacionWa: int("conversacionWa"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Reserva = typeof reservas.$inferSelect;

/**
 * Días tomados por una reserva. Mientras se paga, el día queda apartado hasta
 * `expiraAt`; una vez pagada, `expiraAt` es NULL y el día queda ocupado.
 * La clave es la fecha: dos reservas no pueden tener el mismo día.
 */
export const reservaDias = mysqlTable("reservaDias", {
  fecha: varchar("fecha", { length: 10 }).primaryKey(),
  reservaId: int("reservaId").notNull(),
  expiraAt: timestamp("expiraAt"),
});

/** Fechas con precio especial: no se reservan online, se consultan. */
export const fechasEspeciales = mysqlTable("fechasEspeciales", {
  fecha: varchar("fecha", { length: 10 }).primaryKey(),
  motivo: varchar("motivo", { length: 100 }),
});

/** Precio y mínimo de días puestos a mano a un día desde el panel. */
export const diaAjustes = mysqlTable("diaAjustes", {
  fecha: varchar("fecha", { length: 10 }).primaryKey(),
  /** Precio del día en euros (null = el de la tabla de tarifas). */
  precio: int("precio"),
  /** Días mínimos de la estancia que lo incluya (1 = se alquila solo; null = como la tabla). */
  minimo: int("minimo"),
  /** Días que tiene que incluir la estancia que incluya este (AAAA-MM-DD separados por comas). */
  incluir: varchar("incluir", { length: 200 }),
});

/**
 * Contabilidad: reservas que no se pagan en la web (Booking, Vrbo, directas…),
 * apuntadas a mano con el nombre, el teléfono y el importe.
 */
export const contabilidadApuntes = mysqlTable("contabilidadApuntes", {
  id: int("id").autoincrement().primaryKey(),
  nombre: varchar("nombre", { length: 200 }).notNull(),
  telefono: varchar("telefono", { length: 30 }),
  /** Importe en céntimos de euro. */
  importeCent: int("importeCent").notNull(),
  /** booking, airbnb, vrbo, directo u otro. */
  canal: varchar("canal", { length: 20 }).notNull(),
  /** Reservas directas: señal por Bizum al reservar y efectivo el día de la entrada (céntimos). */
  bizumCent: int("bizumCent"),
  efectivoCent: int("efectivoCent"),
  /** Día de entrada (AAAA-MM-DD): el mes de la contabilidad. */
  entrada: varchar("entrada", { length: 10 }).notNull(),
  /** Día de salida (AAAA-MM-DD), opcional. */
  salida: varchar("salida", { length: 10 }),
  /** Mes en que cuenta en la contabilidad (AAAA-MM); vacío = el de la entrada. */
  mesContable: varchar("mesContable", { length: 7 }),
  notas: varchar("notas", { length: 300 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

/** Puentes y eventos con precio según las noches (p. ej. 2 noches 560 €, 3 noches 660 €). */
export const puentes = mysqlTable("puentes", {
  id: int("id").autoincrement().primaryKey(),
  nombre: varchar("nombre", { length: 100 }).notNull(),
  desde: varchar("desde", { length: 10 }).notNull(),
  hasta: varchar("hasta", { length: 10 }).notNull(),
  minimo: int("minimo").notNull().default(2),
  /** JSON: {"2": 560, "3": 660} (precio total según las noches dentro del puente). */
  precios: varchar("precios", { length: 300 }).notNull(),
});

/* ── Sincronización con Booking (iCal) ── */

/** Noches ocupadas en otro canal (Booking), leídas de su calendario iCal. Se rehacen en cada sincronización. */
export const calendarioExterno = mysqlTable(
  "calendarioExterno",
  {
    fecha: varchar("fecha", { length: 10 }).notNull(),
    /** Canal: «booking» o «vrbo». */
    origen: varchar("origen", { length: 20 }).notNull(),
    resumen: varchar("resumen", { length: 200 }),
    /** Cuándo apareció por primera vez esa noche en el calendario del canal. */
    vistoDesde: timestamp("vistoDesde").defaultNow(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.fecha, t.origen] }), porOrigen: index("porOrigen").on(t.origen, t.fecha) })
);

/** Estado de la sincronización (una fila por canal: «booking»). */
export const sincronizaciones = mysqlTable("sincronizaciones", {
  id: varchar("id", { length: 20 }).primaryKey(),
  /** Dirección del calendario de Booking (lleva una clave: no se enseña entera). */
  url: text("url"),
  /** Clave de la dirección del calendario que exporta la web. */
  tokenExport: varchar("tokenExport", { length: 64 }),
  ultimaSyncAt: timestamp("ultimaSyncAt"),
  ultimoIntentoAt: timestamp("ultimoIntentoAt"),
  ultimoError: varchar("ultimoError", { length: 500 }),
  dias: int("dias"),
  avisoErrorAt: timestamp("avisoErrorAt"),
  /** Fechas en conflicto ya avisadas al dueño (separadas por comas). */
  conflictosAvisados: text("conflictosAvisados"),
  /** Cuándo se revisaron (una sola vez) los días cerrados a mano que también tenía Booking. */
  copiasRevisadasAt: timestamp("copiasRevisadasAt"),
  /** Última vez que Booking pidió el calendario de la web. */
  exportPedidoAt: timestamp("exportPedidoAt"),
  /** Huella de una lectura con muchas menos noches, pendiente de confirmar. */
  caidaHuella: varchar("caidaHuella", { length: 64 }),
  /** Última vez que OTRA plataforma leyó la dirección de la web de este canal (peligro de bucle). */
  lecturaAjenaAt: timestamp("lecturaAjenaAt"),
  /** Última vez que la propia plataforma (reconocida por su agente) leyó la dirección de la web de este canal. */
  lecturaPropiaAt: timestamp("lecturaPropiaAt"),
});

/**
 * Días cerrados a mano en el panel que también tenía Booking al conectarlo
 * (copias hechas a mano). No se exportan a Booking y se abren solos cuando
 * Booking los libera. No se borra nada del panel al conectar.
 */
export const bookingCopias = mysqlTable("bookingCopias", {
  fecha: varchar("fecha", { length: 10 }).primaryKey(),
  creadoAt: timestamp("creadoAt").defaultNow().notNull(),
});

/** Ajustes guardados por el propio servidor (p. ej. el secreto del aviso de Stripe). */
export const configuracion = mysqlTable("configuracion", {
  clave: varchar("clave", { length: 64 }).primaryKey(),
  valor: text("valor"),
  actualizadoAt: timestamp("actualizadoAt").defaultNow().onUpdateNow().notNull(),
});
