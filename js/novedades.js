// Novedades y versión nueva (v11.38). Usa la pieza común js/avisos-version.js (copia de
// Vault_Proyectos/Comun/, no se edita aquí):
// - la primera vez que se abre una versión nueva, un bocadillo con lo que ha cambiado;
// - en la app de Android, si Play tiene una versión más nueva, hay que actualizar;
// - en la web, si se ha publicado otra versión (version.json), ofrece recargar.
// Cada versión lleva aquí su entrada: «+ » añadido, «~ » cambiado, «- » quitado; [] si no hay
// nada que contar. npm test comprueba que la versión actual tiene su entrada y que version.json
// dice lo mismo que VERSION (constants.js).
const NOVEDADES = {
  '11.39': [
    '+ La Colmena ya suena: al arrastrar, al cosechar, al fallar y al acabar. Con cada cosecha seguida, el tono sube.',
    '+ Cinco estilos de sonido para elegir en Ajustes, donde también se apaga.',
  ],
  '11.38': [
    '+ Al abrir una versión nueva, aquí verás lo que ha cambiado.',
    '+ La app te avisa cuando hay una versión nueva en Google Play y se actualiza sin salir del juego.',
  ],
};

(function () {
  // Quien ya tiene algo guardado de La Colmena viene de una versión anterior.
  const usuarioPrevio = () => {
    for (let i = 0; i < localStorage.length; i++) if (/^colmena\./.test(localStorage.key(i))) return true;
    return false;
  };
  if (window.AvisosVersion) window.AvisosVersion.iniciar({
    app: 'colmena', nombre: 'La Colmena', version: VERSION.replace(/^v/, ''), novedades: NOVEDADES,
    usuarioPrevio, icono: 'img/apple-touch-icon.png',
  });
})();
