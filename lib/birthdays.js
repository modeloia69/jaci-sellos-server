'use strict';
/*
 * Felicitación automática de cumpleaños JaCi.
 * Pedido de Javier (2026-12-28): mensaje automático y personalizado
 * EL DÍA del cumpleaños de cada cliente, y «que el mensaje no parezca
 * vender»: sin puntos, sin premio, sin «ven». Solo felicitar.
 * El texto es editable en Configuración del panel ({nombre} = primer
 * nombre del cliente).
 */

const TIME_ZONE = 'America/Cancun';

const DEFAULT_HEADER = '🎂 ¡Feliz cumpleaños, {nombre}!';
const DEFAULT_BODY =
  'Que hoy te consientan mucho y la pases de lo mejor con los tuyos. ' +
  'Un abrazo de parte de JaCi. 🐝';

// Fecha civil (año/mes/día) en Cancún para un instante dado. El servidor
// de Render corre en UTC: sin esto, la felicitación podría salir el día
// anterior o siguiente según la hora del disparo.
function cancunParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return { year: get('year'), month: get('month'), day: get('day') };
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

// ¿Hoy (en Cancún) es el cumpleaños? birthday: 'AAAA-MM-DD' o null.
// Quien nació un 29 de febrero recibe su felicitación el 28 de febrero
// en años no bisiestos, y el 29 en años bisiestos.
function isBirthdayToday(birthday, today) {
  if (!birthday || !/^\d{4}-\d{2}-\d{2}$/.test(String(birthday))) return false;
  const month = Number(String(birthday).slice(5, 7));
  const day = Number(String(birthday).slice(8, 10));
  if (month === 2 && day === 29 && !isLeapYear(today.year)) {
    return today.month === 2 && today.day === 28;
  }
  return today.month === month && today.day === day;
}

function firstName(name) {
  const first = String(name || '').trim().split(/\s+/)[0];
  return first || 'amigo';
}

function renderTemplate(template, customer) {
  return String(template || '')
    .replaceAll('{nombre}', firstName(customer && customer.name))
    .trim();
}

module.exports = {
  TIME_ZONE, DEFAULT_HEADER, DEFAULT_BODY,
  cancunParts, isLeapYear, isBirthdayToday, firstName, renderTemplate,
};
