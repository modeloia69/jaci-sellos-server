'use strict';
/*
 * JACI Puntos: lógica pura + migración, sin depender del reloj real
 * (todas las funciones reciben `now` para poder probar el vencimiento
 * con reloj simulado).
 *
 * Esquema aprobado por Javier (2026-12-28, números grandes e hitos):
 * - 1 punto por cada $1 MXN, sin mínimo: todo suma (copias también).
 *   Copias de $30 = 30 puntos; playera de $250 = 250 puntos.
 * - 1,000 puntos = premio a elegir: taza personalizada gratis o $50 de
 *   descuento. Al canjear se descuentan 1,000 y el extra no se pierde.
 * - Bienvenida: 100 puntos. Vigencia: 12 meses por lote de puntos.
 * - Promo x2 activable desde el panel con fecha de fin.
 * - Hitos celebrados en el camino: 250, 500, 750 y 1,000 puntos.
 * - Mismo costo que la escala anterior (1 pt/$10, meta 100): solo
 *   cambia la percepción. La migración multiplica saldos x10 una vez.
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
  const pesos = Number(settings.pesosPerPoint) || 1;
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
// Cada sello vale goalPoints/goalStampsAnterior (1000/5 = 200); un premio
// ya listo cuenta como meta completa (1,000 puntos). El lote migrado
// vence a los 12 meses desde la migración.
async function migrateLegacyCustomers(store, settings, now = new Date()) {
  const goalStampsAnterior = Number(settings.goalStamps) > 0
    ? Number(settings.goalStamps) : 5;
  const valorSello = Math.round(
    (Number(settings.goalPoints) || 1000) / goalStampsAnterior);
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
// Hitos en el camino al premio (fracciones de la meta): con meta 1,000
// son 250 / 500 / 750 / 1,000. Textos celebratorios, sin presión de venta.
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
  const goal = Number(settings.goalPoints) || 1000;
  return MILESTONES.map((m) => ({ ...m, points: Math.round(goal * m.fraction) }));
}

// Hitos cruzados al subir el saldo de `antes` a `despues`. Cada ciclo de
// meta tiene sus propios hitos: cruzar 250, 1,250, 2,250… son ciclos
// 0, 1, 2… del hito 250. Devuelve [{cycle, points, icon, label, header, body}].
function milestonesCrossed(antes, despues, settings) {
  const goal = Number(settings.goalPoints) || 1000;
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

// Migración de escala x10 (números grandes), segura e idempotente:
// solo corre si settings.scaleVersion < 2. Multiplica lotes (puntos y
// resto), el delta histórico de eventos y la configuración
// (pesos/punto se divide entre 10: $10 -> $1; meta y bienvenida x10).
// Nadie pierde valor y un premio listo sigue listo. Los hitos ya
// alcanzados se marcan sin mandar aviso, para no celebrar de golpe
// todo lo anterior al desplegar.
async function migrateScaleX10(store, settings) {
  if (Number(settings.scaleVersion) >= 2) return { migrated: false };
  const lots = await store.listLots();
  for (const lot of lots) {
    await store.updateLotPoints(lot.id, lot.points * 10, lot.remaining * 10);
  }
  const events = await store.listEvents();
  for (const ev of events) {
    if (ev.delta) await store.updateEventDelta(ev.id, ev.delta * 10);
  }
  const next = {
    pesosPerPoint: (Number(settings.pesosPerPoint) || 10) / 10,
    goalPoints: (Number(settings.goalPoints) || 100) * 10,
    welcomePoints: (Number(settings.welcomePoints) || 0) * 10,
    scaleVersion: 2,
  };
  const saved = await store.saveSettings(next);
  // Marcar hitos ya alcanzados (sin aviso) en el ciclo vigente.
  const customers = await store.listCustomers();
  for (const c of customers) {
    const saldo = balanceOf(await store.listLots(c.id));
    for (const m of milestonesCrossed(0, saldo, saved)) {
      await store.claimMilestone(c.id, m.cycle, m.points);
    }
    if (saldo > 0) {
      await store.addEvent({
        customerId: c.id, type: 'migration', delta: 0, actor: null,
        note: `Tus puntos ahora se cuentan en grande: tienes ${saldo} puntos JACI`,
      });
    }
  }
  return { migrated: true, settings: saved };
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
  migrateScaleX10,
};
