'use strict';
/*
 * Capa de datos JaCi Sellos.
 * - Con DATABASE_URL: Postgres (Neon) usando el driver `pg`, unica
 *   dependencia npm. Se carga de forma diferida: sin DATABASE_URL ni
 *   siquiera se requiere el paquete.
 * - Sin DATABASE_URL: almacenamiento en memoria SOLO para pruebas
 *   locales. Los datos se pierden al reiniciar. Produccion exige
 *   DATABASE_URL (ver README).
 */
const crypto = require('node:crypto');

const DEFAULT_SETTINGS = {
  goalStamps: 5,
  rewardText: 'Taza personalizada gratis',
  minPurchase: 150,
  welcomeStamp: true,
  waitHours: 12,
  noticeMonthlyLimit: 4,
  branchName: 'Impresiones y diseños Jaci',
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
  async deleteCustomer(id) {
    this.events = this.events.filter((e) => e.customerId !== id);
    this.recipients = this.recipients.filter((r) => r.customerId !== id);
    return this.customers.delete(id);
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
    const now = new Date();
    return this.notices.filter((n) => {
      const d = new Date(n.createdAt);
      return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
    }).length;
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
    walletSaved: r.wallet_saved,
    isDemo: r.is_demo,
    lastPurchaseStampAt: r.last_purchase_stamp_at
      ? new Date(r.last_purchase_stamp_at).toISOString() : null,
    lastVisitAt: r.last_visit_at ? new Date(r.last_visit_at).toISOString() : null,
    createdAt: new Date(r.created_at).toISOString(),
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
    return { ...DEFAULT_SETTINGS, ...(rows[0] ? rows[0].value : {}) };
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
          wallet_saved, is_demo, last_purchase_stamp_at, last_visit_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [c.id, c.name, c.phone, c.code, c.birthday || null, c.stamps,
       c.rewardsAvailable, Boolean(c.walletSaved), Boolean(c.isDemo),
       c.lastPurchaseStampAt || null, c.lastVisitAt || null]);
    return rowToCustomer(rows[0]);
  }
  async updateCustomer(id, patch) {
    const cols = {
      name: 'name', phone: 'phone', code: 'code', birthday: 'birthday',
      stamps: 'stamps', rewardsAvailable: 'rewards_available',
      walletSaved: 'wallet_saved', isDemo: 'is_demo',
      lastPurchaseStampAt: 'last_purchase_stamp_at',
      lastVisitAt: 'last_visit_at',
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
  async deleteCustomer(id) {
    const { rowCount } = await this.pool.query(
      'DELETE FROM jaci_customers WHERE id = $1', [id]);
    return rowCount > 0;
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
      `INSERT INTO jaci_notices (audience, header, body, actor)
       VALUES ($1,$2,$3,$4) RETURNING *`,
      [n.audience, n.header, n.body, n.actor || null]);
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
      body: r.body, actor: r.actor, recipients: r.recipients,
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
      body: r.body, actor: r.actor,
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
       WHERE date_trunc('month', created_at) = date_trunc('month', now())`);
    return rows[0].n;
  }
}

function createStore() {
  const url = process.env.DATABASE_URL || '';
  if (url) return new PgStore(url);
  console.warn(
    'AVISO: sin DATABASE_URL, JaCi Sellos usa memoria temporal (solo pruebas). ' +
    'Produccion exige DATABASE_URL de Neon.');
  return new MemoryStore();
}

module.exports = { createStore, DEFAULT_SETTINGS, newId };
