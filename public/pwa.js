'use strict';
/*
 * JACI Puntos instalable como app, sin tienda de aplicaciones.
 * Android/Chrome: botón «Instalar app JACI» con beforeinstallprompt.
 * iPhone: instrucciones cortas Compartir → Agregar a pantalla de inicio.
 * Si ya está instalada (standalone), el botón se oculta.
 */
(function () {
  var diferido = null;

  function esIOS() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function yaInstalada() {
    return window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
  }

  function conectar(boton, ayuda) {
    if (!boton) return;
    if (yaInstalada()) {
      boton.classList.add('oculto');
      if (ayuda) ayuda.classList.add('oculto');
      return;
    }
    if (esIOS()) {
      // En iPhone no hay botón automático: se enseñan los pasos.
      boton.addEventListener('click', function () {
        if (ayuda) ayuda.classList.toggle('oculto');
      });
      return;
    }
    boton.classList.add('oculto');
    window.addEventListener('beforeinstallprompt', function (ev) {
      ev.preventDefault();
      diferido = ev;
      boton.classList.remove('oculto');
    });
    boton.addEventListener('click', function () {
      if (!diferido) return;
      diferido.prompt();
      diferido.userChoice.then(function () {
        diferido = null;
        boton.classList.add('oculto');
      });
    });
    window.addEventListener('appinstalled', function () {
      diferido = null;
      boton.classList.add('oculto');
      if (ayuda) ayuda.classList.add('oculto');
    });
  }

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js').catch(function () {
        /* sin service worker la página sigue funcionando igual */
      });
    });
  }

  window.JaciPWA = { conectar: conectar, yaInstalada: yaInstalada, esIOS: esIOS };
})();
