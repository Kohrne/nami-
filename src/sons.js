/* Nami · sons procéduraux (Web Audio, sans fichier ni bibliothèque)

   Maquettes de synthèse des sons de la conception v0.5 §9, pour jouer et
   valider le mix dès maintenant ; chaque son pourra être remplacé par un
   échantillon (Nami-sons-prompts.md) sans toucher au branchement.

     1 cœur        taïko grave, re-déclenché : tempo = proximité, filtre = tendance
     2 nappe       shō — optionnelle et différée (§9) : non produite
     3 tick        hyōshigi, un par coup
     4 apparition  shakuhachi + stinger grave (fin de calibration)
     5 cri         shakuhachi, à chaque palier
     6 alarme      cri proche, entrée en dernière chance
     7 répit       souffle + suzu, sortie de dernière chance
     8 coda        ō-daiko roulé montant
     9 contact     ō-daiko + cloche, capture OU échec (même son)
   Slot « eau » : vide, c'est le rameur réel.

   Chaque son est une fonction (ctx, sortie, t, options) : elle marche avec
   un AudioContext comme avec un OfflineAudioContext (rendu WAV, tests). */

export const REGLAGES_SONS = {
  volume: 0.8,
  // Cœur : même cadence que le pouls ember de l'œil (manifeste §3.1).
  coeurHzMin: 0.4, coeurHzMax: 2.5,
  // « absent en croisière, émerge avec la proximité » : fondu entre ces deux proximités.
  coeurSeuilBas: 0.3, coeurSeuilHaut: 0.75,
  // Chaleur (gagne) / voile (perd) : fréquence de coupure du filtre.
  coeurChaud: 2400, coeurVoile: 140,
};

/* ---------- briques ---------- */
let bruitCache = new WeakMap();
function bruit(ctx) {
  let b = bruitCache.get(ctx);
  if (!b) {
    b = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = b.getChannelData(0);
    let x = 12345;
    for (let i = 0; i < d.length; i++) { x = (x * 1103515245 + 12345) >>> 0; d[i] = (x / 2 ** 31) - 1; }
    bruitCache.set(ctx, b);
  }
  return b;
}
function enveloppe(ctx, t, { a = 0.005, d = 0.3, pic = 1, forme = 'exp' } = {}) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(pic, t + a);
  if (forme === 'exp') g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  else g.gain.linearRampToValueAtTime(0.0001, t + a + d);
  return g;
}
function source(ctx, t, duree) {
  const s = ctx.createBufferSource(); s.buffer = bruit(ctx);
  s.start(t, Math.random() * 1.5); s.stop(t + duree);
  return s;
}
function osc(ctx, t, duree, type, f) {
  const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t);
  o.start(t); o.stop(t + duree + 0.05);
  return o;
}

/* Frappe de tambour grave (taïko / ō-daiko) : sinus à chute de hauteur + peau bruitée. */
function frappe(ctx, sortie, t, { f0 = 95, f1 = 48, duree = 0.5, gain = 1, peau = 0.35, filtre = 1800 } = {}) {
  const o = osc(ctx, t, duree, 'sine', f0);
  o.frequency.exponentialRampToValueAtTime(f1, t + duree * 0.35);
  const e = enveloppe(ctx, t, { a: 0.004, d: duree, pic: gain });
  o.connect(e);
  const n = source(ctx, t, 0.08), bp = ctx.createBiquadFilter();
  bp.type = 'lowpass'; bp.frequency.value = filtre;
  const en = enveloppe(ctx, t, { a: 0.001, d: 0.07, pic: gain * peau });
  n.connect(bp).connect(en);
  e.connect(sortie); en.connect(sortie);
}

/* Souffle de shakuhachi : sinus + harmonique, vibrato, bruit de souffle, glissé de hauteur. */
function flute(ctx, sortie, t, { f = 440, vers = null, duree = 1.4, gain = 0.5, vibrato = 5.5, souffle = 0.25, attaque = 0.12 } = {}) {
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, t);
  env.gain.linearRampToValueAtTime(gain, t + attaque);
  env.gain.setValueAtTime(gain, t + duree * 0.6);
  env.gain.exponentialRampToValueAtTime(0.0001, t + duree);
  const lfo = osc(ctx, t, duree, 'sine', vibrato), prof = ctx.createGain();
  prof.gain.setValueAtTime(0, t); prof.gain.linearRampToValueAtTime(f * 0.012, t + duree * 0.5);
  lfo.connect(prof);
  for (const [k, g] of [[1, 1], [2, 0.18], [3, 0.06]]) {
    const o = osc(ctx, t, duree, 'sine', f * k);
    if (vers) o.frequency.exponentialRampToValueAtTime(vers * k, t + duree * 0.7);
    prof.connect(o.frequency);
    const gg = ctx.createGain(); gg.gain.value = g;
    o.connect(gg).connect(env);
  }
  const n = source(ctx, t, duree), bp = ctx.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = f * 2; bp.Q.value = 1.2;
  const gn = ctx.createGain(); gn.gain.value = souffle;
  n.connect(bp).connect(gn).connect(env);
  env.connect(sortie);
}

/* Cloche (partiels inharmoniques, longue décroissance). */
function cloche(ctx, sortie, t, { f = 520, duree = 3.5, gain = 0.35 } = {}) {
  for (const [k, g, d] of [[1, 1, 1], [2.76, 0.5, 0.6], [5.40, 0.3, 0.35], [8.93, 0.15, 0.2]]) {
    const o = osc(ctx, t, duree * d, 'sine', f * k);
    const e = enveloppe(ctx, t, { a: 0.002, d: duree * d, pic: gain * g });
    o.connect(e).connect(sortie);
  }
}

/* ---------- les sons ---------- */
export const SONS = {
  // 1 · un battement « lub-dub » ; options.filtre = chaleur/voile
  coeur(ctx, sortie, t, { gain = 1, filtre = REGLAGES_SONS.coeurChaud } = {}) {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = filtre; lp.Q.value = 0.7;
    lp.connect(sortie);
    frappe(ctx, lp, t, { f0: 85, f1: 42, duree: 0.38, gain: 0.9 * gain, peau: 0.25 });
    // corps du fût : harmonique que le filtre garde (chaud) ou étouffe (voilé)
    const h = osc(ctx, t, 0.25, 'triangle', 210), eh = enveloppe(ctx, t, { a: 0.003, d: 0.2, pic: 0.35 * gain });
    h.frequency.exponentialRampToValueAtTime(120, t + 0.15); h.connect(eh).connect(lp);
    frappe(ctx, lp, t + 0.19, { f0: 75, f1: 40, duree: 0.3, gain: 0.55 * gain, peau: 0.15 });
  },
  // 3 · hyōshigi : deux lames de bois qui claquent
  tick(ctx, sortie, t, { gain = 1.1 } = {}) {
    for (const [f, q, g] of [[1850, 18, 1], [2750, 14, 0.6], [930, 8, 0.35]]) {
      const n = source(ctx, t, 0.08), bp = ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = q;
      const e = enveloppe(ctx, t, { a: 0.0008, d: 0.055, pic: gain * g * 6 });
      n.connect(bp).connect(e).connect(sortie);
    }
  },
  // 4 · stinger grave + phrase de shakuhachi qui monte
  apparition(ctx, sortie, t) {
    frappe(ctx, sortie, t, { f0: 70, f1: 32, duree: 2.2, gain: 0.8, peau: 0.5, filtre: 600 });
    flute(ctx, sortie, t + 0.25, { f: 293.7, vers: 392, duree: 2.6, gain: 0.45, souffle: 0.35, attaque: 0.35 });
  },
  // 5 · cri : attaque vive, hauteur qui retombe
  cri(ctx, sortie, t) {
    flute(ctx, sortie, t, { f: 587, vers: 466, duree: 1.3, gain: 0.5, souffle: 0.45, attaque: 0.05, vibrato: 7 });
  },
  // 6 · cri proche + alarme (deux pulsations graves)
  alarme(ctx, sortie, t) {
    flute(ctx, sortie, t, { f: 698, vers: 523, duree: 1.0, gain: 0.65, souffle: 0.6, attaque: 0.03, vibrato: 9 });
    frappe(ctx, sortie, t, { f0: 110, f1: 55, duree: 0.35, gain: 0.55 });
    frappe(ctx, sortie, t + 0.45, { f0: 110, f1: 55, duree: 0.35, gain: 0.55 });
  },
  // 7 · répit : souffle qui s'ouvre puis grelots suzu
  repit(ctx, sortie, t) {
    const n = source(ctx, t, 1.6), lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.setValueAtTime(300, t); lp.frequency.linearRampToValueAtTime(1600, t + 0.6);
    lp.frequency.linearRampToValueAtTime(400, t + 1.5);
    const e = ctx.createGain(); e.gain.setValueAtTime(0.0001, t);
    e.gain.linearRampToValueAtTime(0.35, t + 0.5); e.gain.linearRampToValueAtTime(0.0001, t + 1.5);
    n.connect(lp).connect(e).connect(sortie);
    [0, 0.07, 0.15, 0.21, 0.3].forEach((d, i) => cloche(ctx, sortie, t + 0.35 + d, { f: 2100 + 180 * (i % 3), duree: 0.9, gain: 0.07 }));
  },
  // 8 · ō-daiko roulé, de plus en plus serré et fort
  coda(ctx, sortie, t) {
    let u = 0, i = 0;
    while (u < 2.6) {
      const k = u / 2.6;
      frappe(ctx, sortie, t + u, { f0: 80 + 20 * k, f1: 40, duree: 0.4, gain: 0.2 + 0.65 * k, peau: 0.4 });
      u += 0.24 * (1 - 0.75 * k); i++;
    }
    frappe(ctx, sortie, t + 2.7, { f0: 90, f1: 36, duree: 1.4, gain: 0.9, peau: 0.6 });
  },
  // 9 · contact : grand coup + cloche
  contact(ctx, sortie, t) {
    frappe(ctx, sortie, t, { f0: 75, f1: 30, duree: 2.0, gain: 0.95, peau: 0.7, filtre: 1200 });
    cloche(ctx, sortie, t + 0.02, { f: 196, duree: 4.5, gain: 0.3 });
  },
};

/* ---------- mixeur branché sur le moteur ---------- */
export function creerMixeur(reglages = REGLAGES_SONS) {
  const R = reglages;
  let ctx = null, maitre = null, busCoeur = null, filtreCoeur = null;
  let prochainBattement = 0, dernierBattement = -1, periode = 1 / R.coeurHzMin;
  let proximite = 0, tendance = 0, coeurActif = false, actif = true, banc = false;

  function initialiser() {
    if (ctx) return ctx;
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -12; comp.ratio.value = 4;
    maitre = ctx.createGain(); maitre.gain.value = R.volume;
    maitre.connect(comp).connect(ctx.destination);
    filtreCoeur = ctx.createBiquadFilter(); filtreCoeur.type = 'lowpass'; filtreCoeur.frequency.value = R.coeurChaud;
    busCoeur = ctx.createGain(); busCoeur.gain.value = 0;
    busCoeur.connect(filtreCoeur).connect(maitre);
    prochainBattement = ctx.currentTime + 0.1;
    setInterval(ordonnancer, 25);
    return ctx;
  }
  // iOS / Safari : l'AudioContext ne démarre qu'après un geste de l'utilisateur.
  function deverrouiller() { const c = initialiser(); if (c && c.state !== 'running') c.resume(); }

  // Le cœur tourne toujours (muet hors danger) pour que l'œil puisse suivre sa phase.
  function ordonnancer() {
    if (!ctx) return;
    const hz = R.coeurHzMin + (R.coeurHzMax - R.coeurHzMin) * proximite;
    periode = 1 / hz;
    while (prochainBattement < ctx.currentTime + 0.12) {
      if (prochainBattement < ctx.currentTime - 0.2) prochainBattement = ctx.currentTime + 0.02;
      if (coeurActif && actif) SONS.coeur(ctx, busCoeur, prochainBattement);
      dernierBattement = prochainBattement;
      prochainBattement += periode;
    }
    const lisse = x => x * x * (3 - 2 * x);
    const presence = coeurActif ? lisse(Math.min(1, Math.max(0, (proximite - R.coeurSeuilBas) / (R.coeurSeuilHaut - R.coeurSeuilBas)))) : 0;
    busCoeur.gain.setTargetAtTime(presence, ctx.currentTime, 0.4);
    // gagne → chaud (filtre ouvert), perd → voilé ; fondu simple, pas de glissando continu.
    filtreCoeur.frequency.setTargetAtTime(tendance >= 0 ? R.coeurChaud : R.coeurVoile, ctx.currentTime, 0.5);
  }

  function jouer(nom) { if (ctx && actif && SONS[nom]) SONS[nom](ctx, maitre, ctx.currentTime + 0.01); }
  // Son programmé dans `delai` secondes, à l'horloge audio (métronome du Chef de nage).
  function jouerA(nom, delai, options) { if (ctx && actif && SONS[nom]) SONS[nom](ctx, maitre, ctx.currentTime + Math.max(0.005, delai), options); }

  // Événements du moteur → sons (§9).
  function surEvenement(e) {
    switch (e.type) {
      case 'coup': jouer('tick'); break;
      case 'apparition': jouer('apparition'); break;
      case 'segment': if (e.index > 0 && e.pct >= 0.95) jouer('cri'); break; // chaque palier d'effort
      case 'derniereChance': jouer('alarme'); break;
      case 'repit': jouer('repit'); break;
      case 'coda': jouer('coda'); break;
      case 'contact': jouer('contact'); break;
      default: break;
    }
  }

  // Valeurs continues : la même proximité pilote le cœur et le pouls de l'œil.
  function suivre(etat) {
    if (banc) return;
    const enPoursuite = etat.phase === 'round' || etat.phase === 'derniereChance' || etat.phase === 'coda';
    coeurActif = enPoursuite;
    proximite = enPoursuite ? etat.proximite : 0;
    tendance = etat.tendance;
  }

  // Phase du cœur (0 au battement → 1 au suivant), pour faire pulser l'œil en phase.
  function phaseCoeur() {
    if (!ctx || dernierBattement < 0) return null;
    return Math.min(1, Math.max(0, (ctx.currentTime - dernierBattement) / periode));
  }

  return {
    deverrouiller, surEvenement, suivre, phaseCoeur, jouer, jouerA,
    reglerVolume: v => { R.volume = v; if (maitre) maitre.gain.value = v; },
    activer: on => { actif = on; },
    get actif() { return actif; },
    // banc d'écoute : forcer(p, t) prend la main sur le cœur, forcer(null) la rend au moteur
    forcer: (p, t = 0) => { banc = p != null; coeurActif = banc; proximite = banc ? p : 0; tendance = t; },
    contexte: () => ctx,
  };
}
