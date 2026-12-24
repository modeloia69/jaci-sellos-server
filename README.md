# Servidor puente JaCi Sellos ↔ Google Wallet

Servidor sin estado y sin dependencias (solo Node.js estándar) que conecta
el Space **Tarjeta de sellos JaCi** con Google Wallet. El Space sigue siendo
el sistema de registro (clientes, sellos, panel); este servidor solo crea y
actualiza la tarjeta de cada cliente en Google Wallet y genera el enlace
«Guardar en Google Wallet».

Clase de fidelidad: `3388000000023273989.jaci-sellos`
Regla del programa: 1 sello por pedido desde $150 MXN, 5 sellos = taza
personalizada gratis.

## Endpoints

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/health` | Estado del servidor (sin secretos). |
| GET | `/logo.png` | Logo nuevo de JaCi. Esta URL pública es la que va en «Logo Image URL» de la clase. |
| POST | `/wallet/save-link` | Crea o actualiza la tarjeta del cliente y devuelve `{ saveUrl }`. |
| POST | `/wallet/update` | Actualiza sellos (y aviso opcional `message`). |
| POST | `/wallet/message` | Manda un aviso a la tarjeta del cliente. |

Los POST exigen la cabecera `x-jaci-secret`. Ese secreto debe vivir solo en
el servidor del Space: **nunca** en el navegador del cliente.

Ejemplo de cuerpo para `save-link` y `update`:

```json
{
  "customerId": "cliente-123",
  "name": "María",
  "code": "JACI-ABC123",
  "stamps": 2,
  "goalStamps": 5,
  "rewardText": "Taza personalizada gratis a los 5 sellos"
}
```

`update` acepta además `"message": { "header": "Ya casi", "body": "Te falta 1 sello" }`.
`message` lleva `{ customerId, header, body }`.

## Variables de entorno

| Variable | Obligatoria | Para qué |
|---|---|---|
| `JACI_SHARED_SECRET` | Sí | Secreto compartido con el Space (cabecera `x-jaci-secret`). |
| Llave de cuenta de servicio | Sí | Archivo secreto de Render en `/etc/secrets/google-wallet-key.json`, o variable `GOOGLE_WALLET_KEY_JSON` con el JSON completo. |
| `PORT` | No | Render la pone sola. Local: 10000. |
| `GOOGLE_WALLET_ISSUER_ID` | No | Por defecto `3388000000023273989`. |
| `GOOGLE_WALLET_CLASS_SUFFIX` | No | Por defecto `jaci-sellos`. |
| `GOOGLE_WALLET_KEY_PATH` | No | Ruta alterna del archivo de llave. |

## Desplegar gratis en Render

1. Sube esta carpeta a un repositorio de GitHub (sin llave ni secretos: el
   `.gitignore` ya los excluye).
2. En Render: **New → Web Service**, conecta el repo, plan **Free**,
   Build Command vacío (o `npm install`, no hay dependencias) y
   Start Command `npm start`.
3. En **Environment** agrega `JACI_SHARED_SECRET` con un valor largo y
   aleatorio (el mismo que se configure en el Space).
4. En **Environment → Secret Files** agrega el archivo
   `google-wallet-key.json` con la llave de la cuenta de servicio de
   Google Cloud. Render lo monta en `/etc/secrets/google-wallet-key.json`.
5. Antes de desplegar, la cuenta de servicio debe estar invitada como
   **Developer** en la Google Pay & Wallet Console (Users), y la clase
   `jaci-sellos` debe tener como «Logo Image URL» la URL pública de este
   servicio (`https://<servicio>.onrender.com/logo.png`) y pasar a revisión
   (UNDER_REVIEW).
6. Verifica `https://<servicio>.onrender.com/health` y `/logo.png`.

Ojo: el plan gratuito de Render se duerme tras un rato sin uso; la primera
petición puede tardar unos segundos en despertar. El sello no se pierde: el
Space guarda primero y luego avisa a este servidor.

## Probar localmente

```bash
npm test   # flujo completo contra un mock local de Google, llave falsa
npm start  # arranca en http://localhost:10000 (sin llave, /wallet/* da 503 controlado)
```

Ver `PRUEBAS.md` para el detalle de qué se probó y qué falta probar con
Google real.
