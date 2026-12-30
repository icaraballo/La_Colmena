// El sonido (v11.39, T-15), sintetizado con Web Audio: ni ficheros ni licencias, y
// funciona sin conexión. Las melodías son las mismas en todos los estilos; cambia el
// instrumento. La escala es pentatónica: cualquier nota casa con cualquier otra.
//
//   celda     al arrastrar, una nota muy baja por celda, cada vez más aguda
//   cosecha   una nota por abeja que sale; la racha sube el tono de partida
//   fallo     dos notas graves que bajan
//   fin       tres notas que bajan: se acaba la partida (o se pierde el nivel)
//   record    récord nuevo, o nivel de Puzzle o del tutorial ganado
//
// Subir celdas no suena al soltar: ya ha sonado al arrastrar. Se apaga y se elige el
// estilo en Ajustes, y se recuerda. El navegador no deja sonar hasta que se toca la
// pantalla: despertarSonido() va en cada toque (app.js).

const SONIDO_KEY = 'colmena.sonido.v1';
const ESTILO_SONIDO_KEY = 'colmena.sonido.estilo.v1';

// base: la nota más grave (Hz). parciales: [múltiplo, peso, segundos, onda].
// eco: cuánto va a la sala. filtro: de qué corte a cuál (Hz). barrido: [desde qué
// parte del tono empieza, segundos que tarda en llegar].
const ESTILOS_SONIDO = {
  gotas:   { nombre: 'Gotas', base: 392.00, vol: 0.42, eco: 0.45, barrido: [0.45, 0.07],
             parciales: [[1, 1, 0.22, 'sine'], [2, 0.12, 0.10, 'sine']] },
  madera:  { nombre: 'Madera', base: 261.63, vol: 0.34, eco: 0.2,
             parciales: [[1, 1, 0.55, 'sine'], [3.93, 0.28, 0.12, 'sine'], [9.2, 0.08, 0.04, 'sine']] },
  cristal: { nombre: 'Cristal', base: 523.25, vol: 0.20, eco: 0.2,
             parciales: [[1, 1, 1.1, 'sine'], [2.01, 0.35, 0.7, 'sine'], [4.1, 0.14, 0.3, 'sine']] },
  miel:    { nombre: 'Miel', base: 196.00, vol: 0.30, eco: 0.2, filtro: [2200, 420],
             parciales: [[1, 1, 0.42, 'triangle'], [1.004, 0.5, 0.42, 'sawtooth'], [0.5, 0.5, 0.35, 'sine']] },
  retro:   { nombre: 'Retro', base: 523.25, vol: 0.26, eco: 0,
             parciales: [[1, 1, 0.16, 'square'], [2, 0.25, 0.08, 'square']] },
};
const ESTILO_DE_SERIE = 'gotas';
const GRADOS = [0, 2, 4, 7, 9];
// Más arriba chilla en el altavoz de un móvil: se baja una octava.
const HZ_MAX = 3200;
const NOTA_ABEJA = 0.06;   // s entre notas de la cosecha, como las abejas al salir (app.js)

let sonidoOn = true, estiloSonido = ESTILO_DE_SERIE;
try {
  sonidoOn = localStorage.getItem(SONIDO_KEY) !== '0';
  const e = localStorage.getItem(ESTILO_SONIDO_KEY);
  if (Object.hasOwn(ESTILOS_SONIDO, e)) estiloSonido = e;
} catch { /* encendido y con el de serie */ }

function fijarSonido(on) {
  sonidoOn = on;
  try { localStorage.setItem(SONIDO_KEY, on ? '1' : '0'); } catch { /* sólo esta vez */ }
}
function fijarEstiloSonido(e) {
  if (!Object.hasOwn(ESTILOS_SONIDO, e)) return;
  estiloSonido = e;
  try { localStorage.setItem(ESTILO_SONIDO_KEY, e); } catch { /* sólo esta vez */ }
}

// El tono del grado g de la escala (0, 1, 2…), en Hz.
function tonoSonido(estilo, g) {
  let f = ESTILOS_SONIDO[estilo].base * Math.pow(2, Math.floor(g / 5) + GRADOS[g % 5] / 12);
  while (f > HZ_MAX) f /= 2;
  return f;
}

// Las melodías, puras: [{ hz, t, vol, largo }], con t en segundos desde que empiezan.
function melodia(que, estilo, { k = 0, L = 1, racha = 0 } = {}) {
  const base = ESTILOS_SONIDO[estilo].base, f = g => tonoSonido(estilo, g), m = [];
  const nota = (hz, t, vol, largo = 1) => m.push({ hz, t, vol, largo });
  if (que === 'celda') nota(f(Math.min(k, 12)), 0, 0.6, 0.5);
  if (que === 'cosecha') {
    const g0 = Math.min(racha, 7), n = Math.min(L, 8), fin = n * NOTA_ABEJA;
    for (let i = 0; i < n; i++) nota(f(g0 + i), i * NOTA_ABEJA, 0.6);
    if (L >= COSECHA_GRANDE) for (const g of [0, 2, 3]) nota(f(g0 + n + g), fin + 0.05, 0.5, 1.6);
    if (L >= COSECHA_LIMPIA) for (let i = 0; i < 4; i++) nota(f(g0 + n + 3 + i), fin + 0.25 + i * 0.07, 0.35, 1.4);
  }
  if (que === 'fallo') { nota(base * 0.75, 0, 0.9); nota(base * 0.5946, 0.16, 1, 1.5); }
  if (que === 'fin') [4, 2, 0].forEach((g, i) => nota(f(g), i * 0.2, 0.7, i === 2 ? 2 : 1));
  if (que === 'record') {
    [0, 2, 3, 5, 7].forEach((g, i) => nota(f(g), i * 0.1, 0.65));
    for (const g of [5, 7, 8, 10]) nota(f(g), 0.55, 0.45, 2.2);
  }
  return m;
}

let audio = null;       // { ctx, salida, sala }
let sonidoLibre = 0;    // cuándo acaba lo de esta jugada: el fallo y el final van detrás

// Crea el audio en el primer toque, y lo reanuda si el sistema lo ha parado.
function despertarSonido() {
  if (!sonidoOn || typeof window === 'undefined') return;
  try {
    if (!audio) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC(), salida = ctx.createGain(), freno = ctx.createDynamicsCompressor();
      salida.gain.value = 0.8;
      salida.connect(freno).connect(ctx.destination);
      // La sala: ruido que se apaga en 1,4 s.
      const sala = ctx.createConvolver(), n = Math.floor(ctx.sampleRate * 1.4), imp = ctx.createBuffer(2, n, ctx.sampleRate);
      for (let c = 0; c < 2; c++) {
        const d = imp.getChannelData(c);
        for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3.2);
      }
      sala.buffer = imp;
      sala.connect(salida);
      audio = { ctx, salida, sala };
    }
    if (audio.ctx.state !== 'running') audio.ctx.resume().catch(() => {});
  } catch { audio = null; }
}
// Al salir de la app o cambiar de pestaña, silencio.
function dormirSonido() {
  try { if (audio) audio.ctx.suspend().catch(() => {}); } catch { /* nada que callar */ }
}

function tocarNota(e, hz, t, vol, largo) {
  const { ctx, salida, sala } = audio;
  const suma = ctx.createGain();
  suma.connect(salida);
  if (e.eco) { const eco = ctx.createGain(); eco.gain.value = e.eco; suma.connect(eco).connect(sala); }
  let destino = suma;
  if (e.filtro) {
    destino = ctx.createBiquadFilter();
    destino.type = 'lowpass';
    destino.frequency.setValueAtTime(e.filtro[0], t);
    destino.frequency.exponentialRampToValueAtTime(e.filtro[1], t + 0.3 * largo);
    destino.connect(suma);
  }
  for (const [mult, peso, dur, onda] of e.parciales) {
    const o = ctx.createOscillator(), g = ctx.createGain(), fin = t + dur * largo, f = hz * mult;
    o.type = onda;
    o.frequency.setValueAtTime(e.barrido ? f * e.barrido[0] : f, t);
    if (e.barrido) o.frequency.exponentialRampToValueAtTime(f, t + e.barrido[1]);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(e.vol * vol * peso, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, fin);
    o.connect(g).connect(destino);
    o.start(t);
    o.stop(fin + 0.02);
  }
}

// `detras`: espera a que acabe lo que suena de esta jugada (el fallo tras la cosecha,
// el final tras el fallo). Sin ello, suena ya. Que falle el sonido nunca para el juego.
function sonar(que, datos, detras = false) {
  if (!sonidoOn || !audio) return;
  try {
    const ya = audio.ctx.currentTime + 0.01, t0 = detras ? Math.max(ya, sonidoLibre) : ya;
    let fin = t0;
    for (const n of melodia(que, estiloSonido, datos)) {
      tocarNota(ESTILOS_SONIDO[estiloSonido], n.hz, t0 + n.t, n.vol, n.largo);
      fin = Math.max(fin, t0 + n.t);
    }
    if (que !== 'celda') sonidoLibre = fin + 0.25;
  } catch { /* sin sonido no pasa nada */ }
}

// Lo que suena una jugada al soltar: la cosecha (según su tamaño y la racha que se
// llevaba) y, si el turno acaba en fallo, el fallo detrás.
function sonarJugada(esCosecha, L, racha, hayFallo) {
  sonidoLibre = 0;
  if (esCosecha) sonar('cosecha', { L, racha });
  if (hayFallo) sonar('fallo', {}, true);
}
