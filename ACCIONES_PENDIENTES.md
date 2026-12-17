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

## 2. Resend (correos: aviso para ti y vale para el cliente) — IMPRESCINDIBLE para el correo
- [ ] Crear cuenta en resend.com y darme la clave de API (`re_…`) → Railway `RESEND_API_KEY`.
- [ ] Resend → Domains → añadir `villacampito.com` y poner en el DNS del dominio los registros
      que te indique (si no, los correos no salen desde @villacampito.com). Si me das acceso al
      DNS del dominio, lo hago yo.
- [ ] Decirme a qué correo quieres que te lleguen los avisos (lo pongo en Railway como
      `AVISO_EMAIL`; no se guarda en el código, que es público).
- (Opcional) `RESEND_FROM` si quieres otro remitente; por defecto
  «Villa Campito <reservas@villacampito.com>».

## 3. WhatsApp
- El aviso de cada reserva te llega al 629 54 10 73 (variable `AVISO_WHATSAPP` para cambiarlo)
  y la confirmación (vale) al cliente, los dos desde el WhatsApp de la villa conectado al panel.
- [ ] Mantener ese WhatsApp conectado (panel → WhatsApp). Si está desconectado, el mensaje se
      vuelve a intentar solo durante 48 horas; el correo sale igual.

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
- Más de 7 días, cambio de temporada, fechas especiales, hoy mismo o años sin tarifas:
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
