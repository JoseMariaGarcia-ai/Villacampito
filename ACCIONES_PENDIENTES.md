# Tareas pendientes del dueño (Villa Campito)

Lo que tienes que hacer o darme para que las reservas online funcionen enteras.
Mientras falte Stripe, el calendario funciona igual pero la reserva se manda por
WhatsApp con el mensaje ya escrito (sin cobro).

## 1. Stripe (cobro de las reservas) — IMPRESCINDIBLE
- [ ] Cuenta de Stripe activada para cobrar (datos de la empresa o autónomo y cuenta
      bancaria donde recibir el dinero).
- [ ] Darme la **clave secreta** (Stripe → Desarrolladores → Claves de API, empieza por
      `sk_live_…`). No la pegues en el chat: te la pido con un formulario seguro o la pones
      tú en Railway → servicio → Variables como `STRIPE_SECRET_KEY`.
- [ ] Crear el aviso (webhook): Stripe → Desarrolladores → Webhooks → «Añadir destino»
  - URL: `https://villacampito.com/api/stripe/webhook`
  - Eventos: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
    `checkout.session.expired`
  - Copiar el «secreto de firma» (`whsec_…`) a Railway como `STRIPE_WEBHOOK_SECRET`.
- (Opcional) Si prefieres que te lo configure yo, dame acceso a la cuenta de Stripe como
  desarrollador (Stripe → Ajustes → Equipo → invitar).

## 2. Correo: Resend para enviar y Cloudflare para recibir — IMPRESCINDIBLE para el correo
Los correos de reserva (el aviso para ti y el vale para el cliente) salen desde
**info@villacampito.com**. El aviso para ti llega a tu correo de iCloud (ya está puesto en
Railway como `AVISO_EMAIL`). Si un cliente contesta, la respuesta va a info@villacampito.com y
Cloudflare te la reenvía a tu correo.

**a) Resend (enviar)**
- [ ] Crear cuenta en resend.com.
- [ ] Resend → Domains → «Add domain» → `villacampito.com` (región Europa, eu-west-1).
- [ ] Copiar en Cloudflare → villacampito.com → DNS los registros que te dé Resend (el DKIM
      `resend._domainkey`, y el MX y el TXT de `send`). Todos en «Solo DNS» (nube gris).
      No tocan el correo que entra en info@, que va por los MX del dominio raíz.
- [ ] En Resend pulsar «Verify DNS Records» y esperar a que salga «Verified».
- [ ] Orden recomendado: primero Cloudflare (b) y la prueba de info@; después la clave de Resend.
      Así ninguna respuesta de un cliente a info@ se pierde.
- [ ] Resend → API Keys → crear una clave con permiso «Sending access» y dármela (la pongo en
      Railway como `RESEND_API_KEY`; no la pegues en el chat, te la pido con un formulario seguro).

**b) Cloudflare Email Routing (recibir en info@ y reenviar a tu correo)**
- [ ] **Decidir (próximo día):** ¿lo configura Claude o lo haces tú?
  - Si lo hace Claude: crear un token en Cloudflare → «My Profile» → «API Tokens» →
    «Create Custom Token» con estos permisos: Zone · Zone · Read; Zone · DNS · Edit;
    Zone · Zone Settings · Edit; Zone · Email Routing Rules · Edit; Account · Email Routing
    Addresses · Edit. En «Zone Resources», solo villacampito.com. Dárselo por el formulario seguro
    que te abre Claude (o en el entorno «Villacampito» → Edit → Network secrets, host
    `api.cloudflare.com`, cabecera `Authorization: Bearer <token>`). Nunca en el chat.
    Con ese token Claude activa Email Routing, crea la regla de info@ y pone los registros de Resend.
    El enlace de verificación que Cloudflare manda a tu correo de iCloud lo tienes que pulsar tú.
  - Si lo haces tú: los pasos de abajo.
- [ ] Cloudflare → villacampito.com → Email → Email Routing → «Get started» / «Enable».
      Cloudflare añade solo sus registros MX y SPF del dominio raíz: aceptar.
- [ ] «Destination addresses» → añadir tu correo de iCloud y pulsar el enlace de verificación
      que te llega.
- [ ] «Routing rules» → «Create address»: `info` → acción «Send to an email» → tu correo de iCloud.
- [ ] Prueba: manda un correo a info@villacampito.com desde otra cuenta y mira que te llega.

## 3. WhatsApp
- El aviso de cada reserva te llega al 629 54 10 73 (variable `AVISO_WHATSAPP` para cambiarlo)
  y la confirmación (vale) al cliente, los dos desde el WhatsApp de la villa conectado al panel.
- [ ] Mantener ese WhatsApp conectado (panel → WhatsApp). Si está desconectado, el mensaje se
      vuelve a intentar solo durante 48 horas; el correo sale igual.

## 3b. Pasar WhatsApp de Baileys a la API oficial de Meta (coexistencia) — PRÓXIMAMENTE
Objetivo: conectar el número de la villa (640 723 374) directamente con Meta por la API oficial
(WhatsApp Cloud API) en modo **coexistencia**: el número sigue funcionando en la app de WhatsApp
Business del móvil y, a la vez, el programa envía y recibe por la API. Cuando esté conectado y
probado, se quita Baileys (la conexión actual por código QR, que se cae de vez en cuando).

Lo que tienes que hacer tú (lo vemos juntos el día que lo montemos):
- [ ] Que el número esté en la app **WhatsApp Business** (no en WhatsApp normal) y actualizada.
- [ ] Cuenta de **Meta Business** (business.facebook.com) de la villa, a ser posible verificada.
- [ ] En developers.facebook.com crear una app de tipo «Empresa» con el producto **WhatsApp** y
      hacer el alta del número con la opción de **conectar un número de la app WhatsApp Business**
      (coexistencia). Meta pide escanear un código desde la app del móvil y deja sincronizar
      contactos y chats.
- [ ] Darme por el formulario seguro (nunca en el chat): el **token permanente** de un usuario del
      sistema con permisos de WhatsApp, el **identificador del número** (Phone number ID), el de la
      **cuenta de WhatsApp Business** (WABA ID) y el **secreto de la app** (para comprobar la firma
      de los avisos).

Lo que hago yo:
- Avisos de Meta (webhook) en el servidor para recibir los mensajes y pasarlos a la IA y al panel,
  como ahora.
- Envío de mensajes por la API: respuestas de la IA, mensajes del panel, campañas, el aviso de cada
  reserva para ti y el vale para el cliente.
- **Plantillas** para escribir a quien no ha escrito en las últimas 24 horas (Meta lo exige): el
  vale de la reserva al cliente, el aviso de reserva para ti y las de campañas. Las redacto yo y tú
  las das de alta o me das permiso para hacerlo; Meta las revisa antes de poder usarlas.
- Probarlo en paralelo con Baileys y, cuando funcione, quitar Baileys.
- Ojo: con la API, Meta cobra por las plantillas que se envían (las respuestas dentro de las
  24 horas desde el último mensaje del cliente no se pagan). Lo miramos antes de activar campañas.

## 3c. Conectar la web con Booking (calendario en las dos direcciones)
Ya está montado en la web: Booking pasa sus reservas a la web y la web pasa las suyas a Booking.
Solo falta enlazarlo, una vez. **Hazlo en este orden:**
- [ ] **De Booking a la web:** en Booking (extranet) → Tarifas y disponibilidad → Sincronizar
      calendarios → «Exportar calendario» → copiar la dirección que acaba en `.ics`. En el panel
      de la web → Reservas → «Sincronización con Booking» → pegarla y pulsar «Conectar».
- [ ] Comprobar en ese mismo apartado que sale «Última lectura: …» y los días de Booking en azul
      en el calendario del panel. En esa primera lectura, los días que habías cerrado a mano
      copiando a Booking pasan solos a la sincronización (si Booking los libera, se abren solos).
- [ ] **De la web a Booking:** en el panel, copiar la dirección «De la web a Booking» y pegarla en
      Booking → Sincronizar calendarios → «Importar calendario» (nombre: «Web Villa Campito»).
      Booking la lee cada pocas horas; las reservas pagadas en la web y los días que cierres a
      mano en el panel quedan cerrados en Booking.
- Te llegará un aviso si un mismo día queda reservado en los dos sitios, o si la web lleva más de
  6 horas sin poder leer Booking. Esa dirección es privada: no la compartas.

## 4. Revisar y decidir
- [x] Varios días entre semana: 20 % de descuento en esos días (decidido el 17/12/2026).
- [ ] Revisar el resto de reglas de precio (abajo).
- [ ] Marcar en el panel → Reservas las fechas con precio especial: Feria, Mundial de
      Motociclismo, Puro Latino, puentes… (ya están Navidad, Nochevieja, Reyes y Semana Santa
      2027). También puedes pinchar esos días y ponerles directamente su precio.
- [ ] En Railway hay una variable antigua llamada « ADMIN_PASSWORD» (con un espacio delante):
      borrarla. La buena es `ADMIN_PASSWORD`.
- [ ] Hacer una reserva de prueba real cuando esté Stripe (puedes anularla y devolverla desde
      Stripe).

## Cómo se calcula el precio (shared/tarifas.ts)
- Cada día a su precio de la tabla de tarifas; viernes+sábado, sábado+domingo o viernes a
  domingo, con el precio de fin de semana de 2 o 3 días.
- 2 o más días de lunes a jueves en la misma estancia: 20 % de descuento en esos días.
- Donde el fin de semana es de 2 días como mínimo, el viernes o el sábado suelto no se puede
  reservar.
- 7 días de lunes a lunes = precio de semana; nunca se cobra más que la semana.
- Agosto: solo semanas completas de lunes a lunes.
- Cambio de temporada: cada día con la tarifa de su temporada (packs, 20 % y tope de semana
  igual que siempre; la parte de agosto, semanas completas de lunes a lunes).
- Al elegir un día entre semana sale el aviso del 20 % con los precios de 2 y 3 días; al elegir
  un día de fin de semana, los precios de 2 y 3 días de ese fin de semana. FlavIA ofrece lo mismo.
- Más de 7 días (fuera de agosto), fechas especiales, hoy mismo o años sin tarifas:
  «consulta» por WhatsApp.
- Desde el panel (Reservas → «Precio y mínimo de días por día») puedes pinchar uno o varios días
  y ponerles su propio precio o decir si se alquilan solos o con un mínimo de días. Si el día
  tiene precio en la tabla, la diferencia se suma o se resta (se mantienen los packs, la semana y
  el descuento); si no lo tiene (fin de semana en temporada alta, agosto, fechas especiales), se
  cobra el precio puesto tal cual.
- Entrada a las 14:00 y salida a las 10:00.

## Seguridad
- Los días se bloquean al empezar a pagar (40 minutos) y quedan ocupados en cuanto Stripe
  confirma el pago. Nadie puede pagar unos días ya reservados o apartados.
- La reserva es firme y sin devolución (lo acepta el cliente antes de pagar). Si hubiera que
  devolver algo, se hace desde Stripe.
