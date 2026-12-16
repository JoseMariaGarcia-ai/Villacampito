# Tareas pendientes del dueño (Villa Campito)

Lo que falta para que las reservas se cobren online. Mientras no esté, el calendario
funciona igual y la reserva se manda por WhatsApp con el mensaje ya escrito.

## 1. Stripe (cobro de las reservas)
- [ ] Dar a Claude la **clave secreta** de Stripe (empieza por `sk_live_…`) para ponerla en
      Railway como `STRIPE_SECRET_KEY`. No pegarla en el chat: Claude la pide con un formulario
      seguro o se pone directamente en Railway → servicio → Variables.
- [ ] En Stripe → Desarrolladores → Webhooks → «Añadir destino»:
  - URL: `https://villacampito.com/api/stripe/webhook`
  - Eventos: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
    `checkout.session.expired`
  - Copiar el «secreto de firma» (`whsec_…`) a Railway como `STRIPE_WEBHOOK_SECRET`.

## 2. Resend (aviso por correo de cada reserva)
- [ ] Dar a Claude la clave de Resend (`re_…`) → Railway `RESEND_API_KEY`.
- [ ] En Resend → Domains, añadir `villacampito.com` y poner en el DNS los registros que indique
      (si no, los correos no salen desde @villacampito.com).
- [ ] Poner en Railway `AVISO_EMAIL` con el correo donde quieres recibir los avisos.
- (Opcional) `RESEND_FROM` si quieres otro remitente; por defecto
  «Villa Campito <reservas@villacampito.com>».

## 3. WhatsApp
- El aviso de cada reserva va al 629 54 10 73 (variable `AVISO_WHATSAPP` para cambiarlo) desde
  el WhatsApp de la villa conectado al panel. Si ese WhatsApp está desconectado, el aviso no sale
  (el correo sí).

## 4. Revisar
- [ ] Confirmar las reglas de precio del calendario (ver «Cómo se calcula el precio» abajo).
- [ ] Marcar en el panel → Reservas → «Fechas con precio especial» la Feria, el Mundial de
      Motociclismo, Puro Latino, puentes… (ya están Navidad, Nochevieja, Reyes y Semana Santa 2027).
- [ ] En Railway hay una variable antigua llamada « ADMIN_PASSWORD» (con un espacio delante):
      borrarla. La buena es `ADMIN_PASSWORD`.

## Cómo se calcula el precio (shared/tarifas.ts)
- Cada día a su precio de la tabla de tarifas; viernes+sábado o viernes a domingo, con el precio
  de fin de semana de 2 o 3 días.
- Donde el fin de semana es de 2 días como mínimo, el viernes o el sábado suelto no se puede reservar.
- 7 días de lunes a lunes = precio de semana; nunca se cobra más que la semana.
- Agosto: solo semanas completas de lunes a lunes.
- Más de 7 días, cambio de temporada, fechas especiales, hoy mismo o años sin tarifas: «consulta»
  por WhatsApp.
- Entrada a las 14:00 y salida a las 10:00.
