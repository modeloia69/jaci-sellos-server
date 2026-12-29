'use strict';
/*
 * Datos y medidas de la tarjeta física JACI Puntos (85 x 55 mm).
 * Pensada para clientes adultos: letra grande, alto contraste y QR
 * grande. El QR codifica exactamente el código pelón del cliente
 * (JACI-XXXXXX), el mismo que el escáner del panel lee para sumar
 * puntos. Nunca lleva PIN, teléfono ni fecha de nacimiento.
 * Se carga en el navegador como window.JaciTarjetaFisica y en Node
 * para pruebas.
 */
(function (root) {
  var ANCHO_MM = 85;
  var ALTO_MM = 55;
  var DPI = 300;
  var COPIAS_PERMITIDAS = [1, 2, 4, 8];
  var RE_CODIGO = /^JACI-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;

  function codigoValido(codigo) {
    return typeof codigo === 'string' && RE_CODIGO.test(codigo.trim().toUpperCase());
  }

  // Regla separada en dos líneas exactas y sin premio concreto:
  // «1 punto por cada $10» / «100 Puntos = Tu premio».
  // Decir solo «Tu premio» permite cambiar la recompensa en el panel
  // sin reimprimir las tarjetas ya entregadas.
  function reglaLineas(config) {
    var cfg = config || {};
    var pesos = cfg.pesosPerPoint != null ? cfg.pesosPerPoint : 10;
    var meta = cfg.goalPoints != null ? cfg.goalPoints : 100;
    var metaTxt = Number(meta).toLocaleString('es-MX');
    return [
      '1 punto por cada $' + pesos,
      metaTxt + ' Puntos = Tu premio',
    ];
  }
  function reglaCorta(config) {
    return reglaLineas(config).join('\n');
  }

  // Solo lo que se imprime. Si el cliente trae PIN/teléfono/cumpleaños,
  // aquí se quedan fuera a propósito.
  function datosTarjeta(cliente, config) {
    if (!cliente || !codigoValido(cliente.code)) return null;
    var nombre = String(cliente.name || '').trim().replace(/\s+/g, ' ');
    if (!nombre) return null;
    var codigo = cliente.code.trim().toUpperCase();
    return {
      nombre: nombre,
      codigo: codigo,
      qrTexto: codigo,
      programa: 'JACI PUNTOS',
      redes: ['facebook', 'instagram', 'tiktok', 'whatsapp'],
      regla: reglaCorta(config),
      reglaLineas: reglaLineas(config),
      anchoMm: ANCHO_MM,
      altoMm: ALTO_MM,
    };
  }

  var MODOS = ['una', 'doble'];

  // Cómo se reparte la hoja carta. Modo principal «doble»: frente y
  // reverso. Modo secundario «una»: todo en una sola cara, una hoja
  // con n tarjetas completas. En «doble», 1 tarjeta lleva
  // frente y reverso en la misma hoja (se recortan y se pegan espalda
  // con espalda); con varias copias va una hoja de frentes y otra de
  // reversos, en la misma posición, para imprimir por los dos lados.
  function planImpresion(copias, modo) {
    var n = COPIAS_PERMITIDAS.indexOf(copias) >= 0 ? copias : 1;
    if (modo === 'una') {
      return { copias: n, modo: 'una', hojas: [{ unacara: n }] };
    }
    if (n === 1) return { copias: 1, modo: 'doble', hojas: [{ frentes: 1, reversos: 1 }] };
    return {
      copias: n,
      modo: 'doble',
      hojas: [{ frentes: n, reversos: 0 }, { frentes: 0, reversos: n }],
    };
  }

  function pixeles300dpi() {
    return {
      ancho: Math.round(ANCHO_MM / 25.4 * DPI),
      alto: Math.round(ALTO_MM / 25.4 * DPI),
      dpi: DPI,
    };
  }

  var api = {
    ANCHO_MM: ANCHO_MM,
    ALTO_MM: ALTO_MM,
    COPIAS_PERMITIDAS: COPIAS_PERMITIDAS,
    MODOS: MODOS,
    codigoValido: codigoValido,
    reglaCorta: reglaCorta,
    reglaLineas: reglaLineas,
    datosTarjeta: datosTarjeta,
    planImpresion: planImpresion,
    pixeles300dpi: pixeles300dpi,
  };
  root.JaciTarjetaFisica = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
