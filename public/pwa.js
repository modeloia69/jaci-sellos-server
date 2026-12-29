'use strict';
/*
 * Acceso directo JACI Puntos, sin tienda de aplicaciones.
 * El botón «Poner acceso directo JACI» SIEMPRE se ve (salvo que ya
 * se abrió desde el acceso directo): hay navegadores, como Brave o
 * los internos de Facebook/Instagram/WhatsApp, que no ofrecen
 * instalación automática. Si el navegador la ofrece se usa; si no,
 * se muestran pasos cortos según el navegador detectado. No se
 * promete instalación automática donde el navegador no la da.
 */
(function () {
  var diferido = null;
  var esBrave = false;
  // Capturar el aviso en cuanto carga el script: si esperamos a
  // conectar(), el navegador puede mandarlo antes y se pierde.
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('beforeinstallprompt', function (ev) {
      ev.preventDefault();
      diferido = ev;
    });
  }
  // Brave se disfraza de Chrome en el userAgent; se pregunta directo.
  if (typeof navigator !== 'undefined' && navigator.brave && navigator.brave.isBrave) {
    navigator.brave.isBrave().then(function (v) { esBrave = !!v; }).catch(function () {});
  }

  function esIOS(ua) {
    ua = ua || navigator.userAgent;
    return /iphone|ipad|ipod/i.test(ua) ||
      (typeof navigator !== 'undefined' &&
        navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1 &&
        !/android/i.test(ua));
  }

  // Qué navegador trae el cliente, para darle los pasos exactos.
  function detectarNavegador(ua) {
    ua = String(ua || (typeof navigator !== 'undefined' ? navigator.userAgent : ''));
    // Navegadores internos: no dejan poner acceso directo; primero
    // hay que abrir el enlace en Chrome o Safari.
    if (/FBAN|FBAV|FBIOS|FB_IAB|FB4A/i.test(ua)) return 'interno-facebook';
    if (/Instagram/i.test(ua)) return 'interno-instagram';
    if (/WhatsApp/i.test(ua)) return 'interno-whatsapp';
    if (/iphone|ipad|ipod/i.test(ua)) return 'iphone';
    if (/brave/i.test(ua)) return 'brave';
    if (/samsungbrowser/i.test(ua)) return 'samsung';
    if (/firefox|fxios/i.test(ua)) return 'firefox';
    if (/edg(a|ios)?\//i.test(ua)) return 'edge';
    if (/opr\/|opera/i.test(ua)) return 'opera';
    if (/chrome|chromium|crios/i.test(ua)) return 'chrome';
    if (/safari/i.test(ua)) return 'safari';
    return 'generico';
  }

  // Pasos numerados, grandes y claros, para adultos y jóvenes.
  function lista(pasos) {
    return '<ol>' + pasos.map(function (p) {
      return '<li>' + p + '</li>';
    }).join('') + '</ol>';
  }
  function instruccionesHTML(tipo, ua) {
    ua = String(ua || (typeof navigator !== 'undefined' ? navigator.userAgent : ''));
    if (tipo && tipo.indexOf('interno-') === 0) {
      var app = tipo === 'interno-facebook' ? 'Facebook'
        : tipo === 'interno-instagram' ? 'Instagram' : 'WhatsApp';
      var navegador = /iphone|ipad|ipod/i.test(ua) ? 'Safari' : 'Chrome';
      var menu = navegador === 'Safari'
        ? 'Toca <b>Compartir</b> (el cuadrito con flecha ↑) y luego <b>«Agregar a pantalla de inicio»</b>.'
        : 'Toca los <b>tres puntitos ⋮</b> y luego <b>«Agregar a pantalla de inicio»</b> o <b>«Instalar app»</b>.';
      return '<b>Estás dentro de ' + app + '.</b> Ahí no se puede poner el acceso directo. Haz esto:' +
        lista([
          'Toca el botón <b>«Copiar enlace»</b> de abajo.',
          'Abre <b>' + navegador + '</b> en tu teléfono y pega el enlace.',
          menu,
          'Toca <b>Agregar</b>. Queda el icono amarillo JACI en tu pantalla de inicio.'
        ]) +
        '<button type="button" class="btn-copiar-enlace" data-jaci-copiar>🔗 Copiar enlace</button>' +
        '<span class="copiado oculto" data-jaci-copiado>✅ Enlace copiado</span>';
    }
    var pasos = {
      chrome: ['Toca los <b>tres puntitos ⋮</b> de arriba a la derecha.',
        'Toca <b>«Agregar a pantalla de inicio»</b> o <b>«Instalar app»</b>.',
        'Toca <b>Agregar</b> o <b>Instalar</b>. Queda el icono amarillo JACI en tu pantalla de inicio.'],
      brave: ['Toca los <b>tres puntitos ⋮</b> de arriba a la derecha.',
        'Toca <b>«Agregar a pantalla de inicio»</b> o <b>«Instalar»</b>.',
        'Toca <b>Agregar</b>. Queda el icono amarillo JACI en tu pantalla de inicio.'],
      samsung: ['Toca el menú <b>☰</b> de abajo.',
        'Toca <b>«Agregar página a»</b> y luego <b>«Pantalla de inicio»</b>.',
        'Toca <b>Agregar</b>. Queda el icono amarillo JACI en tu pantalla de inicio.'],
      firefox: ['Toca los <b>tres puntitos ⋮</b>.',
        'Toca <b>«Agregar a pantalla de inicio»</b> o <b>«Instalar»</b>.',
        'Confirma con <b>Agregar</b>. Queda el icono amarillo JACI en tu pantalla de inicio.'],
      edge: ['Toca los <b>tres puntitos …</b> de abajo.',
        'Toca <b>«Agregar a pantalla de inicio»</b>.',
        'Toca <b>Agregar</b>. Queda el icono amarillo JACI en tu pantalla de inicio.'],
      opera: ['Toca el menú de abajo a la derecha.',
        'Toca <b>«Agregar a»</b> y luego <b>«Pantalla de inicio»</b>.',
        'Toca <b>Agregar</b>. Queda el icono amarillo JACI en tu pantalla de inicio.'],
      iphone: ['Toca <b>Compartir</b> (el cuadrito con flecha ↑).',
        'Baja y toca <b>«Agregar a pantalla de inicio»</b>.',
        'Toca <b>Agregar</b>. Queda el icono amarillo JACI en tu pantalla de inicio.'],
      safari: ['Toca <b>Compartir</b> (el cuadrito con flecha ↑).',
        'Toca <b>«Agregar a pantalla de inicio»</b> o <b>«Agregar al Dock»</b>.',
        'Toca <b>Agregar</b>. Queda el icono amarillo JACI en tu pantalla de inicio.'],
      generico: ['Toca el menú de tu navegador (<b>⋮</b> o <b>☰</b>).',
        'Busca <b>«Agregar a pantalla de inicio»</b> o <b>«Instalar app»</b>.',
        'Confirma con <b>Agregar</b>. Queda el icono amarillo JACI en tu pantalla de inicio.']
    };
    var nombres = {
      chrome: 'Chrome', brave: 'Brave', samsung: 'Samsung Internet',
      firefox: 'Firefox', edge: 'Edge', opera: 'Opera',
      iphone: 'iPhone', safari: 'Safari', generico: 'tu navegador'
    };
    var tipoOk = pasos[tipo] ? tipo : 'generico';
    return '<b>En ' + nombres[tipoOk] + ':</b>' + lista(pasos[tipoOk]);
  }

  function enlaceTarjeta() {
    if (typeof window !== 'undefined' && window.location) {
      if (window.location.origin && /^https?:$/.test(window.location.protocol || '')) {
        return window.location.origin + '/';
      }
      return window.location.href;
    }
    return '/';
  }

  function copiarEnlace() {
    var enlace = enlaceTarjeta();
    if (typeof navigator !== 'undefined' && navigator.clipboard &&
        navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(enlace).then(function () { return enlace; });
    }
    return new Promise(function (resolve, reject) {
      try {
        var ta = document.createElement('textarea');
        ta.value = enlace;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        var ok = document.execCommand && document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) resolve(enlace); else reject(new Error('No se pudo copiar'));
      } catch (e) { reject(e); }
    });
  }

  function yaInstalada() {
    return window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
  }

  function mostrarAyuda(ayuda) {
    if (!ayuda) return;
    var tipo = esBrave ? 'brave' : detectarNavegador();
    ayuda.innerHTML = instruccionesHTML(tipo);
    ayuda.classList.remove('oculto');
    if (ayuda.querySelector) {
      var btnCopiar = ayuda.querySelector('[data-jaci-copiar]');
      var aviso = ayuda.querySelector('[data-jaci-copiado]');
      if (btnCopiar && btnCopiar.addEventListener) {
        btnCopiar.addEventListener('click', function () {
          copiarEnlace().then(function () {
            if (aviso) aviso.classList.remove('oculto');
          }).catch(function () {
            if (aviso) {
              aviso.textContent = 'Copia este enlace: ' + enlaceTarjeta();
              aviso.classList.remove('oculto');
            }
          });
        });
      }
    }
  }

  function conectar(boton, ayuda) {
    if (!boton) return;
    if (yaInstalada()) {
      boton.classList.add('oculto');
      if (ayuda) ayuda.classList.add('oculto');
      return;
    }
    // El botón se ve siempre: si el navegador no ofrece instalación
    // automática (Brave, internos y otros), al tocarlo salen los pasos.
    boton.textContent = '📲 Poner acceso directo JACI';
    boton.classList.remove('oculto');
    boton.addEventListener('click', function () {
      if (diferido) {
        var evento = diferido;
        diferido = null;
        evento.prompt();
        evento.userChoice.then(function (eleccion) {
          if (eleccion && eleccion.outcome === 'accepted') {
            boton.classList.add('oculto');
            if (ayuda) ayuda.classList.add('oculto');
          } else {
            // Dijo que no al aviso automático: le dejamos los pasos.
            mostrarAyuda(ayuda);
          }
        }).catch(function () { mostrarAyuda(ayuda); });
        return;
      }
      if (ayuda) {
        if (ayuda.classList.contains('oculto')) mostrarAyuda(ayuda);
        else ayuda.classList.add('oculto');
      }
    });
    window.addEventListener('appinstalled', function () {
      diferido = null;
      boton.classList.add('oculto');
      if (ayuda) ayuda.classList.add('oculto');
    });
  }

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator &&
      typeof window !== 'undefined') {
    navigator.serviceWorker.register('/sw.js').catch(function () {
      /* sin service worker la página sigue funcionando igual */
    });
  }

  var api = {
    conectar: conectar,
    yaInstalada: yaInstalada,
    esIOS: esIOS,
    detectarNavegador: detectarNavegador,
    instruccionesHTML: instruccionesHTML,
    copiarEnlace: copiarEnlace,
    enlaceTarjeta: enlaceTarjeta
  };
  if (typeof window !== 'undefined') window.JaciPWA = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
