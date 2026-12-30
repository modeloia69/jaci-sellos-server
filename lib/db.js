'use strict';
/*
 * Capa de datos JACI Puntos (antes JACI Sellos).
 * - Con DATABASE_URL: Postgres (Neon) usando el driver `pg`, unica
 *   dependencia npm. Se carga de forma diferida: sin DATABASE_URL ni
 *   siquiera se requiere el paquete.
 * - Sin DATABASE_URL: almacenamiento en memoria SOLO para pruebas
 *   locales. Los datos se pierden al reiniciar. Produccion exige
 *   DATABASE_URL (ver README).
 */
const crypto = require('node:crypto');
const birthdays = require('./birthdays');

// JACI Puntos, escala ordenada por Javier el 2026-12-28: 1 punto por
// cada $10, meta 100, bienvenida 10. goalStamps queda solo como
// referencia histórica para migrar sellos anteriores (5 sellos = 100
// puntos). scaleVersion 3 = escala actual; una BD en scaleVersion 2
// (números grandes) se divide entre 10 una sola vez al arrancar.
const DEFAULT_SETTINGS = {
  pesosPerPoint: 10,
  goalPoints: 100,
  rewardText: 'Taza personalizada gratis',
  discountText: '$50 de descuento',
  welcomePoints: 10,
  scaleVersion: 3,
  expiryMonths: 12,
  doublePointsUntil: null,
  goalStamps: 5,
  noticeMonthlyLimit: 4,
  // Felicitación automática de cumpleaños (sin venta; ver birthdays.js).
  birthdayGreetingsEnabled: true,
  birthdayHeader: birthdays.DEFAULT_HEADER,
  birthdayBody: birthdays.DEFAULT_BODY,
  branchName: 'Impresiones y diseños JACI',
};

function newId() {
  return crypto.randomUUID();
}

// ---------------------------------------------------------------- memoria
class MemoryStore {
  constructor() {
    this.kind = 'memory';
    this.settings = { ...DEFAULT_SETTINGS };
    this.customers = new Map();
    this.events = [];
    this.team = [];
    this.notices = [];
    this.recipients = [];
    this.lots = [];
    this.birthdayGreetings = [];
    this.milestones = [];
    this.audit = [];
    this.seq = 1;
  }
  async init() {}
  async getSettings() { return { ...this.settings }; }
  async saveSettings(s) { this.settings = { ...this.settings, ...s }; return this.getSettings(); }
  async createCustomer(c) { this.customers.set(c.id, { ...c }); return { ...c }; }
  async updateCustomer(id, patch) {
    const c = this.customers.get(id);
    if (!c) return null;
    Object.assign(c, patch);
    return { ...c };
  }
  async getCustomer(id) {
    const c = this.customers.get(id);
    return c ? { ...c } : null;
  }
  async getCustomerByPhone(phone) {
    for (const c of this.customers.values()) if (c.phone === phone) return { ...c };
    return null;
  }
  async getCustomerByCode(code) {
    for (const c of this.customers.values()) if (c.code === code) return { ...c };
    return null;
  }
  async listCustomers() {
    return [...this.customers.values()]
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .map((c) => ({ ...c }));
  }
  async deleteCustomer(id, auditEntry) {
    if (!this.customers.has(id)) return false;
    // Avisos solo de este cliente se borran; los compartidos quedan
    // para los demás, sin este destinatario.
    const soleNoticeIds = new Set(this.recipients
      .filter((r) => r.customerId === id)
      .map((r) => r.noticeId)
      .filter((noticeId) => !this.recipients.some(
        (r) => r.noticeId === noticeId && r.customerId !== id)));
    this.notices = this.notices.filter((n) => !soleNoticeIds.has(n.id));
    this.lots = this.lots.filter((l) => l.customerId !== id);
    this.events = this.events.filter((e) => e.customerId !== id);
    this.recipients = this.recipients.filter((r) => r.customerId !== id);
    this.birthdayGreetings = this.birthdayGreetings.filter((g) => g.customerId !== id);
    this.milestones = this.milestones.filter((m) => m.customerId !== id);
    const deleted = this.customers.delete(id);
    if (deleted && auditEntry) {
      this.audit.push({ id: this.seq++, createdAt: new Date().toISOString(), ...auditEntry });
    }
    return deleted;
  }
  async listAudit() {
    return [...this.audit].sort((a, b) => b.id - a.id).map((a) => ({ ...a }));
  }
  async addLot(l) {
    const lot = { id: this.seq++, ...l };
    this.lots.push(lot);
    return { ...lot };
  }
  async listLots(customerId) {
    return this.lots
      .filter((l) => !customerId || l.customerId === customerId)
      .sort((a, b) => a.id - b.id)
      .map((l) => ({ ...l }));
  }
  async updateLotRemaining(id, remaining) {
    const lot = this.lots.find((l) => l.id === Number(id));
    if (!lot) return null;
    lot.remaining = remaining;
    return { ...lot };
  }
  async updateLotPoints(id, points, remaining) {
    const lot = this.lots.find((l) => l.id === Number(id));
    if (!lot) return null;
    lot.points = points; lot.remaining = remaining;
    return { ...lot };
  }
  async updateEventDelta(id, delta) {
    const ev = this.events.find((e) => e.id === Number(id));
    if (!ev) return null;
    ev.delta = delta;
    return { ...ev };
  }
  async updateEventNote(id, note) {
    const ev = this.events.find((e) => e.id === Number(id));
    if (!ev) return null;
    ev.note = note;
    return { ...ev };
  }
  async updateNotice(id, patch) {
    const n = this.notices.find((x) => x.id === Number(id));
    if (!n) return null;
    if (patch.header !== undefined) n.header = patch.header;
    if (patch.body !== undefined) n.body = patch.body;
    return { ...n };
  }
  async addEvent(e) {
    const ev = { id: this.seq++, createdAt: new Date().toISOString(), ...e };
    this.events.push(ev);
    return { ...ev };
  }
  async listEvents(customerId) {
    return this.events
      .filter((e) => !customerId || e.customerId === customerId)
      .sort((a, b) => b.id - a.id)
      .map((e) => ({ ...e }));
  }
  async listTeam() { return this.team.map((t) => ({ ...t })); }
  async addTeam(t) {
    const member = { id: this.seq++, createdAt: new Date().toISOString(), active: true, ...t };
    this.team.push(member);
    return { ...member };
  }
  async updateTeam(id, patch) {
    const t = this.team.find((x) => x.id === Number(id));
    if (!t) return null;
    Object.assign(t, patch);
    return { ...t };
  }
  async addNotice(n, customerIds) {
    const notice = { id: this.seq++, createdAt: new Date().toISOString(), ...n };
    this.notices.push(notice);
    for (const customerId of customerIds) {
      this.recipients.push({ noticeId: notice.id, customerId, readAt: null });
    }
    return { ...notice };
  }
  async listNotices() {
    return [...this.notices].sort((a, b) => b.id - a.id).map((n) => ({
      ...n,
      recipients: this.recipients.filter((r) => r.noticeId === n.id).length,
    }));
  }
  async noticesForCustomer(customerId) {
    const mine = this.recipients.filter((r) => r.customerId === customerId);
    return mine
      .map((r) => {
        const n = this.notices.find((x) => x.id === r.noticeId);
        return n ? { ...n, readAt: r.readAt } : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.id - a.id);
  }
  async markNoticesRead(customerId) {
    const now = new Date().toISOString();
    for (const r of this.recipients) {
      if (r.customerId === customerId && !r.readAt) r.readAt = now;
    }
  }
  async countNoticesThisMonth() {
    // Solo avisos de promo: las felicitaciones automáticas no cuentan
    // contra el límite mensual.
    const now = new Date();
    return this.notices.filter((n) => {
      if (n.automatic) return false;
      const d = new Date(n.createdAt);
      return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
    }).length;
  }
  // Marca idempotente: true solo la primera vez por cliente y año.
  async claimBirthdayGreeting(customerId, year) {
    if (this.birthdayGreetings.some(
      (g) => g.customerId === customerId && g.year === year)) return false;
    this.birthdayGreetings.push({
      customerId, year, noticeId: null, sentAt: new Date().toISOString(),
    });
    return true;
  }
  async setBirthdayGreetingNotice(customerId, year, noticeId) {
    const g = this.birthdayGreetings.find(
      (x) => x.customerId === customerId && x.year === year);
    if (g) g.noticeId = noticeId;
  }
  // Marca idempotente: true solo la primera vez por cliente, ciclo e hito.
  async claimMilestone(customerId, cycle, milestone) {
    if (this.milestones.some((m) => m.customerId === customerId &&
      m.cycle === cycle && m.milestone === milestone)) return false;
    this.milestones.push({
      customerId, cycle, milestone, noticeId: null,
      sentAt: new Date().toISOString(),
    });
    return true;
  }
  async setMilestoneNotice(customerId, cycle, milestone, noticeId) {
    const m = this.milestones.find((x) => x.customerId === customerId &&
      x.cycle === cycle && x.milestone === milestone);
    if (m) m.noticeId = noticeId;
  }
  // Al canjear se libera el ciclo canjeado: el siguiente ciclo celebra
  // sus hitos de nuevo.
  async clearMilestonesCycle(customerId, cycle) {
    this.milestones = this.milestones.filter(
      (m) => !(m.customerId === customerId && m.cycle === cycle));
  }
  async clearMilestones(customerId) {
    this.milestones = this.milestones.filter((m) => m.customerId !== customerId);
  }
}

// ---------------------------------------------------------------- Postgres
const SCHEMA = `
CREATE TABLE IF NOT EXISTS jaci_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS jaci_customers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  code TEXT NOT NULL UNIQUE,
  birthday DATE,
  stamps INTEGER NOT NULL DEFAULT 0,
  rewards_available INTEGER NOT NULL DEFAULT 0,
  wallet_saved BOOLEAN NOT NULL DEFAULT FALSE,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  last_purchase_stamp_at TIMESTAMPTZ,
  last_visit_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS jaci_events (
  id BIGSERIAL PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES jaci_customers(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  delta INTEGER NOT NULL DEFAULT 0,
  actor TEXT,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS jaci_team (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS jaci_notices (
  id BIGSERIAL PRIMARY KEY,
  audience TEXT NOT NULL,
  header TEXT NOT NULL,
  body TEXT NOT NULL,
  actor TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS jaci_point_lots (
  id BIGSERIAL PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES jaci_customers(id) ON DELETE CASCADE,
  points INTEGER NOT NULL,
  remaining INTEGER NOT NULL,
  source TEXT NOT NULL,
  event_id BIGINT,
  earned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);
ALTER TABLE jaci_customers
  ADD COLUMN IF NOT EXISTS points_migrated BOOLEAN NOT NULL DEFAULT FALSE;
-- PIN de 4 dígitos del cliente (hash scrypt+salt, nunca en claro) y
-- bloqueo temporal por intentos fallidos.
ALTER TABLE jaci_customers
  ADD COLUMN IF NOT EXISTS pin_hash TEXT;
ALTER TABLE jaci_customers
  ADD COLUMN IF NOT EXISTS pin_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jaci_customers
  ADD COLUMN IF NOT EXISTS pin_locked_until TIMESTAMPTZ;
-- Versión del PIN: al cambiarlo sube y las sesiones anteriores dejan
-- de servir.
ALTER TABLE jaci_customers
  ADD COLUMN IF NOT EXISTS pin_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jaci_notices
  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'promo';
ALTER TABLE jaci_notices
  ADD COLUMN IF NOT EXISTS automatic BOOLEAN NOT NULL DEFAULT FALSE;
-- Una felicitación por cliente y año: la llave primaria es el candado
-- idempotente aunque el cron y la revisión oportunista corran a la vez.
CREATE TABLE IF NOT EXISTS jaci_birthday_greetings (
  customer_id TEXT NOT NULL REFERENCES jaci_customers(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  notice_id BIGINT REFERENCES jaci_notices(id) ON DELETE SET NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, year)
);
-- Un aviso por hito y ciclo: la llave primaria es el candado
-- idempotente. Al canjear se borra el ciclo canjeado para que el
-- siguiente ciclo celebre sus hitos otra vez.
CREATE TABLE IF NOT EXISTS jaci_milestones (
  customer_id TEXT NOT NULL REFERENCES jaci_customers(id) ON DELETE CASCADE,
  cycle INTEGER NOT NULL,
  milestone INTEGER NOT NULL,
  notice_id BIGINT REFERENCES jaci_notices(id) ON DELETE SET NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, cycle, milestone)
);
CREATE TABLE IF NOT EXISTS jaci_audit_log (
  id BIGSERIAL PRIMARY KEY,
  action TEXT NOT NULL,
  actor TEXT,
  customer_ref TEXT,
  points_deleted INTEGER NOT NULL DEFAULT 0,
  wallet_saved BOOLEAN NOT NULL DEFAULT FALSE,
  wallet_inactive BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS jaci_notice_recipients (
  notice_id BIGINT NOT NULL REFERENCES jaci_notices(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES jaci_customers(id) ON DELETE CASCADE,
  read_at TIMESTAMPTZ,
  PRIMARY KEY (notice_id, customer_id)
);
`;

function rowToCustomer(r) {
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    phone: r.phone,
    code: r.code,
    birthday: r.birthday ? new Date(r.birthday).toISOString().slice(0, 10) : null,
    stamps: r.stamps,
    rewardsAvailable: r.rewards_available,
    pointsMigrated: Boolean(r.points_migrated),
    pinHash: r.pin_hash || null,
    pinAttempts: r.pin_attempts || 0,
    pinLockedUntil: r.pin_locked_until
      ? new Date(r.pin_locked_until).toISOString() : null,
    pinVersion: r.pin_version || 0,
    walletSaved: r.wallet_saved,
    isDemo: r.is_demo,
    lastPurchaseStampAt: r.last_purchase_stamp_at
      ? new Date(r.last_purchase_stamp_at).toISOString() : null,
    lastVisitAt: r.last_visit_at ? new Date(r.last_visit_at).toISOString() : null,
    createdAt: new Date(r.created_at).toISOString(),
  };
}
function rowToLot(r) {
  return {
    id: Number(r.id), customerId: r.customer_id,
    points: r.points, remaining: r.remaining, source: r.source,
    eventId: r.event_id ? Number(r.event_id) : null,
    earnedAt: new Date(r.earned_at).toISOString(),
    expiresAt: new Date(r.expires_at).toISOString(),
  };
}
function rowToEvent(r) {
  return {
    id: Number(r.id), customerId: r.customer_id, type: r.type,
    delta: r.delta, actor: r.actor, note: r.note,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

class PgStore {
  constructor(connectionString) {
    this.kind = 'postgres';
    const { Pool } = require('pg');
    this.pool = new Pool({
      connectionString,
      ssl: /sslmode=require|neon\.tech/.test(connectionString)
        ? { rejectUnauthorized: false } : undefined,
      max: 5,
    });
  }
  async init() { await this.pool.query(SCHEMA); }
  async getSettings() {
    const { rows } = await this.pool.query(
      "SELECT value FROM jaci_settings WHERE key = 'program'");
    const stored = rows[0] ? rows[0].value : null;
    const merged = { ...DEFAULT_SETTINGS, ...(stored || {}) };
    // Una configuración guardada sin scaleVersion es de la escala
    // original (1 pt/$10, meta 100): se marca 1 y al arrancar solo se
    // actualiza la marca de versión, sin dividir saldos.
    if (stored && stored.scaleVersion === undefined) merged.scaleVersion = 1;
    return merged;
  }
  async saveSettings(s) {
    const merged = { ...(await this.getSettings()), ...s };
    await this.pool.query(
      `INSERT INTO jaci_settings (key, value) VALUES ('program', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify(merged)]);
    return merged;
  }
  async createCustomer(c) {
    const { rows } = await this.pool.query(
      `INSERT INTO jaci_customers
         (id, name, phone, code, birthday, stamps, rewards_available,
          wallet_saved, is_demo, last_purchase_stamp_at, last_visit_at,
          points_migrated, pin_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [c.id, c.name, c.phone, c.code, c.birthday || null, c.stamps || 0,
       c.rewardsAvailable || 0, Boolean(c.walletSaved), Boolean(c.isDemo),
       c.lastPurchaseStampAt || null, c.lastVisitAt || null,
       c.pointsMigrated !== false, c.pinHash || null]);
    return rowToCustomer(rows[0]);
  }
  async updateCustomer(id, patch) {
    const cols = {
      name: 'name', phone: 'phone', code: 'code', birthday: 'birthday',
      stamps: 'stamps', rewardsAvailable: 'rewards_available',
      walletSaved: 'wallet_saved', isDemo: 'is_demo',
      lastPurchaseStampAt: 'last_purchase_stamp_at',
      lastVisitAt: 'last_visit_at',
      pointsMigrated: 'points_migrated',
      pinHash: 'pin_hash', pinAttempts: 'pin_attempts',
      pinLockedUntil: 'pin_locked_until', pinVersion: 'pin_version',
    };
    const sets = [];
    const vals = [];
    for (const [key, col] of Object.entries(cols)) {
      if (patch[key] !== undefined) {
        vals.push(patch[key]);
        sets.push(`${col} = $${vals.length}`);
      }
    }
    if (!sets.length) return this.getCustomer(id);
    vals.push(id);
    const { rows } = await this.pool.query(
      `UPDATE jaci_customers SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING *`,
      vals);
    return rowToCustomer(rows[0]);
  }
  async getCustomer(id) {
    const { rows } = await this.pool.query(
      'SELECT * FROM jaci_customers WHERE id = $1', [id]);
    return rowToCustomer(rows[0]);
  }
  async getCustomerByPhone(phone) {
    const { rows } = await this.pool.query(
      'SELECT * FROM jaci_customers WHERE phone = $1', [phone]);
    return rowToCustomer(rows[0]);
  }
  async getCustomerByCode(code) {
    const { rows } = await this.pool.query(
      'SELECT * FROM jaci_customers WHERE code = $1', [code]);
    return rowToCustomer(rows[0]);
  }
  async listCustomers() {
    const { rows } = await this.pool.query(
      'SELECT * FROM jaci_customers ORDER BY created_at DESC');
    return rows.map(rowToCustomer);
  }
  async deleteCustomer(id, auditEntry) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Avisos solo de este cliente; los compartidos quedan para otros.
      await client.query(
        `DELETE FROM jaci_notices n
         WHERE EXISTS (SELECT 1 FROM jaci_notice_recipients r
                       WHERE r.notice_id = n.id AND r.customer_id = $1)
           AND NOT EXISTS (SELECT 1 FROM jaci_notice_recipients r
                           WHERE r.notice_id = n.id AND r.customer_id <> $1)`,
        [id]);
      // Lotes, historial, destinatarios, cumpleaños e hitos caen por
      // ON DELETE CASCADE. La sesión del cliente deja de servir porque
      // requireCustomer ya no encuentra al cliente.
      const { rowCount } = await client.query(
        'DELETE FROM jaci_customers WHERE id = $1', [id]);
      if (rowCount > 0 && auditEntry) {
        await client.query(
          `INSERT INTO jaci_audit_log
             (action, actor, customer_ref, points_deleted, wallet_saved, wallet_inactive)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [auditEntry.action, auditEntry.actor || null,
           auditEntry.customerRef || null, auditEntry.pointsDeleted || 0,
           Boolean(auditEntry.walletSaved), Boolean(auditEntry.walletInactive)]);
      }
      await client.query('COMMIT');
      return rowCount > 0;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
  async listAudit() {
    const { rows } = await this.pool.query(
      'SELECT * FROM jaci_audit_log ORDER BY id DESC LIMIT 200');
    return rows.map((r) => ({
      id: Number(r.id), action: r.action, actor: r.actor,
      customerRef: r.customer_ref, pointsDeleted: r.points_deleted,
      walletSaved: Boolean(r.wallet_saved),
      walletInactive: Boolean(r.wallet_inactive),
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }
  async addLot(l) {
    const { rows } = await this.pool.query(
      `INSERT INTO jaci_point_lots
         (customer_id, points, remaining, source, event_id, earned_at, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [l.customerId, l.points, l.remaining, l.source, l.eventId || null,
       l.earnedAt, l.expiresAt]);
    return rowToLot(rows[0]);
  }
  async listLots(customerId) {
    const { rows } = customerId
      ? await this.pool.query(
          'SELECT * FROM jaci_point_lots WHERE customer_id = $1 ORDER BY id',
          [customerId])
      : await this.pool.query('SELECT * FROM jaci_point_lots ORDER BY id');
    return rows.map(rowToLot);
  }
  async updateLotRemaining(id, remaining) {
    const { rows } = await this.pool.query(
      'UPDATE jaci_point_lots SET remaining = $1 WHERE id = $2 RETURNING *',
      [remaining, id]);
    return rows[0] ? rowToLot(rows[0]) : null;
  }
  async updateLotPoints(id, points, remaining) {
    const { rows } = await this.pool.query(
      'UPDATE jaci_point_lots SET points = $1, remaining = $2 WHERE id = $3 RETURNING *',
      [points, remaining, id]);
    return rows[0] ? rowToLot(rows[0]) : null;
  }
  async updateEventDelta(id, delta) {
    const { rows } = await this.pool.query(
      'UPDATE jaci_events SET delta = $1 WHERE id = $2 RETURNING *',
      [delta, id]);
    return rows[0] ? rowToEvent(rows[0]) : null;
  }
  async updateEventNote(id, note) {
    const { rows } = await this.pool.query(
      'UPDATE jaci_events SET note = $1 WHERE id = $2 RETURNING *',
      [note, id]);
    return rows[0] ? rowToEvent(rows[0]) : null;
  }
  async updateNotice(id, patch) {
    const { rows } = await this.pool.query(
      `UPDATE jaci_notices
       SET header = COALESCE($1, header), body = COALESCE($2, body)
       WHERE id = $3 RETURNING *`,
      [patch.header ?? null, patch.body ?? null, id]);
    const r = rows[0];
    return r ? {
      id: Number(r.id), audience: r.audience, header: r.header,
      body: r.body, actor: r.actor, kind: r.kind || 'promo',
      automatic: Boolean(r.automatic),
      createdAt: new Date(r.created_at).toISOString(),
    } : null;
  }
  async addEvent(e) {
    const { rows } = await this.pool.query(
      `INSERT INTO jaci_events (customer_id, type, delta, actor, note)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [e.customerId, e.type, e.delta || 0, e.actor || null, e.note || null]);
    return rowToEvent(rows[0]);
  }
  async listEvents(customerId) {
    const { rows } = customerId
      ? await this.pool.query(
          'SELECT * FROM jaci_events WHERE customer_id = $1 ORDER BY id DESC',
          [customerId])
      : await this.pool.query('SELECT * FROM jaci_events ORDER BY id DESC');
    return rows.map(rowToEvent);
  }
  async listTeam() {
    const { rows } = await this.pool.query(
      'SELECT * FROM jaci_team ORDER BY id');
    return rows.map((r) => ({
      id: Number(r.id), name: r.name, pinHash: r.pin_hash,
      active: r.active, createdAt: new Date(r.created_at).toISOString(),
    }));
  }
  async addTeam(t) {
    const { rows } = await this.pool.query(
      'INSERT INTO jaci_team (name, pin_hash) VALUES ($1,$2) RETURNING *',
      [t.name, t.pinHash]);
    const r = rows[0];
    return { id: Number(r.id), name: r.name, pinHash: r.pin_hash, active: r.active };
  }
  async updateTeam(id, patch) {
    const sets = [];
    const vals = [];
    if (patch.active !== undefined) { vals.push(patch.active); sets.push(`active = $${vals.length}`); }
    if (patch.name !== undefined) { vals.push(patch.name); sets.push(`name = $${vals.length}`); }
    if (patch.pinHash !== undefined) { vals.push(patch.pinHash); sets.push(`pin_hash = $${vals.length}`); }
    if (!sets.length) return null;
    vals.push(id);
    const { rows } = await this.pool.query(
      `UPDATE jaci_team SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING *`, vals);
    const r = rows[0];
    return r ? { id: Number(r.id), name: r.name, pinHash: r.pin_hash, active: r.active } : null;
  }
  async addNotice(n, customerIds) {
    const { rows } = await this.pool.query(
      `INSERT INTO jaci_notices (audience, header, body, actor, kind, automatic)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [n.audience, n.header, n.body, n.actor || null,
       n.kind || 'promo', Boolean(n.automatic)]);
    const notice = rows[0];
    for (const customerId of customerIds) {
      await this.pool.query(
        `INSERT INTO jaci_notice_recipients (notice_id, customer_id)
         VALUES ($1,$2) ON CONFLICT DO NOTHING`,
        [notice.id, customerId]);
    }
    return {
      id: Number(notice.id), audience: notice.audience,
      header: notice.header, body: notice.body, actor: notice.actor,
      kind: notice.kind || 'promo', automatic: Boolean(notice.automatic),
      createdAt: new Date(notice.created_at).toISOString(),
    };
  }
  async listNotices() {
    const { rows } = await this.pool.query(
      `SELECT n.*, COUNT(r.customer_id)::int AS recipients
       FROM jaci_notices n
       LEFT JOIN jaci_notice_recipients r ON r.notice_id = n.id
       GROUP BY n.id ORDER BY n.id DESC`);
    return rows.map((r) => ({
      id: Number(r.id), audience: r.audience, header: r.header,
      body: r.body, actor: r.actor, kind: r.kind || 'promo',
      automatic: Boolean(r.automatic), recipients: r.recipients,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }
  async noticesForCustomer(customerId) {
    const { rows } = await this.pool.query(
      `SELECT n.*, r.read_at FROM jaci_notice_recipients r
       JOIN jaci_notices n ON n.id = r.notice_id
       WHERE r.customer_id = $1 ORDER BY n.id DESC`, [customerId]);
    return rows.map((r) => ({
      id: Number(r.id), audience: r.audience, header: r.header,
      body: r.body, actor: r.actor, kind: r.kind || 'promo',
      automatic: Boolean(r.automatic),
      readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }
  async markNoticesRead(customerId) {
    await this.pool.query(
      `UPDATE jaci_notice_recipients SET read_at = now()
       WHERE customer_id = $1 AND read_at IS NULL`, [customerId]);
  }
  async countNoticesThisMonth() {
    const { rows } = await this.pool.query(
      `SELECT COUNT(*)::int AS n FROM jaci_notices
       WHERE automatic = FALSE
         AND date_trunc('month', created_at) = date_trunc('month', now())`);
    return rows[0].n;
  }
  async claimBirthdayGreeting(customerId, year) {
    const { rowCount } = await this.pool.query(
      `INSERT INTO jaci_birthday_greetings (customer_id, year)
       VALUES ($1,$2) ON CONFLICT (customer_id, year) DO NOTHING`,
      [customerId, year]);
    return rowCount > 0;
  }
  async setBirthdayGreetingNotice(customerId, year, noticeId) {
    await this.pool.query(
      `UPDATE jaci_birthday_greetings SET notice_id = $1
       WHERE customer_id = $2 AND year = $3`,
      [noticeId, customerId, year]);
  }
  async claimMilestone(customerId, cycle, milestone) {
    const { rowCount } = await this.pool.query(
      `INSERT INTO jaci_milestones (customer_id, cycle, milestone)
       VALUES ($1,$2,$3) ON CONFLICT (customer_id, cycle, milestone) DO NOTHING`,
      [customerId, cycle, milestone]);
    return rowCount > 0;
  }
  async setMilestoneNotice(customerId, cycle, milestone, noticeId) {
    await this.pool.query(
      `UPDATE jaci_milestones SET notice_id = $1
       WHERE customer_id = $2 AND cycle = $3 AND milestone = $4`,
      [noticeId, customerId, cycle, milestone]);
  }
  async clearMilestonesCycle(customerId, cycle) {
    await this.pool.query(
      'DELETE FROM jaci_milestones WHERE customer_id = $1 AND cycle = $2',
      [customerId, cycle]);
  }
  async clearMilestones(customerId) {
    await this.pool.query(
      'DELETE FROM jaci_milestones WHERE customer_id = $1', [customerId]);
  }
}

function createStore() {
  const url = process.env.DATABASE_URL || '';
  if (url) return new PgStore(url);
  console.warn(
    'AVISO: sin DATABASE_URL, JACI Puntos usa memoria temporal (solo pruebas). ' +
    'Produccion exige DATABASE_URL de Neon.');
  return new MemoryStore();
}

module.exports = { createStore, DEFAULT_SETTINGS, newId, MemoryStore, PgStore };
