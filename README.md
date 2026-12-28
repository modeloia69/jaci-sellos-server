# JaCi Puntos — app completa en Render (dos interfaces)

App de tarjeta de sellos de **Impresiones y diseños Jaci** con dos
interfaces separadas sobre el mismo servidor:

| Interfaz | Ruta | Para quién |
|---|---|---|
| Cliente | `/` | Registro, su tarjeta con saldo de puntos, progreso y QR, reingreso con teléfono + código, botón «Añadir a Google Wallet». Nada del panel. |
| Panel | `/panel` | Solo equipo JaCi, con PIN: sumar puntos por monto, anular, canjear, avisos, estadísticas, QR de mostrador, equipo y configuración. Este enlace no se comparte con clientes. |

Esquema JaCi Puntos aprobado por Javier el 2026-12-28 (editable desde
el panel): **1 punto por cada $10 MXN, sin mínimo** (todo suma, copias
también; redondeo piso a cada $10 completos con mínimo 1 punto por
compra registrada: $5→1, $30→3, $250→25). **100 puntos = premio a
elegir**: taza personalizada gratis o $50 de descuento; al canjear se
descuentan 100 y los puntos extra no se pierden. Bienvenida: 10 puntos.
Vigencia: 12 meses por lote (FIFO al canjear: primero vencen, primero
se gastan). Promo puntos dobles x2 activable en Configuración con
fecha de fin. En el panel Javier escribe el monto y los puntos se
calculan solos (con vista previa). Anular quita la última suma.

Felicitación automática de cumpleaños (pedido de Javier 2026-12-28,
«que el mensaje no parezca vender»): el día exacto en
**America/Cancun**, cada cliente con fecha registrada recibe una sola
felicitación personalizada por año — título «🎂 ¡Feliz cumpleaños,
{nombre}!» y cuerpo «Que hoy te consientan mucho y la pases de lo
mejor con los tuyos. Un abrazo de parte de JaCi. 🐝», sin puntos, sin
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

Migración: al arrancar, cada cliente anterior convierte sus sellos a
puntos (1 sello = 20 puntos; premio listo = 100) en un lote que vence a
los 12 meses. Es idempotente (`points_migrated`), no borra clientes ni
historial; `stamps`/`rewards_available` quedan como registro histórico.

Google Wallet: clase aprobada `3388000000023273989.jaci-sellos`. Solo
Google; en iPhone se usa la tarjeta web. Sin NFC: todo por QR/código.
El QR de la tarjeta del cliente (web y Wallet) codifica exactamente su
código pelón `JACI-XXXXXX`. En el panel, «📷 Escanear QR del cliente»
abre la cámara, lee ese QR y deja al cliente listo para sumar puntos sin
recapturar; la búsqueda manual por código/teléfono/nombre sigue igual.
La cámara exige HTTPS (`getUserMedia`): en Render lo hay; en local
funciona en `localhost`. Si el permiso se niega o no hay cámara, el
panel lo dice y queda la búsqueda manual.
Al sumar/anular/canjear la tarjeta de Wallet se actualiza sola con
«64 pts · te faltan 36» (sin
bloquear el panel si Google falla) y los avisos segmentados llegan por
`addMessage` a quien ya guardó su tarjeta.

## Arquitectura

- `server.js` — arranque, `/health`, `/logo.png` y puente Google Wallet
  (`/wallet/*` con secreto, compatibilidad con la versión anterior).
- `lib/app.js` — API e interfaces (`/`, `/panel`, `/api/*`).
- `lib/points.js` — lógica JaCi Puntos: redondeo, x2, lotes FIFO,
  vencimiento y migración sellos→puntos (reloj inyectable para pruebas).
- `lib/birthdays.js` — felicitación automática de cumpleaños: fecha en
  America/Cancun, regla del 29 de febrero, primer nombre y texto
  aprobado sin venta.
- `lib/db.js` — datos: Postgres de Neon con `DATABASE_URL`; sin ella,
  memoria temporal **solo para pruebas locales**.
- `public/cliente.html`, `public/panel.html` — interfaces (CSS/JS en el
  mismo archivo, marca JaCi amarillo `#F5C200`).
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
   `test/birthdays-test.js`,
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
npm test    # puente Wallet + app + QR + puntos + cumpleaños, mock de Google
npm start   # http://localhost:10000/ y http://localhost:10000/panel
```

Sin `DATABASE_URL` corre en memoria (solo pruebas) y sin llave de Google
el botón Wallet responde error controlado; el resto funciona. Para
probar el panel local: `JACI_SETUP_CODE=lo-que-quieras npm start` y crea
tu PIN en `/panel`.

Ver `PRUEBAS.md` para el detalle de qué se probó y qué falta probar en
producción (Neon real, Android real, arranque en frío de Render).
