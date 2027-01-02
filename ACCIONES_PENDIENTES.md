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
- [x] Los dos correos de prueba del 29/12 llegaron (confirmado el 02/01/2027).

## 3. WhatsApp
- El aviso de cada reserva te llega al 629 54 10 73 (variable `AVISO_WHATSAPP` para cambiarlo)
  y la confirmación (vale) al cliente, los dos desde el WhatsApp de la villa conectado al panel.
- **Baileys (la conexión por código QR) QUITADO el 02/01/2027** por decisión del dueño. Hasta que
  Meta active la API oficial (3b), WhatsApp está parado: FlavIA no contesta, los avisos salen solo
  por correo y las campañas esperan.
- [ ] En el móvil de la villa: WhatsApp → Dispositivos vinculados → cerrar la sesión del
      dispositivo que usaba el programa (ya no se usa).

## 3b. Sustituir Baileys por la API oficial de WhatsApp (Meta, coexistencia) — EN MARCHA (02/01/2027)
(Apuntado de nuevo el 29/12/2026 a petición del dueño.)
Objetivo: conectar el número de la villa (640 723 374) directamente con Meta por la API oficial
(WhatsApp Cloud API) en modo **coexistencia**: el número sigue funcionando en la app de WhatsApp
Business del móvil y, a la vez, el programa envía y recibe por la API. Cuando esté conectado y
probado, se quita Baileys (la conexión actual por código QR, que se cae de vez en cuando).
**Baileys ya está quitado (02/01/2027):** en cuanto Meta verifique la empresa, conectar y pulsar
«Usar la API oficial»; hasta entonces WhatsApp no envía ni contesta.

Estado (02/01/2027):
- [x] Número en la app WhatsApp Business.
- [x] Cartera de Meta «Villa campito» con los datos de PPLT INVERSIONES 2022 SL y su NIF; accesos
      limpios (solo tú y Flávia).
- [x] App de Meta «Villa Campito» (App ID 1652097806164581) creada, con condiciones aceptadas,
      registro integrado configurado, avisos (webhook) verificados con los campos messages y
      smb_message_echoes, y PUBLICADA.
- [x] Secreto de la app en Railway (META_WA_APP_SECRET).
- [x] Programado en la web: botón «Conectar WhatsApp», avisos de Meta, envío por la API y el
      interruptor «Usar la API oficial» (hasta pulsarlo todo sigue por la conexión antigua).
- [ ] **Verificación de la empresa en Meta: EN REVISIÓN** (enviada el 02/01 con el registro público
      de PPLT, Avda. Las Adelfas 30, y tu DNI). Meta tarda unos 2 días laborables. Sin ella, la
      ventana de «Conectar WhatsApp» dice «Villa campito no puede registrar clientes en este
      momento».
- [ ] Cuando esté verificada: volver a pulsar «Conectar WhatsApp», elegir la cartera «Villa campito»
      y «conectar tu app WhatsApp Business», y escanear el QR de ESA ventana con el móvil.
      Si Meta exigiera además ser «proveedor de tecnología» (revisión de semanas), decidir entre
      esperar o conectarlo por YCloud.
- [ ] Después: token permanente de usuario del sistema en Railway (META_WA_TOKEN) y pulsar «Usar la
      API oficial»; plantillas para el vale, el aviso de reserva y las campañas.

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

## 3d. Vrbo / HomeAway — CONECTADO (02/01/2027)
Ya montado en la web:
- La web lee también el calendario de Vrbo cada 15 minutos (mismos avisos de doble reserva) y tiene
  su apartado «Sincronización con Vrbo» en el panel, con su propia dirección «De la web a Vrbo».
- **La web como respaldo:** la dirección de Booking lleva también las noches de Vrbo y la de Vrbo las
  de Booking; nunca se le devuelven a una plataforma sus propias noches.
- Freno contra bucles: el respaldo solo se activa cuando la web reconoce a cada plataforma leyendo SU
  dirección (el panel lo dice: «Respaldo activo / en espera»); y si Vrbo usa la dirección de Booking
  (o al revés), el panel avisa en rojo y esa dirección deja de llevar respaldo.

Lo que haces tú (o Chrome):
- [x] Vrbo → Calendario → Importar/Exportar → «Exportar»: copiar la dirección .ics y pegarla en el
      panel → Reservas → «Sincronización con Vrbo» → «Conectar».
- [x] En Vrbo, el calendario importado «Web Villa Campito» lleva hoy la dirección de BOOKING:
      sustituirlo por la dirección «De la web a Vrbo» del panel (borrar el de Booking de la web).
- [x] Dejar en Vrbo el calendario de Booking y en Booking el de homeaway.es (conexión directa).
- [x] Opcional: quitar en Vrbo el bloqueo manual del 6-8 de febrero (ya le llega cerrado desde la web).
- Desde ahora, los días se cierran siempre en el panel de la web: así llegan a Booking y a Vrbo.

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

## 5. Fechas de eventos de 2028 por confirmar (apuntado el 02/01/2027)
Las tarifas de 2028 ya están puestas con la misma lógica que 2027, y el puente de Semana Santa
(del jueves 13 al domingo 16 de abril). Los demás puentes de 2028 (Pilar, diciembre, Navidad y
Fin de año) también están puestos (ok del dueño del 02/01/2027). Agosto de 2028 va del lunes
31 de julio al lunes 28 de agosto. Mientras no se sepan las fechas de estos eventos, del 20 de
abril al 21 de mayo y del 20 al 30 de julio de 2028 salen como «consulta»; al anunciarse, quitar
esa fecha especial y poner el evento:
- [ ] Feria del Caballo de Jerez 2028 (regla de los puentes, como en 2027).
- [ ] Feria de El Puerto 2028 (en 2027: martes y miércoles 360 €, domingo 450 €).
- [ ] Gran Premio de Motociclismo de Jerez 2028 (en 2027: jueves 750 €, viernes y sábado
      1.250 €, domingo 750 €; mínimo 2 días con viernes y sábado obligatorios).
- [ ] Puro Latino 2028 (en 2027: viernes y sábado 3.000 €, una noche más 3.500 €, 4 noches
      4.000 €; viernes y sábado obligatorios).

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
