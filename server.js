'use strict';
/*
 * JACI Puntos - app completa con dos interfaces separadas:
 * - Cliente en `/` y panel del equipo en `/panel` (lib/app.js), con
 *   clientes/puntos en Postgres de Neon (DATABASE_URL; sin ella, memoria
 *   temporal solo para pruebas locales).
 * - Puente con Google Wallet: crea/actualiza el objeto de fidelidad y
 *   genera el enlace «Guardar en Google Wallet». Los endpoints
 *   /wallet/* con secreto se mantienen por compatibilidad.
 *
 * Seguridad:
 * - La llave de la cuenta de servicio se lee de un archivo secreto de
 *   Render (/etc/secrets/google-wallet-key.json) o de la variable
 *   GOOGLE_WALLET_KEY_JSON. Nunca se imprime ni se devuelve.
 * - Los endpoints /wallet/* exigen la cabecera x-jaci-secret igual a
 *   JACI_SHARED_SECRET. Ese secreto nunca llega al navegador.
 * - Unica dependencia npm: `pg` (driver de Postgres), cargada solo si
 *   hay DATABASE_URL.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 10000);
const ISSUER_ID = process.env.GOOGLE_WALLET_ISSUER_ID || '3388000000023273989';
const CLASS_SUFFIX = process.env.GOOGLE_WALLET_CLASS_SUFFIX || 'jaci-sellos';
const CLASS_ID = `${ISSUER_ID}.${CLASS_SUFFIX}`;
const API_BASE = (process.env.GOOGLE_WALLET_API_BASE ||
  'https://walletobjects.googleapis.com/walletobjects/v1').replace(/\/+$/, '');
const TOKEN_URL = process.env.GOOGLE_OAUTH_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const KEY_PATH = process.env.GOOGLE_WALLET_KEY_PATH || '/etc/secrets/google-wallet-key.json';
const SHARED_SECRET = process.env.JACI_SHARED_SECRET || '';
const LOGO_PATH = path.join(__dirname, 'public', 'logo.png');
const MAX_BODY_BYTES = 64 * 1024;

// ---------- Llave de la cuenta de servicio ----------
let serviceAccount = null;
let keyError = null;
function loadServiceAccount() {
  if (serviceAccount || keyError) return serviceAccount;
  try {
    let raw = process.env.GOOGLE_WALLET_KEY_JSON || '';
    if (!raw) raw = fs.readFileSync(KEY_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed.client_email || !parsed.private_key) {
      throw new Error('la llave no trae client_email/private_key');
    }
    serviceAccount = { clientEmail: parsed.client_email, privateKey: parsed.private_key };
  } catch (err) {
    keyError = err;
    serviceAccount = null;
  }
  return serviceAccount;
}

// ---------- JWT RS256 con crypto ----------
function base64url(input) {
  return Buffer.from(input).toString('base64url');
}
function signJwt(claims, privateKey) {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64url(JSON.stringify(claims));
  const signingInput = `${header}.${payload}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(signingInput), privateKey);
  return `${signingInput}.${signature.toString('base64url')}`;
}

// ---------- Access token OAuth2 (cacheado) ----------
let cachedToken = null; // { value, expiresAt }
async function getAccessToken() {
  const sa = loadServiceAccount();
  if (!sa) {
    const e = new Error('Llave de Google Wallet no configurada en el servidor');
    e.status = 503; e.code = 'key_not_configured';
    throw e;
  }
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.expiresAt > now + 60) return cachedToken.value;

  const assertion = signJwt({
    iss: sa.clientEmail,
    scope: 'https://www.googleapis.com/auth/wallet_object.issuer',
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  }, sa.privateKey);

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    const e = new Error('Google rechazo la autenticacion del servidor');
    e.status = 502; e.code = 'google_auth_failed'; e.googleStatus = res.status;
    throw e;
  }
  cachedToken = {
    value: data.access_token,
    expiresAt: now + Number(data.expires_in || 3600),
  };
  return cachedToken.value;
}

// ---------- Llamadas a la API de Google Wallet ----------
async function googleRequest(method, resourcePath, body) {
  const token = await getAccessToken();
  const res = await fetch(`${API_BASE}${resourcePath}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}

function googleError(result, action) {
  const msg = result.data && result.data.error && result.data.error.message;
  const e = new Error(`Google Wallet no pudo ${action} (HTTP ${result.status})` +
    (msg ? `: ${String(msg).slice(0, 300)}` : ''));
  e.status = 502; e.code = 'google_wallet_error'; e.googleStatus = result.status;
  return e;
}

// ---------- Objeto de fidelidad ----------
function sanitizeCustomerId(customerId) {
  const clean = String(customerId || '')
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 64);
  return clean;
}
function objectIdFor(customerId) {
  const clean = sanitizeCustomerId(customerId);
  if (!clean) {
    const e = new Error('customerId invalido');
    e.status = 400; e.code = 'invalid_customer_id';
    throw e;
  }
  return `${ISSUER_ID}.${clean}`;
}

function loyaltyObjectBody(input, { includeClass = true } = {}) {
  // JACI Puntos: «64 pts · te faltan 36». Los campos stamps/goalStamps
  // se siguen aceptando por compatibilidad de /wallet/*.
  const esPuntos = input.points !== undefined && input.points !== null;
  const saldo = Number(esPuntos ? input.points : input.stamps);
  const meta = Number(esPuntos ? input.goalPoints : input.goalStamps);
  const balance = esPuntos
    ? (saldo >= meta
        ? `${saldo} pts · ¡premio listo!`
        : `${saldo} pts · te faltan ${meta - (saldo % meta)}`)
    : `${saldo} de ${meta}`;
  const body = {
    id: objectIdFor(input.customerId),
    state: 'ACTIVE',
    accountId: String(input.code),
    accountName: String(input.name),
    loyaltyPoints: {
      label: esPuntos ? 'Puntos' : 'Sellos',
      balance: { string: balance },
    },
    barcode: {
      type: 'QR_CODE',
      value: String(input.code),
      alternateText: String(input.code),
    },
  };
  if (includeClass) body.classId = CLASS_ID;
  if (input.rewardText) {
    body.textModulesData = [{
      header: 'Tu premio',
      body: String(input.rewardText),
      id: 'premio',
    }];
  }
  return body;
}

async function upsertObject(input) {
  const body = loyaltyObjectBody(input);
  const created = await googleRequest('POST', '/loyaltyObject', body);
  if (created.ok) return { id: body.id, created: true };
  if (created.status === 409) {
    const patched = await googleRequest(
      'PATCH', `/loyaltyObject/${encodeURIComponent(body.id)}`,
      loyaltyObjectBody(input, { includeClass: false }));
    if (patched.ok) return { id: body.id, created: false };
    throw googleError(patched, 'actualizar la tarjeta');
  }
  throw googleError(created, 'crear la tarjeta');
}

async function addMessage(customerId, header, bodyText) {
  const id = objectIdFor(customerId);
  const result = await googleRequest(
    'POST', `/loyaltyObject/${encodeURIComponent(id)}/addMessage`, {
      message: {
        header: String(header),
        body: String(bodyText),
        messageType: 'TEXT_AND_NOTIFY',
      },
    });
  if (!result.ok) throw googleError(result, 'enviar el aviso');
  return id;
}

async function deactivateObject(customerId) {
  const id = objectIdFor(customerId);
  const result = await googleRequest(
    'PATCH', `/loyaltyObject/${encodeURIComponent(id)}`,
    { state: 'INACTIVE' });
  if (result.ok || result.status === 404) return id;
  throw googleError(result, 'desactivar la tarjeta');
}

function saveUrlFor(objectId) {
  const sa = loadServiceAccount();
  if (!sa) {
    const e = new Error('Llave de Google Wallet no configurada en el servidor');
    e.status = 503; e.code = 'key_not_configured';
    throw e;
  }
  const now = Math.floor(Date.now() / 1000);
  const jwt = signJwt({
    iss: sa.clientEmail,
    aud: 'google',
    typ: 'savetowallet',
    iat: now,
    exp: now + 3600,
    payload: { loyaltyObjects: [{ id: objectId }] },
  }, sa.privateKey);
  return `https://pay.google.com/gp/v/save/${jwt}`;
}

// ---------- HTTP ----------
function sendJson(res, status, obj) {
  const data = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function secretMatches(provided) {
  if (!SHARED_SECRET || !provided) return false;
  // Hash de ambos lados: comparacion en tiempo constante sin filtrar largo.
  const a = crypto.createHash('sha256').update(String(provided)).digest();
  const b = crypto.createHash('sha256').update(SHARED_SECRET).digest();
  return crypto.timingSafeEqual(a, b);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const e = new Error('Cuerpo demasiado grande');
        e.status = 413; e.code = 'body_too_large';
        reject(e);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        const e = new Error('JSON invalido');
        e.status = 400; e.code = 'invalid_json';
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function requireFields(input, fields) {
  for (const field of fields) {
    if (input[field] === undefined || input[field] === null || input[field] === '') {
      const e = new Error(`Falta el campo ${field}`);
      e.status = 400; e.code = 'missing_field';
      throw e;
    }
  }
}
function validateCardInput(input) {
  requireFields(input, ['customerId', 'name', 'code']);
  const esPuntos = input.points !== undefined && input.points !== null;
  const saldo = Number(esPuntos ? input.points : input.stamps);
  const meta = Number(esPuntos ? input.goalPoints : input.goalStamps);
  if (!Number.isFinite(saldo) || saldo < 0 ||
      !Number.isFinite(meta) || meta < 1) {
    const e = new Error('points/goalPoints invalidos');
    e.status = 400; e.code = 'invalid_points';
    throw e;
  }
}

// ---------- App JACI Puntos (cliente `/` + panel `/panel`) ----------
const { createApp } = require('./lib/app');
// sharedSecret: el mismo de /wallet/*, para POST /api/cron/birthdays.
const app = createApp(
  { upsertObject, addMessage, saveUrlFor, deactivateObject },
  { sharedSecret: SHARED_SECRET });

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (req.headers['x-forwarded-proto'] === 'https' ||
      process.env.RENDER === 'true') {
    res.setHeader('Strict-Transport-Security',
      'max-age=31536000; includeSubDomains');
  }
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, {
        ok: true,
        service: 'jaci-wallet-server',
        classId: CLASS_ID,
        keyConfigured: Boolean(loadServiceAccount()),
        secretConfigured: Boolean(SHARED_SECRET),
        db: app.store.kind,
        setupConfigured: Boolean(process.env.JACI_SETUP_CODE),
      });
    }

    if (req.method === 'GET' && url.pathname === '/logo.png') {
      const logo = fs.readFileSync(LOGO_PATH);
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': logo.length,
        'Cache-Control': 'public, max-age=86400',
      });
      return res.end(logo);
    }

    if (url.pathname.startsWith('/wallet/')) {
      if (req.method !== 'POST') {
        return sendJson(res, 405, { ok: false, error: 'Metodo no permitido', code: 'method_not_allowed' });
      }
      if (!SHARED_SECRET) {
        return sendJson(res, 503, { ok: false, error: 'Secreto compartido no configurado', code: 'secret_not_configured' });
      }
      if (!secretMatches(req.headers['x-jaci-secret'])) {
        return sendJson(res, 401, { ok: false, error: 'No autorizado', code: 'unauthorized' });
      }
      const input = await readJsonBody(req);

      if (url.pathname === '/wallet/save-link') {
        validateCardInput(input);
        const { id } = await upsertObject(input);
        return sendJson(res, 200, { ok: true, objectId: id, saveUrl: saveUrlFor(id) });
      }

      if (url.pathname === '/wallet/update') {
        validateCardInput(input);
        const id = objectIdFor(input.customerId);
        const patched = await googleRequest(
          'PATCH', `/loyaltyObject/${encodeURIComponent(id)}`,
          loyaltyObjectBody(input, { includeClass: false }));
        if (!patched.ok) throw googleError(patched, 'actualizar la tarjeta');
        if (input.message) {
          const header = input.message.header || 'JACI Puntos';
          const bodyText = input.message.body || String(input.message);
          await addMessage(input.customerId, header, bodyText);
        }
        return sendJson(res, 200, { ok: true, objectId: id });
      }

      if (url.pathname === '/wallet/message') {
        requireFields(input, ['customerId', 'header', 'body']);
        const id = await addMessage(input.customerId, input.header, input.body);
        return sendJson(res, 200, { ok: true, objectId: id });
      }

      return sendJson(res, 404, { ok: false, error: 'Ruta no encontrada', code: 'not_found' });
    }

    // Todo lo demás es la app: cliente `/`, panel `/panel` y su API.
    return await app.handle(req, res, url);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error(`Error ${err.code || 'internal'}: ${err.message}`);
    return sendJson(res, status, {
      ok: false,
      error: err.message || 'Error interno',
      code: err.code || 'internal_error',
      ...(err.googleStatus ? { googleStatus: err.googleStatus } : {}),
    });
  }
});

server.listen(PORT, () => {
  console.log(`jaci-wallet-server escuchando en puerto ${PORT}, clase ${CLASS_ID}`);
});
