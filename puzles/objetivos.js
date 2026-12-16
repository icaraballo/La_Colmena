// La máquina de puzles (T-46) · los diez tipos de objetivo (LC-DESIGN §23).
//
// Desde la v11 las REGLAS de los objetivos están en el motor (state.js §17:
// seguimientoPuzle, avanzarPuzle, cumplidoPuzle, rompePuzle) y las frases en
// constants.js (OBJETIVO_INFO): el juego, la máquina y el editor usan las mismas.
// Aquí sólo queda lo que es de la búsqueda: la poda y la clave.
//
// Se carga en Node (require) y también como script clásico en el navegador (el
// editor), así que no pide el motor por su cuenta: crearObjetivos lo recibe.
//
// El seguimiento lleva cos, tot, maxCos, maxPaso y pend, y el buscador le añade
// `h` (los niveles) y `step`. Cada tipo dice:
//   frase(o)                      lo que lee el jugador (de OBJETIVO_INFO)
//   cumplido(e, o)                ¿está resuelto? (cumplidoPuzle del motor)
//   rompe(e, o, cells, cosecha)   ¿esta jugada incumple una regla? (rompePuzle)
//   poda(e, o, quedan, viva)      ¿es IMPOSIBLE cumplirlo en los turnos que quedan?
//   clave(e, o)                   qué parte del seguimiento distingue un estado de otro
//
// La poda nunca puede cortar una rama buena: sólo corta cuando es imposible,
// contando por lo alto. Si corta de menos, la búsqueda va más lenta; si cortara de
// más, el mínimo saldría mal (pruebas.js compara con y sin poda).
//
// La clave sólo lleva lo que importa al tipo: meter campos que no importan (p. ej.
// `tot` en un objetivo de marcadas) separaría estados iguales y haría la búsqueda
// más lenta.
function crearObjetivos(M) {
  const { MAX_LEVEL, OBJETIVO_INFO, seguimientoPuzle, avanzarPuzle, cumplidoPuzle, rompePuzle } = M;
  const ABEJA = MAX_LEVEL;
  // Turnos para cosechar una celda de nivel h: subirla a abeja y cosecharla.
  const hastaCosecha = h => ABEJA - h + 1;
  // Turnos para que una celda de nivel h llegue a x (cosechando si hace falta).
  const hastaNivel = (h, x) => h <= x ? x - h : (ABEJA - h) + 1 + x;
  // La celda viva más cerca de cosecharse (una cerrada necesita al menos 1 turno extra para abrirse).
  function masCerca(e, viva) {
    let m = Infinity;
    for (let i = 0; i < e.h.length; i++) if (viva(i)) m = Math.min(m, hastaCosecha(e.h[i]) + (e.c && e.c[i] ? 1 : 0));
    return m;
  }
  // Cuántas celdas se pueden cosechar como mucho en q turnos: una cosecha por
  // turno, del tamaño del paso, que crece de uno en uno.
  const cosechableEn = (step, q) => q * step + q * (q - 1) / 2;
  const pendPoda = (e, q) => e.pend.some(i => hastaCosecha(e.h[i]) > q);
  const minZona = (e, zona) => {
    let m = Infinity;
    for (const i of zona) m = Math.min(m, hastaCosecha(e.h[i]) + (e.c && e.c[i] ? 1 : 0));
    return m;
  };
  const hastaCosechaCelda = (e, i) => hastaCosecha(e.h[i]) + (e.c && e.c[i] ? 1 : 0);
  const hastaNivelCelda = (e, i, x) => {
    const base = hastaNivel(e.h[i], x);
    return e.c && e.c[i] ? base + 1 : base;
  };
  const pendPodaC = (e, q) => e.pend.some(i => hastaCosechaCelda(e, i) > q);
  // Distancia mínima en aristas desde las celdas ya abiertas hasta la cerrada más lejana:
  // cada turno la frontera abierta avanza como mucho 1 paso en el grafo.
  function maxDistCerrada(e, viva, vecinas) {
    if (!e.c) return 0;
    const n = e.c.length;
    const dist = new Int16Array(n).fill(-1);
    const cola = [];
    let cerradas = 0;
    for (let i = 0; i < n; i++) {
      if (!viva(i)) continue;
      if (e.c[i]) cerradas++;
      else { dist[i] = 0; cola.push(i); }
    }
    if (!cerradas) return 0;
    let maxD = 0, alcanzadas = 0;
    for (let q = 0; q < cola.length; q++) {
      const u = cola[q], d = dist[u] + 1;
      for (const v of vecinas(u)) {
        if (!viva(v) || dist[v] !== -1) continue;
        dist[v] = d;
        if (e.c[v]) { alcanzadas++; if (d > maxD) maxD = d; }
        cola.push(v);
      }
    }
    return alcanzadas < cerradas ? Infinity : maxD;
  }

  // Lo de cada tipo: la poda y la clave.
  const BUSQUEDA = {
    marcadas:  { poda: (e, o, q) => pendPodaC(e, q), clave: e => e.pend.join(',') },
    // Una cosecha por turno como mucho, y alguna celda tiene que llegar a tiempo.
    cosechas:  { poda: (e, o, q, viva) => { const f = o.n - e.cos; return f > 0 && (f > q || masCerca(e, viva) > q); },
                 clave: e => String(e.cos) },
    total:     { poda: (e, o, q, viva) => e.tot < o.n && (e.tot + cosechableEn(e.step, q) < o.n || masCerca(e, viva) > q),
                 clave: e => String(e.tot) },
    combinado: { poda: (e, o, q, viva) => pendPodaC(e, q) || BUSQUEDA.total.poda(e, o, q, viva),
                 clave: e => e.tot + '|' + e.pend.join(',') },
    // La cosecha mide lo que el paso: hace falta llegar a un paso de n.
    grande:    { poda: (e, o, q, viva) => e.maxCos < o.n && (e.step + q - 1 < o.n || masCerca(e, viva) > q),
                 clave: (e, o) => e.maxCos >= o.n ? '1' : '0' },
    escalera:  { poda: (e, o, q) => e.maxPaso < o.n && e.step + q - 1 < o.n, clave: () => '' },
    panal:     { poda: (e, o, q) => o.celdas.some(i => hastaNivelCelda(e, i, o.nivel) > q), clave: () => '' },
    aplanar:   { poda: (e, o, q) => o.vivas.some(i => hastaNivelCelda(e, i, o.nivel) > q), clave: () => '' },
    rojas:     { poda: (e, o, q) => pendPodaC(e, q), clave: e => e.pend.join(',') },
    orden:     { poda: (e, o, q) => pendPodaC(e, q), clave: e => e.pend.join(',') },
    // Exacta: el paso solo coincide con o.n en el turno k = o.n - step + 1.
    exacta:    { poda: (e, o, q, viva) => !e.exacta && (e.step > o.n || e.step + q - 1 < o.n || masCerca(e, viva) > o.n - e.step + 1),
                 clave: e => e.exacta ? '1' : '0' },
    // Alterna: cada cosecha alterna consume al menos 1 turno y la zona esperada tiene que llegar a tiempo.
    alterna:   { poda: (e, o, q) => {
                   const alt = e.alt || 0, f = o.n - alt;
                   if (f <= 0) return false;
                   if (f > q) return true;
                   const primera = alt % 2 === 0 ? o.zonaA : o.zonaB;
                   if (minZona(e, primera) + f - 1 > q) return true;
                   if (f >= 2) {
                     const segunda = alt % 2 === 0 ? o.zonaB : o.zonaA;
                     if (minZona(e, segunda) + f - 2 > q) return true;
                   }
                   return false;
                 },
                 clave: e => String(e.alt || 0) },
    // Abrir (Cap. 8, T-60): la cerrada más lejana de la frontera abierta necesita al menos su distancia en turnos.
    abrir:     { poda: (e, o, q, viva, vecinas) => maxDistCerrada(e, viva, vecinas) > q, clave: () => '' },
  };

  const TIPOS = {};
  for (const [tipo, b] of Object.entries(BUSQUEDA)) TIPOS[tipo] = {
    frase: o => OBJETIVO_INFO[tipo].frase(o),
    cumplido: (e, o) => cumplidoPuzle(e, e.h, o, e.c),
    rompe: (e, o, cells, cosecha) => rompePuzle(e, o, cells, cosecha) !== null,
    poda: b.poda, clave: b.clave,
  };

  return { TIPOS, NOMBRES: Object.keys(TIPOS), seguimientoInicial: seguimientoPuzle, avanzar: avanzarPuzle, hastaCosecha, hastaNivel };
}

if (typeof module !== 'undefined') module.exports = { crearObjetivos };
