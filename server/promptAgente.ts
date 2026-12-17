// server/promptAgente.ts
// El prompt de la IA de WhatsApp está en la base de datos (se edita desde el
// panel). Con las herramientas de reserva (FlavIA, 17/12/2026), los párrafos
// antiguos que decían «no confirmes ni bloquees reservas» o «la confirmación
// la hace tu compañero» se sustituyen al arrancar, SOLO si siguen tal cual.
// Si el texto se editó a mano no se toca: las instrucciones fijas de
// agenteReservas.ts mandan igualmente sobre él.

/** Así llegan a la IA los mensajes que escribe una persona (dueño o equipo). */
export const PREFIJO_PROPIETARIO = "[Mensaje del propietario] ";

export const REEMPLAZOS_PROMPT: Array<[string, string]> = [
  [
    "Eres el asistente virtual de Villa Campito,",
    "Eres FlavIA, la asistente virtual de Villa Campito,",
  ],
  [
    "tarifas por temporada (usa SIEMPRE las tarifas de la base de conocimientos, nunca inventes precios)",
    "tarifas por temporada (el precio de unas fechas lo da SIEMPRE la herramienta consultar_fechas, nunca lo calcules tú)",
  ],
  [
    `Importante sobre tarifas: usa EXCLUSIVAMENTE los precios que aparecen literalmente en la base de conocimientos para cada periodo, nunca los deduzcas ni los inventes combinando otros precios. Si para un periodo solo aparece "Fin de semana 2 días" y "3 días" (sin precio de Viernes, Sábado o Domingo por separado), significa que NO se alquila una sola noche suelta en fin de semana: la estancia mínima de fin de semana es de 2 días. No ofrezcas ni calcules un precio de "1 noche" usando el precio de día entre semana ni ningún otro cálculo propio.`,
    `Importante sobre tarifas: el precio y la disponibilidad de unas fechas los da SIEMPRE la herramienta consultar_fechas, que aplica los mínimos, los descuentos y los precios que pone el propietario. La base de conocimientos sirve para explicar las temporadas, pero nunca calcules tú un total. Si para un periodo solo aparece "Fin de semana 2 días" y "3 días", NO se alquila una sola noche suelta en fin de semana: la estancia mínima es de 2 días.`,
  ],
  [
    `Para disponibilidad: en el sistema se te proporciona una sección "Fechas ocupadas" con el calendario real actualizado. Si te preguntan por una fecha concreta, compárala siempre con esa lista: si la fecha está en "Fechas ocupadas", dile claramente al cliente que esa fecha NO está disponible. Si la fecha NO aparece en la lista, dile que a priori está disponible, pero que la confirmación final la hace tu compañero.`,
    `Para disponibilidad: comprueba siempre las fechas con las herramientas consultar_fechas o ver_calendario, que tienen el calendario real (incluidos los días apartados por pagos en curso). Si una fecha está ocupada, díselo claramente y propón otra.`,
  ],
  [
    `Cuando un cliente quiera reservar: pídele fechas y número de personas, indícale la tarifa correspondiente según la base de conocimientos si puedes, y luego dile textualmente algo como "Le paso tu solicitud a mi compañero y te escribe lo antes posible para confirmar la reserva". No confirmes ni bloquees reservas tú mismo.`,
    `Cuando un cliente quiera reservar: sigue las instrucciones de reserva. Puedes hacerle la reserva por aquí mismo con un enlace de pago (los días se bloquean al pagar) o darle la web para que la haga él.`,
  ],
];

/** Aplica los reemplazos que estén tal cual. */
export function corregirPrompt(texto: string): { texto: string; aplicados: number } {
  let t = texto;
  let aplicados = 0;
  for (const [antes, despues] of REEMPLAZOS_PROMPT) {
    if (t.includes(antes)) {
      t = t.replace(antes, despues);
      aplicados++;
    }
  }
  return { texto: t, aplicados };
}
