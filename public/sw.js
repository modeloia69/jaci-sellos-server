'use strict';
/*
 * Service worker JACI Puntos (solo cliente, sin tienda de apps).
 * - La app abre rápido: cáscara (HTML/JS/iconos) en caché.
 * - Sin internet un momento: se muestra la última tarjeta guardada
 *   (/api/me y /api/config en caché) y la página avisa que el saldo
 *   puede no estar actualizado. Al volver la conexión, red primero.
 * - Nunca se cachean respuestas del panel ni acciones (POST): solo
 *   GET de cáscara y esos dos datos del cliente.
 */
const CACHE = 'jaci-puntos-v3';
const DATOS = 'jaci-puntos-datos-v1';
const CASCARA = [
  '/',
  '/manifest.json',
  '/pwa.js',
  '/qrcode.js',
  '/qrcode-utf8.js',
  '/qr-codigo.js',
  '/tarjeta-fisica.js',
  '/logo-transparente.png',
  '/abeja.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
];
const DATOS_CLIENTE = ['/api/me', '/api/config'];

self.addEventListener('install', (ev) => {
  ev.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(CASCARA))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil(
    caches.keys()
      .then((nombres) => Promise.all(nombres
        .filter((n) => n !== CACHE && n !== DATOS)
        .map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

function conAvisoCache(respuesta) {
  const cabeceras = new Headers(respuesta.headers);
  cabeceras.set('x-jaci-desde-cache', '1');
  return respuesta.blob().then((cuerpo) => new Response(cuerpo, {
    status: respuesta.status,
    statusText: respuesta.statusText,
    headers: cabeceras,
  }));
}

self.addEventListener('fetch', (ev) => {
  const url = new URL(ev.request.url);
  if (ev.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // El panel de Javier no es app instalable: siempre red, sin caché.
  if (url.pathname === '/panel') return;

  // Datos del cliente: red primero, último saldo guardado si falla.
  if (DATOS_CLIENTE.includes(url.pathname)) {
    ev.respondWith(
      fetch(ev.request)
        .then((res) => {
          if (res.ok) {
            const copia = res.clone();
            caches.open(DATOS).then((c) => c.put(ev.request, copia));
          }
          return res;
        })
        .catch(() => caches.open(DATOS)
          .then((c) => c.match(ev.request))
          .then((guardado) => (guardado
            ? conAvisoCache(guardado)
            : new Response(JSON.stringify({ error: 'Sin conexión.' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json; charset=utf-8' },
            }))))
    );
    return;
  }

  // API del panel y cualquier otra API: siempre red, sin caché.
  if (url.pathname.startsWith('/api/')) return;

  // Cáscara: caché primero y refresco en segundo plano; navegaciones
  // sin conexión caen a la cáscara guardada.
  ev.respondWith(
    caches.match(ev.request, { ignoreSearch: true }).then((guardado) => {
      const red = fetch(ev.request)
        .then((res) => {
          if (res.ok && CASCARA.includes(url.pathname)) {
            const copia = res.clone();
            caches.open(CACHE).then((c) => c.put(url.pathname, copia));
          }
          return res;
        })
        .catch(() => guardado || caches.match('/'));
      return guardado || red;
    })
  );
});
