/* Nami · L'Envol : un poisson volant passe sous des arches de roche

   Règles validées le 9/12/2026 par Alexandre, avec un changement : la
   hauteur du rebond est donnée par la PUISSANCE du coup. L'allure est imposée
   à part par un vent de face (efforts du programme HIIT) et par le kraken qui
   suit, invisible tant que l'allure est bonne (écart de la Poursuite, plafonné).
   Les détails non écrits dans la conception sont marqués « [choix] ».

   - Échauffement 90 s : VR et puissance de référence (médiane des coups).
   - Hauteur visée à chaque coup : P / Pcible − 1, avec Pcible = Pref × pct³
     (sur ce rameur, la puissance suit la vitesse au cube : session du 12/06).
     Tenir l'allure cible garde la hauteur 0 ; un coup plus appuyé monte.
   - Arches toutes les 10 s, ouverture ±15 % de puissance, trois visibles.
   - 3 vies : heurter une arche, tomber à l'eau (plus de coup pendant 5 s) ou
     être rattrapé par le kraken en coûte une.

   Module pur, même contrat que moteur.js. */

import { PROGRAMME } from './moteur.js';

export const PRM_ENVOL = Object.freeze({
  dtMax: 0.25, tauArret: 2, fraicheurMax: 2,
  lissageCoups: 4, resetLissageApres: 5, splitMin: 60, splitMax: 600,
  echauffement: 90, calibrationIgnore: 15, calibrationMinCoups: 8,
  exposantPuissance: 3,        // P ∝ v³ (mesuré : pente 2,97 en régime établi)
  hauteurMax: 0.45,            // hauteur visée bornée à ±45 %
  bond: 0.5,                   // s pour rejoindre la nouvelle hauteur
  affaissement: 0.05,          // [choix] le poisson redescend de 5 % entre deux coups
  chuteApres: 5,               // s sans coup : à l'eau
  periodeArches: 10,           // s entre deux arches
  ouverture: 0.15,             // demi-hauteur de l'ouverture
  amplitudeEffort: 0.25, amplitudeRecup: 0.10, sautMax: 0.20,
  transition: 5,               // s autour d'un changement de segment : arches au niveau 0
  vies: 3, invulnerable: 3,
  ecartInitial: 15, ecartMax: 30, krakenVisible: 25, // m
  vent: 5,                     // s d'annonce du vent de face avant un effort
  serieMax: 10,                // multiplicateur 1 + série/10, plafonné à ×2
  graine: 1,
});

const EPSE = 1e-9;
const borneE = (x, a, b) => Math.min(b, Math.max(a, x));
const moyE = a => a.reduce((x, y) => x + y, 0) / a.length;
const medE = a => { const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };

/* Parcours d'arches déterministe (même graine = même parcours, pour le replay). */
export function genererArches(programme, P) {
  let x = P.graine >>> 0 || 1;
  const alea = () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32; };
  const bornes = []; let d = P.echauffement;
  for (const seg of programme) { bornes.push({ debut: d, fin: d + seg.duree, seg }); d += seg.duree; }
  const arches = []; let c = 0;
  for (let t = P.echauffement + P.periodeArches; t < d - 1; t += P.periodeArches) {
    const b = bornes.find(b => t >= b.debut && t < b.fin);
    const pres = bornes.some(b => Math.abs(t - b.debut) < P.transition || Math.abs(t - b.fin) < P.transition);
    const amp = b.seg.type === 'effort' ? P.amplitudeEffort : P.amplitudeRecup;
    let cible = pres ? 0 : (alea() * 2 - 1) * amp;
    cible = borneE(cible, c - P.sautMax, c + P.sautMax);
    c = +cible.toFixed(3);
    arches.push({ i: arches.length, t, centre: c, segment: b.seg.nom });
  }
  return arches;
}

export function creerEnvol({ prm = {}, programme = PROGRAMME, onEvenement = null } = {}) {
  const P = { ...PRM_ENVOL, ...prm };
  const evts = [];
  let s;

  function emettre(type, data = {}) {
    const e = { t: +s.t.toFixed(3), type, ...data };
    evts.push(e);
    if (onEvenement) onEvenement(e);
  }

  function etatInitial() {
    return {
      phase: 'attente', t: 0, tJeu: 0,
      dernierCount: null, tDerniereTrame: -Infinity, tDernierCoup: -Infinity, arretMachine: true,
      fenetre: [], splitLisse: null, vitesse: 0, nbCoups: 0,
      calib: [], calibP: [], vr: null, vRef: null, pRef: null,
      iSeg: -1, cible: null, pct: null, ventAnnonce: false,
      niveau: 0, depart: 0, tBond: -Infinity, periodeCoup: 2.5, alEau: false,
      arches: [], iArche: 0, resultats: [],
      vies: P.vies, tInvulnerable: -Infinity, serie: 0, score: 0, passees: 0, heurts: 0,
      ecart: null, dernierCoup: null, issue: null,
    };
  }
  s = etatInitial();

  const enJeu = () => s.phase === 'jeu';

  /* ---------- entrées ---------- */
  function trame(f) {
    s.tDerniereTrame = s.t;
    const paceValide = f.instPace !== undefined && f.instPace > 0 && f.instPace < 0xFFFF;
    s.arretMachine = (f.instPace !== undefined && !paceValide) || f.strokeRate === 0;
    let coup = false;
    if (f.strokeCount !== undefined) {
      if (s.dernierCount != null) { let d = f.strokeCount - s.dernierCount; if (d < -60000) d += 65536; if (d > 0) coup = true; }
      s.dernierCount = f.strokeCount;
    }
    if (!coup) return;
    s.nbCoups++;
    if (s.t - s.tDernierCoup > P.resetLissageApres) s.fenetre = [];
    const intervalle = s.t - s.tDernierCoup;
    s.tDernierCoup = s.t;
    const plausible = paceValide && f.instPace >= P.splitMin && f.instPace <= P.splitMax;
    if (plausible) {
      s.fenetre.push(f.instPace); while (s.fenetre.length > P.lissageCoups) s.fenetre.shift();
      s.splitLisse = moyE(s.fenetre);
    }
    const puissance = f.instPower > 0 ? f.instPower : null;
    if (s.phase === 'echauffement' && s.tJeu > P.calibrationIgnore + EPSE && plausible) {
      s.calib.push(f.instPace); if (puissance) s.calibP.push(puissance);
    }
    if (!enJeu() || !puissance || !s.pRef) return;
    // Rebond : la puissance du coup fixe la nouvelle hauteur.
    const pCible = s.pRef * Math.pow(s.pct, P.exposantPuissance);
    const h = borneE(puissance / pCible - 1, -P.hauteurMax, P.hauteurMax);
    s.depart = altitude(); s.niveau = h; s.tBond = s.t; s.alEau = false;
    if (intervalle > 0.8 && intervalle < P.chuteApres) s.periodeCoup = intervalle;
    s.dernierCoup = { t: s.t, puissance, pCible: +pCible.toFixed(1), hauteur: +h.toFixed(3) };
    emettre('coup', { puissance, hauteur: +h.toFixed(3) });
  }

  /* Altitude affichée et jugée : rejoint le niveau en `bond` s (lissé),
     puis s'affaisse doucement jusqu'au coup suivant. */
  function altitude() {
    if (s.alEau) return -1;
    const u = s.t - s.tBond;
    if (!isFinite(u)) return 0;
    const k = borneE(u / P.bond, 0, 1), lisse = k * k * (3 - 2 * k);
    const sag = P.affaissement * borneE((u - P.bond) / Math.max(0.5, s.periodeCoup - P.bond), 0, 1.5);
    return s.depart + (s.niveau - s.depart) * lisse - sag;
  }

  /* ---------- horloge ---------- */
  function tick(dtBrut) {
    const dt = borneE(dtBrut, 0, P.dtMax);
    s.t += dt;
    if (s.phase === 'attente' || s.phase === 'fin' || s.phase === 'annule') return;
    s.tJeu += dt;
    const frais = !s.arretMachine && (s.t - s.tDerniereTrame) <= P.fraicheurMax && s.splitLisse;
    s.vitesse = frais ? 500 / s.splitLisse : s.vitesse * Math.exp(-dt / P.tauArret);

    if (s.phase === 'echauffement') {
      if (!s.ventAnnonce && programme[0].type === 'effort' && s.tJeu >= P.echauffement - P.vent - EPSE) {
        s.ventAnnonce = true; emettre('vent', { dans: P.vent, vers: programme[0].nom });
      }
      if (s.tJeu >= P.echauffement - EPSE) finCalibration();
      return;
    }

    // segment courant, vent de face annoncé avant chaque effort
    const tProg = s.tJeu - P.echauffement;
    let d = 0, i = 0;
    while (i < programme.length && tProg >= d + programme[i].duree - EPSE) { d += programme[i].duree; i++; }
    if (i >= programme.length) { fin('arrivee'); return; }
    if (i !== s.iSeg) {
      s.iSeg = i; s.pct = programme[i].pct; s.cible = s.pct * s.vRef; s.ventAnnonce = false;
      emettre('segment', { index: i, nom: programme[i].nom, pct: s.pct, vent: programme[i].type === 'effort' });
    }
    const suivant = programme[i + 1];
    if (suivant && suivant.type === 'effort' && !s.ventAnnonce && d + programme[i].duree - tProg <= P.vent + EPSE) {
      s.ventAnnonce = true; emettre('vent', { dans: P.vent, vers: suivant.nom });
    }

    // kraken : écart-intégrale plafonnée (pas de matelas au-delà de 30 m)
    s.ecart = Math.min(P.ecartMax, s.ecart + (s.vitesse - s.cible) * dt);
    if (s.ecart <= 0) { s.ecart = P.ecartInitial; perdreVie('kraken'); if (s.phase !== 'jeu') return; }

    // chute à l'eau
    if (!s.alEau && s.t - s.tDernierCoup > P.chuteApres) { s.alEau = true; perdreVie('eau'); if (s.phase !== 'jeu') return; }

    // arches
    while (s.iArche < s.arches.length && s.tJeu >= s.arches[s.iArche].t - EPSE) {
      const a = s.arches[s.iArche++];
      const y = altitude();
      const dedans = Math.abs(y - a.centre) <= P.ouverture + EPSE;
      let r;
      if (s.t < s.tInvulnerable) r = 'ignoree';
      else if (dedans) { r = 'passee'; s.serie++; s.passees++; s.score += 1 + Math.min(s.serie, P.serieMax) / P.serieMax; }
      else { r = y > a.centre ? 'heurtHaut' : 'heurtBas'; s.heurts++; }
      s.resultats.push({ i: a.i, r, ecart: +(y - a.centre).toFixed(3) });
      emettre('arche', { i: a.i, resultat: r, centre: a.centre, altitude: +y.toFixed(3), serie: s.serie });
      if (r === 'heurtHaut' || r === 'heurtBas') { perdreVie('arche'); if (s.phase !== 'jeu') return; }
    }
  }

  function perdreVie(cause) {
    s.serie = 0;
    s.vies--; s.tInvulnerable = s.t + P.invulnerable;
    emettre('vie', { cause, vies: s.vies });
    if (s.vies <= 0) fin('defaite', cause);
  }

  function finCalibration() {
    if (s.calib.length < P.calibrationMinCoups || s.calibP.length < P.calibrationMinCoups) {
      s.phase = 'annule'; emettre('annule', { raison: 'calibration', coups: s.calib.length }); return;
    }
    s.vr = moyE(s.calib); s.vRef = 500 / s.vr; s.pRef = medE(s.calibP);
    s.arches = genererArches(programme, P);
    s.ecart = P.ecartInitial; s.phase = 'jeu';
    emettre('calibration', { vr: +s.vr.toFixed(2), pRef: s.pRef, coups: s.calib.length, arches: s.arches.length });
  }

  function fin(issue, cause) {
    s.phase = 'fin'; s.issue = issue;
    emettre(issue, { cause: cause ?? null, passees: s.passees, heurts: s.heurts, vies: s.vies, score: +s.score.toFixed(2) });
  }

  /* ---------- commandes ---------- */
  function demarrer() {
    const garde = { dernierCount: s.dernierCount, tDerniereTrame: s.tDerniereTrame, tDernierCoup: s.tDernierCoup,
      arretMachine: s.arretMachine, fenetre: s.fenetre, splitLisse: s.splitLisse, vitesse: s.vitesse, t: s.t, nbCoups: s.nbCoups };
    s = { ...etatInitial(), ...garde };
    s.phase = 'echauffement';
    emettre('debut');
  }

  function etat() {
    const seg = s.iSeg >= 0 && s.phase === 'jeu' ? programme[s.iSeg] : null;
    const duree = P.echauffement + programme.reduce((a, g) => a + g.duree, 0);
    const prox = s.ecart == null ? 0 : borneE(1 - s.ecart / P.krakenVisible, 0, 1);
    return {
      phase: s.phase, t: s.t, tJeu: s.tJeu, issue: s.issue,
      progression: s.phase === 'fin' ? 1 : borneE(s.tJeu / duree, 0, 1),
      segment: seg ? { index: s.iSeg, ...seg } : null,
      vent: !!(seg && seg.type === 'effort'), ventAnnonce: s.ventAnnonce && !(seg && seg.type === 'effort'),
      vitesse: s.vitesse, cible: s.cible, vRef: s.vRef, vr: s.vr, pRef: s.pRef,
      pCible: s.pRef && s.pct ? s.pRef * Math.pow(s.pct, P.exposantPuissance) : null,
      altitude: s.phase === 'jeu' ? altitude() : 0, niveau: s.niveau, alEau: s.alEau,
      arches: s.arches.slice(s.iArche, s.iArche + 3).map(a => ({ ...a, dans: a.t - s.tJeu })),
      derniereArche: s.resultats.at(-1) ?? null, ouverture: P.ouverture,
      vies: s.vies, viesMax: P.vies, invulnerable: s.t < s.tInvulnerable,
      serie: s.serie, score: s.score, passees: s.passees, heurts: s.heurts,
      ecart: s.ecart, krakenVisible: s.ecart != null && s.ecart < P.krakenVisible, proximite: prox,
      coupsCalibration: s.calib.length, dernierCoup: s.dernierCoup, nbCoups: s.nbCoups,
    };
  }

  function oublierCompteur() { s.dernierCount = null; }

  return { demarrer, trame, tick, etat, oublierCompteur, evenements: () => evts.slice(), prm: P };
}
