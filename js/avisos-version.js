/* avisos-version.js · pieza común v2 (30-12-2026: la pantalla de actualizar espera al botón, y hay uno solo)
 * El original vive en Vault_Proyectos/Comun/avisos-version.js: se cambia allí y se copia igual a cada app.
 * Explicación y lista de apps que la llevan: Vault_Proyectos/Avisos-De-Version.md
 *
 * Tres avisos al abrir la app:
 *  1. App de Android: si Google Play tiene una versión más nueva, una pantalla que no deja seguir, con un
 *     botón que abre la actualización de Play. Play no salta solo. Necesita el plugin @capawesome/capacitor-app-update.
 *  2. Web (iPhone, navegador): si se ha publicado una versión nueva (version.json), ofrece recargar.
 *  3. Novedades: la primera vez que se abre una versión nueva, un bocadillo con lo que ha cambiado.
 *
 * Uso (script clásico, sin módulos):
 *   AvisosVersion.iniciar({
 *     app: 'chromalchemy',            // prefijo de lo que guarda en localStorage
 *     nombre: 'Chromalchemy',
 *     version: '1.36',
 *     novedades: { '1.36': ['+ Añadido', '~ Cambiado', '- Quitado'] },
 *     usuarioPrevio: () => true/false, // ¿ya la usaba antes de llevar esta pieza? (mira lo que guarda la app;
 *                                      // se pregunta al llamar a iniciar, así que hay que llamarlo antes de guardar nada)
 *     cuando: () => promesa,           // opcional: esperar a que se pueda enseñar el bocadillo
 *     icono: 'img/icono.png',          // opcional: en la pantalla de actualizar
 *     avisoWeb: 'sw'                   // opcional: web sin conexiones (CSP connect-src 'none'); el aviso lo da el service worker
 *   });
 * Cada versión lleva su entrada en novedades; [] si no hay nada que contar (entonces no sale nada).
 * Los colores salen de variables CSS que cada app pone en :root (--av-fondo, --av-acento…, ver CSS abajo).
 */
(function () {
  'use strict';
  if (window.AvisosVersion) return;

  var cfg = null;
  var bloqueada = false;
  var previo = false;
  var ultimaRevision = 0;
  var REVISAR_CADA_MS = 10 * 60 * 1000;
  var MAX_VERSIONES = 3;

  function leer(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function escribir(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* sin almacenamiento: saldrá otra vez */ } }

  // -1, 0 o 1 comparando '1.9' con '1.10' como números, trozo a trozo.
  function comparar(a, b) {
    var x = String(a).split('.'), y = String(b).split('.');
    for (var i = 0; i < Math.max(x.length, y.length); i++) {
      var p = parseInt(x[i], 10) || 0, q = parseInt(y[i], 10) || 0;
      if (p !== q) return p < q ? -1 : 1;
    }
    return 0;
  }

  function enApp() {
    var c = window.Capacitor;
    return !!(c && c.isNativePlatform && c.isNativePlatform());
  }
  function pluginPlay() {
    var c = window.Capacitor;
    if (!enApp() || !c.Plugins || !c.Plugins.AppUpdate) return null;
    if (c.isPluginAvailable && !c.isPluginAvailable('AppUpdate')) return null;
    return c.Plugins.AppUpdate;
  }

  function el(etiqueta, clase, texto) {
    var n = document.createElement(etiqueta);
    if (clase) n.className = clase;
    if (texto != null) n.textContent = texto;
    return n;
  }

  var CSS = [
    '.av-velo,.av-bocadillo,.av-pico,.av-bloqueo,.av-banda,.av-boton,.av-cerrar{box-sizing:border-box;}',
    '.av-bocadillo:focus,.av-bloqueo:focus{outline:none;}',
    '.av-velo{position:fixed;inset:0;z-index:2147483000;background:var(--av-velo,rgba(10,6,22,.6));}',
    '.av-bocadillo{position:fixed;z-index:2147483001;left:50%;transform:translateX(-50%);',
    ' bottom:calc(28px + env(safe-area-inset-bottom,0px));width:min(360px,calc(100% - 28px));max-height:calc(100% - 80px);overflow:auto;',
    ' background:var(--av-fondo,#fff8e8);color:var(--av-texto,#2a2038);border-radius:var(--av-radio,22px);',
    ' padding:16px 16px 14px;box-shadow:0 10px 30px rgba(0,0,0,.45);font-family:var(--av-fuente,inherit);font-size:15px;line-height:1.45;text-align:left;}',
    '.av-pico{position:fixed;z-index:2147483001;left:50%;bottom:calc(19px + env(safe-area-inset-bottom,0px));width:20px;height:20px;',
    ' background:var(--av-fondo,#fff8e8);transform:translateX(-50%) rotate(45deg);border-radius:3px;}',
    '.av-etiqueta{display:inline-block;font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;',
    ' background:var(--av-acento,#6b3fd4);color:var(--av-acento-texto,#fff);border-radius:99px;padding:2px 9px;}',
    '.av-titulo{font-family:var(--av-fuente-titulo,inherit);margin:8px 0 6px;font-size:18px;font-weight:700;}',
    '.av-version{margin:10px 0 4px;font-size:12px;font-weight:800;opacity:.65;}',
    '.av-lista{margin:0 0 12px;padding:0;list-style:none;display:flex;flex-direction:column;gap:6px;}',
    '.av-lista li{display:flex;gap:8px;align-items:flex-start;}',
    '.av-marca{flex:none;width:18px;height:18px;margin-top:1px;border-radius:50%;display:grid;place-items:center;font-size:12px;font-weight:800;color:#fff;line-height:1;}',
    '.av-marca.n{background:var(--av-nuevo,#1f9d62);}.av-marca.c{background:var(--av-cambiado,#d9822b);}.av-marca.q{background:var(--av-quitado,#c2410c);}',
    '.av-boton{display:block;width:100%;border:0;border-radius:var(--av-radio-boton,12px);background:var(--av-acento,#6b3fd4);color:var(--av-acento-texto,#fff);',
    ' font:inherit;font-weight:800;padding:11px;cursor:pointer;}',
    '.av-boton:focus-visible,.av-cerrar:focus-visible{outline:3px solid var(--av-foco,#ffd24a);outline-offset:2px;}',
    '.av-boton:disabled{opacity:.6;}',
    '.av-bloqueo{position:fixed;inset:0;z-index:2147483002;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;',
    ' padding:calc(26px + env(safe-area-inset-top,0px)) 26px calc(26px + env(safe-area-inset-bottom,0px));text-align:center;',
    ' background:var(--av-bloqueo-fondo,#1d1730);color:var(--av-bloqueo-texto,#f1ecff);font-family:var(--av-fuente,inherit);}',
    '.av-bloqueo .av-titulo{font-size:22px;margin:0;}',
    '.av-bloqueo p{margin:0;max-width:30ch;opacity:.88;font-size:15px;}',
    '.av-bloqueo .av-caja{width:min(300px,100%);}',
    '.av-bloqueo .av-pie{font-size:12px;opacity:.6;}',
    '.av-banda{position:fixed;z-index:2147482999;left:50%;transform:translateX(-50%);top:calc(10px + env(safe-area-inset-top,0px));',
    ' width:min(420px,calc(100% - 20px));display:flex;align-items:center;gap:10px;padding:8px 8px 8px 14px;border-radius:14px;',
    ' background:var(--av-fondo,#fff8e8);color:var(--av-texto,#2a2038);box-shadow:0 6px 20px rgba(0,0,0,.3);font-family:var(--av-fuente,inherit);font-size:14px;}',
    '.av-banda span{flex:1;min-width:0;}',
    '.av-banda .av-boton{width:auto;padding:8px 14px;}',
    '.av-cerrar{flex:none;width:32px;height:32px;border:0;background:none;color:inherit;font-size:20px;line-height:1;cursor:pointer;opacity:.6;}',
    '@media (prefers-reduced-motion:no-preference){.av-bocadillo,.av-pico{animation:av-sube .4s ease-out}.av-banda{animation:av-baja .4s ease-out}}',
    '@keyframes av-sube{from{opacity:0;margin-bottom:-30px}}@keyframes av-baja{from{opacity:0;margin-top:-30px}}'
  ].join('');

  function ponerEstilos() {
    if (document.getElementById('avisos-version-css')) return;
    var s = el('style');
    s.id = 'avisos-version-css';
    s.textContent = CSS;
    // Primero del <head>, para que el CSS de la app pueda retocarlo.
    document.head.insertBefore(s, document.head.firstChild);
  }

  // ---------- 3. Novedades ----------

  function clave() { return cfg.app + ':novedades-vista'; }

  // Versiones cuyas novedades tocan enseñar, de la más nueva a la más vieja.
  function pendientes() {
    var vista = leer(clave());
    var lista = Object.keys(cfg.novedades || {}).filter(function (v) { return (cfg.novedades[v] || []).length > 0; });
    if (!vista) {
      // Instalación nueva: nada que contar. Quien ya la usaba ve solo lo de esta versión.
      return previo ?lista.filter(function (v) { return comparar(v, cfg.version) === 0; }) : [];
    }
    if (comparar(vista, cfg.version) >= 0) return [];
    return lista
      .filter(function (v) { return comparar(v, vista) > 0 && comparar(v, cfg.version) <= 0; })
      .sort(function (a, b) { return comparar(b, a); })
      .slice(0, MAX_VERSIONES);
  }

  function lineas(v) {
    var ul = el('ul', 'av-lista');
    (cfg.novedades[v] || []).forEach(function (t) {
      var s = String(t), tipo = s.charAt(0), clase = { '+': 'n', '~': 'c', '-': 'q' }[tipo];
      var li = el('li');
      if (clase && s.charAt(1) === ' ') {
        li.appendChild(el('span', 'av-marca ' + clase, tipo === '-' ? '−' : tipo));
        s = s.slice(2);
      } else {
        li.appendChild(el('span', 'av-marca n', '+'));
      }
      li.appendChild(el('span', null, s));
      ul.appendChild(li);
    });
    return ul;
  }

  function mostrarNovedades(versiones) {
    if (!versiones.length || bloqueada || document.querySelector('.av-bocadillo')) return;
    ponerEstilos();
    var anterior = document.activeElement;
    var velo = el('div', 'av-velo');
    var pico = el('div', 'av-pico');
    var caja = el('div', 'av-bocadillo');
    caja.setAttribute('role', 'dialog');
    caja.setAttribute('aria-modal', 'true');
    caja.setAttribute('aria-label', 'Novedades de ' + cfg.nombre);
    caja.appendChild(el('span', 'av-etiqueta', 'Novedades · v' + versiones[0]));
    caja.appendChild(el('div', 'av-titulo', cfg.tituloNovedades || ('Se ha actualizado ' + cfg.nombre)));
    versiones.forEach(function (v) {
      if (versiones.length > 1) caja.appendChild(el('div', 'av-version', 'v' + v));
      caja.appendChild(lineas(v));
    });
    var ok = el('button', 'av-boton', cfg.botonNovedades || '¡Entendido!');
    ok.type = 'button';
    caja.appendChild(ok);

    function cerrar() {
      escribir(clave(), cfg.version);
      velo.remove(); pico.remove(); caja.remove();
      document.removeEventListener('keydown', tecla, true);
      if (anterior && anterior.focus) try { anterior.focus(); } catch (e) { /* nada */ }
    }
    function tecla(e) { if (e.key === 'Escape') { e.stopPropagation(); cerrar(); } }
    ok.addEventListener('click', cerrar);
    velo.addEventListener('click', cerrar);
    document.addEventListener('keydown', tecla, true);
    document.body.appendChild(velo);
    document.body.appendChild(pico);
    document.body.appendChild(caja);
    // El foco al cuadro (no al botón), para que no salga el marco de foco sin haber usado el teclado.
    caja.tabIndex = -1;
    try { caja.focus({ preventScroll: true }); } catch (e) { /* nada */ }
  }

  function novedades() {
    var vs = pendientes();
    // Si no hay nada que contar se apunta igual, para no volver a mirar.
    if (!vs.length) { escribir(clave(), cfg.version); return; }
    var ver = function () { setTimeout(function () { mostrarNovedades(vs); }, cfg.retraso == null ? 700 : cfg.retraso); };
    // cuando(): promesa que la app resuelve cuando se puede enseñar (p. ej. al quitar la portada).
    var esperar = cfg.cuando ? Promise.resolve().then(cfg.cuando) : Promise.resolve();
    esperar.then(ver, ver);
  }

  // ---------- 1. Actualización obligatoria en Android (Google Play) ----------

  function pantallaBloqueo(P, nueva) {
    if (bloqueada) return;
    bloqueada = true;
    ponerEstilos();
    var b = el('div', 'av-bloqueo');
    b.setAttribute('role', 'alertdialog');
    b.setAttribute('aria-modal', 'true');
    if (cfg.icono) {
      var img = el('img');
      img.src = cfg.icono; img.alt = ''; img.width = 88; img.height = 88;
      img.style.borderRadius = '22px';
      b.appendChild(img);
    }
    b.appendChild(el('div', 'av-titulo', 'Hay una versión nueva'));
    b.appendChild(el('p', null, cfg.textoBloqueo ||
      ('Para seguir, actualiza ' + cfg.nombre + ' desde Google Play. Solo tarda un momento y no pierdes nada de lo guardado.')));
    var caja = el('div', 'av-caja');
    var ok = el('button', 'av-boton', 'Actualizar');
    ok.type = 'button';
    caja.appendChild(ok);
    b.appendChild(caja);
    b.appendChild(el('div', 'av-pie', 'Tu versión: ' + cfg.version + (nueva ? ' · Hay otra más nueva en Google Play' : '')));
    ok.addEventListener('click', function () {
      // Un momento apagado, para que dos toques seguidos no abran Play dos veces. Vuelve siempre.
      ok.disabled = true;
      setTimeout(function () { ok.disabled = false; }, 1500);
      actualizar(P);
    });
    // Quita el bocadillo si ya estaba abierto: primero hay que actualizar.
    Array.prototype.forEach.call(document.querySelectorAll('.av-velo,.av-pico,.av-bocadillo,.av-banda'), function (n) { n.remove(); });
    document.body.appendChild(b);
    b.tabIndex = -1;
    try { b.focus({ preventScroll: true }); } catch (e) { /* nada */ }
  }

  function abrirTienda(P) {
    try { Promise.resolve(P.openAppStore()).catch(function () { /* nada */ }); } catch (e) { /* nada */ }
  }

  // El diálogo de Play a pantalla completa: descarga, instala y reinicia la app él solo. Si no puede
  // (falla, no se permite o ya había una actualización empezada), se abre la ficha de la tienda: el
  // botón nunca se queda sin hacer nada.
  function actualizar(P) {
    return conTiempo(P.getAppUpdateInfo(), 5000)
      .then(function () { return P.performImmediateUpdate(); })
      .then(function (r) {
        // 0: hecho · 1: la persona lo ha cancelado. Cualquier otra cosa, a la tienda.
        if (!r || (r.code !== 0 && r.code !== 1)) abrirTienda(P);
      })
      .catch(function () { abrirTienda(P); });
  }

  function conTiempo(promesa, ms) {
    return Promise.race([promesa, new Promise(function (_, mal) { setTimeout(function () { mal(new Error('tiempo')); }, ms); })]);
  }

  // Devuelve true si la app queda bloqueada hasta actualizar.
  function revisarPlay() {
    var P = pluginPlay();
    if (!P || cfg.obligatoria === false) return Promise.resolve(false);
    ultimaRevision = Date.now();
    return conTiempo(P.getAppUpdateInfo(), 5000).then(function (info) {
      // 2: hay versión nueva · 3: una actualización ya empezada que hay que acabar
      if (!info || (info.updateAvailability !== 2 && info.updateAvailability !== 3)) return false;
      pantallaBloqueo(P, true);   // Play no se abre solo: tapaba la pantalla antes de poder leerla
      return true;
    }, function () { return false; }); // sin red o instalada fuera de Play: se sigue jugando
  }

  // ---------- 2. Versión nueva publicada en la web ----------

  function bandaRecarga(nueva) {
    if (document.querySelector('.av-banda')) return;
    ponerEstilos();
    var b = el('div', 'av-banda');
    b.setAttribute('role', 'status');
    b.appendChild(el('span', null, nueva ? 'Hay una versión nueva (v' + nueva + ')' : 'Hay una versión nueva'));
    var ok = el('button', 'av-boton', 'Recargar');
    ok.type = 'button';
    var x = el('button', 'av-cerrar', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Ahora no');
    b.appendChild(ok);
    b.appendChild(x);
    ok.addEventListener('click', function () {
      var sw = navigator.serviceWorker;
      var listo = sw && sw.getRegistration ? sw.getRegistration().then(function (r) { return r && r.update(); }) : Promise.resolve();
      conTiempo(listo, 3000).then(recargar, recargar);
    });
    x.addEventListener('click', function () { b.remove(); });
    document.body.appendChild(b);
  }
  function recargar() { location.reload(); }

  function revisarWeb() {
    if (enApp() || !/^https?:$/.test(location.protocol) || !window.fetch) return;
    ultimaRevision = Date.now();
    fetch(cfg.archivoVersion || 'version.json', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (d && d.version && comparar(d.version, cfg.version) > 0) bandaRecarga(d.version); })
      .catch(function () { /* sin red: ya avisará otro día */ });
  }

  // avisoWeb: 'sw' para una web que no puede conectarse a nada (CSP con connect-src 'none', como
  // Comida Consciente): en vez de leer version.json, se pide al service worker que mire si hay uno
  // nuevo. Solo al volver a la app: al abrirla, una web con service worker «primero la red» ya trae
  // la última versión, y el que se instala en ese momento no es motivo de aviso.
  var escuchandoSW = false;
  function revisarWebSW() {
    var sw = navigator.serviceWorker;
    if (enApp() || !sw || !sw.getRegistration) return;
    ultimaRevision = Date.now();
    sw.getRegistration().then(function (reg) {
      if (!reg) return;
      if (!escuchandoSW) {
        escuchandoSW = true;
        reg.addEventListener('updatefound', function () {
          var nuevo = reg.installing;
          if (!nuevo) return;
          nuevo.addEventListener('statechange', function () {
            if ((nuevo.state === 'installed' || nuevo.state === 'activated') && sw.controller) bandaRecarga(null);
          });
        });
      }
      return reg.update();
    }).catch(function () { /* sin red: ya avisará otro día */ });
  }

  // Al volver a la app (desde otra o tras bloquear el móvil) se mira otra vez, como mucho cada 10 minutos.
  function alVolver() {
    if (document.visibilityState !== 'visible' || bloqueada) return;
    if (Date.now() - ultimaRevision < REVISAR_CADA_MS) return;
    if (enApp()) revisarPlay();
    else if (cfg.avisoWeb === 'sw') revisarWebSW();
    else revisarWeb();
  }

  function iniciar(opciones) {
    if (cfg) return;
    cfg = opciones || {};
    if (!cfg.app || !cfg.version) throw new Error('AvisosVersion: faltan app y version');
    cfg.nombre = cfg.nombre || 'la app';
    // Se pregunta ya, antes de que la app guarde nada de una partida nueva.
    try { previo = !leer(clave()) && !!(cfg.usuarioPrevio && cfg.usuarioPrevio()); } catch (e) { previo = false; }
    var arrancar = function () {
      if (enApp()) {
        revisarPlay().then(function (bloq) { if (!bloq) novedades(); });
      } else {
        novedades();
        if (cfg.avisoWeb !== 'sw') revisarWeb();
      }
      document.addEventListener('visibilitychange', alVolver);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', arrancar);
    else arrancar();
  }

  window.AvisosVersion = {
    iniciar: iniciar,
    // Para un botón «Novedades» en Ajustes: enseña las de esta versión otra vez.
    mostrarNovedades: function () {
      if (cfg && cfg.novedades && cfg.novedades[cfg.version]) mostrarNovedades([cfg.version]);
    },
    comparar: comparar,
    version: 2
  };
})();
