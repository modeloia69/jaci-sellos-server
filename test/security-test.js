'use strict';
/* Pruebas de seguridad (auditoria 2026-12-31): cabeceras, CSRF por
 * origen, cumpleanos real, CSV sin formulas, sesion de panel revocada
 * al desactivar, reset de PIN invalida sesiones y flujo normal intacto.
 * En memoria, sin DATABASE_URL ni cuentas reales. */
process.env.JACI_SETUP_CODE = 'codigo-prueba';
process.env.JACI_SESSION_SECRET = 'secreto-prueba-sesiones';
delete process.env.DATABASE_URL;
const http = require('node:http');
const { createApp } = require('../lib/app');

let failures = 0;
function check(name, cond) {
  console.log(`${cond ? 'OK  ' : 'FALLO'} ${name}`);
  if (!cond) failures += 1;
}

const wallet = {
  async upsertObject() { return { id: 'x' }; },
  async addMessage() { return 'x'; },
  saveUrlFor() { return 'https://example.invalid/save'; },
  async deactivateObject() { return 'x'; },
};

async function main() {
  const app = createApp(wallet, { sharedSecret: 'secreto-prueba' });
  const server = http.createServer((req, res) =>
    app.handle(req, res, new URL(req.url, 'http://localhost'))
      .catch((e) => { res.writeHead(e.status || 500); res.end(JSON.stringify({ error: e.message })); }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
    return { status: res.status, data, headers: res.headers,
      cookie: (res.headers.getSetCookie() || []).map((c) => c.split(';')[0]).join('; ') };
  };

  // Cabeceras de seguridad en la interfaz del cliente.
  const home = await call('GET', '/');
  check('cabecera nosniff', home.headers.get('x-content-type-options') === 'nosniff');
  check('cabecera anti-iframe', home.headers.get('x-frame-options') === 'DENY');
  check('CSP frame-ancestors', (home.headers.get('content-security-policy') || '').includes("frame-ancestors 'none'"));

  // CSRF: POST con Origin de otro sitio se rechaza.
  const csrf = await call('POST', '/api/register',
    { name: 'X', phone: '9981112233', birthday: '1990-01-01', pin: '1234' },
    { Origin: 'https://sitio-malicioso.example' });
  check('CSRF origen ajeno rechazado 403', csrf.status === 403);

  // Cumpleanos imposible o futuro se rechaza; el bueno registra.
  const malCumple = await call('POST', '/api/register',
    { name: '=2+5 Formula', phone: '9981112233', birthday: '1990-02-30', pin: '1234' });
  check('cumpleanos inexistente rechazado', malCumple.status === 400);
  const futuro = await call('POST', '/api/register',
    { name: 'X', phone: '9981112233', birthday: '2999-01-01', pin: '1234' });
  check('cumpleanos futuro rechazado', futuro.status === 400);
  const reg = await call('POST', '/api/register',
    { name: '=2+5 Formula', phone: '9981112233', birthday: '1990-05-10', pin: '1234' });
  const clienteId = reg.data.customer.id;

  // Panel: setup + login + sumar puntos (flujo intacto).
  const setup = await call('POST', '/api/panel/setup',
    { setupCode: 'codigo-prueba', name: 'Javier', pin: '987654' });
  check('setup panel ok', setup.status === 201);
  const panel = { Cookie: setup.cookie };
  const suma = await call('POST', '/api/panel/points',
    { customerId: clienteId, amount: 250 }, panel);
  check('sumar puntos sigue funcionando', suma.status === 200 && suma.data.pointsAdded === 25);

  // CSV: el nombre con = no sale como formula.
  const csv = await call('GET', '/api/panel/export.csv', undefined, panel);
  check('CSV sin inyeccion de formula', csv.data.raw.includes(`"'=2+5 Formula"`));

  // Reset de PIN invalida la sesion anterior del cliente.
  const loginAntes = await call('POST', '/api/login', { phone: '9981112233', pin: '1234' });
  check('login cliente ok', loginAntes.status === 200);
  const reset = await call('POST', `/api/panel/customers/${clienteId}/reset-pin`,
    { pin: '5555' }, panel);
  check('reset PIN panel ok', reset.status === 200);
  const meViejo = await call('GET', '/api/me', undefined, { Cookie: loginAntes.cookie });
  check('sesion anterior invalidada tras reset', meViejo.status === 401);
  const loginNuevo = await call('POST', '/api/login', { phone: '9981112233', pin: '5555' });
  check('login con PIN nuevo ok', loginNuevo.status === 200);

  // Desactivar equipo revoca su sesion de panel.
  const alta = await call('POST', '/api/panel/team', { name: 'Ayudante', pin: '111222' }, panel);
  check('alta equipo ok', alta.status === 201);
  const loginAyudante = await call('POST', '/api/panel/login', { pin: '111222' });
  check('login ayudante ok', loginAyudante.status === 200);
  const desact = await call('POST',
    `/api/panel/team/${alta.data.member.id}/deactivate`, {}, panel);
  check('desactivar equipo ok', desact.status === 200);
  const usoRevocado = await call('GET', '/api/panel/customers', undefined,
    { Cookie: loginAyudante.cookie });
  check('sesion de desactivado revocada', usoRevocado.status === 401);
  const panelSigue = await call('GET', '/api/panel/customers', undefined, panel);
  check('panel de Javier sigue entrando', panelSigue.status === 200);

  server.close();
  console.log(failures ? `security-test: ${failures} FALLOS` : 'security-test: todo OK');
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
