'use strict';
/*
 * Interpretación del QR escaneado en el panel.
 * El QR de la tarjeta del cliente (web y Google Wallet) codifica
 * exactamente su código pelón: JACI-XXXXXX.
 * También se acepta ese código dentro de una URL (por si algún día
 * el QR lleva enlace) y sin guión o en minúsculas (dictado).
 * Cualquier otro texto (incluido el QR de mostrador, que es solo la
 * URL de registro sin código) se rechaza devolviendo null.
 * Se carga en el navegador como window.JaciQR y en Node para pruebas.
 *
 * Ojo: el sufijo solo usa el alfabeto real de códigos (sin 0/O/1/I/L,
 * ver newCustomerCode en lib/app.js). Así el dominio
 * jaci-sellos-server.onrender.com jamás se confunde con un código
 * «JACI-SELLOS», y en URLs solo se busca en ruta/query, nunca en el host.
 */
(function (root) {
  var RE = /JACI-?([ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6})(?![A-Z0-9])/;
  function buscar(texto) {
    var m = texto.toUpperCase().match(RE);
    return m ? 'JACI-' + m[1] : null;
  }
  function codigoDesdeQR(texto) {
    if (typeof texto !== 'string') return null;
    var limpio = texto.trim();
    if (!limpio) return null;
    if (/^https?:\/\//i.test(limpio)) {
      try {
        var url = new URL(limpio);
        var params = ['code', 'codigo', 'c'];
        for (var i = 0; i < params.length; i += 1) {
          var v = url.searchParams.get(params[i]);
          if (v) {
            var deParam = buscar(v);
            if (deParam) return deParam;
          }
        }
        return buscar(url.pathname + url.search + url.hash);
      } catch (e) {
        return null;
      }
    }
    return buscar(limpio);
  }
  root.JaciQR = { codigoDesdeQR: codigoDesdeQR };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { codigoDesdeQR: codigoDesdeQR };
  }
})(typeof self !== 'undefined' ? self : this);
