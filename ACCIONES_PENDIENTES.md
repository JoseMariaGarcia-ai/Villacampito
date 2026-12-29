# Tareas pendientes del dueño (Villa Campito)

Lo que tienes que hacer o darme para que las reservas online funcionen enteras.
Mientras falte Stripe, el calendario funciona igual pero la reserva se manda por
WhatsApp con el mensaje ya escrito (sin cobro).

## 1. Stripe — HECHO (29/12/2026)
- [x] Cuenta de Infinitive Medicina Estética Avanzada (decisión del dueño), clave restringida
      «Web Villa Campito» en Railway, aviso de pago creado desde el panel (su secreto se guarda en
      la base). En el extracto del cliente sale «INFINITIVE* VILLACAMPI».
- [ ] Hacer una reserva de prueba real y devolverla desde Stripe (ver sección 4).

## 2. Correo — HECHO (29/12/2026)
- [x] Resend con el dominio villacampito.com verificado y su clave en Railway (`RESEND_API_KEY`).
- [x] Cloudflare Email Routing: info@villacampito.com se reenvía a tu correo de iCloud.
- [ ] Confirmar que te han llegado los dos correos de prueba del 29/12 («Prueba de correo» y
      «Prueba de recepción en info@villacampito.com»). Si el segundo no llega, avísame.

## 3. WhatsApp
- El aviso de cada reserva te llega al 629 54 10 73 (variable `AVISO_WHATSAPP` para cambiarlo)
  y la confirmación (vale) al cliente, los dos desde el WhatsApp de la villa conectado al panel.
- [ ] Mantener ese WhatsApp conectado (panel → WhatsApp). Si está desconectado, el mensaje se
      vuelve a intentar solo durante 48 horas; el correo sale igual.

## 3b. Sustituir Baileys por la API oficial de WhatsApp (Meta, coexistencia) — PENDIENTE
(Apuntado de nuevo el 29/12/2026 a petición del dueño.)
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

## 3c. Booking — CONECTADO (29/12/2026)
- [x] Booking → web y web → Booking funcionando (11 noches de Booking en la primera lectura).
      Días tomados como copia de Booking (se abren solos si Booking los libera): 16/01, 29-30/04,
      1/05 y 1-7/08/2027. Si alguno es un cierre tuyo, panel → «Son cierres míos».
- [ ] **Cierra los días a mano en el panel de la web, no en Booking:** Booking solo exporta las
      fechas reservadas, así que un cierre hecho en Booking no llega a la web.

## 3d. Conectar Vrbo / HomeAway con la web — PENDIENTE (apuntado el 29/12/2026)
Hoy Vrbo solo recibe las reservas de Booking (Booking le manda su calendario). No se entera de las
reservas de la web ni de los días que cierres en el panel, y la web no se entera de las reservas de
Vrbo: riesgo de doble reserva.

Lo que hago yo:
- Ampliar la sincronización para que admita más de un canal (ahora solo hay Booking): leer el
  calendario de Vrbo cada 15 minutos, con los mismos avisos de doble reserva, y añadir su apartado
  en el panel.
- Dar una dirección «De la web a Vrbo» (la misma idea que la de Booking).
- **La web como respaldo entre plataformas** (decidido el 29/12/2026): que el calendario que la web
  da a Booking incluya también las reservas de Vrbo, y el que da a Vrbo las de Booking. Nunca se le
  devuelven a una plataforma sus propias fechas, para que no haya bucles. Así, aunque falle la
  conexión directa Booking ↔ Vrbo, ninguna reserva se queda sin cerrar en algún sitio. Revisar los
  avisos de doble reserva para que no salten con las fechas reenviadas.

Lo que haces tú (o Chrome) cuando esté listo:
- [ ] Vrbo (panel de propietario) → Calendario → Importar/Exportar calendario → «Exportar»: copiar
      la dirección .ics y pegarla en el panel de la web, en el apartado de Vrbo → «Conectar».
- [ ] Copiar la dirección «De la web a Vrbo» del panel y pegarla en Vrbo → «Importar calendario».
- [ ] Dejar en Vrbo el calendario de Booking que ya importa (la web no le pasa a Vrbo las
      reservas de Booking).
- [ ] En Booking, el calendario de homeaway.es tiene «Falta importación»: pegar ahí la dirección
      «Exportar» de Vrbo, para que Booking también vea las reservas de Vrbo.

## 4. Revisar y decidir
- [x] Varios días entre semana: 20 % de descuento en esos días (decidido el 17/12/2026).
- [x] Lista de clientes para campañas: entra todo el que escribe por WhatsApp, haya reservado o no
      (decidido el 29/12/2026). Al mandar una campaña, ofrecer siempre la baja («responde BAJA»).
- [ ] Revisar el resto de reglas de precio (abajo).
- [ ] Marcar en el panel → Reservas las fechas con precio especial: Feria, Mundial de
      Motociclismo, Puro Latino, puentes… (ya están Navidad, Nochevieja, Reyes y Semana Santa
      2027). También puedes pinchar esos días y ponerles directamente su precio.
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
