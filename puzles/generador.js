// La máquina de puzles (T-46) · el generador: todo encadenado.
//
//   diales al azar → panal → partida guía → objetivo → (rojas) → resolutor → filtro → evaluador → candidato
//
// `intento(semilla, opciones)` es una función pura de su semilla y sus opciones: con
// las mismas, sale el mismo candidato (o el mismo descarte). Por eso cada candidato
// guarda su semilla, y `generar --semilla N --uno` lo reproduce.
const { M, estadoPuzle, azar } = require('./motor.js');
const { juegoDeNivel, OBJ } = require('./colmena.js');
const { buscar } = require('./buscador.js');
const { elegirForma } = require('./formas.js');
const { partidaGuia } = require('./guia.js');
const { huellaCanonica } = require('./simetrias.js');
const { evaluar } = require('./evaluador.js');

// ---------------------------------------------------------------------------
// Los diales (LC-Instrucciones-Puzle §5.7)
// ---------------------------------------------------------------------------
// Repartos de niveles: cada uno es una bolsa de la que se saca el de cada celda.
const REPARTOS = {
  llano:      [0, 0, 0, 1, 1, 1, 1, 2],
  mezcla:     [0, 1, 2, 3, 4],
  alto:       [1, 2, 3, 3, 4, 4, 5],
  escalonado: [1, 2, 2, 3, 3, 4, 4, 5],
};
// Con un panal llano no se llega a cosechar: sólo para los objetivos que no cosechan.
const repartosDe = tipo => ['escalera', 'panal', 'abrir'].includes(tipo) ? Object.keys(REPARTOS) : ['mezcla', 'alto', 'escalonado'];
const PASOS = [1, 1, 1, 2, 2, 3];

// Aplanar (v11.36): el panal entero al mismo nivel. Al azar casi nunca se puede (las
// cadenas miden paso, paso+1, paso+2… y las celdas que suben tienen que cuadrar con
// ellas), así que se fabrica HACIA ATRÁS: se parte de un panal plano en el nivel
// objetivo y se deshacen L jugadas, de la última a la primera: una cadena conexa de
// celdas al mismo nivel (≥ 1) que baja un nivel. Rejugada hacia delante es una
// partida de L turnos que acaba plana. No hay partida guía: el resolutor da el mínimo
// de verdad (puede ser menor que L), y si no llega, se descarta.
const NIVELES_APLANAR = [1, 2, 3, 3, 4];
function aplanarAtras(base, nivel, L, a) {
  const s = estadoPuzle(base);
  const n = s.height.length;
  const vivas = [...Array(n).keys()].filter(i => M.existe(s, i));
  const h = Array(n).fill(0);
  for (const i of vivas) h[i] = nivel;
  for (let k = L - 1; k >= 0; k--) {
    const largo = base.paso + k;
    let cadena = null;
    for (let t = 0; t < 40 && !cadena; t++) {
      const sal = a.elegir(vivas);
      if (h[sal] < 1) continue;
      const c = [sal];
      const dentro = new Set(c);
      while (c.length < largo) {
        const bordes = c.flatMap(u => M.vecinas(s, u).filter(v => M.existe(s, v) && !dentro.has(v) && h[v] === h[sal]));
        if (!bordes.length) break;
        const v = a.elegir(bordes);
        c.push(v); dentro.add(v);
      }
      if (c.length === largo) cadena = c;
    }
    if (!cadena) return null;
    for (const i of cadena) h[i]--;
  }
  return { height: h, vivas };
}

// Qué partida guía necesita cada tipo.
const GUIA_DE = {
  marcadas: {}, combinado: {}, total: {}, grande: {}, rojas: {}, exacta: {},
  cosechas: { cosechasMin: 2 }, orden: { cosechasMin: 2 }, alterna: { cosechasMin: 2 },
  escalera: { terminaCosechando: false }, panal: { terminaCosechando: false },
  abrir: { terminaCosechando: false, abreTodas: true },
  aplanar: null,                // sin partida guía: el resolutor es la prueba (ver intento)
};

// Celdas cerradas iniciales (Cap. 8, T-60): coloca K celdas cerradas dejando
// espacio abierto suficiente para arrancar. Mitad dispersas, mitad agrupadas
// (para que haya cerradas en profundidad detrás de otras cerradas).
function elegirCerradas(forma, paso, a, paraAbrir) {
  const n = M.TABLEROS[forma.tablero].n;
  const rotas = new Set(forma.rotas);
  const vivas = [...Array(n).keys()].filter(i => !rotas.has(i));
  const minAbiertas = Math.max(paso + 3, 6);
  const maxK = Math.min(paraAbrir ? 8 : 6, vivas.length - minAbiertas);
  const minK = paraAbrir ? 4 : 3;
  if (maxK < minK) return null;
  const K = minK + a.int(maxK - minK + 1);
  const adj = M.TABLEROS[forma.tablero].adj;
  const cerradas = [];
  const dentro = new Set();
  if (a.int(2) === 0) {
    // Dispersas por el panal.
    const bolsa = vivas.slice();
    while (cerradas.length < K && bolsa.length) {
      const idx = a.int(bolsa.length);
      const u = bolsa.splice(idx, 1)[0];
      cerradas.push(u); dentro.add(u);
    }
  } else {
    // 1-2 racimos cerrados (se pelan capa a capa).
    const semilla = a.elegir(vivas);
    cerradas.push(semilla); dentro.add(semilla);
    while (cerradas.length < K) {
      const borde = [];
      for (const u of cerradas) for (const v of adj[u]) if (!rotas.has(v) && !dentro.has(v) && !borde.includes(v)) borde.push(v);
      const cand = borde.length ? borde : vivas.filter(v => !dentro.has(v));
      if (!cand.length) break;
      const v = a.elegir(cand);
      cerradas.push(v); dentro.add(v);
    }
  }
  return cerradas.length >= minK ? asc(cerradas) : null;
}

// Celdas rampa (Cap. 9, T-61): coloca 2-4 rampas en celdas vivas, prefiriendo
// celdas interiores (con más vecinas vivas) para que realmente hagan de puente.
function elegirRampas(forma, a) {
  const n = M.TABLEROS[forma.tablero].n;
  const rotas = new Set(forma.rotas);
  const adj = M.TABLEROS[forma.tablero].adj;
  const vivas = [...Array(n).keys()].filter(i => !rotas.has(i));
  const K = Math.min(2 + a.int(3), Math.max(2, Math.floor(vivas.length / 4)));
  const buenas = vivas.filter(u => adj[u].filter(v => !rotas.has(v)).length >= 4);
  const bolsa = (buenas.length >= K ? buenas : vivas).slice();
  const rampas = [];
  while (rampas.length < K && bolsa.length) {
    rampas.push(bolsa.splice(a.int(bolsa.length), 1)[0]);
  }
  return asc(rampas);
}

const OPCIONES = {
  tipos: OBJ.NOMBRES,
  forma: null,                 // null = al azar (elegirForma)
  turnos: [4, 10],             // el rango del mínimo; la guía juega L turnos dentro de él
  cerradas: false,             // Cap. 8 (T-60): añadir celdas cerradas a objetivos de C1-C7
  rampas: false,               // Cap. 9 (T-61): añadir celdas rampa (±1 nivel) a objetivos de C1-C7
  resolutor: { maxEstados: 3e5, maxMs: 4000 },
  guia: 4000,                  // presupuesto de jugadas de la partida guía
  evaluar: true,               // poner nota (0,4-2 s por puzle)
  partidasEval: 300,
};

// ---------------------------------------------------------------------------
// El objetivo sale de lo jugado
// ---------------------------------------------------------------------------
// Regla general: el objetivo se apoya en la ÚLTIMA jugada de la guía, para que todos
// los turnos cuenten. Si aun así hay un atajo, el resolutor lo encuentra.
const cosechasDe = g => g.historia.filter(h => h.cosecha);
const totalCosechado = g => cosechasDe(g).reduce((s, h) => s + h.cells.length, 0);

// Una celda de la última cosecha, mejor de las que empezaron más bajas.
function unaDeLaUltima(g, height, a) {
  const u = g.historia[g.historia.length - 1].cells.slice().sort((x, y) => height[x] - height[y] || a.int(3) - 1);
  return u[a.int(Math.min(2, u.length))];
}
// Turno (0..) en que se cosecha por primera vez cada celda.
function primeraCosecha(g) {
  const t = {};
  g.historia.forEach((h, k) => { if (h.cosecha) for (const c of h.cells) if (!(c in t)) t[c] = k; });
  return t;
}
const asc = arr => arr.sort((x, y) => x - y);

// Cosecha alterna (Cap. 7, T-59): dos zonas conexas disjuntas (zonaA y zonaB, de
// 2-4 celdas) entre las que hay que alternar cosechas empezando por A (A → B o
// A → B → A…). Se construyen a partir de las cosechas de la guía y se comprueba
// simulando la guía entera que ninguna cosecha rompe el turno y que la última
// remata el objetivo. Se prefieren zonas separadas (sin borde común).
function construirAlterna(g, base, a) {
  const hs = cosechasDe(g);
  if (hs.length < 2) return null;
  const s = estadoPuzle(base);
  const vecs = u => M.vecinas(s, u).filter(v => M.existe(s, v));
  const tocan = (za, zb) => za.some(u => vecs(u).some(v => zb.includes(v)));

  function caminoCorto(ori, dst, prohib) {
    if (ori === dst) return [ori];
    const padre = new Map([[ori, -1]]), cola = [ori];
    while (cola.length) {
      const u = cola.shift();
      for (const v of vecs(u)) {
        if (prohib.has(v) || padre.has(v)) continue;
        padre.set(v, u);
        if (v === dst) {
          const cam = [];
          for (let cur = dst; cur !== -1; cur = padre.get(cur)) cam.push(cur);
          return cam.length <= 4 ? cam : null;
        }
        cola.push(v);
      }
    }
    return null;
  }

  function crecer(inicial, prohib, evitarAdj, tamObj) {
    const zona = inicial.slice(), dentro = new Set(zona);
    const adjEvitar = u => vecs(u).some(v => evitarAdj.has(v));
    while (zona.length < tamObj) {
      const todos = [];
      for (const u of zona) for (const v of vecs(u)) if (!dentro.has(v) && !prohib.has(v) && !todos.includes(v)) todos.push(v);
      if (!todos.length) break;
      const lejos = evitarAdj.size ? todos.filter(v => !adjEvitar(v)) : todos;
      const v = a.elegir(lejos.length ? lejos : todos);
      zona.push(v); dentro.add(v);
    }
    return asc(zona);
  }

  function validar(zonaA, zonaB) {
    if (zonaA.length < 2 || zonaB.length < 2) return null;
    const setA = new Set(zonaA), setB = new Set(zonaB);
    let alt = 0;
    for (let k = 0; k < hs.length; k++) {
      const cs = hs[k].cells, antes = alt;
      const tocaA = cs.some(c => setA.has(c)), tocaB = cs.some(c => setB.has(c));
      if (alt % 2 === 0) {
        if (tocaB) return null;
        if (tocaA) alt++;
      } else {
        if (tocaA) return null;
        if (tocaB) alt++;
      }
      if (k === hs.length - 1 && alt === antes) return null;
    }
    return alt >= 2 ? alt : null;
  }

  const ult = hs.length - 1;
  let reserva = null;

  // 1) Si hay 3+ cosechas, intentamos primero A → B → A (n >= 3).
  if (hs.length >= 3) {
    for (let t = 0; t < 16; t++) {
      const j = 1 + a.int(ult - 1);
      const i = a.int(j);
      const prohibA = new Set(hs[j].cells);
      const candA1 = hs[i].cells.filter(c => !prohibA.has(c));
      const candA2 = hs[ult].cells.filter(c => !prohibA.has(c));
      if (!candA1.length || !candA2.length) continue;
      const cam = caminoCorto(a.elegir(candA1), a.elegir(candA2), prohibA);
      if (!cam) continue;
      const zonaA = crecer(cam, prohibA, new Set(), Math.max(cam.length, 2 + a.int(2)));
      const setA = new Set(zonaA);
      const prohibB = new Set([...hs[i].cells, ...hs[ult].cells, ...zonaA]);
      const candB = hs[j].cells.filter(c => !prohibB.has(c));
      if (!candB.length) continue;
      const lejosB = candB.filter(c => !vecs(c).some(v => setA.has(v)));
      const b1 = a.elegir(lejosB.length ? lejosB : candB);
      const zonaB = crecer([b1], prohibB, setA, 2 + a.int(2));
      const n = validar(zonaA, zonaB);
      if (n && n >= 3) {
        const res = { tipo: 'alterna', zonaA, zonaB, n };
        if (!tocan(zonaA, zonaB)) return res;
        if (!reserva) reserva = res;
      }
    }
    if (reserva) return reserva;
  }

  // 2) Alternancia en dos pasos (A → B) si no salió A → B → A.
  for (let t = 0; t < 16; t++) {
    const i = a.int(ult);
    const prohibA = new Set(hs[ult].cells);
    const candA = hs[i].cells.filter(c => !prohibA.has(c));
    if (!candA.length) continue;
    const zonaA = crecer([a.elegir(candA)], prohibA, new Set(), 2 + a.int(2));
    const setA = new Set(zonaA);
    const prohibB = new Set([...hs[i].cells, ...zonaA]);
    const candB = hs[ult].cells.filter(c => !prohibB.has(c));
    if (!candB.length) continue;
    const lejosB = candB.filter(c => !vecs(c).some(v => setA.has(v)));
    const b1 = a.elegir(lejosB.length ? lejosB : candB);
    const zonaB = crecer([b1], prohibB, setA, 2 + a.int(2));
    const n = validar(zonaA, zonaB);
    if (n) {
      const res = { tipo: 'alterna', zonaA, zonaB, n };
      if (!tocan(zonaA, zonaB)) return res;
      if (!reserva) reserva = res;
    }
  }
  return reserva;
}

function objetivoDe(tipo, g, height, paso, a, base) {
  const L = g.historia.length, ult = g.historia[L - 1];
  switch (tipo) {
    case 'marcadas': case 'rojas': {
      const celdas = [unaDeLaUltima(g, height, a)];
      // Una de cada tres veces, una segunda marcada de una cosecha anterior.
      const otras = cosechasDe(g).slice(0, -1).flatMap(h => h.cells).filter(c => !ult.cells.includes(c));
      if (tipo === 'marcadas' && otras.length && a.int(3) === 0) celdas.push(a.elegir(otras));
      return { tipo, celdas: asc(celdas) };            // las rojas se ponen después
    }
    case 'cosechas':  return { tipo, n: cosechasDe(g).length };
    case 'total':     return { tipo, n: totalCosechado(g) };
    case 'combinado': return { tipo, n: totalCosechado(g), celdas: [unaDeLaUltima(g, height, a)] };
    case 'grande':    return { tipo, n: Math.max(...cosechasDe(g).map(h => h.cells.length)) };
    case 'exacta':    return { tipo, n: ult.cells.length };
    case 'escalera':  return { tipo, n: paso + L - 1 };
    case 'panal': {
      // 2 o 3 de las celdas que la última jugada dejó al mismo nivel.
      // Con rampas (Cap. 9) una jugada mezcla dos niveles y cada celda sube 1 sobre el
      // suyo: sólo valen las que acaban al nivel de la primera. Sin rampas son todas.
      const nivel = g.final[ult.cells[0]];
      const iguales = ult.cells.filter(c => g.final[c] === nivel);
      if (iguales.length < 2) return null;
      const celdas = asc(iguales.slice().sort(() => a.int(3) - 1).slice(0, 2 + a.int(2)));
      return { tipo, celdas, nivel };
    }
    case 'orden': {
      // A: cosechada por primera vez antes del último turno. B: cosechada por
      // primera vez en el último (así nunca antes que A), distinta de A.
      const pc = primeraCosecha(g);
      const as = Object.keys(pc).map(Number).filter(c => pc[c] < L - 1);
      if (!as.length) return null;
      const A = a.elegir(as);
      const bs = ult.cells.filter(c => pc[c] === L - 1 && c !== A);
      if (!bs.length) return null;
      return { tipo, celdas: [A, a.elegir(bs)] };
    }
    case 'alterna':   return construirAlterna(g, base, a);
    case 'abrir':     return { tipo };
  }
  throw new Error(`objetivo desconocido: ${tipo}`);
}

// ---------------------------------------------------------------------------
// Un intento
// ---------------------------------------------------------------------------
// Devuelve { candidato } o { descarte: motivo }. Lanza una excepción si la máquina
// se contradice (la guía resolvió el puzle y el resolutor dice que no tiene
// solución): eso es un error de la máquina, no un descarte.
function intento(semilla, opciones = {}) {
  const op = { ...OPCIONES, ...opciones };
  const a = azar(semilla);
  const [tmin, tmax] = op.turnos;
  const resolver = nivel => buscar(juegoDeNivel(nivel), { maxProf: tmax, ...op.resolutor });

  const tipo = a.elegir(op.tipos);
  const forma = elegirForma(a, op.forma);
  const aplanar = tipo === 'aplanar';
  const nivelAplanar = aplanar ? a.elegir(NIVELES_APLANAR) : null;
  const reparto = aplanar ? `aplanar ${nivelAplanar}` : a.elegir(repartosDe(tipo));
  const paso = a.elegir(PASOS);
  const L = tmin + a.int(tmax - tmin + 1);
  const n = M.TABLEROS[forma.tablero].n;
  let height = Array.from({ length: n }, () => a.elegir(aplanar ? [0] : REPARTOS[reparto]));
  for (const i of forma.rotas) height[i] = M.AGUA;
  let base = { tablero: forma.tablero, rotas: forma.rotas, height, paso };
  const conCerradas = tipo === 'abrir' || (!!op.cerradas && !aplanar);
  const conRampas = !!op.rampas && !aplanar && tipo !== 'abrir';
  if (conCerradas) {
    const cerradas = elegirCerradas(forma, paso, a, tipo === 'abrir');
    if (!cerradas) return { descarte: 'cerradas: no caben en la forma' };
    base = { ...base, cerradas };
  }
  if (conRampas) {
    base = { ...base, rampas: elegirRampas(forma, a) };
  }
  let vivasAplanar = null;
  if (aplanar) {
    const atras = aplanarAtras(base, nivelAplanar, L, a);
    if (!atras) return { descarte: 'aplanar: no se pudo deshacer' };
    height = atras.height; vivasAplanar = atras.vivas;
    base = { ...base, height };
  }

  let g = null, objetivo;
  if (aplanar) {
    objetivo = { tipo, nivel: nivelAplanar, vivas: vivasAplanar };
  } else {
    const pideGuia = tipo === 'alterna' && L >= 6 ? { cosechasMin: 3 } : GUIA_DE[tipo];
    g = partidaGuia(base, { L, ...pideGuia }, a, op.guia);
    if (!g.historia) return { descarte: 'la partida guía no llega' };
    objetivo = objetivoDe(tipo, g, height, paso, a, base);
    if (!objetivo) return { descarte: `la partida guía no sirve para ${tipo}` };
  }

  // Rojas (§5.55): se resuelve SIN rojas y se prohíbe una celda que esa solución
  // corta cosecha y la guía no. Se repite, hasta 3 rojas, mientras el mínimo no
  // suba; si con 3 no ha subido, la regla sería decorado y se descarta. Las rojas
  // nunca tocan lo que cosecha la guía, así que sigue habiendo solución.
  let sinRojas = null;
  if (tipo === 'rojas') {
    const guiaCosecha = new Set(cosechasDe(g).flatMap(h => h.cells));
    objetivo.rojas = [];
    let r = resolver({ ...base, objetivo: { tipo: 'marcadas', celdas: objetivo.celdas } });
    if (r.agotado) return { descarte: `el resolutor no termina (${r.motivo})` };
    if (!r.resuelto) throw new Error(`la guía cosechó la marcada y el resolutor no: ${JSON.stringify(base)}`);
    sinRojas = r.minimo;
    let sube = false;
    for (let k = 0; k < 3 && !sube; k++) {
      // Las celdas que cosecha la solución corta: se rejuega para saber cuáles eran abeja.
      const s = estadoPuzle(base), cosechadas = new Set();
      for (const cells of r.solucion) {
        if (s.height[cells[0]] === M.MAX_LEVEL) cells.forEach(c => cosechadas.add(c));
        M.commitTurn(s, cells);
      }
      const cand = [...cosechadas].filter(c => !guiaCosecha.has(c) && !objetivo.celdas.includes(c) && !objetivo.rojas.includes(c));
      if (!cand.length) break;
      objetivo.rojas = asc([...objetivo.rojas, a.elegir(cand)]);
      r = resolver({ ...base, objetivo });
      if (r.agotado) return { descarte: `el resolutor no termina (${r.motivo})` };
      if (!r.resuelto) throw new Error(`la guía evita las rojas y el resolutor no lo resuelve: ${JSON.stringify(base)}`);
      sube = r.minimo > sinRojas;
    }
    if (!sube) return { descarte: 'rojas: prohibir no alarga el puzle' };
  }

  const nivel = { ...base, objetivo };
  const r = resolver(nivel);
  if (r.agotado) return { descarte: `el resolutor no termina (${r.motivo})` };
  if (!r.resuelto && aplanar) return { descarte: 'aplanar: sin solución' };
  if (!r.resuelto) throw new Error(`la partida guía lo resolvió y el resolutor no: ${JSON.stringify(nivel)}`);
  if (r.minimo < tmin) return { descarte: 'demasiado corto' };

  // Cerradas sobre objetivos C1-C7 (Cap. 8, T-60): comprobar que las celdas cerradas
  // realmente condicionan la solución (no son decorado). La solución debe llegar a
  // jugar alguna celda que empezó cerrada, y sin cerradas el puzle debe ser más corto
  // (o con más caminos en exacta/escalera, donde el mínimo lo fija el paso).
  if (conCerradas && tipo !== 'abrir') {
    const setCer = new Set(nivel.cerradas);
    const usaCerrada = r.solucion.some(j => j.some(c => setCer.has(c)));
    if (!usaCerrada) return { descarte: 'cerradas: la solución no usa ninguna' };
    const sinCer = { ...nivel };
    delete sinCer.cerradas;
    const rSin = buscar(juegoDeNivel(sinCer), { maxProf: r.minimo, maxEstados: 2e5, maxMs: 2000 });
    if (rSin.agotado) return { descarte: `cerradas: sin cerradas no termina (${rSin.motivo})` };
    const fijoPaso = tipo === 'exacta' || tipo === 'escalera';
    if (!rSin.resuelto) return { descarte: 'cerradas: raro sin cerradas' };
    if (fijoPaso ? !(r.caminos < rSin.caminos) : !(r.minimo > rSin.minimo))
      return { descarte: 'cerradas: cerrar no endurece el puzle' };
  }

  // Rampas (Cap. 9, T-61): comprobar que la solución óptima realmente usa al menos
  // un salto ±1 de rampa y que SIN rampas el nivel NO se puede resolver en el mismo mínimo.
  if (conRampas) {
    const sRep = estadoPuzle(nivel);
    let usaSalto = false;
    for (const cells of r.solucion) {
      const h0 = sRep.height[cells[0]];
      if (cells.some(c => sRep.height[c] !== h0)) usaSalto = true;
      M.commitTurn(sRep, cells);
    }
    if (!usaSalto) return { descarte: 'rampas: la solución no usa ningún salto ±1' };
    const sinRam = { ...nivel };
    delete sinRam.rampas;
    const rSin = buscar(juegoDeNivel(sinRam), { maxProf: r.minimo, maxEstados: 2e5, maxMs: 2000 });
    if (rSin.agotado) return { descarte: `rampas: sin rampas no termina (${rSin.motivo})` };
    if (rSin.resuelto) return { descarte: 'rampas: se resuelve igual sin rampas' };
  }

  const candidato = {
    semilla, tipo, frase: OBJ.TIPOS[tipo].frase(objetivo), forma: forma.nombre, reparto, guia: L,
    nivel, minimo: r.minimo, limite: r.minimo + 2, caminos: r.caminos, sinRojas, solucion: r.solucion,
    resolutorMs: r.ms, estados: r.stats.estados, huella: huellaCanonica(nivel),
  };
  if (op.evaluar) candidato.eval = evaluar(candidato, { n: op.partidasEval, semilla });
  return { candidato };
}

module.exports = { intento, objetivoDe, OPCIONES, REPARTOS, PASOS };
