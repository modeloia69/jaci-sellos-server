'use strict';
/*
 * JaCi Puntos: lógica pura + migración, sin depender del reloj real
 * (todas las funciones reciben `now` para poder probar el vencimiento
 * con reloj simulado).
 *
 * Esquema aprobado por Javier (2026-12-28):
 * - 1 punto por cada $10 MXN, sin mínimo: todo suma (copias también).
 *   Redondeo: piso a cada $10 completos, con mínimo 1 punto por compra
 *   registrada (una copia de $5 suma 1; $30 suma 3; $250 suma 25).
 * - 100 puntos = premio a elegir: taza personalizada gratis o $50 de
 *   descuento. Al canjear se descuentan 100 y el extra no se pierde.
 * - Bienvenida: 10 puntos. Vigencia: 12 meses por lote de puntos.
 * - Promo x2 activable desde el panel con fecha de fin.
 * - Migración: cada sello anterior vale 20 puntos (5 sellos = 100).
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
        note: `Tus ${sellosTotales} sellos ahora son ${puntos} puntos JaCi`,
      });
    }
    await store.updateCustomer(c.id, { pointsMigrated: true });
    migrados += 1;
  }
  return migrados;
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
};
