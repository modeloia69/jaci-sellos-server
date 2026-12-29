'use strict';
/*
 * JACI Puntos: lógica pura + migración, sin depender del reloj real
 * (todas las funciones reciben `now` para poder probar el vencimiento
 * con reloj simulado).
 *
 * Esquema ordenado por Javier (2026-12-28):
 * - 1 punto por cada $10 MXN, sin mínimo: todo suma (copias también).
 *   Copias de $30 = 3 puntos; playera de $250 = 25 puntos. Se cuentan
 *   decenas completas (hacia abajo); una compra menor de $10 suma 1.
 * - 100 puntos = premio a elegir: taza personalizada gratis o $50 de
 *   descuento. Al canjear se descuentan 100 y el extra no se pierde.
 * - Bienvenida: 10 puntos. Vigencia: 12 meses por lote de puntos.
 * - Promo x2 activable desde el panel con fecha de fin.
 * - Hitos celebrados en el camino: 25, 50, 75 y 100 puntos.
 * - La migración desde números grandes divide saldos entre 10 una vez,
 *   sin perder valor.
 */

function addMonths(date, months) {
  const d = new Date(date);
  d.setMonth(d.getMonth() + months);
  return d;
}

function doublePointsActive(settings, now = new Date()) {
  if (!settings.doublePointsUntil) return false;
  const until = new Date(settings.doublePointsUntil);
  if (Number.isNaN(until.getTime())) return false;
  // La fecha de fin cuenta completa: x2 hasta el final de ese día (UTC).
  const end = new Date(until);
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(settings.doublePointsUntil))) {
    end.setUTCHours(23, 59, 59, 999);
  }
  return now.getTime() <= end.getTime();
}

function pointsForAmount(amount, settings, now = new Date()) {
  const pesos = Number(settings.pesosPerPoint) || 10;
  const base = Math.max(1, Math.floor(Number(amount) / pesos));
  return doublePointsActive(settings, now) ? base * 2 : base;
}

function lotExpiry(settings, now = new Date()) {
  return addMonths(now, Number(settings.expiryMonths) || 12).toISOString();
}

function balanceOf(lots, now = new Date()) {
  return lots.reduce((sum, lot) => {
    if (lot.remaining <= 0) return sum;
    if (new Date(lot.expiresAt).getTime() <= now.getTime()) return sum;
    return sum + lot.remaining;
  }, 0);
}

// Descuenta puntos del lote más viejo primero (FIFO: primero vencen,
// primero se gastan). Devuelve los cambios a aplicar por lote.
function planDeduction(lots, amount, now = new Date()) {
  const vivos = lots
    .filter((l) => l.remaining > 0 && new Date(l.expiresAt).getTime() > now.getTime())
    .sort((a, b) => new Date(a.earnedAt) - new Date(b.earnedAt) || a.id - b.id);
  let falta = amount;
  const cambios = [];
  for (const lot of vivos) {
    if (falta <= 0) break;
    const quita = Math.min(lot.remaining, falta);
    cambios.push({ lotId: lot.id, remaining: lot.remaining - quita, quita });
    falta -= quita;
  }
  return falta > 0 ? null : cambios;
}

// Vence lotes caducados de un cliente: los pone en cero y deja evento.
// Devuelve los puntos vencidos en esta pasada (0 si nada venció).
async function expireCustomerLots(store, customerId, now = new Date()) {
  const lots = await store.listLots(customerId);
  let vencidos = 0;
  for (const lot of lots) {
    if (lot.remaining > 0 && new Date(lot.expiresAt).getTime() <= now.getTime()) {
      vencidos += lot.remaining;
      await store.updateLotRemaining(lot.id, 0);
    }
  }
  if (vencidos > 0) {
    await store.addEvent({
      customerId, type: 'expire', delta: -vencidos, actor: null,
      note: `Vencieron ${vencidos} puntos (vigencia cumplida)`,
    });
  }
  return vencidos;
}

async function customerPoints(store, customerId, now = new Date()) {
  await expireCustomerLots(store, customerId, now);
  const lots = await store.listLots(customerId);
  return balanceOf(lots, now);
}

// Migración sellos -> puntos, segura e idempotente: solo toca clientes
// con pointsMigrated en falso, no borra clientes ni historial (las
// columnas stamps/rewards_available quedan como registro histórico).
// Cada sello vale goalPoints/goalStampsAnterior (100/5 = 20); un premio
// ya listo cuenta como meta completa (100 puntos). El lote migrado
// vence a los 12 meses desde la migración.
async function migrateLegacyCustomers(store, settings, now = new Date()) {
  const goalStampsAnterior = Number(settings.goalStamps) > 0
    ? Number(settings.goalStamps) : 5;
  const valorSello = Math.round(
    (Number(settings.goalPoints) || 100) / goalStampsAnterior);
  const customers = await store.listCustomers();
  let migrados = 0;
  for (const c of customers) {
    if (c.pointsMigrated) continue;
    const sellosTotales = (Number(c.stamps) || 0) +
      (Number(c.rewardsAvailable) || 0) * goalStampsAnterior;
    const puntos = sellosTotales * valorSello;
    if (puntos > 0) {
      await store.addLot({
        customerId: c.id, points: puntos, remaining: puntos,
        source: 'migration', eventId: null,
        earnedAt: now.toISOString(), expiresAt: lotExpiry(settings, now),
      });
      await store.addEvent({
        customerId: c.id, type: 'migration', delta: puntos, actor: null,
        note: `Tus ${sellosTotales} sellos ahora son ${puntos} puntos JACI`,
      });
    }
    await store.updateCustomer(c.id, { pointsMigrated: true });
    migrados += 1;
  }
  return migrados;
}

// ------------------------------------------------------------- hitos
// Hitos en el camino al premio (fracciones de la meta): con meta 100
// son 25 / 50 / 75 / 100. Textos celebratorios, sin presión de venta.
const MILESTONES = [
  { fraction: 0.25, icon: '🐝', label: 'Ya eres cliente JACI',
    header: '🐝 ¡Ya eres cliente JACI, {nombre}!',
    body: 'Llegaste a {puntos} puntos. Tu abeja ya va en camino a su premio. 🍯' },
  { fraction: 0.5, icon: '🍯', label: 'Mitad del camino',
    header: '🍯 ¡Mitad del camino, {nombre}!',
    body: 'Ya juntaste {puntos} puntos JACI. ¡Vas muy bien! 🐝' },
  { fraction: 0.75, icon: '⭐', label: 'Ya casi',
    header: '⭐ ¡Ya casi, {nombre}!',
    body: 'Llegaste a {puntos} puntos. Tu premio ya se ve cerquita. 🎁' },
  { fraction: 1, icon: '🎁', label: 'Premio listo',
    header: '🎁 ¡Premio listo, {nombre}!',
    body: 'Completaste {puntos} puntos JACI. Tu premio te espera cuando quieras pasar. 🐝' },
];

function milestonePoints(settings) {
  const goal = Number(settings.goalPoints) || 100;
  return MILESTONES.map((m) => ({ ...m, points: Math.round(goal * m.fraction) }));
}

// Hitos cruzados al subir el saldo de `antes` a `despues`. Cada ciclo de
// meta tiene sus propios hitos: cruzar 25, 125, 225… son ciclos
// 0, 1, 2… del hito 25. Devuelve [{cycle, points, icon, label, header, body}].
function milestonesCrossed(antes, despues, settings) {
  const goal = Number(settings.goalPoints) || 100;
  if (!(despues > antes) || goal <= 0) return [];
  const cruzados = [];
  for (const m of milestonePoints(settings)) {
    // Umbrales absolutos: m.points + ciclo*goal, con el hito de la meta
    // (fraction 1) en (ciclo+1)*goal.
    const primerCiclo = Math.max(0, Math.floor((antes - m.points) / goal));
    for (let cycle = primerCiclo; ; cycle += 1) {
      const umbral = m.points + cycle * goal;
      if (umbral > despues) break;
      if (umbral > antes) cruzados.push({ cycle, ...m });
    }
  }
  return cruzados.sort((a, b) => (a.points + a.cycle * goal) - (b.points + b.cycle * goal));
}

// Migración de regreso a la escala de Javier (scaleVersion 3), segura
// e idempotente: solo corre si settings.scaleVersion < 3.
// - Desde scaleVersion 2 (números grandes: 1 pt/$1, meta 1,000) divide
//   entre 10 lotes, resto, delta y notas del historial y avisos de
//   hito ya mandados. Si un saldo no es múltiplo de 10 se redondea
//   hacia arriba a favor del cliente: nadie pierde valor y un premio
//   listo (1,000) sigue listo (100).
// - Desde scaleVersion 1 o sin marca ya estaba en 1 pt/$10, meta 100:
//   no se divide nada, solo se actualiza la configuración.
// Los textos editados por Javier (premios, cumpleaños, sucursal) se
// conservan: saveSettings mezcla y solo se fuerzan los números de la
// escala ordenada. Los hitos ya alcanzados se marcan sin mandar aviso.
function divide10SinPerder(n) {
  const v = Number(n) || 0;
  if (!v) return 0;
  return Math.sign(v) * Math.ceil(Math.abs(v) / 10);
}

function notaEscalaOriginal(note) {
  if (!note) return note;
  const div = (m, n) => m.replace(n, String(divide10SinPerder(Number(n))));
  return String(note)
    .replace(/= (\d+) puntos/g, div)
    .replace(/bienvenida: (\d+)/g, div)
    .replace(/suma de (\d+) puntos/g, div)
    .replace(/\((\d+) puntos\)/g, div)
    .replace(/Vencieron (\d+) puntos/g, div)
    .replace(/Hito alcanzado: (\d+) puntos/g, div)
    .replace(/tienes (\d+) puntos/g, div)
    .replace(/ahora son (\d+) puntos/g, div)
    .replace(/1 punto por cada \$1(?!\d)/g, '1 punto por cada $10')
    .replace(/1,000/g, '100');
}

function avisoHitoEscalaOriginal(text) {
  if (!text) return text;
  return String(text)
    .replace(/1 punto por cada \$1(?!\d)/g, '1 punto por cada $10')
    .replace(/1,000/g, '100')
    .replace(/\b(250|500|750)\b/g, (m) => String(Number(m) / 10));
}

async function migrateScaleToOriginal(store, settings) {
  const version = Number(settings.scaleVersion) || 1;
  if (version >= 3) return { migrated: false };
  const dividir = version === 2;
  if (dividir) {
    const lots = await store.listLots();
    for (const lot of lots) {
      await store.updateLotPoints(
        lot.id, divide10SinPerder(lot.points),
        divide10SinPerder(lot.remaining));
    }
    const events = await store.listEvents();
    for (const ev of events) {
      if (ev.delta) {
        await store.updateEventDelta(ev.id, divide10SinPerder(ev.delta));
      }
      const nota = notaEscalaOriginal(ev.note);
      if (nota !== ev.note && store.updateEventNote) {
        await store.updateEventNote(ev.id, nota);
      }
    }
    if (store.listNotices && store.updateNotice) {
      for (const n of await store.listNotices()) {
        if (n.kind !== 'milestone') continue;
        const header = avisoHitoEscalaOriginal(n.header);
        const body = avisoHitoEscalaOriginal(n.body);
        if (header !== n.header || body !== n.body) {
          await store.updateNotice(n.id, { header, body });
        }
      }
    }
  }
  const next = {
    pesosPerPoint: 10,
    goalPoints: 100,
    welcomePoints: 10,
    scaleVersion: 3,
  };
  const saved = await store.saveSettings(next);
  if (dividir) {
    // Hitos viejos (250/500/750/1,000) fuera; se marcan los ya
    // alcanzados en la escala nueva sin mandar aviso.
    const customers = await store.listCustomers();
    for (const c of customers) {
      if (store.clearMilestones) await store.clearMilestones(c.id);
      const saldo = balanceOf(await store.listLots(c.id));
      for (const m of milestonesCrossed(0, saldo, saved)) {
        await store.claimMilestone(c.id, m.cycle, m.points);
      }
      if (saldo > 0) {
        await store.addEvent({
          customerId: c.id, type: 'migration', delta: 0, actor: null,
          note: `Tus puntos quedaron en la escala de siempre: tienes ${saldo} puntos JACI (1 punto por cada $10; premio a los 100).`,
        });
      }
    }
  }
  return { migrated: true, divided: dividir, settings: saved };
}

module.exports = {
  addMonths,
  doublePointsActive,
  pointsForAmount,
  lotExpiry,
  balanceOf,
  planDeduction,
  expireCustomerLots,
  customerPoints,
  migrateLegacyCustomers,
  MILESTONES,
  milestonePoints,
  milestonesCrossed,
  migrateScaleToOriginal,
  divide10SinPerder,
};
