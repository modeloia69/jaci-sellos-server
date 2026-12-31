'use strict';
/*
 * JACI Puntos: dos interfaces separadas sobre el mismo servidor.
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
const pointsLib = require('./points');
const birthdays = require('./birthdays');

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
// scrypt con parametros OWASP (N=2^17, r=8, p=1). El formato nuevo es
// scrypt2:...; verifyPin sigue aceptando el formato anterior (scrypt:,
// parametros por defecto de Node) para no dejar fuera a nadie, y al
// entrar bien el hash se actualiza solo (needsRehash).
const SCRYPT_OPTS = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 64, SCRYPT_OPTS).toString('hex');
  return `scrypt2:${salt}:${hash}`;
}
function verifyPin(pin, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 3 || !['scrypt', 'scrypt2'].includes(parts[0])) return false;
  const expected = Buffer.from(parts[2], 'hex');
  const actual = parts[0] === 'scrypt2'
    ? crypto.scryptSync(String(pin), parts[1], 64, SCRYPT_OPTS)
    : crypto.scryptSync(String(pin), parts[1], 64);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
function needsRehash(stored) {
  return String(stored || '').startsWith('scrypt:');
}
// Fecha de nacimiento real: formato, dia existente y no futura.
function validBirthday(value) {
  const texto = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) return false;
  const [y, m, d] = texto.split('-').map(Number);
  const fecha = new Date(Date.UTC(y, m - 1, d));
  if (fecha.getUTCFullYear() !== y || fecha.getUTCMonth() !== m - 1 ||
      fecha.getUTCDate() !== d) return false;
  const hoy = new Date();
  return y >= 1900 && fecha.getTime() <= Date.UTC(
    hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate());
}
function cleanName(raw, max) {
  return String(raw || '').replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim().replace(/\s+/g, ' ').slice(0, max);
}
function validPin(pin) {
  return /^\d{4,8}$/.test(String(pin || ''));
}
// PIN del cliente: exactamente 4 dígitos, elegido por él. Se guarda
// con hash scrypt+salt (hashPin/verifyPin); nunca en claro.
function validCustomerPin(pin) {
  return /^\d{4}$/.test(String(pin || ''));
}
const PIN_MAX_ATTEMPTS = 5;
const PIN_LOCK_MS = 15 * 60 * 1000;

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
  const forwarded = (req.headers['x-forwarded-for'] || '')
    .toString().split(',').map((x) => x.trim()).filter(Boolean);
  const ip = forwarded.length
    ? forwarded[forwarded.length - 1]
    : (req.socket.remoteAddress || '?');
  if (rateBuckets.size > 5000) {
    const limite = Date.now() - 60 * 60 * 1000;
    for (const [k, v] of rateBuckets) {
      if (!v.length || v[v.length - 1] < limite) rateBuckets.delete(k);
    }
  }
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
function createApp(wallet, options = {}) {
  const sharedSecret = options.sharedSecret ||
    process.env.JACI_SHARED_SECRET || '';
  const store = createStore();
  let initPromise = null;
  function ensureInit() {
    if (!initPromise) {
      initPromise = (async () => {
        await store.init();
        // Migraciones idempotentes, sin borrar nada: sellos -> puntos
        // y números grandes -> escala de Javier /10 (una sola vez).
        const settings = await store.getSettings();
        await pointsLib.migrateLegacyCustomers(store, settings);
        await pointsLib.migrateScaleToOriginal(store, settings);
        // Marca: es JACI en mayúsculas. Corrige textos ya guardados
        // (felicitación de cumpleaños, nombre de sucursal) si traen JaCi.
        const frescos = await store.getSettings();
        const correccion = {};
        for (const key of ['birthdayHeader', 'birthdayBody', 'branchName']) {
          if (typeof frescos[key] === 'string' && /JaCi|\bJaci\b/.test(frescos[key])) {
            correccion[key] = frescos[key].replaceAll('JaCi', 'JACI')
              .replace(/\bJaci\b/g, 'JACI');
          }
        }
        if (Object.keys(correccion).length) await store.saveSettings(correccion);
      })();
    }
    return initPromise;
  }

  function publicCustomer(c, notices, settings) {
    const goal = settings ? settings.goalPoints : 100;
    const puntos = Number(c.points) || 0;
    const avance = puntos >= goal ? goal : puntos % goal;
    return {
      id: c.id, name: c.name, phone: c.phone, code: c.code,
      birthday: c.birthday || null,
      points: puntos,
      goalPoints: goal,
      progressPoints: avance,
      milestones: pointsLib.milestonePoints(settings || { goalPoints: goal })
        .map((m) => ({
          points: m.points, icon: m.icon, label: m.label,
          reached: avance >= m.points,
        })),
      pointsToReward: Math.max(0, goal - (puntos % goal === 0 && puntos > 0 ? goal : puntos % goal)),
      rewardsAvailable: Math.floor(puntos / goal),
      walletSaved: Boolean(c.walletSaved),
      hasPin: Boolean(c.pinHash),
      isDemo: Boolean(c.isDemo), createdAt: c.createdAt,
      lastVisitAt: c.lastVisitAt || null,
      ...(notices ? { notices } : {}),
    };
  }

  // Adjunta el saldo vigente (con vencimiento aplicado) a un cliente.
  async function withPoints(customer, now = new Date()) {
    const puntos = await pointsLib.customerPoints(store, customer.id, now);
    return { ...customer, points: puntos };
  }
  async function withPointsAll(customers, now = new Date()) {
    const out = [];
    for (const c of customers) out.push(await withPoints(c, now));
    return out;
  }

  function walletCardInput(customer, settings) {
    const puntos = Number(customer.points) || 0;
    const goal = settings.goalPoints;
    const premioListo = puntos >= goal;
    const faltan = goal - (puntos % goal);
    return {
      customerId: customer.id,
      name: customer.name,
      code: customer.code,
      points: puntos,
      goalPoints: goal,
      rewardText: premioListo
        ? `¡Premio listo en JACI! Elige: ${settings.rewardText} o ${settings.discountText}.`
        : `A los ${goal.toLocaleString('es-MX')} puntos elige: ${settings.rewardText} o ${settings.discountText}. ` +
          `1 punto por cada $${settings.pesosPerPoint}. Te faltan ${faltan}.`,
    };
  }

  async function walletSync(customer, settings) {
    // Sin bloquear el flujo si Google falla: se registra y sigue.
    try {
      await wallet.upsertObject(walletCardInput(customer, settings));
    } catch (err) {
      console.error(`Wallet sync (${err.code || 'error'}): ${err.message}`);
    }
  }

  // ---- avisos automáticos de hito ----
  // Al cruzar 25/50/75/100 (fracciones de la meta) se celebra en
  // la tarjeta web y en Google Wallet, una vez por hito y ciclo.
  // Automáticos: no cuentan contra el límite mensual de promos.
  async function milestoneNotices(customer, antes, despues, settings) {
    if (customer.isDemo) return [];
    const enviados = [];
    for (const m of pointsLib.milestonesCrossed(antes, despues, settings)) {
      const claimed = await store.claimMilestone(customer.id, m.cycle, m.points);
      if (!claimed) continue;
      const render = (t) => birthdays.renderTemplate(t, customer)
        .replaceAll('{puntos}', m.points.toLocaleString('es-MX'));
      const header = render(m.header);
      const body = render(m.body);
      const notice = await store.addNotice({
        audience: 'milestone-auto', header, body,
        actor: 'Automático', kind: 'milestone', automatic: true,
      }, [customer.id]);
      await store.setMilestoneNotice(customer.id, m.cycle, m.points, notice.id);
      await store.addEvent({
        customerId: customer.id, type: 'milestone', delta: 0,
        actor: 'Automático',
        note: `Hito alcanzado: ${m.points} puntos (${m.label})`,
      });
      enviados.push({ cycle: m.cycle, points: m.points, label: m.label });
      if (customer.walletSaved) {
        try {
          await wallet.addMessage(customer.id, header, body);
        } catch (err) {
          console.error(`Wallet hito (${err.code || 'error'}): ${err.message}`);
        }
      }
    }
    return enviados;
  }

  // ---- felicitación automática de cumpleaños ----
  // El día exacto en America/Cancun, una vez por año por cliente
  // (candado idempotente en BD). Sin venta: texto aprobado por Javier,
  // editable en Configuración. No cuenta contra el límite de avisos.
  let ultimaRevisionCumple = 0;
  async function runBirthdayGreetings(now = new Date()) {
    const settings = await store.getSettings();
    if (!settings.birthdayGreetingsEnabled) {
      return { enabled: false, sent: 0, walletSent: 0, checked: 0 };
    }
    const today = birthdays.cancunParts(now);
    const customers = (await store.listCustomers())
      .filter((c) => !c.isDemo && c.birthday);
    let sent = 0;
    let walletSent = 0;
    for (const customer of customers) {
      if (!birthdays.isBirthdayToday(customer.birthday, today)) continue;
      // Primero el candado: si el cron y la revisión oportunista corren
      // a la vez, solo uno manda.
      const claimed = await store.claimBirthdayGreeting(customer.id, today.year);
      if (!claimed) continue;
      const header = birthdays.renderTemplate(settings.birthdayHeader, customer);
      const body = birthdays.renderTemplate(settings.birthdayBody, customer);
      const notice = await store.addNotice({
        audience: 'birthday-auto', header, body,
        actor: 'Automático', kind: 'birthday', automatic: true,
      }, [customer.id]);
      await store.setBirthdayGreetingNotice(customer.id, today.year, notice.id);
      await store.addEvent({
        customerId: customer.id, type: 'birthday_greeting', delta: 0,
        actor: 'Automático',
        note: `Felicitación automática de cumpleaños ${today.year}`,
      });
      sent += 1;
      if (customer.walletSaved) {
        try {
          await wallet.addMessage(customer.id, header, body);
          walletSent += 1;
        } catch (err) {
          console.error(`Wallet cumpleaños (${err.code || 'error'}): ${err.message}`);
        }
      }
    }
    ultimaRevisionCumple = Date.now();
    return {
      enabled: true, sent, walletSent, checked: customers.length,
      date: `${today.year}-${String(today.month).padStart(2, '0')}-${String(today.day).padStart(2, '0')}`,
    };
  }
  // Respaldo por si el cron externo no llamó (Render gratuito dormido):
  // al cargar cliente/panel se revisa, máximo cada 10 minutos.
  async function revisionOportunistaCumple() {
    if (Date.now() - ultimaRevisionCumple < 10 * 60 * 1000) return;
    ultimaRevisionCumple = Date.now();
    try {
      await runBirthdayGreetings();
    } catch (err) {
      console.error(`Cumpleaños oportunista (${err.code || 'error'}): ${err.message}`);
    }
  }

  async function requirePanel(req) {
    const session = readSession(req, 'jaci_panel');
    if (!session || !session.actor) {
      throw httpError(401, 'Entra con tu PIN del equipo.', 'unauthorized');
    }
    // Desactivar a una persona del equipo cierra su sesion al instante,
    // aunque su cookie todavia no venza.
    const team = await store.listTeam();
    if (!team.some((t) => t.active && t.name === session.actor)) {
      throw httpError(401, 'Entra con tu PIN del equipo.', 'unauthorized');
    }
    return session.actor;
  }
  async function requireCustomer(req) {
    const session = readSession(req, 'jaci_cliente');
    if (!session || !session.customerId) {
      throw httpError(401, 'Entra a tu tarjeta con tu teléfono y tu PIN.', 'unauthorized');
    }
    const customer = await store.getCustomer(session.customerId);
    if (!customer) throw httpError(401, 'Tu sesión ya no es válida.', 'unauthorized');
    // Si el PIN cambió, las sesiones anteriores ya no sirven.
    if (customer.pinHash && !session.pinSetup &&
        Number(session.pv || 0) !== Number(customer.pinVersion || 0)) {
      throw httpError(401, 'Tu sesión ya no es válida. Entra con tu teléfono y tu PIN.',
        'unauthorized');
    }
    return customer;
  }

  function customerSessionCookie(res, customerId, extra = {}) {
    setCookie(res, 'jaci_cliente', signSession({
      customerId, pv: 0, ...extra,
      exp: Math.floor(Date.now() / 1000) + 180 * 24 * 3600,
    }), 180 * 24 * 3600);
  }
  function pinLocked(customer) {
    return customer.pinLockedUntil &&
      new Date(customer.pinLockedUntil).getTime() > Date.now();
  }
  async function pinFailed(customer) {
    const attempts = (Number(customer.pinAttempts) || 0) + 1;
    const locked = attempts >= PIN_MAX_ATTEMPTS;
    await store.updateCustomer(customer.id, {
      pinAttempts: locked ? 0 : attempts,
      pinLockedUntil: locked
        ? new Date(Date.now() + PIN_LOCK_MS).toISOString() : null,
    });
    return locked;
  }

  async function handle(req, res, url) {
    // Cabeceras de seguridad en toda respuesta (OWASP A02): sin
    // incrustar en iframes (clickjacking), sin adivinar tipos, sin
    // filtrar la URL a otros sitios. La camara se permite solo a este
    // sitio porque el panel escanea el QR del cliente.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy',
      "frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy',
      'camera=(self), microphone=(), geolocation=(), payment=()');
    if (req.headers['x-forwarded-proto'] === 'https' ||
        process.env.RENDER === 'true') {
      res.setHeader('Strict-Transport-Security',
        'max-age=31536000; includeSubDomains');
    }
    // CSRF defensa en profundidad: las cookies ya son SameSite=Lax;
    // ademas, un cambio de datos con Origin de otro sitio se rechaza.
    if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin) {
      let origenOk = false;
      try {
        origenOk = new URL(req.headers.origin).host === req.headers.host;
      } catch { origenOk = false; }
      if (!origenOk) {
        return sendJson(res, 403,
          { ok: false, error: 'Origen no permitido.', code: 'bad_origin' });
      }
    }
    await ensureInit();
    const route = `${req.method} ${url.pathname}`;

    // ---- interfaces ----
    if (route === 'GET /') {
      await revisionOportunistaCumple();
      return sendFile(res, 'cliente.html', 'text/html; charset=utf-8');
    }
    if (route === 'GET /panel') {
      await revisionOportunistaCumple();
      return sendFile(res, 'panel.html', 'text/html; charset=utf-8');
    }
    if (route === 'GET /qrcode.js') return sendFile(res, 'qrcode.js', 'text/javascript; charset=utf-8');
    if (route === 'GET /qrcode-utf8.js') return sendFile(res, 'qrcode-utf8.js', 'text/javascript; charset=utf-8');
    if (route === 'GET /qr-codigo.js') return sendFile(res, 'qr-codigo.js', 'text/javascript; charset=utf-8');
    if (route === 'GET /tarjeta-fisica.js') return sendFile(res, 'tarjeta-fisica.js', 'text/javascript; charset=utf-8');
    if (route === 'GET /jsQR.js') return sendFile(res, 'jsQR.js', 'text/javascript; charset=utf-8');
    if (route === 'GET /logo-transparente.png') return sendFile(res, 'logo-transparente.png', 'image/png');
    if (route === 'GET /abeja.png') return sendFile(res, 'abeja.png', 'image/png');
    if (route === 'GET /google-wallet-button.svg') return sendFile(res, 'google-wallet-button.svg', 'image/svg+xml');
    // PWA instalable sin tienda: solo cliente «JACI Puntos» (el panel no).
    if (route === 'GET /manifest.json') return sendFile(res, 'manifest.json', 'application/manifest+json; charset=utf-8');
    if (route === 'GET /sw.js') return sendFile(res, 'sw.js', 'text/javascript; charset=utf-8');
    if (route === 'GET /pwa.js') return sendFile(res, 'pwa.js', 'text/javascript; charset=utf-8');
    const icono = url.pathname.match(/^\/(icon(?:-maskable)?-(?:192|512)|apple-touch-icon)\.png$/);
    if (req.method === 'GET' && icono) return sendFile(res, `${icono[1]}.png`, 'image/png');

    // ---- cron externo: felicitaciones de cumpleaños de hoy ----
    // Lo llama a diario el programador externo (Render gratuito se
    // duerme; esta llamada lo despierta). Mismo secreto que /wallet/*.
    if (route === 'POST /api/cron/birthdays') {
      const provided = String(req.headers['x-jaci-secret'] || '');
      const a = crypto.createHash('sha256').update(provided).digest();
      const b = crypto.createHash('sha256').update(sharedSecret).digest();
      if (!sharedSecret || !provided || !crypto.timingSafeEqual(a, b)) {
        throw httpError(401, 'Secreto inválido.', 'unauthorized');
      }
      const result = await runBirthdayGreetings();
      return sendJson(res, 200, { ok: true, ...result });
    }

    // ---- cliente ----
    if (route === 'GET /api/config') {
      const s = await store.getSettings();
      return sendJson(res, 200, {
        pesosPerPoint: s.pesosPerPoint, goalPoints: s.goalPoints,
        rewardText: s.rewardText, discountText: s.discountText,
        welcomePoints: s.welcomePoints, expiryMonths: s.expiryMonths,
        doublePointsUntil: s.doublePointsUntil || null,
        doublePointsActive: pointsLib.doublePointsActive(s),
        noticeMonthlyLimit: s.noticeMonthlyLimit,
        birthdayGreetingsEnabled: s.birthdayGreetingsEnabled !== false,
        birthdayHeader: s.birthdayHeader,
        birthdayBody: s.birthdayBody,
        milestones: pointsLib.milestonePoints(s).map((m) => ({
          points: m.points, icon: m.icon, label: m.label,
        })),
        branchName: s.branchName,
      });
    }

    if (route === 'POST /api/register') {
      rateLimit(req, 'register', 10, 10 * 60 * 1000);
      const input = await readJsonBody(req);
      const name = cleanName(input.name, 80);
      const phone = normalizePhone(input.phone);
      if (!name) throw httpError(400, 'Escribe tu nombre.', 'missing_name');
      if (phone.length !== 10) {
        throw httpError(400, 'Escribe tu teléfono de 10 dígitos.', 'invalid_phone');
      }
      // Cumpleaños obligatorio: felicitación + recuperar el PIN sin
      // depender de Javier.
      if (!validBirthday(input.birthday)) {
        throw httpError(400,
          'Escribe tu cumpleaños: es para felicitarte y para recuperar tu PIN si lo olvidas.',
          'invalid_birthday');
      }
      const birthday = String(input.birthday);
      if (!validCustomerPin(input.pin)) {
        throw httpError(400, 'Crea tu PIN de 4 dígitos para entrar a tu tarjeta.',
          'invalid_pin');
      }
      const existing = await store.getCustomerByPhone(phone);
      if (existing) {
        throw httpError(409,
          'Ese teléfono ya tiene tarjeta. Entra en «Ya tengo mi tarjeta» con tu PIN.',
          'phone_exists');
      }
      const settings = await store.getSettings();
      let code = newCustomerCode();
      while (await store.getCustomerByCode(code)) code = newCustomerCode();
      let customer = {
        id: newId(), name, phone, code, birthday,
        stamps: 0, rewardsAvailable: 0, pointsMigrated: true,
        pinHash: hashPin(input.pin), pinAttempts: 0, pinLockedUntil: null, pinVersion: 1,
        walletSaved: false, isDemo: false,
        lastPurchaseStampAt: null, lastVisitAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      };
      customer = await store.createCustomer(customer);
      await store.addEvent({
        customerId: customer.id, type: 'register', delta: 0, actor: null,
        note: 'Registro del cliente',
      });
      if (settings.welcomePoints > 0) {
        const ev = await store.addEvent({
          customerId: customer.id, type: 'welcome',
          delta: settings.welcomePoints, actor: null,
          note: `Puntos de bienvenida: ${settings.welcomePoints}`,
        });
        await store.addLot({
          customerId: customer.id, points: settings.welcomePoints,
          remaining: settings.welcomePoints, source: 'welcome',
          eventId: ev.id, earnedAt: new Date().toISOString(),
          expiresAt: pointsLib.lotExpiry(settings),
        });
      }
      customer = await withPoints(customer);
      customerSessionCookie(res, customer.id, { pv: 1 });
      return sendJson(res, 201, { ok: true, customer: publicCustomer(customer, [], settings) });
    }

    if (route === 'POST /api/login') {
      rateLimit(req, 'login', 15, 10 * 60 * 1000);
      const input = await readJsonBody(req);
      const phone = normalizePhone(input.phone);
      const customer = await store.getCustomerByPhone(phone);
      if (!customer) {
        throw httpError(401,
          'Teléfono o PIN incorrectos. Revisa tus datos e inténtalo otra vez.',
          'invalid_credentials');
      }
      if (!customer.pinHash) {
        // Cliente de antes, sin PIN: entra una vez con su código y crea PIN.
        throw httpError(409,
          'Tu tarjeta es de antes y todavía no tiene PIN. Toca «Mi tarjeta es de antes y no tengo PIN» para crear el tuyo.',
          'needs_pin');
      }
      if (pinLocked(customer)) {
        throw httpError(429,
          'Demasiados intentos. Espera 15 minutos e inténtalo otra vez, o escríbenos por WhatsApp.',
          'pin_locked');
      }
      if (!validCustomerPin(input.pin) || !verifyPin(input.pin, customer.pinHash)) {
        const locked = await pinFailed(customer);
        throw httpError(locked ? 429 : 401, locked
          ? 'Demasiados intentos. Tu PIN quedó bloqueado 15 minutos; inténtalo después o escríbenos por WhatsApp.'
          : 'Teléfono o PIN incorrectos. Revisa tus datos e inténtalo otra vez.',
          locked ? 'pin_locked' : 'invalid_credentials');
      }
      const settings = await store.getSettings();
      const updated = await withPoints(await store.updateCustomer(customer.id, {
        lastVisitAt: new Date().toISOString(),
        pinAttempts: 0, pinLockedUntil: null,
        ...(needsRehash(customer.pinHash) ? { pinHash: hashPin(input.pin) } : {}),
      }));
      customerSessionCookie(res, customer.id,
        { pv: Number(updated.pinVersion || 0) });
      const notices = await store.noticesForCustomer(customer.id);
      await store.markNoticesRead(customer.id);
      return sendJson(res, 200, { ok: true, customer: publicCustomer(updated, notices, settings) });
    }

    // Cliente ya registrado sin PIN: entra UNA vez con su código
    // JACI-XXXXXX y de ahí crea su PIN. Con PIN ya creado, el código
    // ya no sirve para entrar (solo es identificador/QR del panel).
    if (route === 'POST /api/login-legacy') {
      rateLimit(req, 'login-legacy', 10, 10 * 60 * 1000);
      const input = await readJsonBody(req);
      const phone = normalizePhone(input.phone);
      const code = String(input.code || '').trim().toUpperCase();
      const customer = await store.getCustomerByPhone(phone);
      const codigoOk = customer && crypto.timingSafeEqual(
        crypto.createHash('sha256').update(code).digest(),
        crypto.createHash('sha256').update(customer.code).digest());
      if (!customer || !codigoOk) {
        throw httpError(401,
          'Teléfono o código incorrectos. Revisa tu código JACI e inténtalo otra vez.',
          'invalid_credentials');
      }
      if (customer.pinHash) {
        throw httpError(409,
          'Tu tarjeta ya tiene PIN. Entra con tu teléfono y tu PIN.',
          'already_has_pin');
      }
      customerSessionCookie(res, customer.id, { pinSetup: true });
      return sendJson(res, 200, { ok: true, needsPin: true });
    }

    // Crear el PIN (cliente de antes tras entrar con su código).
    if (route === 'POST /api/me/pin') {
      rateLimit(req, 'pin-setup', 10, 10 * 60 * 1000);
      const session = readSession(req, 'jaci_cliente');
      const customer = await requireCustomer(req);
      if (customer.pinHash) {
        throw httpError(409,
          'Tu tarjeta ya tiene PIN. Si lo olvidaste, escríbenos por WhatsApp y te lo restablecemos.',
          'already_has_pin');
      }
      if (!session || !session.pinSetup) {
        throw httpError(401,
          'Entra primero con tu teléfono y tu código para crear tu PIN.',
          'unauthorized');
      }
      const input = await readJsonBody(req);
      if (!validCustomerPin(input.pin)) {
        throw httpError(400, 'Tu PIN debe ser de 4 dígitos.', 'invalid_pin');
      }
      // Cliente viejo sin fecha: la agrega aquí, para poder recuperar
      // su PIN en automático después.
      let birthday = customer.birthday || null;
      if (!birthday) {
        if (!validBirthday(input.birthday)) {
          throw httpError(400,
            'Escribe tu cumpleaños: es para felicitarte y para recuperar tu PIN si lo olvidas.',
            'invalid_birthday');
        }
        birthday = String(input.birthday);
      }
      const settings = await store.getSettings();
      const pv = Number(customer.pinVersion || 0) + 1;
      const updated = await withPoints(await store.updateCustomer(customer.id, {
        pinHash: hashPin(input.pin), pinAttempts: 0, pinLockedUntil: null,
        pinVersion: pv, birthday,
        lastVisitAt: new Date().toISOString(),
      }));
      await store.addEvent({
        customerId: customer.id, type: 'pin_created', delta: 0, actor: null,
        note: 'El cliente creó su PIN de 4 dígitos',
      });
      customerSessionCookie(res, customer.id, { pv });
      const notices = await store.noticesForCustomer(customer.id);
      await store.markNoticesRead(customer.id);
      return sendJson(res, 200, { ok: true, customer: publicCustomer(updated, notices, settings) });
    }

    // Recuperación automática de PIN olvidado, sin Javier: teléfono +
    // fecha de nacimiento registrada -> PIN nuevo ahí mismo. El error
    // es genérico (no revela si el teléfono existe) y los intentos se
    // bloquean temporalmente.
    if (route === 'POST /api/recover-pin') {
      rateLimit(req, 'recover-pin', 5, 10 * 60 * 1000);
      const input = await readJsonBody(req);
      const phone = normalizePhone(input.phone);
      const generico = () => httpError(401,
        'Datos incorrectos. Revisa tu teléfono y tu fecha de nacimiento e inténtalo otra vez.',
        'invalid_recovery');
      if (!validCustomerPin(input.pin)) {
        throw httpError(400, 'Tu PIN nuevo debe ser de 4 dígitos.', 'invalid_pin');
      }
      const customer = await store.getCustomerByPhone(phone);
      if (!customer || !customer.birthday) throw generico();
      if (pinLocked(customer)) {
        throw httpError(429,
          'Demasiados intentos. Espera 15 minutos e inténtalo otra vez.',
          'pin_locked');
      }
      if (String(input.birthday || '') !== String(customer.birthday).slice(0, 10)) {
        const locked = await pinFailed(customer);
        throw locked
          ? httpError(429,
              'Demasiados intentos. Espera 15 minutos e inténtalo otra vez.',
              'pin_locked')
          : generico();
      }
      const settings = await store.getSettings();
      const pv = Number(customer.pinVersion || 0) + 1;
      const updated = await withPoints(await store.updateCustomer(customer.id, {
        pinHash: hashPin(input.pin), pinAttempts: 0, pinLockedUntil: null,
        pinVersion: pv, lastVisitAt: new Date().toISOString(),
      }));
      await store.addEvent({
        customerId: customer.id, type: 'pin_recovered', delta: 0,
        actor: 'Automático',
        note: 'El cliente restableció su PIN con su fecha de nacimiento',
      });
      customerSessionCookie(res, customer.id, { pv });
      const notices = await store.noticesForCustomer(customer.id);
      await store.markNoticesRead(customer.id);
      return sendJson(res, 200, { ok: true, customer: publicCustomer(updated, notices, settings) });
    }

    if (route === 'POST /api/logout') {
      setCookie(res, 'jaci_cliente', '', 0);
      return sendJson(res, 200, { ok: true });
    }

    if (route === 'GET /api/me') {
      await revisionOportunistaCumple();
      const rawCustomer = await requireCustomer(req);
      if (!rawCustomer.pinHash) {
        return sendJson(res, 200, { ok: true, needsPin: true });
      }
      const customer = await withPoints(rawCustomer);
      const settings = await store.getSettings();
      const notices = await store.noticesForCustomer(customer.id);
      await store.markNoticesRead(customer.id);
      return sendJson(res, 200, { ok: true, customer: publicCustomer(customer, notices, settings) });
    }

    if (route === 'POST /api/me/wallet') {
      rateLimit(req, 'wallet', 20, 10 * 60 * 1000);
      const customer = await withPoints(await requireCustomer(req));
      const settings = await store.getSettings();
      const { id } = await wallet.upsertObject(walletCardInput(customer, settings));
      await store.updateCustomer(customer.id, { walletSaved: true });
      return sendJson(res, 200, { ok: true, saveUrl: wallet.saveUrlFor(id) });
    }

    // ---- panel: acceso ----
    if (route === 'GET /api/panel/status') {
      await revisionOportunistaCumple();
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
      const name = cleanName(input.name, 60);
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
      if (!member) {
        // Pausa breve ante PIN incorrecto: frena la fuerza bruta sin
        // bloquear a Javier si se equivoca al teclear.
        await new Promise((r) => setTimeout(r, 500));
        throw httpError(401, 'PIN incorrecto.', 'invalid_pin');
      }
      if (needsRehash(member.pinHash)) {
        await store.updateTeam(member.id, { pinHash: hashPin(input.pin) });
      }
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
        customers = await withPointsAll(customers);
        return sendJson(res, 200, {
          ok: true, customers: customers.map((c) => publicCustomer(c, null, settings)),
        });
      }

      const resetPinMatch = url.pathname.match(
        /^\/api\/panel\/customers\/([^/]+)\/reset-pin$/);
      if (req.method === 'POST' && resetPinMatch) {
        const customer = await store.getCustomer(
          decodeURIComponent(resetPinMatch[1]));
        if (!customer) throw httpError(404, 'Cliente no encontrado.', 'not_found');
        const input = await readJsonBody(req);
        if (!validCustomerPin(input.pin)) {
          throw httpError(400, 'El PIN nuevo debe ser de 4 dígitos.', 'invalid_pin');
        }
        await store.updateCustomer(customer.id, {
          pinHash: hashPin(input.pin), pinAttempts: 0, pinLockedUntil: null,
          pinVersion: Number(customer.pinVersion || 0) + 1,
        });
        await store.addEvent({
          customerId: customer.id, type: 'pin_reset', delta: 0, actor,
          note: `PIN del cliente restablecido por ${actor}`,
        });
        return sendJson(res, 200, {
          ok: true,
          customer: publicCustomer(await withPoints(customer), null, settings),
        });
      }

      const historyMatch = url.pathname.match(/^\/api\/panel\/customers\/([^/]+)\/history$/);
      if (req.method === 'GET' && historyMatch) {
        const customer = await store.getCustomer(decodeURIComponent(historyMatch[1]));
        if (!customer) throw httpError(404, 'Cliente no encontrado.', 'not_found');
        const events = await store.listEvents(customer.id);
        return sendJson(res, 200, {
          ok: true,
          customer: publicCustomer(await withPoints(customer), null, settings),
          events,
        });
      }

      const deleteMatch = url.pathname.match(/^\/api\/panel\/customers\/([^/]+)$/);
      if (req.method === 'DELETE' && deleteMatch) {
        const customer = await store.getCustomer(decodeURIComponent(deleteMatch[1]));
        if (!customer) throw httpError(404, 'Cliente no encontrado.', 'not_found');
        const input = await readJsonBody(req);
        const normalizar = (s) => String(s || '').trim().replace(/\s+/g, ' ')
          .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
        if (normalizar(input.confirmName) !== normalizar(customer.name)) {
          throw httpError(400,
            'Escribe el nombre exacto del cliente para confirmar el borrado.',
            'confirm_name_mismatch');
        }
        const conPuntos = await withPoints(customer);
        // Wallet inactiva antes de borrar; si Google falla, igual se
        // borra y ya no se actualiza más (sin cliente no hay sync).
        let walletInactive = false;
        if (customer.walletSaved && wallet.deactivateObject) {
          try {
            await wallet.deactivateObject(customer.id);
            walletInactive = true;
          } catch (err) {
            console.error(`Wallet desactivar (${err.code || 'error'}): ${err.message}`);
          }
        }
        await store.deleteCustomer(customer.id, {
          action: 'customer_deleted', actor,
          // Referencia con hash: auditoría sin nombre/teléfono/código.
          customerRef: crypto.createHash('sha256').update(customer.id).digest('hex'),
          pointsDeleted: Number(conPuntos.points) || 0,
          walletSaved: Boolean(customer.walletSaved), walletInactive,
        });
        return sendJson(res, 200, { ok: true, walletInactive });
      }

      if (route === 'GET /api/panel/audit') {
        return sendJson(res, 200, { ok: true, audit: await store.listAudit() });
      }

      if (route === 'POST /api/panel/demo') {
        let code = newCustomerCode();
        while (await store.getCustomerByCode(code)) code = newCustomerCode();
        const demo = await store.createCustomer({
          id: newId(), name: 'Cliente de prueba JACI',
          phone: '0000000000', code, birthday: null,
          stamps: 0, rewardsAvailable: 0, pointsMigrated: true,
          walletSaved: false, isDemo: true,
          lastPurchaseStampAt: null, lastVisitAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        }).catch(async (err) => {
          // Si ya existe el demo (teléfono único), se devuelve el existente.
          const existing = await store.getCustomerByPhone('0000000000');
          if (existing) return existing;
          throw err;
        });
        return sendJson(res, 201, { ok: true, customer: publicCustomer(await withPoints(demo), null, settings) });
      }

      // Sumar puntos por monto de compra. /stamp queda como alias de
      // compatibilidad; el panel usa /points. Sin mínimo: todo suma.
      if (route === 'POST /api/panel/points' || route === 'POST /api/panel/stamp') {
        const input = await readJsonBody(req);
        const customer = await store.getCustomer(String(input.customerId || ''));
        if (!customer) throw httpError(404, 'Cliente no encontrado.', 'not_found');
        const amount = Number(input.amount);
        if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) {
          throw httpError(400,
            'Escribe el monto de la compra para calcular los puntos.',
            'invalid_amount');
        }
        const now = new Date();
        const saldoAntes = await pointsLib.customerPoints(store, customer.id, now);
        const puntos = pointsLib.pointsForAmount(amount, settings, now);
        const doble = pointsLib.doublePointsActive(settings, now);
        const ev = await store.addEvent({
          customerId: customer.id, type: 'points', delta: puntos, actor,
          note: `Compra de $${amount} MXN = ${puntos} puntos` +
            (doble ? ' (promo puntos dobles x2)' : ''),
        });
        await store.addLot({
          customerId: customer.id, points: puntos, remaining: puntos,
          source: 'purchase', eventId: ev.id,
          earnedAt: now.toISOString(),
          expiresAt: pointsLib.lotExpiry(settings, now),
        });
        const updated = await withPoints(await store.updateCustomer(customer.id, {
          lastVisitAt: now.toISOString(),
        }), now);
        walletSync(updated, settings);
        const hitos = await milestoneNotices(
          updated, saldoAntes, updated.points, settings);
        return sendJson(res, 200, {
          ok: true, pointsAdded: puntos, doublePoints: doble,
          milestones: hitos,
          customer: publicCustomer(updated, null, settings),
        });
      }

      if (route === 'POST /api/panel/undo') {
        const input = await readJsonBody(req);
        const customer = await store.getCustomer(String(input.customerId || ''));
        if (!customer) throw httpError(404, 'Cliente no encontrado.', 'not_found');
        const events = await store.listEvents(customer.id);
        const lastPoints = events.find((e) => e.type === 'points');
        const lastUndo = events.find((e) => e.type === 'undo');
        if (!lastPoints || (lastUndo && lastUndo.id > lastPoints.id)) {
          throw httpError(409, 'No hay una suma de puntos reciente que anular.', 'nothing_to_undo');
        }
        // Se quita primero del lote de esa compra; si ya se gastó parte
        // en un canje, se completa de los lotes más viejos.
        const now = new Date();
        await pointsLib.expireCustomerLots(store, customer.id, now);
        let falta = lastPoints.delta;
        const lots = await store.listLots(customer.id);
        const propio = lots.find((l) => l.eventId === lastPoints.id && l.remaining > 0);
        if (propio) {
          const quita = Math.min(propio.remaining, falta);
          await store.updateLotRemaining(propio.id, propio.remaining - quita);
          falta -= quita;
        }
        if (falta > 0) {
          const resto = pointsLib.planDeduction(
            await store.listLots(customer.id), falta, now);
          if (!resto) {
            throw httpError(409,
              'Esos puntos ya se usaron en un canje y no se pueden anular.',
              'already_redeemed');
          }
          for (const cambio of resto) {
            await store.updateLotRemaining(cambio.lotId, cambio.remaining);
          }
        }
        await store.addEvent({
          customerId: customer.id, type: 'undo', delta: -lastPoints.delta, actor,
          note: `Anuló la última suma de ${lastPoints.delta} puntos`,
        });
        const updated = await withPoints(customer, now);
        walletSync(updated, settings);
        return sendJson(res, 200, {
          ok: true, customer: publicCustomer(updated, null, settings),
        });
      }

      if (route === 'POST /api/panel/redeem') {
        const input = await readJsonBody(req);
        const customer = await store.getCustomer(String(input.customerId || ''));
        if (!customer) throw httpError(404, 'Cliente no encontrado.', 'not_found');
        const eleccion = String(input.reward || 'taza');
        if (!['taza', 'descuento'].includes(eleccion)) {
          throw httpError(400, 'Elige Premio 1 o Premio 2.', 'invalid_reward');
        }
        const premioTexto = eleccion === 'descuento'
          ? settings.discountText : settings.rewardText;
        const now = new Date();
        const saldo = await pointsLib.customerPoints(store, customer.id, now);
        if (saldo < settings.goalPoints) {
          throw httpError(409,
            `${customer.name} tiene ${saldo} puntos; el premio es a los ${settings.goalPoints}.`,
            'no_reward');
        }
        const cambios = pointsLib.planDeduction(
          await store.listLots(customer.id), settings.goalPoints, now);
        for (const cambio of cambios) {
          await store.updateLotRemaining(cambio.lotId, cambio.remaining);
        }
        await store.addEvent({
          customerId: customer.id, type: 'redeem',
          delta: -settings.goalPoints, actor,
          note: `Premio entregado: ${premioTexto} (${settings.goalPoints} puntos)`,
        });
        // El ciclo canjeado se libera: el siguiente celebra sus hitos.
        await store.clearMilestonesCycle(customer.id,
          Math.max(0, Math.floor((saldo - settings.goalPoints) / settings.goalPoints)));
        const updated = await withPoints(await store.updateCustomer(customer.id, {
          lastVisitAt: now.toISOString(),
        }), now);
        walletSync(updated, settings);
        return sendJson(res, 200, {
          ok: true, reward: eleccion,
          customer: publicCustomer(updated, null, settings),
        });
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
        const customers = await withPointsAll(
          (await store.listCustomers()).filter((c) => !c.isDemo));
        const now = Date.now();
        const month = new Date().getMonth();
        const targets = customers.filter((c) => {
          if (audience === 'all') return true;
          if (audience === 'near') {
            // Cerca del premio: 80% de la meta sin llegar todavía.
            return c.points >= Math.ceil(settings.goalPoints * 0.8) &&
              c.points < settings.goalPoints;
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
          { audience, header, body, actor, kind: 'promo', automatic: false },
          targets.map((c) => c.id));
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
        const customers = await withPointsAll(
          (await store.listCustomers()).filter((c) => !c.isDemo));
        const events = await store.listEvents();
        const now = Date.now();
        const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
        const sumas = events.filter((e) => e.type === 'points');
        const byDay = [];
        for (let i = 13; i >= 0; i--) {
          const d = new Date(startOfDay.getTime() - i * 24 * 3600 * 1000);
          const next = new Date(d.getTime() + 24 * 3600 * 1000);
          byDay.push({
            day: d.toISOString().slice(0, 10),
            points: sumas.filter((e) => {
              const t = new Date(e.createdAt).getTime();
              return t >= d.getTime() && t < next.getTime();
            }).reduce((n, e) => n + e.delta, 0),
          });
        }
        const actorMap = new Map();
        for (const e of events) {
          if (!e.actor) continue;
          if (!actorMap.has(e.actor)) actorMap.set(e.actor, { actor: e.actor, points: 0, redeems: 0 });
          if (e.type === 'points') actorMap.get(e.actor).points += e.delta;
          if (e.type === 'redeem') actorMap.get(e.actor).redeems += 1;
        }
        return sendJson(res, 200, {
          ok: true,
          totalCustomers: customers.length,
          pointsToday: sumas.filter((e) =>
            new Date(e.createdAt).getTime() >= startOfDay.getTime())
            .reduce((n, e) => n + e.delta, 0),
          pointsWeek: sumas.filter((e) =>
            now - new Date(e.createdAt).getTime() < 7 * 24 * 3600 * 1000)
            .reduce((n, e) => n + e.delta, 0),
          rewardsReady: customers.reduce((n, c) =>
            n + Math.floor(c.points / settings.goalPoints), 0),
          totalRedeems: events.filter((e) => e.type === 'redeem').length,
          nearReward: customers.filter((c) =>
            c.points >= Math.ceil(settings.goalPoints * 0.8) &&
            c.points < settings.goalPoints).length,
          inactive30: customers.filter((c) =>
            now - new Date(c.lastVisitAt || c.createdAt).getTime() > 30 * 24 * 3600 * 1000).length,
          walletSaved: customers.filter((c) => c.walletSaved).length,
          byDay,
          byActor: [...actorMap.values()],
        });
      }

      if (route === 'GET /api/panel/export.csv') {
        const customers = await withPointsAll(await store.listCustomers());
        const escCsv = (v) => {
          let texto = String(v ?? '');
          // Anti inyeccion de formulas: Excel/Sheets no debe ejecutar
          // un nombre que empiece con = + - @.
          if (/^[=+\-@\t\r]/.test(texto)) texto = `'${texto}`;
          return `"${texto.replace(/"/g, '""')}"`;
        };
        const lines = [
          'nombre,telefono,codigo,cumpleanos,puntos,premios_listos,google_wallet,registro,ultima_visita',
          ...customers.map((c) => [
            c.name, c.phone, c.code, c.birthday || '', c.points,
            Math.floor(c.points / settings.goalPoints),
            c.walletSaved ? 'si' : 'no',
            (c.createdAt || '').slice(0, 10),
            (c.lastVisitAt || '').slice(0, 10),
          ].map(escCsv).join(',')),
        ];
        const data = '﻿' + lines.join('\r\n');
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="jaci-puntos-clientes.csv"',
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
        const name = cleanName(input.name, 60);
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
        const entero = (valor, min, max, mensaje) => {
          const v = Number(valor);
          if (!Number.isInteger(v) || v < min || v > max) {
            throw httpError(400, mensaje, 'invalid_settings');
          }
          return v;
        };
        if (input.pesosPerPoint !== undefined) {
          const v = Number(input.pesosPerPoint);
          if (!Number.isFinite(v) || v <= 0 || v > 1000) {
            throw httpError(400, 'Pesos por punto: mayor que 0 y hasta 1000.',
              'invalid_settings');
          }
          next.pesosPerPoint = v;
        }
        if (input.goalPoints !== undefined) {
          next.goalPoints = entero(input.goalPoints, 1, 100000,
            'Puntos para el premio: de 1 a 100000.');
        }
        if (input.rewardText !== undefined) {
          const v = String(input.rewardText).trim().slice(0, 120);
          if (!v) throw httpError(400, 'Escribe el Premio 1.', 'invalid_settings');
          next.rewardText = v;
        }
        if (input.discountText !== undefined) {
          const v = String(input.discountText).trim().slice(0, 120);
          if (!v) throw httpError(400, 'Escribe el Premio 2.', 'invalid_settings');
          next.discountText = v;
        }
        if (input.welcomePoints !== undefined) {
          next.welcomePoints = entero(input.welcomePoints, 0, 10000,
            'Puntos de bienvenida: de 0 a 10000.');
        }
        if (input.expiryMonths !== undefined) {
          next.expiryMonths = entero(input.expiryMonths, 1, 120,
            'Vigencia en meses: de 1 a 120.');
        }
        if (input.doublePointsUntil !== undefined) {
          const v = input.doublePointsUntil;
          if (v === null || v === '') {
            next.doublePointsUntil = null;
          } else if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) {
            next.doublePointsUntil = String(v);
          } else {
            throw httpError(400,
              'Fecha de fin de puntos dobles inválida (AAAA-MM-DD o vacío).',
              'invalid_settings');
          }
        }
        if (input.birthdayGreetingsEnabled !== undefined) {
          if (typeof input.birthdayGreetingsEnabled !== 'boolean') {
            throw httpError(400,
              'Felicitaciones de cumpleaños: activado o pausado.',
              'invalid_settings');
          }
          next.birthdayGreetingsEnabled = input.birthdayGreetingsEnabled;
        }
        if (input.birthdayHeader !== undefined) {
          const v = String(input.birthdayHeader).trim().slice(0, 80);
          if (!v) throw httpError(400, 'Escribe el título de la felicitación.', 'invalid_settings');
          next.birthdayHeader = v;
        }
        if (input.birthdayBody !== undefined) {
          const v = String(input.birthdayBody).trim().slice(0, 300);
          if (!v) throw httpError(400, 'Escribe el mensaje de la felicitación.', 'invalid_settings');
          next.birthdayBody = v;
        }
        if (input.noticeMonthlyLimit !== undefined) {
          next.noticeMonthlyLimit = entero(input.noticeMonthlyLimit, 0, 31,
            'Límite de avisos inválido.');
        }
        const saved = await store.saveSettings(next);
        // Premio/meta/pesos vigentes sin reimprimir tarjetas físicas:
        // la impresa solo dice «Tu premio». Al cambiarlos se refresca
        // Google Wallet de quien ya la guardó y sale un aviso automático
        // (no cuenta contra el límite de promos) con el premio vigente.
        const cambioPremio = ['pesosPerPoint', 'goalPoints', 'rewardText',
          'discountText'].some((key) =>
          next[key] !== undefined && next[key] !== settings[key]);
        let rewardNoticeRecipients = 0;
        let walletSynced = 0;
        if (cambioPremio) {
          const customers = (await store.listCustomers())
            .filter((c) => !c.isDemo);
          const header = 'Tu premio JACI Puntos';
          const body = `Ahora a los ${saved.goalPoints.toLocaleString('es-MX')} ` +
            `puntos eliges: ${saved.rewardText} o ${saved.discountText}. ` +
            `1 punto por cada $${saved.pesosPerPoint}. ` +
            'Tu tarjeta física sigue sirviendo.';
          if (customers.length) {
            await store.addNotice({
              audience: 'reward-change-auto', header, body,
              actor: 'Automático', kind: 'reward', automatic: true,
            }, customers.map((c) => c.id));
            rewardNoticeRecipients = customers.length;
          }
          for (const customer of customers.filter((c) => c.walletSaved)) {
            const vigente = await withPoints(customer);
            await walletSync(vigente, saved);
            walletSynced += 1;
            try {
              await wallet.addMessage(customer.id, header, body);
            } catch (err) {
              console.error(`Wallet premio (${err.code || 'error'}): ${err.message}`);
            }
          }
        }
        return sendJson(res, 200, {
          ok: true, ...saved,
          doublePointsActive: pointsLib.doublePointsActive(saved),
          rewardNoticeRecipients, walletSynced,
        });
      }
    }

    return sendJson(res, 404, { ok: false, error: 'Ruta no encontrada', code: 'not_found' });
  }

  return { handle, store, runBirthdayGreetings };
}

module.exports = { createApp };
