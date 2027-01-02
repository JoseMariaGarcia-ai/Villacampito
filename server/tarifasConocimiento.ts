// server/tarifasConocimiento.ts
// Corrección de las tarifas de verano (decisión del dueño, 07/12/2026):
// - Agosto: solo semanas completas de lunes a lunes, 3.500 €. Nada de días
//   sueltos ni fines de semana. En 2026 empieza el lunes 3 (el tramo de verano
//   llega hasta el 3 de agosto); en 2027, el lunes 2.
// - El 15 de septiembre de 2026 va con el primer tramo (350 €): el segundo
//   empieza el 16.
// - 2027: el fin de semana del sábado 31 de julio se alquila como fin de
//   semana de 2 días del tramo de verano (1.550 €).
//
// La base de conocimiento que usa la IA está en la base de datos (se edita
// desde el panel). Al arrancar se cambian SOLO estos trozos si están tal cual;
// si el texto ya se había editado a mano, no se toca y se avisa en el registro.

export const REEMPLAZOS_TARIFAS: Array<[string, string]> = [
  [
    `### Agosto (todo el mes)
- Día entre semana: 450€ (más de 1 día: consultar)
- Fin de semana 2 días: 1.650€ | 3 días: 2.050€
- Semana (lunes a lunes): 3.500€
- Quincenas: consultar`,
    `### Agosto (solo semanas completas de lunes a lunes; en 2026 desde el lunes 3)
- Semana (lunes a lunes): 3.500€
- En agosto NO se alquilan días sueltos ni fines de semana: solo semanas completas de lunes a lunes.
- Quincena (de lunes a lunes): 6.500€ | 3 semanas: 9.500€ | 4 semanas: 12.000€`,
  ],
  [
    `### 15 — 30 Septiembre`,
    `### 16 — 30 Septiembre
(El 15 de septiembre va con el tramo anterior: día entre semana 360€.)`,
  ],
  [
    `14 Junio–30 Julio (como 12 Junio–3 Agosto 2026)`,
    `14 Junio–1 Agosto (como 12 Junio–3 Agosto 2026; el fin de semana del sábado 31 de julio y domingo 1 de agosto se alquila como fin de semana de 2 días, 1.550€)`,
  ],
  [
    `- El pago y la confirmación definitiva de la reserva se gestionan directamente con el propietario.`,
    `- Reserva online en https://villacampito.com/#reservar: calendario con el precio de cada día, pago con tarjeta y confirmación (vale) por WhatsApp y correo. Nombre, teléfono, correo y número de personas (máximo 8) obligatorios.
- La reserva es firme y, una vez reservada, no tiene devolución.
- El día antes de la llegada se le llama o se le escribe por WhatsApp con las instrucciones de entrada.
- También se puede reservar o consultar por WhatsApp; las fechas especiales sin precio, siempre por WhatsApp.`,
  ],
  [
    `13–30 Septiembre (como 15–30 Septiembre 2026). Enero-Marzo, Abril, Agosto y Octubre-Diciembre son iguales que 2026.`,
    `13–30 Septiembre (como 16–30 Septiembre 2026). Enero-Marzo, Abril y Octubre-Diciembre son iguales que 2026. Agosto 2027: solo semanas completas de lunes a lunes desde el lunes 2 de agosto, 3.500€.`,
  ],
  [
    `13–30 Septiembre (como 16–30 Septiembre 2026). Enero-Marzo, Abril y Octubre-Diciembre son iguales que 2026. Agosto 2027: solo semanas completas de lunes a lunes desde el lunes 2 de agosto, 3.500€.`,
    `13–30 Septiembre (como 16–30 Septiembre 2026). Enero-Marzo, Abril y Octubre-Diciembre son iguales que 2026. Agosto 2027: solo semanas completas de lunes a lunes desde el lunes 2 de agosto, 3.500€.

## Tarifas 2028
Mismos precios que 2027 con estas fechas: Enero–Marzo, Abril y Octubre–Diciembre como siempre; 1 Mayo–11 Junio (como 1 Mayo–13 Junio); 12 Junio–30 Julio (verano); Agosto 2028: solo semanas completas de lunes a lunes desde el lunes 31 de julio hasta el lunes 28 de agosto (semana 3.500€, quincena 6.500€, 3 semanas 9.500€, 4 semanas 12.000€); 28 Agosto–10 Septiembre (como 1–12 Septiembre 2027); 11–30 Septiembre (como 13–30 Septiembre 2027).`,
  ],
];

/**
 * Reemplazos que se aplican en TODAS las apariciones (decisiones del dueño, 17/12/2026
 * y 02/01/2027: subida de 250 → 260, 350 → 360 y fin de semana de temporada baja
 * 550/650 → 560/660; puentes y eventos con precio).
 */
export const REEMPLAZOS_GLOBALES: Array<[string, string]> = [
  ["- 2 semanas o más (de lunes a lunes): 20% de descuento (2 semanas: 5.600€)", "- Quincena (de lunes a lunes): 6.500€ | 3 semanas: 9.500€ | 4 semanas: 12.000€"],
  ["- Día entre semana: 250€ (2 o más", "- Día entre semana: 260€ (2 o más"],
  ["- Semanas y quincenas: consultar", "- Más de 7 días (quincenas incluidas): la primera semana a su precio y 20% de descuento en las noches a partir de la 8.ª"],
  ["- Día entre semana: 350€ (2 o más", "- Día entre semana: 360€ (2 o más"],
  ["(El 15 de septiembre va con el tramo anterior: día entre semana 350€.)", "(El 15 de septiembre va con el tramo anterior: día entre semana 360€.)"],
  ["- Viernes: 350€ | Sábado: 350€ | Domingo: 250€", "- Viernes: 360€ | Sábado: 360€ | Domingo: 260€"],
  ["- Fin de semana 2 días: 550€ | 3 días: 650€", "- Fin de semana 2 días: 560€ | 3 días: 660€"],
  [
    "## Tarifas 2026 (en euros, por estancia salvo que se indique otra cosa)\n",
    "## Tarifas 2026 (en euros, por estancia salvo que se indique otra cosa; precios actualizados el 2 de enero de 2027)\n",
  ],
  [
    `## Fechas especiales
Puentes, Navidad, Fin de Año, Festivos, Mundial de Motociclismo, Puro Latino y Feria tienen precios especiales — siempre hay que consultar con el propietario, no dar un precio de las tablas normales para esas fechas.`,
    `## Fechas especiales
Los puentes, Semana Santa, Feria, Mundial de Motociclismo, Puro Latino, Navidad y Fin de Año tienen precios propios: los que ya tienen precio están en el apartado «Puentes, eventos y fechas especiales» (más abajo), con su mínimo de noches, y esos sí se pueden dar. En los puentes, el precio es por el total de noches que se reserven dentro del puente (p. ej. 2 noches 560€, 3 noches 660€), y las noches de fuera del puente van a su precio normal. Si una fecha especial no tiene precio, hay que consultar con el propietario: nunca dar un precio de las tablas normales para esas fechas.`,
  ],
  [
    "- También se puede reservar o consultar por WhatsApp; las fechas especiales siempre por WhatsApp.",
    "- También se puede reservar o consultar por WhatsApp; las fechas especiales sin precio, siempre por WhatsApp.",
  ],
  ["(más de 1 día: consultar)", "(2 o más días entre semana: 20% de descuento en esos días)"],
  [
    `- En agosto NO se alquilan días sueltos ni fines de semana: solo semanas completas de lunes a lunes.
- Quincenas: consultar`,
    `- En agosto NO se alquilan días sueltos ni fines de semana: solo semanas completas de lunes a lunes.
- Quincena (de lunes a lunes): 6.500€ | 3 semanas: 9.500€ | 4 semanas: 12.000€`,
  ],
  ["- Quincenas: consultar", "- Más de 7 días (quincenas incluidas): la primera semana a su precio y 20% de descuento en las noches a partir de la 8.ª"],
];

/** Aplica los reemplazos que estén tal cual. Devuelve el texto nuevo y cuántos se aplicaron. */
export function corregirTarifas(texto: string): { texto: string; aplicados: number; pendientes: number } {
  let resultado = texto;
  let aplicados = 0;
  let pendientes = 0;
  for (const [antes, despues] of REEMPLAZOS_TARIFAS) {
    if (resultado.includes(despues)) continue; // ya corregido
    if (resultado.includes(antes)) {
      resultado = resultado.split(antes).join(despues);
      aplicados++;
    } else {
      pendientes++;
    }
  }
  for (const [antes, despues] of REEMPLAZOS_GLOBALES) {
    if (resultado.includes(antes)) {
      resultado = resultado.split(antes).join(despues);
      aplicados++;
    }
  }
  return { texto: resultado, aplicados, pendientes };
}
