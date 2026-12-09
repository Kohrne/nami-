/* Nami · L'Affrontement : duel contre le kraken, calé sur le programme HIIT

   Règles validées le 9/12/2026 (conception §11). Les détails que la
   conception ne tranche pas sont marqués « [choix] ».

   - Échauffement 90 s : calibration de la VR (comme la Poursuite) et de la
     puissance de référence (médiane des coups).
   - Efforts : chaque coup dont la vitesse atteint la cible (pct × VR) inflige
     base × régularité, régularité = 1 − CV/20 (CV du split sur 4 coups).
     Les dégâts ne dépendent pas de l'excès de vitesse : la force brute est
     plafonnée. Sous la cible, le kraken reprend 1 PV par coup.
   - Attaques télégraphiées 5 s : fouet (esquive = accélérer), étreinte
     (tenir régulier), brèche après une esquive (3 coups forts = critique).
   - Récups : ramer entre 70 % VR et la cible du segment rend 1 coque par 20 s.
   - Coque 5 ; à 0 : défaite. PV du kraken à 0 : victoire. Coda de 30 s.

   Module pur, même contrat que moteur.js : demarrer, trame, tick, etat,
   evenements, oublierCompteur. Aucune horloge système. */

import { PROGRAMME } from './moteur.js';

export const PRM_COMBAT = Object.freeze({
  dtMax: 0.25, tauArret: 2, fraicheurMax: 2,
  lissageCoups: 4, resetLissageApres: 5, splitMin: 60, splitMax: 600,
  echauffement: 90, calibrationIgnore: 15, calibrationMinCoups: 8,
  cvRegularite: 20,
  coque: 5,
  pvKraken: 115,              // réglé sur le profil « régulier qui suit le programme » (tests)
  degatBase: 1,
  regenSousCible: 1,          // PV rendus au kraken par coup sous la cible (effort)
  regenArret: 0.5,            // [choix] PV/s rendus au kraken à l'arrêt
  telegraphie: 5,             // s
  esquiveGain: 0.10,          // vitesse des 2 derniers coups ≥ +10 % vs les 4 d'avant
  esquiveCoups: 3,            // dans les 3 coups après l'annonce
  esquiveDelai: 3,            // [choix] s après l'impact au-delà desquelles le fouet touche
  brecheCoups: 3, fortSeuil: 1.25, critique: 3,
  etreinteCvOk: 5, etreinteCvMal: 8,
  etreinteReussite: 0.75,     // [choix] part des coups tenus (CV < 5 % et ≥ cible) pour réussir
  etourdi: 6, etourdiFacteur: 2, // [choix] étreinte réussie : 6 s de dégâts doublés
  recupBas: 0.70, recupPeriode: 20,
  coda: 30, codaPct: 1.06,
  scoreCoque: 10,             // [choix] points par coque restante
});

/* Script des attaques (instant de l'impact dans le segment, en s). L'annonce
   précède de 5 s. ≥ 15 s entre deux attaques, aucune avant 10 s. */
export const SCRIPT_COMBAT = Object.freeze({
  'Effort 1': [{ type: 'fouet', a: 20 }],
  'Effort 2': [{ type: 'fouet', a: 15 }, { type: 'etreinte', a: 35, duree: 15 }],
  'Effort 3': [{ type: 'fouet', a: 15 }, { type: 'etreinte', a: 32, duree: 18 }, { type: 'fouet', a: 58 }],
  'Effort 4': [{ type: 'etreinte', a: 10, duree: 15 }, { type: 'fouet', a: 30 }, { type: 'etreinte', a: 45, duree: 15 }, { type: 'fouet', a: 65 }],
});

const EPSC = 1e-9;
const borneC = (x, a, b) => Math.min(b, Math.max(a, x));
const moyenne = a => a.reduce((x, y) => x + y, 0) / a.length;
const medianeC = a => { const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };

export function creerCombat({ prm = {}, programme = PROGRAMME, script = SCRIPT_COMBAT, onEvenement = null } = {}) {
  const P = { ...PRM_COMBAT, ...prm };
  const evts = [];
  let s;

  function emettre(type, data = {}) {
    const e = { t: +s.t.toFixed(3), type, ...data };
    evts.push(e);
    if (onEvenement) onEvenement(e);
  }

  function etatInitial() {
    return {
      phase: 'attente', t: 0, tPhase: 0,
      dernierCount: null, tDerniereTrame: -Infinity, tDernierCoup: -Infinity, arretMachine: true,
      fenetre: [], splitLisse: null, cv: null, vitesse: 0, nbCoups: 0,
      vitessesCoups: [],                  // vitesse de chaque coup (500 / split), 8 dernières
      calib: [], calibP: [], vr: null, vRef: null, pRef: null,
      iSeg: 0, tSeg: 0, cible: null,
      coque: P.coque, pv: P.pvKraken,
      attaques: [], attaque: null,         // file du segment, attaque en cours
      breche: null, etourdiJusqua: -Infinity,
      tRecupBande: 0, coupsSegment: 0,
      degats: 0, regSomme: 0, regN: 0, score: null, issue: null,
      dernierCoup: null,
    };
  }
  s = etatInitial();

  const enCombat = () => s.phase === 'effort' || s.phase === 'recup' || s.phase === 'coda';

  /* ---------- entrées ---------- */
  function trame(f) {
    s.tDerniereTrame = s.t;
    const paceValide = f.instPace !== undefined && f.instPace > 0 && f.instPace < 0xFFFF;
    s.arretMachine = (f.instPace !== undefined && !paceValide) || f.strokeRate === 0;
    let coup = false;
    if (f.strokeCount !== undefined) {
      if (s.dernierCount != null) {
        let d = f.strokeCount - s.dernierCount;
        if (d < -60000) d += 65536;
        if (d > 0) coup = true;
      }
      s.dernierCount = f.strokeCount;
    }
    if (!coup) return;

    s.nbCoups++;
    if (s.t - s.tDernierCoup > P.resetLissageApres) { s.fenetre = []; s.vitessesCoups = []; }
    s.tDernierCoup = s.t;
    const plausible = paceValide && f.instPace >= P.splitMin && f.instPace <= P.splitMax;
    if (!plausible) return;
    s.fenetre.push(f.instPace);
    while (s.fenetre.length > P.lissageCoups) s.fenetre.shift();
    const m = moyenne(s.fenetre);
    s.splitLisse = m;
    s.cv = s.fenetre.length === P.lissageCoups
      ? Math.sqrt(s.fenetre.reduce((a, b) => a + (b - m) ** 2, 0) / s.fenetre.length) / m * 100 : null;
    const v = 500 / f.instPace;
    s.vitessesCoups.push(v); while (s.vitessesCoups.length > 8) s.vitessesCoups.shift();
    const puissance = f.instPower > 0 ? f.instPower : null;

    if (s.phase === 'echauffement' && s.tPhase > P.calibrationIgnore + EPSC) {
      s.calib.push(f.instPace);
      if (puissance) s.calibP.push(puissance);
    }
    if (enCombat()) coupEnCombat(v, puissance);
  }

  function coupEnCombat(v, puissance) {
    s.coupsSegment++;
    const atteint = v >= s.cible - EPSC;
    const reg = s.cv == null ? null : borneC(1 - s.cv / P.cvRegularite, 0, 1);
    const fort = puissance != null && s.pRef != null && puissance >= s.pRef * P.fortSeuil;
    let degat = 0;

    if (s.phase === 'effort' || s.phase === 'coda') {
      if (atteint) {
        // [choix] avant 4 coups (fenêtre de CV incomplète), régularité neutre 0,5
        degat = P.degatBase * (reg ?? 0.5);
        if (s.t < s.etourdiJusqua) degat *= P.etourdiFacteur;
      } else if (s.phase === 'effort') {
        s.pv = Math.min(P.pvKraken, s.pv + P.regenSousCible);
      }
      // [choix] la régularité moyenne ignore les changements d'allure voulus :
      // fouet (annonce → résolution), brèche, et 4 premiers coups d'un segment
      const transition = (s.attaque && s.attaque.type === 'fouet') || s.breche || s.coupsSegment < P.lissageCoups;
      if (reg != null && !transition) { s.regSomme += reg; s.regN++; }
    }

    // Brèche : les 3 coups après une esquive
    if (s.breche) {
      s.breche.coups.push({ fort, degat });
      if (s.breche.coups.length >= P.brecheCoups) {
        const ok = s.breche.coups.every(c => c.fort);
        if (ok) {
          const bonus = (P.critique - 1) * s.breche.coups.reduce((a, c) => a + c.degat, 0);
          degat += bonus;
          emettre('critique', { bonus: +bonus.toFixed(2) });
        } else emettre('brecheManquee', { forts: s.breche.coups.filter(c => c.fort).length });
        s.breche = null;
      }
    }

    if (degat > 0) { s.pv = Math.max(0, s.pv - degat); s.degats += degat; }
    s.dernierCoup = { t: s.t, vitesse: v, atteint, reg, fort, degat: +degat.toFixed(3) };
    emettre('coup', { vitesse: +v.toFixed(3), atteint, cv: s.cv == null ? null : +s.cv.toFixed(2), fort, degat: +degat.toFixed(3), pv: +s.pv.toFixed(2) });

    // Attaque en cours
    const a = s.attaque;
    if (a && a.type === 'fouet') suivreFouet(a);
    if (a && a.type === 'etreinte' && a.etat === 'impact') {
      a.coups++;
      if (s.cv != null && s.cv < P.etreinteCvOk && atteint) a.tenus++;
      if (s.cv != null && s.cv > P.etreinteCvMal) perdreCoque('etreinte');
    }
    if (s.pv <= EPSC && s.phase !== 'fin') victoire();
  }

  function suivreFouet(a) {
    if (a.coupsApres >= P.esquiveCoups) return;
    a.coupsApres++;
    const vs = s.vitessesCoups;
    if (a.ref != null && vs.length >= 2) {
      const recent = (vs[vs.length - 1] + vs[vs.length - 2]) / 2;
      if (recent >= a.ref * (1 + P.esquiveGain) - EPSC) a.esquive = true;
    }
  }

  function perdreCoque(cause) {
    s.coque = Math.max(0, s.coque - 1);
    emettre('touche', { cause, coque: s.coque });
    if (s.coque === 0 && s.phase !== 'fin') defaite(cause);
  }

  /* ---------- horloge ---------- */
  function tick(dtBrut) {
    const dt = borneC(dtBrut, 0, P.dtMax);
    s.t += dt; s.tPhase += dt;
    const frais = !s.arretMachine && (s.t - s.tDerniereTrame) <= P.fraicheurMax && s.splitLisse;
    if (frais) s.vitesse = 500 / s.splitLisse;
    else s.vitesse *= Math.exp(-dt / P.tauArret);

    if (s.phase === 'echauffement') { if (s.tPhase >= P.echauffement - EPSC) finCalibration(); return; }
    if (!enCombat()) return;

    // [choix] à l'arrêt (silence ou machine à l'arrêt), le kraken récupère
    const arrete = s.arretMachine || (s.t - s.tDerniereTrame) > P.fraicheurMax || (s.t - s.tDernierCoup) > P.resetLissageApres;
    if (arrete) s.pv = Math.min(P.pvKraken, s.pv + P.regenArret * dt);

    if (s.phase === 'coda') {
      if (s.tPhase >= P.coda - EPSC) finPartie('fuite');
      return;
    }
    s.tSeg += dt;
    const seg = programme[s.iSeg];

    if (s.phase === 'recup') {
      if (!arrete && s.vitesse >= P.recupBas * s.vRef - EPSC && s.vitesse <= s.cible + EPSC) {
        s.tRecupBande += dt;
        if (s.tRecupBande >= P.recupPeriode - EPSC) {
          s.tRecupBande -= P.recupPeriode;
          if (s.coque < P.coque) { s.coque++; emettre('soin', { coque: s.coque }); }
        }
      }
    } else avancerAttaques();
    if (s.phase === 'fin') return;

    if (s.tSeg >= seg.duree - EPSC) {
      if (s.iSeg < programme.length - 1) entrerSegment(s.iSeg + 1, s.tSeg - seg.duree);
      else { s.phase = 'coda'; s.tPhase = 0; s.cible = P.codaPct * s.vRef; s.attaque = null; s.breche = null; emettre('coda', { pv: +s.pv.toFixed(2) }); }
    }
  }

  function avancerAttaques() {
    // nouvelle annonce
    if (!s.attaque && s.attaques.length && s.tSeg >= s.attaques[0].a - P.telegraphie - EPSC) {
      const a = { ...s.attaques.shift(), etat: 'annonce', coupsApres: 0, esquive: false, coups: 0, tenus: 0 };
      const vs = s.vitessesCoups;
      a.ref = vs.length >= 4 ? moyenne(vs.slice(-4)) : (vs.length ? moyenne(vs) : null);
      s.attaque = a;
      emettre('annonce', { attaque: a.type, dans: P.telegraphie, duree: a.duree ?? null });
    }
    const a = s.attaque;
    if (!a) return;
    if (a.etat === 'annonce' && s.tSeg >= a.a - EPSC) {
      a.etat = 'impact';
      emettre('impact', { attaque: a.type });
    }
    if (a.type === 'fouet' && a.etat === 'impact') {
      const fini = a.esquive || (a.coupsApres >= P.esquiveCoups) || s.tSeg >= a.a + P.esquiveDelai - EPSC;
      if (fini) {
        s.attaque = null;
        if (a.esquive) { emettre('esquive'); s.breche = { coups: [] }; emettre('breche'); }
        else perdreCoque('fouet');
      }
    } else if (a.type === 'etreinte' && a.etat === 'impact' && s.tSeg >= a.a + a.duree - EPSC) {
      s.attaque = null;
      const ok = a.coups > 0 && a.tenus / a.coups >= P.etreinteReussite;
      if (ok) { s.etourdiJusqua = s.t + P.etourdi; emettre('etreinteBrisee', { tenus: a.tenus, coups: a.coups }); }
      else emettre('etreinteSubie', { tenus: a.tenus, coups: a.coups });
    }
  }

  function finCalibration() {
    if (s.calib.length < P.calibrationMinCoups) {
      s.phase = 'annule'; emettre('annule', { raison: 'calibration', coups: s.calib.length }); return;
    }
    s.vr = moyenne(s.calib);
    s.vRef = 500 / s.vr;
    s.pRef = s.calibP.length ? medianeC(s.calibP) : null;
    emettre('calibration', { vr: +s.vr.toFixed(2), coups: s.calib.length, pRef: s.pRef });
    emettre('apparition', { pv: P.pvKraken });
    entrerSegment(0, 0);
  }

  function entrerSegment(i, reste) {
    s.iSeg = i; s.tSeg = reste;
    const seg = programme[i];
    s.phase = seg.type === 'effort' ? 'effort' : 'recup';
    s.tPhase = reste;
    s.cible = seg.pct * s.vRef;
    s.attaques = (script[seg.nom] || []).map(x => ({ ...x }));
    s.attaque = null; s.breche = null; s.tRecupBande = 0; s.coupsSegment = 0;
    emettre('segment', { index: i, nom: seg.nom, pct: seg.pct, genre: seg.type });
  }

  const regMoy = () => s.regN ? s.regSomme / s.regN : 0;
  // Score = dégâts nets (PV retirés au kraken, au plus ses PV) × régularité moyenne + coque.
  // [choix] dégâts nets plutôt que bruts : sinon laisser le kraken récupérer rapporterait.
  const degatsNets = () => P.pvKraken - s.pv;
  function calculerScore() { s.score = degatsNets() * regMoy() + s.coque * P.scoreCoque; }

  function victoire() {
    calculerScore();
    const segment = s.phase === 'coda' ? 'Coda' : programme[s.iSeg].nom;
    s.phase = 'fin'; s.issue = 'victoire'; s.attaque = null; s.breche = null;
    emettre('victoire', { segment, coque: s.coque, regularite: +regMoy().toFixed(3), score: +s.score.toFixed(1) });
  }
  function defaite(cause) {
    calculerScore();
    const seg = programme[s.iSeg]?.nom;
    s.phase = 'fin'; s.issue = 'defaite'; s.attaque = null;
    emettre('defaite', { cause, segment: seg, pv: +s.pv.toFixed(2), score: +s.score.toFixed(1) });
  }
  function finPartie(issue) {
    calculerScore();
    s.phase = 'fin'; s.issue = issue;
    emettre('fuite', { pv: +s.pv.toFixed(2), coque: s.coque, score: +s.score.toFixed(1) });
  }

  /* ---------- commandes ---------- */
  function demarrer() {
    const garde = { dernierCount: s.dernierCount, tDerniereTrame: s.tDerniereTrame, tDernierCoup: s.tDernierCoup,
      arretMachine: s.arretMachine, fenetre: s.fenetre, splitLisse: s.splitLisse, cv: s.cv, vitesse: s.vitesse,
      vitessesCoups: s.vitessesCoups, t: s.t, nbCoups: s.nbCoups };
    s = { ...etatInitial(), ...garde };
    s.phase = 'echauffement'; s.tPhase = 0;
    emettre('debut');
  }

  function etat() {
    const seg = (s.phase === 'effort' || s.phase === 'recup') ? programme[s.iSeg] : null;
    const a = s.attaque;
    const duree = P.echauffement + programme.reduce((x, g) => x + g.duree, 0) + P.coda;
    const tProg = s.phase === 'echauffement' ? s.tPhase
      : seg ? P.echauffement + programme.slice(0, s.iSeg).reduce((x, g) => x + g.duree, 0) + Math.min(s.tSeg, seg.duree)
      : s.phase === 'coda' ? P.echauffement + programme.reduce((x, g) => x + g.duree, 0) + s.tPhase : 0;
    return {
      phase: s.phase, t: s.t, tPhase: s.tPhase, issue: s.issue,
      segment: seg ? { index: s.iSeg, ...seg, tSeg: s.tSeg } : null,
      progression: s.phase === 'fin' ? 1 : borneC(tProg / duree, 0, 1),
      vitesse: s.vitesse, cible: s.cible, vRef: s.vRef, vr: s.vr, pRef: s.pRef,
      bandeRecup: s.phase === 'recup' ? [P.recupBas * s.vRef, s.cible] : null,
      splitLisse: s.splitLisse, cv: s.cv, regularite: regMoy(),
      coque: s.coque, coqueMax: P.coque, pv: s.pv, pvMax: P.pvKraken,
      attaque: a ? { type: a.type, etat: a.etat, dans: a.etat === 'annonce' ? Math.max(0, a.a - s.tSeg) : 0,
        reste: a.type === 'etreinte' && a.etat === 'impact' ? Math.max(0, a.a + a.duree - s.tSeg) : null,
        tenus: a.tenus, coups: a.coups, esquive: a.esquive, ref: a.ref } : null,
      breche: s.breche ? { coups: s.breche.coups.length, forts: s.breche.coups.filter(c => c.fort).length } : null,
      etourdi: s.t < s.etourdiJusqua,
      recupProgression: s.phase === 'recup' ? s.tRecupBande / P.recupPeriode : null,
      coupsCalibration: s.calib.length, dernierCoup: s.dernierCoup,
      degats: s.degats, degatsNets: degatsNets(), score: s.score, nbCoups: s.nbCoups,
    };
  }

  function oublierCompteur() { s.dernierCount = null; }

  return { demarrer, trame, tick, etat, oublierCompteur, evenements: () => evts.slice(), prm: P };
}

