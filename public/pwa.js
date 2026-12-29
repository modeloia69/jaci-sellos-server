'use strict';
/*
 * JACI Puntos instalable como app, sin tienda de aplicaciones.
 * El botón «Instalar app JACI» SIEMPRE se ve (salvo ya instalada):
 * hay navegadores, como Brave, que nunca mandan beforeinstallprompt
 * y antes el botón quedaba escondido para siempre.
 * Al tocarlo: si el navegador ofrece instalación automática se usa;
 * si no, se muestran pasos cortos según el navegador detectado.
 */
(function () {
  var diferido = null;
  var esBrave = false;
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

  // Pasos grandes y claros, pensados para adultos y jóvenes.
  function instruccionesHTML(tipo) {
    var pasos = {
      chrome: '<b>En Chrome:</b><br>1. Toca los <b>tres puntitos ⋮</b> de arriba a la derecha.<br>' +
        '2. Toca <b>«Instalar app»</b> o <b>«Agregar a pantalla de inicio»</b>.<br>' +
        '3. Toca <b>Instalar</b>. Queda el icono amarillo JACI en tu pantalla, como cualquier app.',
      brave: '<b>En Brave:</b><br>1. Toca los <b>tres puntitos ⋮</b> de arriba a la derecha.<br>' +
        '2. Toca <b>«Agregar a pantalla de inicio»</b> o <b>«Instalar»</b>.<br>' +
        '3. Toca <b>Agregar</b>. Queda el icono amarillo JACI en tu pantalla, como cualquier app.',
      samsung: '<b>En Samsung Internet:</b><br>1. Toca el menú <b>☰</b> de abajo.<br>' +
        '2. Toca <b>«Agregar página a»</b> y luego <b>«Pantalla de inicio»</b>.<br>' +
        '3. Toca <b>Agregar</b>. Queda el icono amarillo JACI en tu pantalla.',
      firefox: '<b>En Firefox:</b><br>1. Toca los <b>tres puntitos ⋮</b>.<br>' +
        '2. Toca <b>«Instalar»</b> o <b>«Agregar a pantalla de inicio»</b>.<br>' +
        '3. Confirma con <b>Agregar</b>. Queda el icono amarillo JACI en tu pantalla.',
      edge: '<b>En Edge:</b><br>1. Toca los <b>tres puntitos …</b> de abajo.<br>' +
        '2. Toca <b>«Agregar a pantalla de inicio»</b>.<br>' +
        '3. Toca <b>Agregar</b>. Queda el icono amarillo JACI en tu pantalla.',
      opera: '<b>En Opera:</b><br>1. Toca el menú de abajo a la derecha.<br>' +
        '2. Toca <b>«Agregar a»</b> y luego <b>«Pantalla de inicio»</b>.<br>' +
        '3. Toca <b>Agregar</b>. Queda el icono amarillo JACI en tu pantalla.',
      iphone: '<b>En iPhone:</b><br>1. Toca <b>Compartir</b> (el cuadrito con flecha ↑).<br>' +
        '2. Baja y toca <b>«Agregar a pantalla de inicio»</b>.<br>' +
        '3. Toca <b>Agregar</b>. Queda como app JACI Puntos, sin tienda.',
      safari: '<b>En Safari:</b><br>1. Toca <b>Compartir</b> (el cuadrito con flecha ↑).<br>' +
        '2. Toca <b>«Agregar a pantalla de inicio»</b> o <b>«Agregar al Dock»</b>.<br>' +
        '3. Toca <b>Agregar</b>. Queda el icono amarillo JACI en tu pantalla.',
      generico: '<b>Para instalarla:</b><br>1. Toca el menú de tu navegador (<b>⋮</b> o <b>☰</b>).<br>' +
        '2. Busca <b>«Instalar app»</b> o <b>«Agregar a pantalla de inicio»</b>.<br>' +
        '3. Confirma con <b>Agregar</b>. Queda el icono amarillo JACI en tu pantalla, como cualquier app.'
    };
    return pasos[tipo] || pasos.generico;
  }

  function yaInstalada() {
    return window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
  }

  function mostrarAyuda(ayuda) {
    if (!ayuda) return;
    ayuda.innerHTML = instruccionesHTML(esBrave ? 'brave' : detectarNavegador());
    ayuda.classList.remove('oculto');
  }

  function conectar(boton, ayuda) {
    if (!boton) return;
    if (yaInstalada()) {
      boton.classList.add('oculto');
      if (ayuda) ayuda.classList.add('oculto');
      return;
    }
    // El botón se ve siempre: si el navegador no ofrece instalación
    // automática (Brave y otros), al tocarlo salen los pasos.
    boton.classList.remove('oculto');
    window.addEventListener('beforeinstallprompt', function (ev) {
      ev.preventDefault();
      diferido = ev;
      boton.classList.remove('oculto');
    });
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
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js').catch(function () {
        /* sin service worker la página sigue funcionando igual */
      });
    });
  }

  var api = {
    conectar: conectar,
    yaInstalada: yaInstalada,
    esIOS: esIOS,
    detectarNavegador: detectarNavegador,
    instruccionesHTML: instruccionesHTML
  };
  if (typeof window !== 'undefined') window.JaciPWA = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
