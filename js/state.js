// Estado del juego y reglas. NO hay una sola referencia a canvas, DOM ni sprites
// en este fichero, y no debe haberla nunca: el estado es un objeto plano y
// serializable, y las reglas son funciones que lo transforman.
//
// Eso es lo que permite que el bot simule miles de partidas y convierta "me
// parece difícil" en un número. Las decisiones de diseño están en DESIGN.md.
//
// El azar también vive en el estado (s.rng), no en Math.random: con la misma
// semilla sale exactamente la misma partida, y eso hace reproducible cualquier
// cosa rara que aparezca jugando.

function createState(modo = MODOS.INVIERNO, dificultad = 'normal', seed = 1) {
  const cfg = CONFIG_MODO[modo];
  const n = TABLEROS[cfg.tablero].n;
  const s = {
    // --- tablero ---
    // Cada partida lleva el suyo desde la v10 (T-43): los recorridos van hasta
    // s.height.length y las vecinas se piden con vecinas(s, u).
    tablero:   cfg.tablero,
    height:    new Uint8Array(n),   // 0 agua … 5 abeja
    roto:      new Uint8Array(n),   // 1 = destruida por la helada: fuera del panal
    // 1 = todavía no abierta (Expansión, T-44). No es una celda rota: la rota es
    // de la helada y no vuelve; la cerrada se abre cosechando a su lado.
    cerrada:   new Uint8Array(n),
    sedaHasta: new Int32Array(n),   // bloqueada mientras sedaHasta > turn
    item:      null,                          // { tile, tipo } — néctar sobre una celda

    // --- progresión del turno ---
    step:   1,   // longitud exigida: exactamente esta, ni más ni menos
    streak: 0,   // cosechas encadenadas sin fallo en medio
    score:  0,
    turn:   0,
    danza:  false,   // la ronda siguiente el arrastre es libre (ítem)

    // --- modo ---
    modo, dificultad,
    failStreak: 0,   // peldaño de la escalera: fallos desde la última cosecha grande

    // --- helada (Invierno) ---
    heladaCnt: 0,    // fallos acumulados desde el último avance
    heladas:   [],   // celdas que se ha comido la helada, en orden; la última se devuelve primero

    // --- desastres (Contrarreloj) ---
    desastres:   [],  // { tipo: 'capullo', tile } | { tipo: 'seda', tiles, hasta }
    calmaHasta:  0,   // sin desastres mientras turn < calmaHasta

    // --- huellas (Contagio, T-42) ---
    // Grupos de celdas marcadas: { tipo: 'varroa' | 'velutina', tiles, proximo }.
    // `proximo` es el turno en que crece. El capullo no está aquí: sigue en
    // s.desastres, y cuenta como huella mientras no eclosione.
    huellas: [],
    // El recuento del final: { bruto, marcadas, resta }. Lo pone el motor para
    // que la pantalla final no calcule nada.
    cierre: null,

    // --- Expansión (T-44) ---
    completado: false,   // se abrió el panal entero antes del tope
    // Puzzle (Cap. 8, T-60): cualquier jugada en una vecina abre las cerradas adyacentes.
    abreVecinas: false,
    // Puzzle (Cap. 9, T-61): celdas rampa que permiten enlazar vecinas a ±1 nivel (0..4, nunca 4↔5).
    rampa: new Uint8Array(n),
    tieneRampas: false,

    // --- reloj (Contrarreloj) ---
    reloj: CONFIG_MODO[modo].reloj ? RELOJ_INICIAL : 0,

    arrancado: false,   // el reloj no corre hasta el primer arrastre (v5, T-10)
    itemCalma:  0,      // turno a partir del cual puede salir el siguiente ítem

    rng: (seed >>> 0) || 1,
    seed,
    gameOver: false,

    // Lo último que ha pasado, para que la interfaz pueda contarlo.
    last: null,
    eventos: [],
  };

  // Expansión: el anillo empieza cerrado (a AGUA, que no se ve ni se toca) y los
  // cupos se reparten sólo entre las 19 de dentro.
  if (cfg.abre) {
    for (const i of CERRADAS_EXPANSION) s.cerrada[i] = 1;
    const dentro = [];
    for (let i = 0; i < n; i++) if (!s.cerrada[i]) dentro.push(i);
    const reparto = [];
    for (const { nivel, casillas } of ARRANQUE_EXPANSION) for (let k = 0; k < casillas; k++) reparto.push(nivel);
    barajar(s, reparto).forEach((h, k) => { s.height[dentro[k]] = h; });
    return s;
  }

  // Cupos fijos (12 agua, 8 cera, 4 huevo), posiciones al azar. Las celdas rotas
  // del arranque (T-19) salen del cupo de agua: el reparto sigue sumando 24.
  let porRomper = (ROTAS_ARRANQUE[modo] || {})[dificultad] || 0;
  const reparto = [];
  for (const { nivel, casillas } of ARRANQUE)
    for (let k = 0; k < casillas; k++) {
      if (nivel === AGUA && porRomper > 0) { reparto.push(ROTA); porRomper--; }
      else reparto.push(nivel);
    }
  barajar(s, reparto).forEach((h, i) => {
    if (h === ROTA) { s.roto[i] = 1; s.height[i] = AGUA; } else { s.height[i] = h; }
  });

  return s;
}

// ---------------------------------------------------------------------------
// Azar reproducible: xorshift32 guardado en el propio estado.
// ---------------------------------------------------------------------------
function rand(s) {
  let x = s.rng;
  x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
  s.rng = x >>> 0 || 1;
  return s.rng / 4294967296;
}
function randInt(s, n) { return Math.floor(rand(s) * n); }
function elegir(s, arr) { return arr.length ? arr[randInt(s, arr.length)] : undefined; }
function barajar(s, arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randInt(s, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ---------------------------------------------------------------------------
// Qué celdas se pueden tocar
// ---------------------------------------------------------------------------
// Jugable = existe y no está bloqueada por seda. El AGUA SÍ es jugable: se
// arrastra como cualquier nivel y sube a cera. Lo que no se puede tocar nunca es
// una celda rota, y eso es lo que mantiene finita la partida (DESIGN §2).
function jugable(s, i) {
  return existe(s, i) && !(s.sedaHasta[i] > s.turn);
}

// La celda es parte del panal vivo: ni rota por la helada ni cerrada todavía
// (v10). Es lo que hasta la v9.1 era `!s.roto[i]`.
function existe(s, i) { return !s.roto[i] && !s.cerrada[i]; }

// Las vecinas de una celda en el tablero de la partida (T-43).
function vecinas(s, u) { return TABLEROS[s.tablero].adj[u]; }

function tilesPlayable(s) {
  let n = 0;
  for (let i = 0; i < s.height.length; i++) if (existe(s, i)) n++;
  return n;
}

function esReina(s, i) { return !!s.item && s.item.tipo === ITEMS.REINA && s.item.tile === i; }

// Puzzle (Cap. 9, T-61): ¿pueden enlazarse directamente dos vecinas jugables u y v?
// Mismo nivel siempre; ±1 nivel sólo si alguna es rampa y ninguna es abeja (sin 4↔5).
function enlaceRampa(s, u, v) {
  const hu = s.height[u], hv = s.height[v];
  if (hu === hv) return true;
  if (!s.tieneRampas) return false;
  if (hu >= MAX_LEVEL || hv >= MAX_LEVEL) return false;
  return Math.abs(hu - hv) === 1 && !!(s.rampa[u] || s.rampa[v]);
}

// ---------------------------------------------------------------------------
// (a) Validar un arrastre
// ---------------------------------------------------------------------------
// La cadena es un CONJUNTO CONEXO, no un camino simple: el dedo puede volver a
// pasar por una celda ya elegida para llegar a otra rama (tránsito). Por eso se
// comprueba la conexidad con un flood-fill y no la contigüidad par a par.
//
// Reglas: todas al mismo nivel (o dos niveles contiguos 0..4 enlazados por rampa),
// ninguna hueco ni con seda, conexas, y longitud exactamente `step` (o cualquiera
// si hay danza). La reina es comodín: cuenta como del nivel de la cadena.
//
// El nivel 5 SÍ es un arrastre válido: es la cosecha.
function isValidDrag(s, cells) {
  if (s.gameOver || !cells || cells.length === 0) return false;
  if (s.danza ? cells.length < 1 : cells.length !== s.step) return false;
  if (new Set(cells).size !== cells.length) return false;

  for (const i of cells) {
    if (!(i >= 0 && i < s.height.length)) return false;
    if (!jugable(s, i)) return false;
  }
  const h = nivelCadena(s, cells);
  let mixta = false;
  if (h === -1) {
    if (!s.tieneRampas) return false;
    let mn = MAX_LEVEL, mx = 0;
    for (const i of cells) {
      if (s.height[i] < mn) mn = s.height[i];
      if (s.height[i] > mx) mx = s.height[i];
    }
    // Opción 1A + 2A: como mucho dos niveles contiguos y nunca mezclando abeja (5).
    if (mx - mn !== 1 || mx >= MAX_LEVEL) return false;
    mixta = true;
  }

  // Conexidad: flood-fill restringido a las celdas elegidas (y en cadenas mixtas,
  // sólo cruzando de nivel a través de una celda rampa).
  const dentro = new Set(cells);
  const visto = new Set([cells[0]]);
  const pila = [cells[0]];
  while (pila.length) {
    const u = pila.pop();
    for (const v of vecinas(s, u)) {
      if (!dentro.has(v) || visto.has(v)) continue;
      if (mixta && !enlaceRampa(s, u, v)) continue;
      visto.add(v); pila.push(v);
    }
  }
  return visto.size === cells.length;
}

// Nivel de la cadena: el de sus celdas que no son la reina. -1 si mezcla niveles.
function nivelCadena(s, cells) {
  let h = -1;
  for (const i of cells) {
    if (esReina(s, i)) continue;
    if (h === -1) h = s.height[i];
    else if (s.height[i] !== h) return -1;
  }
  return h === -1 ? s.height[cells[0]] : h;   // sólo la reina: su propio nivel
}

// ---------------------------------------------------------------------------
// (b) Mayor meseta jugable
// ---------------------------------------------------------------------------
// Tamaño de la mayor componente conexa de celdas jugables al mismo nivel. Con
// tránsito es EXACTO: si mide >= step, existe jugada. (Sin tránsito era una
// aproximación y una de cada tres partidas se colgaba — DESIGN §3.)
// La REINA cuenta como comodín también aquí (v5). Hasta la v4 el arrastre la
// aceptaba pero el cálculo la ignoraba, así que el motor podía declarar un fallo
// habiendo jugada: medido, pasaba en el 5,3 % de las partidas de Invierno. Es el
// espejo del cuelgue fantasma y viola lo mismo (DESIGN §3, §12): el motor nunca
// puede mentir sobre si hay jugada.
//
// Como la reina pertenece a TODOS los niveles a la vez, ya no vale una pasada
// con un `seen` global: hay que recorrer nivel por nivel. Son 6 pasadas sobre 24
// celdas, así que el coste da igual.
function biggestCoherentArea(s) {
  let best = 0;
  for (let h = AGUA; h <= MAX_LEVEL; h++) best = Math.max(best, mesetaDeNivel(s, h));
  // Con rampas (Cap. 9): una cadena también puede unir dos niveles contiguos (h, h+1)
  // con h en 0..3 a través de celdas rampa.
  if (s.tieneRampas) {
    for (let h = AGUA; h < MAX_LEVEL - 1; h++) best = Math.max(best, mesetaRampa(s, h));
  }
  return best;
}

// Mayor componente conexa que mezcla niveles h y h+1 (h < 4) por aristas válidas de rampa.
function mesetaRampa(s, h) {
  const de = i => jugable(s, i) && (s.height[i] === h || s.height[i] === h + 1);
  const seen = new Uint8Array(s.height.length);
  let best = 0;
  for (let start = 0; start < s.height.length; start++) {
    if (seen[start] || !de(start)) continue;
    const stack = [start]; seen[start] = 1; let size = 0;
    while (stack.length) {
      const u = stack.pop(); size++;
      for (const v of vecinas(s, u)) if (!seen[v] && de(v) && enlaceRampa(s, u, v)) { seen[v] = 1; stack.push(v); }
    }
    if (size > best) best = size;
  }
  return best;
}

// La mayor meseta jugable a un nivel concreto, con la reina de comodín. La
// interfaz la usa para saber si hay una cosecha grande a mano (v7).
function mesetaDeNivel(s, h) {
  const reina = (s.item && s.item.tipo === ITEMS.REINA && jugable(s, s.item.tile)) ? s.item.tile : -1;
  const de = i => jugable(s, i) && (s.height[i] === h || i === reina);
  const seen = new Uint8Array(s.height.length);
  let best = 0;
  for (let start = 0; start < s.height.length; start++) {
    if (seen[start] || !de(start)) continue;
    const stack = [start]; seen[start] = 1; let size = 0;
    while (stack.length) {
      const u = stack.pop(); size++;
      for (const v of vecinas(s, u)) if (!seen[v] && de(v)) { seen[v] = 1; stack.push(v); }
    }
    if (size > best) best = size;
  }
  return best;
}

// Las celdas del grupo más grande, el que da máx: lo que pinta la interfaz al
// acabar un nivel por fallo (v11.2, T-49). Mismo criterio que mesetaDeNivel (la
// reina de comodín); con dos del mismo tamaño, el primero (nivel más bajo, celda
// más baja). Siempre mide lo que biggestCoherentArea.
function grupoMeseta(s) {
  const reina = (s.item && s.item.tipo === ITEMS.REINA && jugable(s, s.item.tile)) ? s.item.tile : -1;
  let mejor = [];
  for (let h = AGUA; h <= MAX_LEVEL; h++) {
    const de = i => jugable(s, i) && (s.height[i] === h || i === reina);
    const seen = new Uint8Array(s.height.length);
    for (let start = 0; start < s.height.length; start++) {
      if (seen[start] || !de(start)) continue;
      const grupo = [], stack = [start]; seen[start] = 1;
      while (stack.length) {
        const u = stack.pop(); grupo.push(u);
        for (const v of vecinas(s, u)) if (!seen[v] && de(v)) { seen[v] = 1; stack.push(v); }
      }
      if (grupo.length > mejor.length) mejor = grupo;
    }
  }
  if (s.tieneRampas) {
    for (let h = AGUA; h < MAX_LEVEL - 1; h++) {
      const de = i => jugable(s, i) && (s.height[i] === h || s.height[i] === h + 1);
      const seen = new Uint8Array(s.height.length);
      for (let start = 0; start < s.height.length; start++) {
        if (seen[start] || !de(start)) continue;
        const grupo = [], stack = [start]; seen[start] = 1;
        while (stack.length) {
          const u = stack.pop(); grupo.push(u);
          for (const v of vecinas(s, u)) if (!seen[v] && de(v) && enlaceRampa(s, u, v)) { seen[v] = 1; stack.push(v); }
        }
        if (grupo.length > mejor.length) mejor = grupo;
      }
    }
  }
  return mejor.sort((a, b) => a - b);
}

// ---------------------------------------------------------------------------
// (c) Cometer el turno
// ---------------------------------------------------------------------------
// Una jugada inválida no se comete y NO gasta turno: el jugador levanta el dedo
// y vuelve a intentarlo.
function commitTurn(s, cells) {
  if (!isValidDrag(s, cells)) return false;
  const cfg = CONFIG_MODO[s.modo];
  s.eventos = [];

  const L = cells.length;
  const h = nivelCadena(s, cells);
  const harvest = (h === MAX_LEVEL);
  const libre = s.danza;
  // Puzzle (v11): las reglas del objetivo (rojas, orden) se miran ANTES de jugar,
  // con el seguimiento de antes; el turno se juega igual y el nivel se pierde al
  // final (cerrarTurnoPuzle), así se ve la cosecha que lo rompió.
  const rompe = cfg.puzle ? rompePuzle(s.puzle.seg, s.puzle.objetivo, cells, harvest) : null;
  const cogido = (s.item && cells.includes(s.item.tile)) ? s.item.tipo : null;

  if (harvest) {
    // La abeja sale a pecorear y la celda se vacía: cosechar no destruye nada,
    // devuelve una meseta llana de exactamente L celdas. Desde la v4 vuelve a
    // AGUA, no a cera (COSECHA_DEVUELVE): la celda queda a cero, que es como se
    // lee jugando. Cuesta un turno más por ciclo y ese turno no puntúa.
    for (const i of cells) s.height[i] = COSECHA_DEVUELVE;
    // Contagio (v10): cosechar limpia las huellas de las celdas cosechadas y el
    // capullo que tenga al lado. Expansión: abre las cerradas que toca.
    if (cfg.huellas) limpiarHuellas(s, cells);
    if (cfg.abre) abrirCeldas(s, cells);
    if (cfg.puntua) s.score += Math.round(10 * L * L * bonusMultiplier(L) * (1 + s.streak));
    if (cfg.reloj) sumarTiempo(s, segundosCosecha(L) + s.streak);   // la racha: +1 s acumulativo
    s.streak++;
    // Sólo la COSECHA GRANDE baja el termómetro de los desastres. Con la cosecha
    // normal reiniciándolo (hasta la v3), la escalera de DESIGN §7 no se subía
    // nunca: el 91 % de los desastres eran varroa y la velutina salía 11 veces
    // en 2000 partidas. Ver Balance § v3, "Lo que destapó el playtest".
    // Desde la v7 se avisa (evento 'baja'): hasta entonces el contador volvía a 0
    // en silencio y el jugador no aprendía que la cosecha grande es su defensa.
    // Desde la v8.4 baja según el tamaño (peldanosQueBaja): 5 y 6 un peldaño, 9
    // o más todos. El evento dice desde y hasta dónde, para la cascada.
    if (L >= COSECHA_GRANDE) {
      const hasta = Math.max(0, s.failStreak - peldanosQueBaja(L));
      if (cfg.desastres && s.failStreak > 0) s.eventos.push({ type: 'baja', desde: s.failStreak, hasta, cosecha: L });
      s.failStreak = hasta;
    }

    // En Invierno la cosecha grande ya NO devuelve celdas rotas: con el agua
    // jugable la partida no terminaba (palanca 1 del cambio agua/celda rota).
    if (L >= COSECHA_GRANDE && cfg.desastres) limpiarAmenaza(s);
  } else {
    // En cadenas mixtas con rampas (sin reina), cada celda sube +1 sobre su propio nivel.
    if (s.tieneRampas && h === -1) {
      for (const i of cells) s.height[i]++;
    } else {
      for (const i of cells) s.height[i] = h + 1;
    }
    // Subir agua es jugada de terreno, no de construcción: gasta turno y hace
    // crecer el paso, pero no da puntos.
    if (cfg.puntua && h !== AGUA) s.score += 10 * L * L * bonusMultiplier(L);
  }
  // Puzzle (Cap. 8, T-60): cualquier jugada (subir o cosechar) abre todas las
  // cerradas adyacentes a la cadena, conservando el nivel que ya traían. Va antes
  // de biggestCoherentArea para que ya cuenten en el paso siguiente.
  if (s.abreVecinas) abrirVecinas(s, cells);

  s.turn++;
  s.arrancado = true;   // el reloj empieza a correr con el primer arrastre (v5)
  // La ronda de la danza no cuenta para el paso: se sigue pidiendo el mismo.
  if (libre) s.danza = false;
  else s.step = L + 1;

  s.last = { type: harvest ? 'harvest' : 'raise', path: cells.slice(), level: h, item: cogido };

  if (cogido) { s.item = null; usarItem(s, cogido); }
  caducarSeda(s);
  caducarItem(s);
  spawnItemIfEarned(s);

  // Contagio: después de pasar el turno y antes del fallo, crecen los grupos a
  // los que les toca. Desde la v10.1 la celda contagiada baja a cera, así que
  // tiene que ir antes de mirar si cabe el paso: puede romper la meseta.
  if (cfg.huellas) contagiar(s);

  // ¿Cabe el siguiente paso en algún sitio? Con danza, cualquier longitud vale.
  if (!s.danza && biggestCoherentArea(s) < s.step) fallback(s);

  // Los finales de la v10, al acabar el turno: Contagio por turnos, Expansión
  // por panal completo o por tope.
  if (!s.gameOver && cfg.turnosFijos && s.turn >= TURNOS_CONTAGIO) cerrarPorTurnos(s);
  if (!s.gameOver && cfg.abre) {
    if (!s.cerrada.some(Boolean)) terminarExpansion(s, true);
    else if (s.turn >= TOPE_EXPANSION[s.dificultad]) terminarExpansion(s, false);
  }
  if (cfg.puzle) cerrarTurnoPuzle(s, cells, harvest, rompe);
  return true;
}

// ---------------------------------------------------------------------------
// (d) El fallo
// ---------------------------------------------------------------------------
// El paso vuelve a 1 y la racha se pierde. Según el modo, avanza la helada
// (Invierno) o sube un peldaño la escalera de desastres (Contrarreloj).
function fallback(s) {
  const cfg = CONFIG_MODO[s.modo];
  // El paso que no cupo y la meseta que había (v8): la interfaz cuenta el fallo
  // con ellos («paso 6 inalcanzable») y así no tiene que deducir nada.
  const paso = s.step, meseta = biggestCoherentArea(s);
  s.step = 1;
  s.streak = 0;
  s.danza = false;
  s.failStreak = Math.min(s.failStreak + 1, ESCALERA_TOPE);   // tope (v8.4): pasada la velutina no sube

  const ev = { type: 'fallback', paso, meseta, eaten: undefined, desastre: null };
  if (cfg.helada) ev.eaten = avanzarHelada(s);
  if (cfg.desastres) ev.desastre = dispararDesastre(s);
  s.last = ev;
  s.eventos.push(ev);

  if (cfg.helada && tilesPlayable(s) === 0) s.gameOver = true;
}

// ---------------------------------------------------------------------------
// Helada (DESIGN §6)
// ---------------------------------------------------------------------------
// Avanza cada 2 fallos (cada 1 en difícil), y siempre si quedan 3 jugables o menos.
// Rompe la primera celda de la espiral que no esté ya rota, sea del nivel que sea.
function avanzarHelada(s) {
  s.heladaCnt++;
  const toca = s.heladaCnt >= HELADA_CADA[s.dificultad] || tilesPlayable(s) <= HELADA_REMATE;
  if (!toca) return undefined;
  s.heladaCnt = 0;

  // Muerde tantas celdas como diga la dificultad (v5): es la palanca que separa
  // normal de difícil, ahora que el panal empieza siempre entero.
  let ultima;
  for (let k = 0; k < HELADA_MUERDE[s.dificultad]; k++) {
    const tile = SPIRAL.find(i => !s.roto[i]);
    if (tile === undefined) break;
    s.roto[tile] = 1;
    s.height[tile] = AGUA;    // irrelevante mientras esté rota, pero deja el array limpio
    s.sedaHasta[tile] = 0;
    s.heladas.push(tile);
    if (s.item && s.item.tile === tile) s.item = null;
    ultima = tile;
  }
  return ultima;
}

// La última celda rota por la helada vuelve al panal, como AGUA: recuperas el
// suelo, no el trabajo. La llama el humo (desde la v5, sólo en Invierno).
function devolverHelada(s) {
  while (s.heladas.length) {
    const tile = s.heladas.pop();
    if (!s.roto[tile]) continue;              // ya se recuperó: se salta
    s.roto[tile] = 0;
    s.height[tile] = AGUA;
    s.eventos.push({ type: 'deshiela', tile });
    return tile;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Desastres (DESIGN §7): castigos escalonados por los fallos desde la última
// cosecha grande (la escalera), nunca al azar.
// Ninguno rompe celdas (eso es exclusivo de la helada) ni actúa sobre el agua.
// ---------------------------------------------------------------------------
// El peldaño que toca lo decide decidirDesastre, que es la misma función que
// usa la interfaz para avisar (v7). Aquí sólo se ejecuta.
function dispararDesastre(s) {
  switch (decidirDesastre(s, s.failStreak, s.turn)) {
    case 'velutina': return velutina(s);
    case 'seda':     return eclosionar(s, s.desastres.find(d => d.tipo === 'capullo'));
    case 'polilla':  return polilla(s);
    case 'varroa':   return varroa(s);
  }
  return null;
}

// Qué desastre caería si el jugador fallara en el turno `turnoDelFallo`. Pura:
// no toca el estado. Es la ÚNICA definición de la escalera — el motor la
// ejecuta y el HUD la anuncia —, así que no pueden discrepar. Hasta la v6 el HUD
// llevaba su propia copia de las reglas y se equivocaba en dos sitios: decía
// «calma» un turno de más (CR-07) y no miraba el tope de amenazas (CR-08).
//
// En la interfaz el fallo ocurre dentro de commitTurn, DESPUÉS de turn++: de ahí
// el +1 por defecto. El bot falla sin jugar (sin turn++) y pasa s.turn.
function siguienteDesastre(s, turnoDelFallo = s.turn + 1) {
  if (!CONFIG_MODO[s.modo].desastres) return null;
  return decidirDesastre(s, s.failStreak + 1, turnoDelFallo);
}

// n es el contador YA sumado el fallo: 1 varroa, 2 polilla, 3 seda, 4+ velutina.
// Cuando un peldaño no puede darse cae una varroa: la seda sin capullo, y desde
// la v7 también la polilla sin celda donde poner el capullo (antes el fallo se
// quedaba sin consecuencia, DESIGN §15). Devuelve null sólo en calma.
//
// Lo que NO mira es si la varroa o la velutina tendrán a quién morder: la
// interfaz pregunta ANTES de la jugada, y la jugada cambia el tablero (con todo
// a cera no hay víctima, pero en cuanto subes una celda a huevo, sí). Si al
// caer no queda nada por encima de cera, el desastre no hace nada.
function decidirDesastre(s, n, turno) {
  if (turno < s.calmaHasta) return null;
  // Sólo cuentan las amenazas vivas en ese turno: commitTurn caduca la seda
  // antes de llegar al fallo.
  const vivas = s.desastres.filter(d => d.tipo !== 'seda' || d.hasta > turno);
  const capullo = vivas.some(d => d.tipo === 'capullo');

  let tipo = 'varroa';
  if (n >= 4) tipo = 'velutina';
  else if (n === 3 && capullo) tipo = 'seda';
  else if (n === 2 && vivas.length < DESASTRES_MAX_ACTIVOS && candidatasPolilla(s).length) tipo = 'polilla';

  return tipo;
}

// Las celdas a las que puede ir cada desastre. Las comparten la decisión y la
// ejecución, por lo mismo.
function candidatasVarroa(s) {
  let alto = CERA;
  for (let i = 0; i < s.height.length; i++) if (existe(s, i) && s.height[i] > alto) alto = s.height[i];
  const cand = [];
  if (alto > CERA) for (let i = 0; i < s.height.length; i++) if (existe(s, i) && s.height[i] === alto) cand.push(i);
  return cand;
}
function candidatasPolilla(s) {
  const cand = [];
  for (let i = 0; i < s.height.length; i++)
    if (existe(s, i) && s.height[i] >= CERA && !s.desastres.some(d => d.tile === i) && !marcada(s, i)) cand.push(i);
  return cand;
}
// Sin mirar s.roto la velutina podía elegir de centro una celda rota. Hoy da
// igual (Contrarreloj no tiene helada), pero no el día que un modo tenga las dos.
function candidatasVelutina(s) {
  const cand = [];
  for (let i = 0; i < s.height.length; i++) if (existe(s, i) && s.height[i] > CERA) cand.push(i);
  return cand;
}

// Una celda baja a cera. Desde la v4 va a por la MÁS ALTA, no por una al azar:
// el ácaro ataca a la cría. Pasa de costar ~2 niveles a ~4 y, sobre todo, se
// lee: ves caer tu mejor celda en vez de una cualquiera.
function varroa(s) {
  const tile = elegir(s, candidatasVarroa(s));
  if (tile === undefined) return null;
  const niveles = s.height[tile] - CERA;   // lo que se pierde: lo lee el bot (v7)
  s.height[tile] = CERA;
  marcar(s, 'varroa', [tile]);
  return { tipo: 'varroa', tiles: [tile], niveles };
}

// Un capullo en una celda. Sólo avisa: eclosiona en el siguiente fallo.
function polilla(s) {
  const tile = elegir(s, candidatasPolilla(s));
  if (tile === undefined) return null;
  s.desastres.push({ tipo: 'capullo', tile });
  return { tipo: 'polilla', tiles: [tile] };
}

// El capullo suelta seda sobre sus vecinas: bloqueadas SEDA_TURNOS turnos.
function eclosionar(s, capullo) {
  s.desastres.splice(s.desastres.indexOf(capullo), 1);
  const tiles = vecinas(s, capullo.tile).filter(v => existe(s, v) && s.height[v] >= CERA);
  const hasta = s.turn + SEDA_TURNOS;
  for (const v of tiles) s.sedaHasta[v] = hasta;
  s.desastres.push({ tipo: 'seda', tiles, hasta });
  return { tipo: 'seda', tiles, origen: capullo.tile };
}

// Barre VELUTINA_CELDAS (3-4) celdas de una zona a cera. Después, calma obligada.
function velutina(s) {
  const centro = elegir(s, candidatasVelutina(s));
  if (centro === undefined) return null;
  const [menos, mas] = VELUTINA_CELDAS;
  const zona = [centro, ...barajar(s, vecinas(s, centro).filter(v => existe(s, v) && s.height[v] >= CERA))]
    .slice(0, menos + randInt(s, mas - menos + 1));
  let niveles = 0;
  for (const i of zona) { niveles += s.height[i] - CERA; s.height[i] = CERA; }
  marcar(s, 'velutina', zona);
  s.calmaHasta = s.turn + CALMA_TRAS_VELUTINA;
  return { tipo: 'velutina', tiles: zona, niveles };
}

// La cosecha grande borra el capullo si todavía no ha eclosionado. La seda ya
// suelta NO se quita (v7): aguanta sus turnos pase lo que pase. Hasta la v6 la
// regla decía que sí, pero era letra muerta: la seda sale en un fallo, el fallo
// deja el paso en 1, y en sus 2 turnos el paso sólo llega a 2 — nunca daba para
// una cosecha grande. Medido: quitar la regla da resultados idénticos a la décima.
function limpiarAmenaza(s) {
  const k = s.desastres.findIndex(d => d.tipo === 'capullo');
  if (k === -1) return;
  const [d] = s.desastres.splice(k, 1);
  s.eventos.push({ type: 'limpia', desastre: d.tipo });
}

// ---------------------------------------------------------------------------
// Huellas (Contagio, v10, T-42). Es otra capa, aparte de la escalera: la
// escalera es lo que viene; las huellas, lo que ya te han hecho. Las huellas no
// bajan la escalera ni la escalera toca las huellas.
// ---------------------------------------------------------------------------
function marcada(s, i) { return s.huellas.some(g => g.tiles.includes(i)); }
function capulloEn(s, i) { return s.desastres.some(d => d.tipo === 'capullo' && d.tile === i); }

// Una plaga deja huella en `tiles`. Una celda ya marcada no se vuelve a marcar:
// sigue en su grupo. Si no queda ninguna nueva, no hay grupo nuevo.
function marcar(s, tipo, tiles) {
  if (!CONFIG_MODO[s.modo].huellas) return;
  const nuevas = tiles.filter(i => !marcada(s, i));
  if (!nuevas.length) return;
  s.huellas.push({ tipo, tiles: nuevas, proximo: s.turn + CONTAGIO_CADA[s.dificultad] });
  s.eventos.push({ type: 'marca', tipo, tiles: nuevas.slice() });
}

// Sólo se contagia la cría (huevo, larva, operculada) que no esté ya marcada. La
// seda no protege: una celda con seda también se contagia.
function contagiable(s, i) {
  return existe(s, i) && NIVELES_CONTAGIABLES.includes(s.height[i]) && !marcada(s, i) && !capulloEn(s, i);
}

// Crece el GRUPO, no cada celda (si cada celda creciera por su cuenta, una
// velutina de 4 se desbocaría): una celda nueva al azar entre las vecinas
// válidas de todo el grupo. Sin ninguna, no crece y el periodo vuelve a empezar
// (no se queda «cargado» esperando cría: eso sería contagio por sorpresa). Así,
// rodear una huella de celdas bajas hace de cortafuegos.
// La celda contagiada baja a cera (v10.1, T-47), igual que la que marca la
// plaga al caer: el contagio rompe mesetas durante la partida y no sólo resta al
// final. Y se frena algo solo, porque la cera ya no es cría. El evento dice de
// qué nivel bajó, para que la pantalla lo cuente.
function contagiar(s) {
  s.huellas.forEach((g, k) => {
    if (g.proximo > s.turn) return;
    g.proximo = s.turn + CONTAGIO_CADA[s.dificultad];
    const cand = [];
    for (const u of g.tiles) for (const v of vecinas(s, u)) if (!cand.includes(v) && contagiable(s, v)) cand.push(v);
    const tile = elegir(s, cand);
    if (tile === undefined) return;
    g.tiles.push(tile);
    const desde = s.height[tile];
    s.height[tile] = CERA;
    s.eventos.push({ type: 'contagia', tile, grupo: k, tipo: g.tipo, desde });
  });
}

// La cosecha limpia las huellas de sus celdas (subir de nivel no: sólo
// cosechar) y quita el capullo si lo toca o toca a una vecina suya, sea del
// tamaño que sea.
function limpiarHuellas(s, cells) {
  const tiles = [];
  for (const g of s.huellas) {
    const fuera = g.tiles.filter(i => cells.includes(i));
    if (!fuera.length) continue;
    tiles.push(...fuera);
    g.tiles = g.tiles.filter(i => !cells.includes(i));
  }
  s.huellas = s.huellas.filter(g => g.tiles.length);
  if (tiles.length) s.eventos.push({ type: 'limpiaHuella', tiles });
  const k = s.desastres.findIndex(d => d.tipo === 'capullo' &&
    (cells.includes(d.tile) || vecinas(s, d.tile).some(v => cells.includes(v))));
  if (k !== -1) {
    s.desastres.splice(k, 1);
    s.eventos.push({ type: 'limpia', desastre: 'capullo' });
  }
}

// Consultas para la interfaz y el bot (regla 8: la pantalla no calcula).
// Celdas marcadas ahora mismo: las de los grupos y el capullo sin eclosionar.
function celdasMarcadas(s) {
  let n = 0;
  for (const g of s.huellas) n += g.tiles.length;
  // Un capullo en una celda ya marcada no cuenta dos veces (v11.32).
  return n + s.desastres.filter(d => d.tipo === 'capullo' && !marcada(s, d.tile)).length;
}
function penalizacionHuellas(s) { return celdasMarcadas(s) * HUELLA_RESTA; }
// Los grupos que crecen al pasar el turno siguiente: parpadean para avisarlo,
// tengan o no vecinas válidas ahora (tu jugada puede darles una).
function contagioInminente(s) { return s.huellas.filter(g => turnosParaContagio(s, g) === 1); }
// Los turnos que le faltan al grupo `g` para crecer (v11.19, T-57): la pantalla lo
// escribe en cada celda del grupo. Vale 1 justo en los de contagioInminente: «al
// terminar tu próxima jugada se extiende». Tras crecer, o intentarlo sin vecinas,
// vuelve a CONTAGIO_CADA.
function turnosParaContagio(s, g) { return g.proximo - s.turn; }
function turnosRestantes(s) { return Math.max(0, TURNOS_CONTAGIO - s.turn); }

// Se acaban los turnos: cada celda marcada resta, y los puntos no bajan de 0.
function cerrarPorTurnos(s) {
  const marcadas = celdasMarcadas(s), resta = marcadas * HUELLA_RESTA, bruto = s.score;
  s.score = Math.max(0, bruto - resta);
  s.cierre = { bruto, marcadas, resta };
  s.gameOver = true;
  s.eventos.push({ type: 'fin', marcadas, resta });
}

// ---------------------------------------------------------------------------
// Expansión (v10, T-44): la cosecha abre las cerradas que toca.
// ---------------------------------------------------------------------------
// Cuántas celdas gana una cosecha de L en cada dificultad (ABRE_EXPANSION): en
// normal, la misma escala que baja la escalera; en difícil, la D3 (v10.1). Las
// pequeñas, ABRE_COSECHA_PEQUENA.
function celdasQueGana(L, dificultad = 'normal') {
  if (L < COSECHA_GRANDE) return ABRE_COSECHA_PEQUENA;
  const t = ABRE_EXPANSION[dificultad];
  return t[Math.min(L - COSECHA_GRANDE, t.length - 1)];
}
// La cosecha más pequeña que abre algo: lo que dice la ficha de cada dificultad.
function abreDesde(dificultad) {
  let L = COSECHA_GRANDE;
  while (!celdasQueGana(L, dificultad)) L++;
  return L;
}
// Las cerradas que tocan alguna celda de la cosecha.
function cerradasQueToca(s, cells) {
  const out = [];
  for (const u of cells) for (const v of vecinas(s, u)) if (s.cerrada[v] && !out.includes(v)) out.push(v);
  return out.sort((a, b) => a - b);
}
// Pura: lo que abriría cosechar `cells` (la interfaz la usa mientras arrastras).
// Se abren min(gana, tocadas); si toca más de las que gana, cuáles se decide al
// azar al cosechar.
function celdasQueAbriria(s, cells) {
  const tocadas = cerradasQueToca(s, cells), gana = celdasQueGana(cells.length, s.dificultad);
  return { tocadas, gana, abre: Math.min(gana, tocadas.length) };
}
function abrirCeldas(s, cells) {
  const { tocadas, gana } = celdasQueAbriria(s, cells);
  if (!gana) return;
  const tiles = tocadas.length > gana ? barajar(s, tocadas.slice()).slice(0, gana) : tocadas;
  // Aparece como agua: recuperas suelo, no trabajo (como el humo).
  for (const i of tiles) { s.cerrada[i] = 0; s.height[i] = AGUA; }
  s.eventos.push({ type: 'abre', tiles, gana, tocadas: tocadas.length });
}
// Puzzle (Cap. 8, T-60): abre todas las cerradas adyacentes a la jugada sin tocar
// su nivel (ya venían con su altura visible). Determinista: en Puzzle no hay azar.
function abrirVecinas(s, cells) {
  const tiles = cerradasQueToca(s, cells);
  if (!tiles.length) return;
  for (const i of tiles) s.cerrada[i] = 0;
  s.eventos.push({ type: 'abre', tiles, gana: tiles.length, tocadas: tiles.length });
}
function abiertas(s) {
  return CERRADAS_EXPANSION.filter(i => !s.cerrada[i]).length;
}
function terminarExpansion(s, completado) {
  s.completado = completado;
  s.gameOver = true;
  s.eventos.push({ type: 'fin', completado, turnos: s.turn, abiertas: abiertas(s) });
}

// La gota se evapora si no se recoge a tiempo (v5). Sin esto el ítem espera
// para siempre y recogerlo sale gratis: antes o después la cadena pasa por
// encima. Con caducidad hay que decidir si merece la pena romper la meseta para
// llegar, que es lo que DESIGN §8 pide que pase.
function caducarItem(s) {
  if (!s.item) return;
  if (s.turn < s.item.caduca) return;
  s.eventos.push({ type: 'caduca', tipo: s.item.tipo, tile: s.item.tile });
  s.item = null;
}

function caducarSeda(s) {
  s.desastres = s.desastres.filter(d => d.tipo !== 'seda' || d.hasta > s.turn);
}

// ---------------------------------------------------------------------------
// Ítems (DESIGN §8)
// ---------------------------------------------------------------------------
// Aparecen al soltar el dedo si hay suficientes celdas a un mismo nivel, y sólo
// los que servirían de algo en ese momento. Uno sobre el tablero como mucho.
// Celdas necesarias al nivel h para ganarse un ítem, escalado al panal VIVO.
// La tabla del original supone 24 celdas; con celdas rotas el umbral absoluto se
// vuelve inalcanzable y los ítems desaparecen (medido: 27 % de las partidas sin
// ninguno con 6 rotas, 69 % con 9). El ítem sigue siendo premio por aplanar lo
// que hay, que es lo que el umbral quiere decir.
function umbralItem(s, h) {
  let vivas = 0;
  for (let i = 0; i < s.height.length; i++) if (existe(s, i)) vivas++;
  return Math.max(ITEM_UMBRAL_MIN, Math.ceil(ITEM_THRESHOLDS[h - 1] * vivas / TABLEROS.panal24.n));
}

function spawnItemIfEarned(s) {
  if (s.item || s.gameOver) return null;
  if (!CONFIG_MODO[s.modo].items) return null;   // Puzzle (v11): sin azar, sin ítems
  if (s.turn < s.itemCalma) return null;

  const cuenta = new Array(MAX_LEVEL + 1).fill(0);
  for (let i = 0; i < s.height.length; i++) if (jugable(s, i)) cuenta[s.height[i]]++;
  let ganado = false;
  for (let h = CERA; h <= MAX_LEVEL; h++) if (cuenta[h] >= umbralItem(s, h)) ganado = true;
  if (!ganado) return null;

  const tipo = elegir(s, itemsUtiles(s));
  const cand = [];
  for (let i = 0; i < s.height.length; i++) if (jugable(s, i)) cand.push(i);
  const tile = elegir(s, cand);
  if (tipo === undefined || tile === undefined) return null;

  s.item = { tile, tipo, caduca: s.turn + ITEM_TURNOS };
  s.itemCalma = s.turn + ITEM_CALMA;
  s.eventos.push({ type: 'item', tipo, tile, caduca: s.item.caduca });
  return s.item;
}

// Nunca se ofrece un ítem que no serviría de nada en ese momento (DESIGN §8).
function itemsUtiles(s) {
  const cfg = CONFIG_MODO[s.modo];
  const out = [ITEMS.DANZA, ITEMS.REINA];
  let agua = 0, haySubible = false;
  for (let i = 0; i < s.height.length; i++) {
    if (!existe(s, i)) continue;
    if (s.height[i] === AGUA) agua++;
    else if (s.height[i] < MAX_LEVEL) haySubible = true;
  }
  if (haySubible) out.push(ITEMS.JALEA);
  // El propóleo ya puede salir en Invierno: sube el agua a cera, que el jugador
  // puede hacer a mano de todas formas, y NO resucita celdas rotas. Deja de ser
  // el atajo que hacía infinita la partida (v2); ahora sólo ahorra turnos.
  // No basta con que haya agua: tiene que haber la suficiente para que subirla
  // sea un premio y no algo que el jugador haría a mano en un turno (CR-01).
  if (agua >= PROPOLEO_MIN_AGUA) out.push(ITEMS.PROPOLEO);
  if (cfg.reloj) out.push(ITEMS.NECTAR);
  // El humo vuelve en la v5 (T-21). Estuvo fuera desde la v3 porque deshacía la
  // helada y la celda rota había pasado a ser permanente. Vuelve porque Invierno
  // se había quedado sin NINGUNA respuesta del jugador contra la helada: era una
  // cuenta atrás y nada más. Devuelve la celda como AGUA — recuperas el suelo,
  // no el trabajo — y sólo una, la última que se rompió.
  // Medido con el bot ya recogiendo ítems (v5): Invierno normal 109 → 121 turnos
  // y difícil 55 → 58, con TODAS las partidas terminando. No es el agujero que fue
  // el propóleo en la v2.
  if (cfg.helada && s.heladas.some(t => s.roto[t])) out.push(ITEMS.HUMO);
  return out;
}

// Se usan al recogerlos, sin inventario. La reina ya ha hecho su trabajo en la
// propia cadena que la ha recogido.
function usarItem(s, tipo) {
  switch (tipo) {
    case ITEMS.JALEA:
      for (let i = 0; i < s.height.length; i++)
        // Todo el panal sube un nivel, menos el agua (y la abeja, que ya está arriba).
        if (existe(s, i) && s.height[i] >= CERA && s.height[i] < MAX_LEVEL) s.height[i]++;
      break;
    case ITEMS.PROPOLEO:
      // El agua sube un nivel, a cera. Las rotas no vuelven.
      for (let i = 0; i < s.height.length; i++) if (existe(s, i) && s.height[i] === AGUA) s.height[i] = CERA;
      break;
    case ITEMS.DANZA:
      s.danza = true;
      break;
    case ITEMS.NECTAR:
      sumarTiempo(s, NECTAR_SEGUNDOS);
      break;
    case ITEMS.HUMO:
      devolverHelada(s);
      break;
  }
  s.eventos.push({ type: 'usa', tipo });
}

// ---------------------------------------------------------------------------
// Reloj (DESIGN §9) — sólo Contrarreloj
// ---------------------------------------------------------------------------
// Techo de 99 s; lo que no cabe se convierte en puntos.
function sumarTiempo(s, seg) {
  s.reloj += seg;
  if (s.reloj > RELOJ_TECHO) {
    s.score += Math.round((s.reloj - RELOJ_TECHO) * PUNTOS_POR_SEGUNDO);
    s.reloj = RELOJ_TECHO;
  }
}

// Cada 10 turnos el reloj corre un 10 % más rápido: el atardecer.
function velocidadReloj(s) {
  return 1 + RELOJ_ACELERA[s.dificultad] * Math.floor(s.turn / RELOJ_ACELERA_CADA);
}

// Hace correr el reloj `dt` segundos reales. La interfaz lo llama cada fotograma
// y el bot una vez por turno.
function tick(s, dt) {
  // `arrancado` lo pone el primer commitTurn (v5, T-10): antes el reloj se comía
  // los segundos que tardabas en mirar el tablero recién cargado.
  if (s.gameOver || !CONFIG_MODO[s.modo].reloj || !s.arrancado) return;
  s.reloj -= dt * velocidadReloj(s);
  if (s.reloj <= 0) { s.reloj = 0; s.gameOver = true; }
}

// ---------------------------------------------------------------------------
// §17 · Puzzle (v11, T-45; LC-DESIGN §23)
// ---------------------------------------------------------------------------
// Un nivel de js/puzles.js: { id, tablero, rotas, height, paso, objetivo, minimo,
// solucion }. Se juega con las reglas de siempre; lo distinto es el final:
//   - cumplir el objetivo GANA, aunque esa jugada deje el paso siguiente sin
//     sitio (§5.52), con ★★★ en el mínimo, ★★ con uno de más, ★ con dos;
//   - romper una regla del objetivo (cosechar una roja; la B con la A
//     pendiente) PIERDE, aunque esa jugada lo cumpliera;
//   - el fallo (el paso no cabe) sin cumplirlo PIERDE;
//   - gastar el límite (mínimo + PUZZLE_MARGEN) PIERDE. Un nivel con
//     `limite: null` no tiene límite (v11.2: el tutorial, «no es competición»).
// La máquina de puzles (puzles/objetivos.js) usa estas mismas funciones para el
// seguimiento, el «¿cumplido?» y las reglas: no hay otra copia. El comprobador
// de la máquina, a propósito, sí lleva la suya (es la segunda llave).

// El estado de un nivel. El tablero sale del nivel, no del modo: se crea la
// partida de Puzzle y se rehacen los arrays con el tablero del nivel.
// Con `guiada` (v11.10, T-54) es la solución guiada: se juega igual, pero ganar da
// como mucho PUZZLE_GUIADA_ESTRELLAS. El tope va aquí, no en la interfaz (regla 8).
function crearPuzle(nivel, { guiada = false } = {}) {
  const s = createState(MODOS.PUZZLE, 'normal', 1);
  const n = TABLEROS[nivel.tablero].n;
  if (nivel.height.length !== n) throw new Error(`el tablero ${nivel.tablero} tiene ${n} celdas`);
  s.tablero = nivel.tablero;
  s.height = Uint8Array.from(nivel.height);
  s.roto = new Uint8Array(n);
  for (const i of nivel.rotas) { s.roto[i] = 1; s.height[i] = AGUA; }
  s.cerrada = new Uint8Array(n);
  const cerradas = nivel.cerradas || [];
  for (const i of cerradas) s.cerrada[i] = 1;
  s.abreVecinas = cerradas.length > 0;
  s.rampa = new Uint8Array(n);
  const rampas = nivel.rampas || [];
  for (const i of rampas) s.rampa[i] = 1;
  s.tieneRampas = rampas.length > 0;
  s.sedaHasta = new Int32Array(n);
  s.step = nivel.paso;
  s.puzle = {
    id: nivel.id, objetivo: nivel.objetivo, minimo: nivel.minimo,
    limite: nivel.limite === null ? null : nivel.minimo + PUZZLE_MARGEN,
    cerradasIni: cerradas.length,
    seg: seguimientoPuzle(nivel.objetivo),
    guiada,
    resultado: null,   // { gana: true, turnos, estrellas, guiada } | { gana: false, motivo }
  };
  return s;
}

// El seguimiento, igual para los doce tipos:
//   cos (cosechas), tot (celdas cosechadas), maxCos (la mayor cosecha),
//   maxPaso (el arrastre más largo), pend (marcadas que faltan por cosechar),
//   exacta (cosecha exacta conseguida), alt (cosechas alternas completadas).
const PUZLE_CON_MARCADAS = ['marcadas', 'combinado', 'rojas', 'orden'];
function seguimientoPuzle(o) {
  return { cos: 0, tot: 0, maxCos: 0, maxPaso: 0, exacta: false, alt: 0,
           pend: PUZLE_CON_MARCADAS.includes(o.tipo) ? o.celdas.slice() : [] };
}
// Lo que cambia al jugar `cells` (cosecha = estaban en abeja). Devuelve uno nuevo.
function avanzarPuzle(g, cells, cosecha, o) {
  const L = cells.length;
  const n = { cos: g.cos, tot: g.tot, maxCos: g.maxCos, maxPaso: Math.max(g.maxPaso, L),
              exacta: !!g.exacta, alt: g.alt || 0, pend: g.pend };
  if (cosecha) {
    n.cos++; n.tot += L; n.maxCos = Math.max(n.maxCos, L);
    if (n.pend.length) n.pend = n.pend.filter(i => !cells.includes(i));
    if (o && o.tipo === 'exacta' && L === o.n) n.exacta = true;
    if (o && o.tipo === 'alterna') {
      const tocaA = cells.some(i => o.zonaA.includes(i));
      const tocaB = cells.some(i => o.zonaB.includes(i));
      if (n.alt % 2 === 0 && tocaA && !tocaB) n.alt++;
      else if (n.alt % 2 === 1 && tocaB && !tocaA) n.alt++;
    }
  }
  return n;
}
// ¿Cumplido? `height` son los niveles actuales (los usa `panal` y `aplanar`),
// `cerrada` el array de celdas cerradas (para `abrir`, `panal` y `aplanar`).
function cumplidoPuzle(g, height, o, cerrada) {
  switch (o.tipo) {
    case 'marcadas': case 'rojas': case 'orden': return g.pend.length === 0;
    case 'cosechas':  return g.cos >= o.n;
    case 'total':     return g.tot >= o.n;
    case 'combinado': return g.tot >= o.n && g.pend.length === 0;
    case 'grande':    return g.maxCos >= o.n;
    case 'escalera':  return g.maxPaso >= o.n;
    case 'panal':     return o.celdas.every(i => (!cerrada || !cerrada[i]) && height[i] === o.nivel);
    case 'aplanar':   return o.vivas.every(i => (!cerrada || !cerrada[i]) && height[i] === o.nivel);
    case 'exacta':    return !!g.exacta;
    case 'alterna':   return (g.alt || 0) >= o.n;
    case 'abrir':     return !cerrada || !cerrada.some(Boolean);
  }
  throw new Error(`objetivo desconocido: ${o.tipo}`);
}
// ¿Esta jugada rompe una regla del objetivo? Devuelve el motivo o null.
function rompePuzle(g, o, cells, cosecha) {
  if (!cosecha) return null;
  if (o.tipo === 'rojas' && cells.some(i => o.rojas.includes(i))) return 'roja';
  // La B con la A pendiente pierde, también en la misma cosecha.
  if (o.tipo === 'orden' && cells.includes(o.celdas[1]) && g.pend.includes(o.celdas[0])) return 'orden';
  // En alterna, cosechar la zona que NO toca (o las dos a la vez) pierde.
  if (o.tipo === 'alterna') {
    const tocaA = cells.some(i => o.zonaA.includes(i));
    const tocaB = cells.some(i => o.zonaB.includes(i));
    const alt = g.alt || 0;
    if (alt % 2 === 0 && tocaB) return 'alternaA';
    if (alt % 2 === 1 && tocaA) return 'alternaB';
  }
  return null;
}
const estrellasPuzle = (turnos, minimo) => Math.max(1, Math.min(3, 3 - (turnos - minimo)));

function cerrarTurnoPuzle(s, cells, cosecha, rompe) {
  const p = s.puzle;
  p.seg = avanzarPuzle(p.seg, cells, cosecha, p.objetivo);
  let motivo = null;
  if (rompe) motivo = rompe;
  else if (cumplidoPuzle(p.seg, s.height, p.objetivo, s.cerrada)) {
    const estrellas = estrellasPuzle(s.turn, p.minimo);
    p.resultado = { gana: true, turnos: s.turn, guiada: !!p.guiada,
                    estrellas: p.guiada ? Math.min(PUZZLE_GUIADA_ESTRELLAS, estrellas) : estrellas };
    s.gameOver = true;
    s.eventos.push({ type: 'puzleGanado', turnos: s.turn, estrellas: p.resultado.estrellas });
    return;
  }
  else if (s.last.type === 'fallback') motivo = 'fallo';
  else if (p.limite !== null && s.turn >= p.limite) motivo = 'limite';
  if (!motivo) return;
  p.resultado = { gana: false, motivo };
  // El fallo dice qué paso no cupo y qué meseta había (lo trae el evento del fallo).
  if (motivo === 'fallo') Object.assign(p.resultado, { paso: s.last.paso, meseta: s.last.meseta });
  s.gameOver = true;
  s.eventos.push({ type: 'puzlePerdido', ...p.resultado });
}

// Para la interfaz: qué marcar en el panal y la frase del objetivo.
function objetivoPuzle(s) {
  const o = s.puzle.objetivo;
  const letras = {};
  if (o.tipo === 'orden') { letras[o.celdas[0]] = 'A'; letras[o.celdas[1]] = 'B'; }
  if (o.tipo === 'alterna') {
    for (const i of o.zonaA) letras[i] = 'A';
    for (const i of o.zonaB) letras[i] = 'B';
  }
  const rampas = [];
  if (s.tieneRampas) for (let i = 0; i < s.rampa.length; i++) if (s.rampa[i]) rampas.push(i);
  return {
    tipo: o.tipo, frase: OBJETIVO_INFO[o.tipo].frase(o),
    marcadas: o.celdas ? o.celdas.slice() : (o.zonaA ? o.zonaA.slice() : []),
    zonaB: o.zonaB ? o.zonaB.slice() : [],
    rojas: o.rojas ? o.rojas.slice() : [],
    rampas,
    letras,
    tocaZona: o.tipo === 'alterna' ? ((s.puzle.seg.alt || 0) % 2 === 0 ? 'A' : 'B') : null,
    nivel: o.tipo === 'panal' || o.tipo === 'aplanar' ? o.nivel : null,
  };
}
// El dato de progreso: { etiqueta, valor, de } (y en combinado, si la marcada ya está).
function progresoPuzle(s) {
  const o = s.puzle.objetivo, g = s.puzle.seg, etiqueta = OBJETIVO_INFO[o.tipo].progreso;
  switch (o.tipo) {
    case 'marcadas': case 'rojas': case 'orden': return { etiqueta, valor: o.celdas.length - g.pend.length, de: o.celdas.length };
    case 'cosechas':  return { etiqueta, valor: g.cos, de: o.n };
    case 'total':     return { etiqueta, valor: g.tot, de: o.n };
    case 'combinado': return { etiqueta, valor: g.tot, de: o.n, marcada: g.pend.length === 0 };
    case 'grande':    return { etiqueta, valor: g.maxCos, de: o.n };
    case 'escalera':  return { etiqueta, valor: g.maxPaso, de: o.n };
    case 'panal':     return { etiqueta, valor: o.celdas.filter(i => !s.cerrada[i] && s.height[i] === o.nivel).length, de: o.celdas.length };
    case 'aplanar':   return { etiqueta, valor: o.vivas.filter(i => !s.cerrada[i] && s.height[i] === o.nivel).length, de: o.vivas.length };
    case 'exacta':    return { etiqueta, valor: g.exacta ? 1 : 0, de: 1 };
    case 'alterna': {
      const alt = g.alt || 0;
      return { etiqueta: alt < o.n ? `Toca ${alt % 2 === 0 ? 'A' : 'B'}` : etiqueta, valor: alt, de: o.n };
    }
    case 'abrir': {
      let quedan = 0;
      for (let i = 0; i < s.cerrada.length; i++) if (s.cerrada[i]) quedan++;
      const de = s.puzle.cerradasIni || quedan || 1;
      return { etiqueta, valor: Math.max(0, de - quedan), de };
    }
  }
}

// Qué está abierto (01-10, opción b). `capitulos` y `puzles` como en js/puzles.js;
// `mejores` = { id: { estrellas, turnos } } de los niveles resueltos.
//   - el primer capítulo está abierto; los demás, al resolver
//     PUZZLE_ABRE_CAPITULO de los PUZZLE_NUCLEO primeros del anterior;
//   - en un capítulo abierto, los resueltos y los PUZZLE_ABIERTOS primeros sin
//     resolver.
// Devuelve { capitulos: { n: { abierto, resueltos, total, estrellas, faltan } },
//            niveles: { id: 'resuelto' | 'abierto' | 'cerrado' }, siguiente }.
function abiertosPuzzle(capitulos, puzles, mejores) {
  const out = { capitulos: {}, niveles: {}, siguiente: null };
  let anteriorBien = true;
  for (const c of capitulos.slice().sort((a, b) => a.n - b.n)) {
    const suyos = puzles.filter(p => p.capitulo === c.n).sort((a, b) => a.orden - b.orden);
    const resueltos = suyos.filter(p => mejores[p.id]).length;
    // Abrir el siguiente sólo cuenta los PUZZLE_NUCLEO primeros (los demás son extra).
    const nucleo = suyos.slice(0, PUZZLE_NUCLEO);
    const resueltosNucleo = nucleo.filter(p => mejores[p.id]).length;
    const necesita = Math.ceil(PUZZLE_ABRE_CAPITULO * nucleo.length);
    const abierto = anteriorBien;
    let sinResolver = 0;
    for (const p of suyos) {
      if (!abierto) out.niveles[p.id] = 'cerrado';
      else if (mejores[p.id]) out.niveles[p.id] = 'resuelto';
      else if (sinResolver++ < PUZZLE_ABIERTOS) {
        out.niveles[p.id] = 'abierto';
        if (!out.siguiente) out.siguiente = p.id;
      } else out.niveles[p.id] = 'cerrado';
    }
    out.capitulos[c.n] = {
      abierto, resueltos, total: suyos.length, necesita, nucleo: nucleo.length, resueltosNucleo,
      estrellas: suyos.reduce((n, p) => n + (mejores[p.id] ? mejores[p.id].estrellas : 0), 0),
    };
    anteriorBien = abierto && resueltosNucleo >= necesita;
  }
  return out;
}

