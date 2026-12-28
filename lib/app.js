'use strict';
/*
 * JaCi Sellos: dos interfaces separadas sobre el mismo servidor.
 * - Cliente en `/` (public/cliente.html): registro, su tarjeta,
 *   reingreso y botón Google Wallet. Nada del panel.
 * - Panel en `/panel` (public/panel.html): acceso con PIN de equipo.
 * La lógica de Google Wallet se reutiliza de server.js (upsertObject,
 * addMessage, saveUrlFor) sin exponer secreto alguno al navegador.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createStore, newId } = require('./db');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SESSION_SECRET = process.env.JACI_SESSION_SECRET ||
  process.env.JACI_SHARED_SECRET ||
  crypto.randomBytes(32).toString('hex');
if (!process.env.JACI_SESSION_SECRET && !process.env.JACI_SHARED_SECRET) {
  console.warn('AVISO: sin JACI_SESSION_SECRET/JACI_SHARED_SECRET las sesiones ' +
    'se cierran al reiniciar el servidor.');
}
const SETUP_CODE = process.env.JACI_SETUP_CODE || '';
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sin 0/O/1/I/L

// ------------------------------------------------------------ utilidades
function sendJson(res, status, obj) {
  const data = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
  });
  res.end(data);
}
function sendFile(res, file, type) {
  const data = fs.readFileSync(path.join(PUBLIC_DIR, file));
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': data.length,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  });
  res.end(data);
}
function httpError(status, message, code) {
  const e = new Error(message);
  e.status = status; e.code = code || 'error';
  return e;
}
function normalizePhone(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('52')) digits = digits.slice(2);
  if (digits.length === 13 && digits.startsWith('521')) digits = digits.slice(3);
  return digits;
}
function newCustomerCode() {
  let suffix = '';
  const bytes = crypto.randomBytes(6);
  for (const b of bytes) suffix += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return `JACI-${suffix}`;
}
function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}
function verifyPin(pin, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const expected = Buffer.from(parts[2], 'hex');
  const actual = crypto.scryptSync(String(pin), parts[1], 64);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
function validPin(pin) {
  return /^\d{4,8}$/.test(String(pin || ''));
}

// Sesiones: cookie firmada HMAC, sin estado en servidor.
function signSession(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}
function readSession(req, cookieName) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name !== cookieName) continue;
    const value = rest.join('=');
    const [body, sig] = value.split('.');
    if (!body || !sig) return null;
    const expected = crypto.createHmac('sha256', SESSION_SECRET)
      .update(body).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
      return payload;
    } catch { return null; }
  }
  return null;
}
function setCookie(res, name, value, maxAgeSeconds) {
  const secure = process.env.NODE_ENV === 'production' ||
    process.env.RENDER === 'true' ? '; Secure' : '';
  res.setHeader('Set-Cookie',
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`);
}

// Rate limit básico en memoria por IP + ruta.
const rateBuckets = new Map();
function rateLimit(req, key, max, windowMs) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '?')
    .toString().split(',')[0].trim();
  const bucketKey = `${key}:${ip}`;
  const now = Date.now();
  const bucket = (rateBuckets.get(bucketKey) || []).filter((t) => now - t < windowMs);
  if (bucket.length >= max) {
    throw httpError(429, 'Demasiados intentos. Espera unos minutos e inténtalo otra vez.', 'rate_limited');
  }
  bucket.push(now);
  rateBuckets.set(bucketKey, bucket);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 64 * 1024) {
        reject(httpError(413, 'Cuerpo demasiado grande', 'body_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(httpError(400, 'JSON inválido', 'invalid_json')); }
    });
    req.on('error', reject);
  });
}

// ------------------------------------------------------------------ app
function createApp(wallet) {
  const store = createStore();
  let initPromise = null;
  function ensureInit() {
    if (!initPromise) initPromise = store.init();
    return initPromise;
  }

  function publicCustomer(c, notices) {
    return {
      id: c.id, name: c.name, phone: c.phone, code: c.code,
      birthday: c.birthday || null, stamps: c.stamps,
      rewardsAvailable: c.rewardsAvailable, walletSaved: Boolean(c.walletSaved),
      isDemo: Boolean(c.isDemo), createdAt: c.createdAt,
      lastPurchaseStampAt: c.lastPurchaseStampAt || null,
      lastVisitAt: c.lastVisitAt || null,
      ...(notices ? { notices } : {}),
    };
  }

  // Aplica sellos con premio guardable: al llegar a la meta suma un
  // premio disponible y sigue juntando desde cero.
  function applyStamps(customer, delta, goal) {
    let stamps = customer.stamps + delta;
    let rewards = customer.rewardsAvailable;
    while (stamps >= goal) { stamps -= goal; rewards += 1; }
    while (stamps < 0 && rewards > 0) { stamps += goal; rewards -= 1; }
    if (stamps < 0) stamps = 0;
    return { stamps, rewardsAvailable: rewards };
  }

  async function walletSync(customer, settings) {
    // Sin bloquear el flujo si Google falla: se registra y sigue.
    try {
      await wallet.upsertObject({
        customerId: customer.id,
        name: customer.name,
        code: customer.code,
        stamps: customer.rewardsAvailable > 0 && customer.stamps === 0
          ? settings.goalStamps : customer.stamps,
        goalStamps: settings.goalStamps,
        rewardText: customer.rewardsAvailable > 0
          ? `¡Premio listo para canjear en JaCi! ${settings.rewardText}`
          : `${settings.rewardText} a los ${settings.goalStamps} sellos`,
      });
    } catch (err) {
      console.error(`Wallet sync (${err.code || 'error'}): ${err.message}`);
    }
  }

  async function requirePanel(req) {
    const session = readSession(req, 'jaci_panel');
    if (!session || !session.actor) {
      throw httpError(401, 'Entra con tu PIN del equipo.', 'unauthorized');
    }
    return session.actor;
  }
  async function requireCustomer(req) {
    const session = readSession(req, 'jaci_cliente');
    if (!session || !session.customerId) {
      throw httpError(401, 'Entra a tu tarjeta con tu teléfono y tu código.', 'unauthorized');
    }
    const customer = await store.getCustomer(session.customerId);
    if (!customer) throw httpError(401, 'Tu sesión ya no es válida.', 'unauthorized');
    return customer;
  }

  async function handle(req, res, url) {
    await ensureInit();
    const route = `${req.method} ${url.pathname}`;

    // ---- interfaces ----
    if (route === 'GET /') return sendFile(res, 'cliente.html', 'text/html; charset=utf-8');
    if (route === 'GET /panel') return sendFile(res, 'panel.html', 'text/html; charset=utf-8');
    if (route === 'GET /qrcode.js') return sendFile(res, 'qrcode.js', 'text/javascript; charset=utf-8');
    if (route === 'GET /qrcode-utf8.js') return sendFile(res, 'qrcode-utf8.js', 'text/javascript; charset=utf-8');
    if (route === 'GET /qr-codigo.js') return sendFile(res, 'qr-codigo.js', 'text/javascript; charset=utf-8');
    if (route === 'GET /jsQR.js') return sendFile(res, 'jsQR.js', 'text/javascript; charset=utf-8');
    if (route === 'GET /logo-transparente.png') return sendFile(res, 'logo-transparente.png', 'image/png');
    if (route === 'GET /abeja.png') return sendFile(res, 'abeja.png', 'image/png');

    // ---- cliente ----
    if (route === 'GET /api/config') {
      const s = await store.getSettings();
      return sendJson(res, 200, {
        goalStamps: s.goalStamps, rewardText: s.rewardText,
        minPurchase: s.minPurchase, welcomeStamp: s.welcomeStamp,
        waitHours: s.waitHours, branchName: s.branchName,
      });
    }

    if (route === 'POST /api/register') {
      rateLimit(req, 'register', 10, 10 * 60 * 1000);
      const input = await readJsonBody(req);
      const name = String(input.name || '').trim().slice(0, 80);
      const phone = normalizePhone(input.phone);
      if (!name) throw httpError(400, 'Escribe tu nombre.', 'missing_name');
      if (phone.length !== 10) {
        throw httpError(400, 'Escribe tu teléfono de 10 dígitos.', 'invalid_phone');
      }
      let birthday = null;
      if (input.birthday) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.birthday))) {
          throw httpError(400, 'Fecha de cumpleaños inválida.', 'invalid_birthday');
        }
        birthday = String(input.birthday);
      }
      const existing = await store.getCustomerByPhone(phone);
      if (existing) {
        throw httpError(409,
          'Ese teléfono ya tiene tarjeta. Entra en «Ya tengo mi tarjeta» con tu código.',
          'phone_exists');
      }
      const settings = await store.getSettings();
      let code = newCustomerCode();
      while (await store.getCustomerByCode(code)) code = newCustomerCode();
      let customer = {
        id: newId(), name, phone, code, birthday,
        stamps: 0, rewardsAvailable: 0, walletSaved: false, isDemo: false,
        lastPurchaseStampAt: null, lastVisitAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      };
      if (settings.welcomeStamp) {
        Object.assign(customer, applyStamps(customer, 1, settings.goalStamps));
      }
      customer = await store.createCustomer(customer);
      await store.addEvent({
        customerId: customer.id, type: 'register', delta: 0, actor: null,
        note: 'Registro del cliente',
      });
      if (settings.welcomeStamp) {
        await store.addEvent({
          customerId: customer.id, type: 'welcome', delta: 1, actor: null,
          note: 'Sello de bienvenida',
        });
      }
      setCookie(res, 'jaci_cliente', signSession({
        customerId: customer.id,
        exp: Math.floor(Date.now() / 1000) + 180 * 24 * 3600,
      }), 180 * 24 * 3600);
      return sendJson(res, 201, { ok: true, customer: publicCustomer(customer, []) });
    }

    if (route === 'POST /api/login') {
      rateLimit(req, 'login', 15, 10 * 60 * 1000);
      const input = await readJsonBody(req);
      const phone = normalizePhone(input.phone);
      const code = String(input.code || '').trim().toUpperCase();
      const customer = await store.getCustomerByPhone(phone);
      if (!customer || customer.code !== code) {
        throw httpError(401,
          'Teléfono o código incorrectos. Revisa tu código JaCi e inténtalo otra vez.',
          'invalid_credentials');
      }
      const updated = await store.updateCustomer(customer.id,
        { lastVisitAt: new Date().toISOString() });
      setCookie(res, 'jaci_cliente', signSession({
        customerId: customer.id,
        exp: Math.floor(Date.now() / 1000) + 180 * 24 * 3600,
      }), 180 * 24 * 3600);
      const notices = await store.noticesForCustomer(customer.id);
      await store.markNoticesRead(customer.id);
      return sendJson(res, 200, { ok: true, customer: publicCustomer(updated, notices) });
    }

    if (route === 'POST /api/logout') {
      setCookie(res, 'jaci_cliente', '', 0);
      return sendJson(res, 200, { ok: true });
    }

    if (route === 'GET /api/me') {
      const customer = await requireCustomer(req);
      const notices = await store.noticesForCustomer(customer.id);
      await store.markNoticesRead(customer.id);
      return sendJson(res, 200, { ok: true, customer: publicCustomer(customer, notices) });
    }

    if (route === 'POST /api/me/wallet') {
      rateLimit(req, 'wallet', 20, 10 * 60 * 1000);
      const customer = await requireCustomer(req);
      const settings = await store.getSettings();
      const { id } = await wallet.upsertObject({
        customerId: customer.id,
        name: customer.name,
        code: customer.code,
        stamps: customer.rewardsAvailable > 0 && customer.stamps === 0
          ? settings.goalStamps : customer.stamps,
        goalStamps: settings.goalStamps,
        rewardText: customer.rewardsAvailable > 0
          ? `¡Premio listo para canjear en JaCi! ${settings.rewardText}`
          : `${settings.rewardText} a los ${settings.goalStamps} sellos`,
      });
      await store.updateCustomer(customer.id, { walletSaved: true });
      return sendJson(res, 200, { ok: true, saveUrl: wallet.saveUrlFor(id) });
    }

    // ---- panel: acceso ----
    if (route === 'GET /api/panel/status') {
      const team = await store.listTeam();
      const session = readSession(req, 'jaci_panel');
      return sendJson(res, 200, {
        ok: true,
        needsSetup: team.length === 0,
        setupConfigured: Boolean(SETUP_CODE),
        actor: session ? session.actor : null,
        db: store.kind,
      });
    }

    if (route === 'POST /api/panel/setup') {
      rateLimit(req, 'setup', 5, 10 * 60 * 1000);
      const team = await store.listTeam();
      if (team.length > 0) {
        throw httpError(409, 'El panel ya está configurado. Entra con tu PIN.', 'already_setup');
      }
      if (!SETUP_CODE) {
        throw httpError(503,
          'Falta configurar JACI_SETUP_CODE en el servidor para la primera instalación.',
          'setup_not_configured');
      }
      const input = await readJsonBody(req);
      const provided = crypto.createHash('sha256').update(String(input.setupCode || '')).digest();
      const expected = crypto.createHash('sha256').update(SETUP_CODE).digest();
      if (!crypto.timingSafeEqual(provided, expected)) {
        throw httpError(401, 'Código de instalación incorrecto.', 'invalid_setup_code');
      }
      const name = String(input.name || '').trim().slice(0, 60);
      if (!name) throw httpError(400, 'Escribe tu nombre.', 'missing_name');
      if (!validPin(input.pin)) {
        throw httpError(400, 'El PIN debe ser de 4 a 8 dígitos.', 'invalid_pin');
      }
      await store.addTeam({ name, pinHash: hashPin(input.pin) });
      setCookie(res, 'jaci_panel', signSession({
        actor: name, exp: Math.floor(Date.now() / 1000) + 12 * 3600,
      }), 12 * 3600);
      return sendJson(res, 201, { ok: true, actor: name });
    }

    if (route === 'POST /api/panel/login') {
      rateLimit(req, 'pin', 10, 10 * 60 * 1000);
      const input = await readJsonBody(req);
      const team = await store.listTeam();
      const member = team.find((t) => t.active && verifyPin(input.pin, t.pinHash));
      if (!member) throw httpError(401, 'PIN incorrecto.', 'invalid_pin');
      setCookie(res, 'jaci_panel', signSession({
        actor: member.name, exp: Math.floor(Date.now() / 1000) + 12 * 3600,
      }), 12 * 3600);
      return sendJson(res, 200, { ok: true, actor: member.name });
    }

    if (route === 'POST /api/panel/logout') {
      setCookie(res, 'jaci_panel', '', 0);
      return sendJson(res, 200, { ok: true });
    }

    // ---- panel: operación (requiere PIN) ----
    if (url.pathname.startsWith('/api/panel/')) {
      const actor = await requirePanel(req);
      const settings = await store.getSettings();

      if (route === 'GET /api/panel/customers') {
        const q = (url.searchParams.get('q') || '').trim().toLowerCase();
        let customers = await store.listCustomers();
        if (q) {
          const qDigits = q.replace(/\D/g, '');
          customers = customers.filter((c) =>
            c.code.toLowerCase().includes(q) ||
            c.name.toLowerCase().includes(q) ||
            (qDigits && c.phone.includes(qDigits)));
        }
        return sendJson(res, 200, {
          ok: true, customers: customers.map((c) => publicCustomer(c)),
        });
      }

      const historyMatch = url.pathname.match(/^\/api\/panel\/customers\/([^/]+)\/history$/);
      if (req.method === 'GET' && historyMatch) {
        const customer = await store.getCustomer(decodeURIComponent(historyMatch[1]));
        if (!customer) throw httpError(404, 'Cliente no encontrado.', 'not_found');
        const events = await store.listEvents(customer.id);
        return sendJson(res, 200, {
          ok: true, customer: publicCustomer(customer), events,
        });
      }

      const deleteMatch = url.pathname.match(/^\/api\/panel\/customers\/([^/]+)$/);
      if (req.method === 'DELETE' && deleteMatch) {
        const customer = await store.getCustomer(decodeURIComponent(deleteMatch[1]));
        if (!customer) throw httpError(404, 'Cliente no encontrado.', 'not_found');
        if (!customer.isDemo) {
          throw httpError(403,
            'Solo se puede borrar el cliente de prueba desde aquí.', 'not_demo');
        }
        await store.deleteCustomer(customer.id);
        return sendJson(res, 200, { ok: true });
      }

      if (route === 'POST /api/panel/demo') {
        let code = newCustomerCode();
        while (await store.getCustomerByCode(code)) code = newCustomerCode();
        const demo = await store.createCustomer({
          id: newId(), name: 'Cliente de prueba JaCi',
          phone: '0000000000', code, birthday: null,
          stamps: 0, rewardsAvailable: 0, walletSaved: false, isDemo: true,
          lastPurchaseStampAt: null, lastVisitAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        }).catch(async (err) => {
          // Si ya existe el demo (teléfono único), se devuelve el existente.
          const existing = await store.getCustomerByPhone('0000000000');
          if (existing) return existing;
          throw err;
        });
        return sendJson(res, 201, { ok: true, customer: publicCustomer(demo) });
      }

      if (route === 'POST /api/panel/stamp') {
        const input = await readJsonBody(req);
        const customer = await store.getCustomer(String(input.customerId || ''));
        if (!customer) throw httpError(404, 'Cliente no encontrado.', 'not_found');
        if (input.amount !== null && input.amount !== undefined &&
            Number(input.amount) < settings.minPurchase) {
          throw httpError(400,
            `El pedido debe ser desde $${settings.minPurchase} MXN para sellar.`,
            'below_minimum');
        }
        if (customer.lastPurchaseStampAt && settings.waitHours > 0) {
          const elapsedH = (Date.now() - new Date(customer.lastPurchaseStampAt).getTime()) / 3600000;
          if (elapsedH < settings.waitHours) {
            const falta = Math.ceil(settings.waitHours - elapsedH);
            throw httpError(409,
              `Anti doble sello: a ${customer.name} ya se le selló hace poco. ` +
              `Podrá sellar otra vez en unas ${falta} h.`,
              'stamp_wait');
          }
        }
        const next = applyStamps(customer, 1, settings.goalStamps);
        const updated = await store.updateCustomer(customer.id, {
          ...next,
          lastPurchaseStampAt: new Date().toISOString(),
          lastVisitAt: new Date().toISOString(),
        });
        await store.addEvent({
          customerId: customer.id, type: 'stamp', delta: 1, actor,
          note: input.amount ? `Pedido de $${Number(input.amount)} MXN` : 'Sello en panel',
        });
        walletSync(updated, settings);
        return sendJson(res, 200, { ok: true, customer: publicCustomer(updated) });
      }

      if (route === 'POST /api/panel/undo') {
        const input = await readJsonBody(req);
        const customer = await store.getCustomer(String(input.customerId || ''));
        if (!customer) throw httpError(404, 'Cliente no encontrado.', 'not_found');
        const events = await store.listEvents(customer.id);
        const lastStamp = events.find((e) => e.type === 'stamp');
        const lastUndo = events.find((e) => e.type === 'undo');
        if (!lastStamp || (lastUndo && lastUndo.id > lastStamp.id)) {
          throw httpError(409, 'No hay un sello reciente que anular.', 'nothing_to_undo');
        }
        const next = applyStamps(customer, -1, settings.goalStamps);
        const previousStamp = events.filter((e) => e.type === 'stamp')[1];
        const updated = await store.updateCustomer(customer.id, {
          ...next,
          lastPurchaseStampAt: previousStamp ? previousStamp.createdAt : null,
        });
        await store.addEvent({
          customerId: customer.id, type: 'undo', delta: -1, actor,
          note: 'Anuló el último sello',
        });
        walletSync(updated, settings);
        return sendJson(res, 200, { ok: true, customer: publicCustomer(updated) });
      }

      if (route === 'POST /api/panel/redeem') {
        const input = await readJsonBody(req);
        const customer = await store.getCustomer(String(input.customerId || ''));
        if (!customer) throw httpError(404, 'Cliente no encontrado.', 'not_found');
        if (customer.rewardsAvailable < 1) {
          throw httpError(409,
            `${customer.name} todavía no tiene un premio listo para canjear.`,
            'no_reward');
        }
        const updated = await store.updateCustomer(customer.id, {
          rewardsAvailable: customer.rewardsAvailable - 1,
          lastVisitAt: new Date().toISOString(),
        });
        await store.addEvent({
          customerId: customer.id, type: 'redeem', delta: 0, actor,
          note: `Premio entregado: ${settings.rewardText}`,
        });
        walletSync(updated, settings);
        return sendJson(res, 200, { ok: true, customer: publicCustomer(updated) });
      }

      if (route === 'GET /api/panel/notices') {
        const notices = await store.listNotices();
        const sentThisMonth = await store.countNoticesThisMonth();
        return sendJson(res, 200, {
          ok: true, notices, sentThisMonth,
          monthlyLimit: settings.noticeMonthlyLimit,
        });
      }

      if (route === 'POST /api/panel/notices') {
        const input = await readJsonBody(req);
        const audience = String(input.audience || 'all');
        const header = String(input.header || '').trim().slice(0, 80);
        const body = String(input.body || '').trim().slice(0, 300);
        if (!['all', 'near', 'inactive', 'birthday'].includes(audience)) {
          throw httpError(400, 'Audiencia inválida.', 'invalid_audience');
        }
        if (!header || !body) {
          throw httpError(400, 'Escribe título y mensaje del aviso.', 'missing_notice');
        }
        const sentThisMonth = await store.countNoticesThisMonth();
        if (sentThisMonth >= settings.noticeMonthlyLimit) {
          throw httpError(429,
            `Ya mandaste ${sentThisMonth} avisos este mes (límite ${settings.noticeMonthlyLimit}).`,
            'notice_limit');
        }
        const customers = (await store.listCustomers()).filter((c) => !c.isDemo);
        const now = Date.now();
        const month = new Date().getMonth();
        const targets = customers.filter((c) => {
          if (audience === 'all') return true;
          if (audience === 'near') {
            return c.rewardsAvailable === 0 &&
              c.stamps === settings.goalStamps - 1;
          }
          if (audience === 'inactive') {
            const ref = c.lastVisitAt || c.createdAt;
            return now - new Date(ref).getTime() > 30 * 24 * 3600 * 1000;
          }
          if (audience === 'birthday') {
            return c.birthday &&
              Number(c.birthday.slice(5, 7)) === month + 1;
          }
          return false;
        });
        const notice = await store.addNotice(
          { audience, header, body, actor }, targets.map((c) => c.id));
        // A Google Wallet solo a quien ya guardó su tarjeta; sin bloquear.
        let walletSent = 0;
        for (const c of targets.filter((t) => t.walletSaved)) {
          try {
            await wallet.addMessage(c.id, header, body);
            walletSent += 1;
          } catch (err) {
            console.error(`Wallet aviso (${err.code || 'error'}): ${err.message}`);
          }
        }
        return sendJson(res, 201, {
          ok: true, notice, recipients: targets.length, walletSent,
        });
      }

      if (route === 'GET /api/panel/stats') {
        const customers = (await store.listCustomers()).filter((c) => !c.isDemo);
        const events = await store.listEvents();
        const now = Date.now();
        const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
        const stamps = events.filter((e) => e.type === 'stamp');
        const byDay = [];
        for (let i = 13; i >= 0; i--) {
          const d = new Date(startOfDay.getTime() - i * 24 * 3600 * 1000);
          const next = new Date(d.getTime() + 24 * 3600 * 1000);
          byDay.push({
            day: d.toISOString().slice(0, 10),
            stamps: stamps.filter((e) => {
              const t = new Date(e.createdAt).getTime();
              return t >= d.getTime() && t < next.getTime();
            }).length,
          });
        }
        const actorMap = new Map();
        for (const e of events) {
          if (!e.actor) continue;
          if (!actorMap.has(e.actor)) actorMap.set(e.actor, { actor: e.actor, stamps: 0, redeems: 0 });
          if (e.type === 'stamp') actorMap.get(e.actor).stamps += 1;
          if (e.type === 'redeem') actorMap.get(e.actor).redeems += 1;
        }
        return sendJson(res, 200, {
          ok: true,
          totalCustomers: customers.length,
          stampsToday: stamps.filter((e) =>
            new Date(e.createdAt).getTime() >= startOfDay.getTime()).length,
          stampsWeek: stamps.filter((e) =>
            now - new Date(e.createdAt).getTime() < 7 * 24 * 3600 * 1000).length,
          rewardsReady: customers.reduce((n, c) => n + c.rewardsAvailable, 0),
          totalRedeems: events.filter((e) => e.type === 'redeem').length,
          nearReward: customers.filter((c) =>
            c.rewardsAvailable === 0 && c.stamps === settings.goalStamps - 1).length,
          inactive30: customers.filter((c) =>
            now - new Date(c.lastVisitAt || c.createdAt).getTime() > 30 * 24 * 3600 * 1000).length,
          walletSaved: customers.filter((c) => c.walletSaved).length,
          byDay,
          byActor: [...actorMap.values()],
        });
      }

      if (route === 'GET /api/panel/export.csv') {
        const customers = await store.listCustomers();
        const escCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const lines = [
          'nombre,telefono,codigo,cumpleanos,sellos,premios_listos,google_wallet,registro,ultima_visita',
          ...customers.map((c) => [
            c.name, c.phone, c.code, c.birthday || '', c.stamps,
            c.rewardsAvailable, c.walletSaved ? 'si' : 'no',
            (c.createdAt || '').slice(0, 10),
            (c.lastVisitAt || '').slice(0, 10),
          ].map(escCsv).join(',')),
        ];
        const data = '﻿' + lines.join('\r\n');
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="jaci-sellos-clientes.csv"',
          'Cache-Control': 'no-store',
        });
        return res.end(data);
      }

      if (route === 'GET /api/panel/team') {
        const team = await store.listTeam();
        return sendJson(res, 200, {
          ok: true,
          team: team.map((t) => ({ id: t.id, name: t.name, active: t.active })),
        });
      }

      if (route === 'POST /api/panel/team') {
        const input = await readJsonBody(req);
        const name = String(input.name || '').trim().slice(0, 60);
        if (!name) throw httpError(400, 'Escribe el nombre.', 'missing_name');
        if (!validPin(input.pin)) {
          throw httpError(400, 'El PIN debe ser de 4 a 8 dígitos.', 'invalid_pin');
        }
        const team = await store.listTeam();
        if (team.some((t) => t.active && verifyPin(input.pin, t.pinHash))) {
          throw httpError(409,
            'Ese PIN ya lo usa otra persona del equipo. Elige uno distinto.',
            'pin_in_use');
        }
        const member = await store.addTeam({ name, pinHash: hashPin(input.pin) });
        return sendJson(res, 201, {
          ok: true, member: { id: member.id, name: member.name, active: true },
        });
      }

      const deactivateMatch = url.pathname.match(/^\/api\/panel\/team\/(\d+)\/deactivate$/);
      if (req.method === 'POST' && deactivateMatch) {
        const team = await store.listTeam();
        const active = team.filter((t) => t.active);
        if (active.length <= 1) {
          throw httpError(409,
            'No puedes desactivar a la única persona activa del equipo.',
            'last_team_member');
        }
        await store.updateTeam(Number(deactivateMatch[1]), { active: false });
        return sendJson(res, 200, { ok: true });
      }

      if (route === 'PUT /api/panel/settings') {
        const input = await readJsonBody(req);
        const next = {};
        if (input.goalStamps !== undefined) {
          const v = Number(input.goalStamps);
          if (!Number.isInteger(v) || v < 1 || v > 30) {
            throw httpError(400, 'Sellos para el premio: de 1 a 30.', 'invalid_settings');
          }
          next.goalStamps = v;
        }
        if (input.rewardText !== undefined) {
          const v = String(input.rewardText).trim().slice(0, 120);
          if (!v) throw httpError(400, 'Escribe el premio.', 'invalid_settings');
          next.rewardText = v;
        }
        if (input.minPurchase !== undefined) {
          const v = Number(input.minPurchase);
          if (!Number.isFinite(v) || v < 0) {
            throw httpError(400, 'Compra mínima inválida.', 'invalid_settings');
          }
          next.minPurchase = v;
        }
        if (input.waitHours !== undefined) {
          const v = Number(input.waitHours);
          if (!Number.isFinite(v) || v < 0 || v > 720) {
            throw httpError(400, 'Espera inválida.', 'invalid_settings');
          }
          next.waitHours = v;
        }
        if (input.welcomeStamp !== undefined) {
          next.welcomeStamp = Boolean(input.welcomeStamp);
        }
        if (input.noticeMonthlyLimit !== undefined) {
          const v = Number(input.noticeMonthlyLimit);
          if (!Number.isInteger(v) || v < 0 || v > 31) {
            throw httpError(400, 'Límite de avisos inválido.', 'invalid_settings');
          }
          next.noticeMonthlyLimit = v;
        }
        const saved = await store.saveSettings(next);
        return sendJson(res, 200, { ok: true, ...saved });
      }
    }

    return sendJson(res, 404, { ok: false, error: 'Ruta no encontrada', code: 'not_found' });
  }

  return { handle, store };
}

module.exports = { createApp };
