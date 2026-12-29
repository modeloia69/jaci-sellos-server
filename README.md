# JACI Puntos — app completa en Render (dos interfaces)

App de tarjeta de sellos de **Impresiones y diseños JACI** con dos
interfaces separadas sobre el mismo servidor:

| Interfaz | Ruta | Para quién |
|---|---|---|
| Cliente | `/` | Registro, su tarjeta con saldo de puntos, progreso y QR, reingreso con teléfono + PIN de 4 dígitos, botón «Añadir a Google Wallet». Nada del panel. |
| Panel | `/panel` | Solo equipo JACI, con PIN: sumar puntos por monto, anular, canjear, avisos, estadísticas, QR de mostrador, equipo y configuración. Este enlace no se comparte con clientes. |

Esquema JACI Puntos ordenado por Javier el 2026-12-28 (editable desde
el panel): **1 punto por cada $10 MXN, sin mínimo** (todo suma, copias
también: $30→3, $250→25). Se cuentan decenas completas hacia abajo
($29→2) y una compra menor de $10 suma 1 punto; el panel lo explica y
muestra la vista previa antes de sumar. **100 puntos = premio a
elegir**: taza personalizada gratis o $50 de descuento; al canjear se
descuentan 100 y los puntos extra no se pierden. Bienvenida: 10
puntos. Hitos celebrados en el camino: 25 🐝 «Ya eres cliente JACI»,
50 🍯 mitad del camino, 75 ⭐ ya casi y 100 🎁 premio listo, con aviso
automático (web + Wallet) una vez por hito y ciclo, sin contar contra
el límite de promos. Cerca del premio: 80–99 puntos.
Vigencia: 12 meses por lote (FIFO al canjear: primero vencen, primero
se gastan). Promo puntos dobles x2 activable en Configuración con
fecha de fin. En el panel Javier escribe el monto y los puntos se
calculan solos (con vista previa). Anular quita la última suma.

Felicitación automática de cumpleaños (pedido de Javier 2026-12-28,
«que el mensaje no parezca vender»): el día exacto en
**America/Cancun**, cada cliente con fecha registrada recibe una sola
felicitación personalizada por año — título «🎂 ¡Feliz cumpleaños,
{nombre}!» y cuerpo «Que hoy te consientan mucho y la pases de lo
mejor con los tuyos. Un abrazo de parte de JACI. 🐝», sin puntos, sin
premio y sin venta. Llega a su tarjeta web y por `addMessage` a Google
Wallet si la guardó. Quien nació un **29 de febrero** la recibe el
**28 de febrero en años no bisiestos** (el 29 en bisiestos). En
Configuración del panel se puede pausar y editar título/cuerpo
(`{nombre}` = primer nombre); en Avisos el historial la marca como
automática y **no cuenta contra el límite mensual** de avisos de
promo. Disparo: `POST /api/cron/birthdays` con cabecera
`x-jaci-secret` (el mismo `JACI_SHARED_SECRET` de `/wallet/*`; sin
secreto válido → 401), que el programador externo llama a diario y de
paso despierta el Render gratuito; además, al cargar cliente o panel
se hace una revisión oportunista (máximo cada 10 min) por si el cron
falló. El candado idempotente es la tabla `jaci_birthday_greetings`
(llave primaria cliente+año): cron y revisión a la vez mandan una
sola. Las columnas `kind`/`automatic` de `jaci_notices` se agregan con
`ALTER ... IF NOT EXISTS`, sin borrar datos.

Migraciones al arrancar, idempotentes y sin borrar datos: sellos →
puntos (1 sello = 20 puntos; premio listo = 100, lote a 12 meses,
`points_migrated`) y regreso desde números grandes (`scaleVersion` 2 →
3, una sola vez: lotes, resto, delta y notas del historial y avisos de
hito se dividen entre 10, con redondeo hacia arriba a favor del
cliente si queda fracción; 640→64 y un premio listo 1,000→100 sigue
listo. Los textos editados por Javier se conservan y los hitos ya
alcanzados se marcan sin mandar aviso). Una BD ya en la escala
original (`scaleVersion` 1 o sin marca) no divide saldos.
`stamps`/`rewards_available` quedan como registro histórico.

PIN del cliente (pedido de Javier 2026-12-28): al registrarse crea su
PIN de 4 dígitos con confirmación y deja su cumpleaños obligatorio
(«para felicitarte y recuperar tu PIN»). Reingreso: teléfono + PIN;
el código `JACI-XXXXXX` queda solo como identificador/QR para escanear
en el panel. PIN con hash scrypt+salt; 5 intentos fallidos bloquean
15 minutos. Cliente viejo sin PIN: entra una vez con su código, crea
su PIN y agrega su cumpleaños si no lo tenía. **PIN olvidado se
resuelve en automático, sin Javier**: teléfono + fecha de nacimiento
registrada → PIN nuevo ahí mismo (`POST /api/recover-pin`, error
genérico que no revela si el teléfono existe, intentos limitados con
bloqueo, auditoría `pin_recovered` visible en el panel y sesiones
anteriores invalidadas vía `pin_version`). WhatsApp queda solo como
último recurso chiquito en esa pantalla. Javier también puede
restablecer el PIN desde el panel (botón en la tarjeta del cliente,
con auditoría `pin_reset`) como respaldo. Sesión recordada 180 días
con botón salir.

Google Wallet: clase aprobada `3388000000023273989.jaci-sellos`. Solo
Google; en iPhone se usa la tarjeta web. Sin NFC: todo por QR/código.
El QR de la tarjeta del cliente (web y Wallet) codifica exactamente su
código pelón `JACI-XXXXXX`. En el panel, «📷 Escanear QR del cliente»
abre la cámara, lee ese QR y deja al cliente listo para sumar puntos sin
recapturar; la búsqueda manual por código/teléfono/nombre sigue igual.
La cámara exige HTTPS (`getUserMedia`): en Render lo hay; en local
funciona en `localhost`. Si el permiso se niega o no hay cámara, el
panel lo dice y queda la búsqueda manual.
Tarjeta física imprimible (pedido de Javier 2026-12-28, para clientes
adultos y jóvenes que no quieran Wallet): en la tarjeta de cada
cliente del panel (búsqueda por nombre/teléfono/código, escáner QR o
lista de Clientes) el botón «🪪 Imprimir tarjeta física» abre la vista
previa en tamaño tarjeta de crédito **85 × 55 mm**, letra grande y
alto contraste, con el **logo una sola vez** en toda la tarjeta.
Diseño A elegido por Javier de demo: **dorado degradado premium**
`linear-gradient(135deg,#ffe066,#F5C200 45%,#c99300)` con brillo
diagonal suave en una cara, frente y reverso (QR sobre caja blanca),
estilo tarjeta premium sin copiar a nadie.
Opción predeterminada **«Una sola cara»**, pensada para papel carta
común sin impresora especial y con pocos datos, tipo tarjeta de
lealtad limpia (inspiración en los datos de una tarjeta física de
lealtad, sin copiar diseño ni marca de nadie): marca JACI grande una
sola vez, nombre del cliente, código bien visible, QR grande para
escanear y regla corta «1 punto por cada $10 · 100 pts = premio»,
casi nada más — sin slogan ni WhatsApp. Se recorta por la guía y
enmicada dura más. Opción secundaria **«Frente y reverso»**: frente
solo con marca grande y nombre, reverso con QR, código grande y regla
corta, sin logo repetido. El QR codifica
el código del cliente, el mismo que el escáner del panel lee para
sumar puntos. **Sin PIN, teléfono ni cumpleaños.** Impresión en hoja
carta con guías de corte punteadas y medidas exactas en mm
(`@media print`, `print-color-adjust:exact`), copias 1/2/4/8 según la
opción elegida. Respaldo: descarga PNG 300 DPI (1004 × 650 px) de la
opción elegida. Nada se imprime solo: Javier toca «Imprimir» y elige
en el diálogo del navegador (papel Carta, escala 100%, «Gráficos de
fondo» para el amarillo). La lógica de datos/medidas vive en
`public/tarjeta-fisica.js` (también se prueba en Node).

App instalable sin tienda (pedido de Javier 2026-12-28, «sea como si
fuera una app»): **solo la interfaz del cliente** es PWA instalable
«JACI Puntos» — el panel de Javier no, él sí le entiende. Botón
«📲 Instalar app JACI» en su tarjeta: en Android/Chrome usa
`beforeinstallprompt`; en iPhone muestra los pasos cortos Compartir →
«Agregar a pantalla de inicio». Icono amarillo `#F5C200` con la abeja
(192/512, maskable y apple-touch-icon), abre a pantalla completa
(`display: standalone`, `public/manifest.json`). Service worker
(`public/sw.js`, registrado desde `public/pwa.js`): cáscara en caché
para abrir rápido y, si falla el internet un momento, muestra el
último saldo guardado (`/api/me` + `/api/config` en caché y respaldo
en el teléfono) con aviso de que puede no estar actualizado; al
volver la conexión se actualiza solo. Nunca cachea la API del panel
ni acciones POST, y `/panel` siempre va por red. Es la tercera vía
junto a Google Wallet y la tarjeta física impresa, para adultos y
jóvenes que no quieran Wallet o no le entiendan.

Al sumar/anular/canjear la tarjeta de Wallet se actualiza sola con
«64 pts · te faltan 36» (sin
bloquear el panel si Google falla) y los avisos segmentados llegan por
`addMessage` a quien ya guardó su tarjeta.

## Arquitectura

- `server.js` — arranque, `/health`, `/logo.png` y puente Google Wallet
  (`/wallet/*` con secreto, compatibilidad con la versión anterior).
- `lib/app.js` — API e interfaces (`/`, `/panel`, `/api/*`).
- `lib/points.js` — lógica JACI Puntos: escala, x2, lotes FIFO,
  vencimiento, hitos y migraciones sellos→puntos y regreso /10
  (reloj inyectable).
- `lib/birthdays.js` — felicitación automática de cumpleaños: fecha en
  America/Cancun, regla del 29 de febrero, primer nombre y texto
  aprobado sin venta.
- `lib/db.js` — datos: Postgres de Neon con `DATABASE_URL`; sin ella,
  memoria temporal **solo para pruebas locales**.
- `public/cliente.html`, `public/panel.html` — interfaces (CSS/JS en el
  mismo archivo, marca JACI amarillo `#F5C200`).
- `public/qrcode.js` + `public/qrcode-utf8.js` — generador QR de
  Kazuhiko Arase (MIT), vendorizado para no sumar dependencias npm.
- `public/jsQR.js` (+ `public/LICENSE-jsQR.txt`) — lector QR jsQR
  1.4.0 (Apache-2.0), vendorizado sin CDN como respaldo cuando el
  navegador no trae `BarcodeDetector` nativo (el escáner usa el
  nativo primero). `public/qr-codigo.js` interpreta lo escaneado:
  acepta el código pelón o dentro de una URL y rechaza QR ajenos
  (incluido el de mostrador, que no lleva código).
- Única dependencia npm: **`pg`** (driver oficial de Postgres), cargada
  solo si hay `DATABASE_URL`. Se eligió `pg` sobre el cliente HTTP de
  Neon porque es el driver estándar, funciona igual contra cualquier
  Postgres y no ata el código a un proveedor.

## Variables de entorno

| Variable | Obligatoria | Para qué |
|---|---|---|
| `DATABASE_URL` | **Sí, en producción** | Postgres de Neon. Sin ella los datos viven en memoria y se pierden al reiniciar. |
| `JACI_SETUP_CODE` | Sí, primera vez | Código de instalación de un solo uso: con él Javier crea su PIN del dueño en `/panel`. Después puede borrarse. |
| Llave de cuenta de servicio | Sí | Archivo secreto de Render en `/etc/secrets/google-wallet-key.json`, o variable `GOOGLE_WALLET_KEY_JSON`. |
| `JACI_SHARED_SECRET` | Sí | Secreto de los endpoints `/wallet/*` y firma de sesiones si no hay `JACI_SESSION_SECRET`. Nunca llega al navegador. |
| `JACI_SESSION_SECRET` | No | Firma de cookies de sesión (panel 12 h, cliente 180 días). |
| `PORT` | No | Render la pone sola. Local: 10000. |
| `GOOGLE_WALLET_ISSUER_ID` / `GOOGLE_WALLET_CLASS_SUFFIX` | No | Por defecto `3388000000023273989` / `jaci-sellos`. |

Seguridad: PIN de equipo con hash scrypt + salt, cookie de sesión firmada
HMAC HttpOnly, códigos de cliente aleatorios no adivinables
(`JACI-XXXXXX`), rate limit básico en registro/reingreso/PIN/setup,
sin secretos en frontend ni en logs.

## Desplegar en Render (servicio existente `jaci-sellos-server`)

1. Sube el código al repo `modeloia69/jaci-sellos-server` (sin llave ni
   secretos; el `.gitignore` los excluye). Archivos nuevos/cambiados:
   `server.js`, `package.json`, `package-lock.json`, `lib/app.js`,
   `lib/db.js`, `public/cliente.html`, `public/panel.html`,
   `public/qrcode.js`, `public/qrcode-utf8.js`, `public/qr-codigo.js`,
   `public/jsQR.js`, `public/LICENSE-jsQR.txt`, `lib/points.js`, `lib/birthdays.js`,
   `test/app-test.js`, `test/qr-test.js`, `test/points-test.js`,
   `test/birthdays-test.js`, `public/tarjeta-fisica.js`,
   `test/tarjeta-fisica-test.js`, `public/manifest.json`,
   `public/sw.js`, `public/pwa.js`, `public/icon-192.png`,
   `public/icon-512.png`, `public/icon-maskable-512.png`,
   `public/apple-touch-icon.png`, `test/pwa-test.js`,
   `README.md`, `PRUEBAS.md`.
2. En Render el servicio ya existe (Free, `npm install` + `npm start`).
   Agrega en **Environment**: `DATABASE_URL` (Neon) y `JACI_SETUP_CODE`
   (valor largo inventado por Javier, solo para la primera vez).
   `JACI_SHARED_SECRET` y la llave de Google ya están configurados.
3. Al desplegar, las tablas se crean solas (`jaci_*`, incluida
   `jaci_point_lots`) y corre la migración sellos→puntos.
4. Javier entra a `https://jaci-sellos-server.onrender.com/panel`, crea
   su PIN con el código de instalación y confirma premios/regla en
   Configuración. Después se puede borrar `JACI_SETUP_CODE`.
5. El enlace para clientes y redes es la raíz:
   `https://jaci-sellos-server.onrender.com/` (el QR de mostrador se
   descarga desde el panel).

Ojo: el plan gratuito de Render se duerme tras ~15 min sin visitas; la
primera apertura puede tardar hasta un minuto en despertar. Los puntos
no se pierden: primero se guarda en la base y luego se avisa a Wallet.

## Correr y probar localmente

```bash
npm install
npm test    # puente Wallet + app + QR + puntos + cumpleaños + tarjeta física + PWA, mock de Google
npm start   # http://localhost:10000/ y http://localhost:10000/panel
```

Sin `DATABASE_URL` corre en memoria (solo pruebas) y sin llave de Google
el botón Wallet responde error controlado; el resto funciona. Para
probar el panel local: `JACI_SETUP_CODE=lo-que-quieras npm start` y crea
tu PIN en `/panel`.

Ver `PRUEBAS.md` para el detalle de qué se probó y qué falta probar en
producción (Neon real, Android real, arranque en frío de Render).
