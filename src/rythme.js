/* Nami · Le Chef de nage, gate R1 : battement et jugement des coups

   Règles validées le 9/12/2026 (conception §11). Le jeu impose un battement
   à la cadence cible du passage ; chaque coup de rame est rattaché au
   battement le plus proche et reçoit un verdict (net, juste, large, raté).
   Les 30 premières secondes calibrent la latence : l'écart médian entre les
   coups détectés et le battement (retard de la grille FTMS de 195 ms, plus
   le « moment du coup » propre au rameur) est ensuite retranché.

   Module pur, même contrat que moteur.js : pas de DOM ni d'horloge système,
   le temps n'est que la somme des dt reçus. Pour une précision au-delà du
   pas de 100 ms, l'hôte appelle tick(dt) jusqu'à l'instant de réception
   d'une trame avant d'appeler trame(f).

     const r = creerRythme({ onEvenement: e => … });
     r.demarrer();
     r.tick(dt); r.trame(champsFtms);
     r.etat();   // HUD : battement, verdicts, dérive, statistiques

   R1 ne contient pas encore les commandes de 4 coups (gate R2) ; la nuance
   normal / fort de chaque coup est déjà calculée et exposée. */

export const PRM_RYTHME = Object.freeze({
  net: 0.150, juste: 0.250, large: 0.400,  // s, |écart| au battement après calibration
  debut: 1.0,                 // s entre demarrer() et le premier battement
  latenceDefaut: 0.30,        // s, si la calibration n'a pas assez de coups
  latenceMin: -0.30, latenceMax: 0.90,
  calibrationMinCoups: 6,
  fortSeuil: 1.25,            // coup fort = puissance ≥ 125 % de la référence
  referenceCoups: 12,         // référence = médiane des N derniers coups normaux
  referenceMinCoups: 4,
  pllPhase: 0.5, pllPeriode: 0.2, // gains mesurés sur la session de référence
  pllPeriodeMin: 1.2, pllPeriodeMax: 4.0,
  deriveCoups: 4, deriveSeuil: 0.150, // s : moyenne signée des écarts → avance / retard
  dtMax: 0.25,
});

/* Partition de la gate R1 : 3 min, 22 puis 26 coups/min. */
export const PARTITION_R1 = Object.freeze([
  { nom: 'Calibration', duree: 30, spm: 22, calibration: true },
  { nom: 'Battement 22', duree: 75, spm: 22 },
  { nom: 'Battement 26', duree: 75, spm: 26 },
].map(Object.freeze));

export const VERDICTS = Object.freeze(['net', 'juste', 'large', 'rate', 'manque']);

const borneR = (x, a, b) => Math.min(b, Math.max(a, x));
const mediane = a => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
const quantile = (a, p) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(p * b.length))]; };

export function verdictPour(ecartAbs, P = PRM_RYTHME) {
  if (ecartAbs <= P.net) return 'net';
  if (ecartAbs <= P.juste) return 'juste';
  if (ecartAbs <= P.large) return 'large';
  return 'rate';
}

function statsVides() { return { battements: 0, net: 0, juste: 0, large: 0, rate: 0, manque: 0, ecarts: [] }; }

export function resumerStats(st) {
  const abs = st.ecarts.map(Math.abs);
  const coups = st.net + st.juste + st.large + st.rate;
  const pct = n => st.battements ? +(100 * n / st.battements).toFixed(1) : 0;
  return {
    battements: st.battements, coups,
    net: st.net, juste: st.juste, large: st.large, rate: st.rate, manque: st.manque,
    pctDansJuste: pct(st.net + st.juste), pctDansLarge: pct(st.net + st.juste + st.large),
    ecartMedian: abs.length ? +mediane(abs).toFixed(3) : null,
    ecartP90: abs.length ? +quantile(abs, 0.9).toFixed(3) : null,
    biais: st.ecarts.length ? +mediane(st.ecarts).toFixed(3) : null,
  };
}

export function creerRythme({ prm = {}, partition = PARTITION_R1, onEvenement = null } = {}) {
  const P = { ...PRM_RYTHME, ...prm };
  const evts = [];
  let s;

  function emettre(type, data = {}) {
    const e = { t: +s.t.toFixed(3), type, ...data };
    evts.push(e);
    if (onEvenement) onEvenement(e);
  }

  function etatInitial() {
    return {
      phase: 'attente', t: 0,
      dernierCount: null, nbCoups: 0,
      // partition et battement
      tDebut: null, iPassage: 0, finPartition: null,
      battements: [], prochain: null, indexBattement: 0,
      // calibration
      latence: null, ecartsCalibration: [], latenceParDefaut: false,
      // PLL sur les coups réels du rameur
      pll: null, tDernierCoup: null,
      // puissance
      puissancesNormales: [],
      // résultats
      derniers: [], dernierVerdict: null, stats: statsVides(), statsPassage: [],
    };
  }
  s = etatInitial();

  /* ---------- partition ---------- */
  const periodeDe = i => 60 / partition[Math.min(i, partition.length - 1)].spm;
  function bornesPassage(i) {
    let d = s.tDebut;
    for (let k = 0; k < i; k++) d += partition[k].duree;
    return [d, d + partition[i].duree];
  }
  const passageA = t => {
    let d = s.tDebut;
    for (let k = 0; k < partition.length; k++) { d += partition[k].duree; if (t < d) return k; }
    return -1;
  };

  // Crée les battements jusqu'à t + horizon. Le battement d'un passage suit
  // le tempo du passage où il tombe ; la grille continue sans saut.
  function planifier(horizon) {
    while (s.prochain != null && s.prochain <= s.t + horizon) {
      const i = passageA(s.prochain);
      if (i < 0) { s.prochain = null; break; }
      s.battements.push({ i: s.indexBattement++, t: s.prochain, passage: i,
        calibration: !!partition[i].calibration, coup: null, verdict: null, ferme: false, annonce: false });
      s.prochain += periodeDe(i);
    }
  }

  /* ---------- entrées ---------- */
  function trame(f) {
    let coup = false;
    if (f.strokeCount !== undefined) {
      if (s.dernierCount != null) {
        let delta = f.strokeCount - s.dernierCount;
        if (delta < -60000) delta += 65536;
        if (delta > 0) coup = true;
      }
      s.dernierCount = f.strokeCount;
    }
    if (!coup) return;
    s.nbCoups++;
    const tc = s.t;
    const nuance = nuanceDe(f.instPower);
    majPll(tc);
    if (s.phase !== 'jeu') { emettre('coup', { horsJeu: true, nuance }); return; }
    juger(tc, nuance, f.instPower);
  }

  function nuanceDe(p) {
    if (p === undefined || p <= 0) return 'normal';
    const ref = s.puissancesNormales.length >= P.referenceMinCoups ? mediane(s.puissancesNormales) : null;
    const fort = ref != null && p >= ref * P.fortSeuil;
    if (!fort) { s.puissancesNormales.push(p); while (s.puissancesNormales.length > P.referenceCoups) s.puissancesNormales.shift(); }
    return fort ? 'fort' : 'normal';
  }

  function majPll(tc) {
    const dernier = s.tDernierCoup;
    s.tDernierCoup = tc;
    if (dernier == null || tc - dernier > P.pllPeriodeMax) { s.pll = null; return; }
    if (!s.pll) { s.pll = { phase: tc, periode: borneR(tc - dernier, P.pllPeriodeMin, P.pllPeriodeMax) }; return; }
    const prevu = s.pll.phase + s.pll.periode, err = tc - prevu;
    s.pll.phase = prevu + P.pllPhase * err;
    s.pll.periode = borneR(s.pll.periode + P.pllPeriode * err, P.pllPeriodeMin, P.pllPeriodeMax);
  }

  function juger(tc, nuance, puissance) {
    const enCalib = s.latence == null;
    const tCorr = tc - (enCalib ? 0 : s.latence);
    // battement le plus proche dans ±½ période, parmi ceux qui existent
    let meilleur = null;
    for (const b of s.battements) {
      const demi = periodeDe(b.passage) / 2;
      const e = tCorr - b.t;
      if (Math.abs(e) <= demi && (!meilleur || Math.abs(e) < Math.abs(meilleur.e))) meilleur = { b, e };
    }
    if (!meilleur) { emettre('coup', { horsBattement: true, nuance }); return; }
    const { b, e } = meilleur;
    if (b.calibration) {        // passage de calibration : mesure seulement, aucun verdict
      if (enCalib && !b.coup) s.ecartsCalibration.push(e);
      b.coup = b.coup || { t: tc, e, nuance };
      emettre('coup', { battement: b.i, ecart: +e.toFixed(3), calibration: true, nuance, puissance });
      return;
    }
    if (b.coup) {               // deux coups sur un battement : le battement est raté
      if (b.verdict !== 'rate') { annulerVerdict(b); fermer(b, 'rate', { double: true }); }
      emettre('coup', { battement: b.i, double: true, nuance, puissance });
      return;
    }
    b.coup = { t: tc, e, nuance };
    fermer(b, verdictPour(Math.abs(e), P), { ecart: e, nuance, puissance });
  }

  function annulerVerdict(b) {
    if (!b.verdict) return;
    const st = [s.stats, s.statsPassage[b.passage]];
    for (const x of st) { x[b.verdict]--; x.battements--; const k = x.ecarts.lastIndexOf(b.coup.e); if (k >= 0) x.ecarts.splice(k, 1); }
    s.derniers = s.derniers.filter(d => d.battement !== b.i);
    b.verdict = null; b.ferme = false;
  }

  function fermer(b, verdict, { ecart = null, nuance = null, puissance, double = false } = {}) {
    b.verdict = verdict; b.ferme = true;
    for (const x of [s.stats, s.statsPassage[b.passage]]) {
      x.battements++; x[verdict]++;
      if (ecart != null) x.ecarts.push(ecart);
    }
    const v = { battement: b.i, verdict, ecart: ecart == null ? null : +ecart.toFixed(3), nuance, double };
    s.dernierVerdict = { ...v, t: s.t };
    s.derniers.push(v); while (s.derniers.length > 16) s.derniers.shift();
    emettre(verdict === 'manque' ? 'manque' : 'coup', { ...v, puissance });
  }

  /* ---------- horloge ---------- */
  function tick(dtBrut) {
    const dt = borneR(dtBrut, 0, P.dtMax);
    s.t += dt;
    if (s.phase !== 'jeu') return;
    planifier(1.0);

    for (const b of s.battements) {
      if (!b.annonce && s.t >= b.t) { b.annonce = true; emettre('battement', { battement: b.i, passage: b.passage, tBattement: +b.t.toFixed(3) }); }
      // plus aucun coup ne peut se rattacher à ce battement : fermeture
      const lat = s.latence ?? P.latenceMax;
      if (!b.ferme && s.t > b.t + periodeDe(b.passage) / 2 + lat) {
        if (b.calibration) b.ferme = true;
        else if (!b.coup) fermer(b, 'manque');
        else b.ferme = true;
      }
    }
    // élague les battements fermés anciens
    while (s.battements.length > 12 && s.battements[0].ferme) s.battements.shift();

    // changements de passage
    const i = passageA(s.t);
    if (i !== s.iPassage) {
      const fini = s.iPassage;
      if (partition[fini] && partition[fini].calibration) finCalibration();
      if (i < 0) { finPartie(); return; }
      s.iPassage = i;
      emettre('passage', { index: i, nom: partition[i].nom, spm: partition[i].spm });
    }
  }

  function finCalibration() {
    const n = s.ecartsCalibration.length;
    if (n >= P.calibrationMinCoups) { s.latence = borneR(mediane(s.ecartsCalibration), P.latenceMin, P.latenceMax); s.latenceParDefaut = false; }
    else { s.latence = P.latenceDefaut; s.latenceParDefaut = true; }
    emettre('calibration', { latence: +s.latence.toFixed(3), coups: n, parDefaut: s.latenceParDefaut,
      bornee: n >= P.calibrationMinCoups && s.latence !== mediane(s.ecartsCalibration) });
  }

  function finPartie() {
    // ferme ce qui reste ouvert
    for (const b of s.battements) if (!b.ferme && !b.calibration) { if (!b.coup) fermer(b, 'manque'); else b.ferme = true; }
    s.phase = 'fin';
    s.finPartition = s.t;
    emettre('fin', { resume: resumerStats(s.stats),
      passages: partition.map((p, k) => ({ nom: p.nom, spm: p.spm, ...resumerStats(s.statsPassage[k]) })).filter((_, k) => !partition[k].calibration),
      latence: s.latence });
  }

  /* ---------- commandes ---------- */
  function demarrer() {
    const garde = { dernierCount: s.dernierCount, t: s.t, puissancesNormales: s.puissancesNormales, pll: s.pll, tDernierCoup: s.tDernierCoup, nbCoups: s.nbCoups };
    s = { ...etatInitial(), ...garde };
    s.phase = 'jeu';
    s.tDebut = s.t + P.debut;
    s.prochain = s.tDebut;
    s.iPassage = -1;
    s.statsPassage = partition.map(statsVides);
    // le premier passage commence au premier battement
    emettre('debut', { duree: partition.reduce((a, p) => a + p.duree, 0) });
    planifier(1.0);
  }

  function etat() {
    const enJeu = s.phase === 'jeu';
    const iP = enJeu ? Math.max(0, s.iPassage) : null;
    const passage = enJeu ? partition[iP] : null;
    const avenir = s.battements.filter(b => b.t > s.t).map(b => ({ i: b.i, t: b.t }));
    const passe = [...s.battements].reverse().find(b => b.t <= s.t);
    const T = passage ? 60 / passage.spm : null;
    const derive = (() => {
      const e = s.derniers.filter(d => d.ecart != null && d.verdict !== 'manque').slice(-P.deriveCoups).map(d => d.ecart);
      if (e.length < P.deriveCoups) return null;
      const m = e.reduce((a, b) => a + b, 0) / e.length;
      return m > P.deriveSeuil ? 'retard' : m < -P.deriveSeuil ? 'avance' : 'cale';
    })();
    let tPassage = null, dureePassage = null;
    if (enJeu && s.iPassage >= 0) { const [a, b] = bornesPassage(s.iPassage); tPassage = s.t - a; dureePassage = b - a; }
    const duree = partition.reduce((a, p) => a + p.duree, 0);
    return {
      phase: s.phase, t: s.t,
      passage: passage ? { index: iP, ...passage, tPassage, duree: dureePassage } : null,
      progression: enJeu ? borneR((s.t - s.tDebut) / duree, 0, 1) : s.phase === 'fin' ? 1 : 0,
      periode: T,
      battementsAVenir: avenir,
      dernierBattement: passe ? { i: passe.i, t: passe.t } : null,
      phaseBattement: passe && T ? borneR((s.t - passe.t) / T, 0, 1) : null,
      latence: s.latence, latenceParDefaut: s.latenceParDefaut, coupsCalibration: s.ecartsCalibration.length,
      calibration: enJeu && s.latence == null,
      dernierVerdict: s.dernierVerdict, derniers: s.derniers.slice(),
      derive, pll: s.pll ? { ...s.pll, spm: 60 / s.pll.periode } : null,
      referencePuissance: s.puissancesNormales.length >= P.referenceMinCoups ? mediane(s.puissancesNormales) : null,
      stats: resumerStats(s.stats), nbCoups: s.nbCoups,
    };
  }

  function oublierCompteur() { s.dernierCount = null; }

  return { demarrer, trame, tick, etat, oublierCompteur, evenements: () => evts.slice(), prm: P, partition };
}
