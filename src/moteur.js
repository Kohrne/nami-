/* Nami · moteur de la Poursuite, v0 (réécriture du 8/12/2026)

   Reconstruction fidèle du moteur v0 du 12/06 (perdu) d'après la conception
   v0.5 §2 et §8 et le programme HIIT v0.3. Rien n'est changé dans le game
   design : seuls l'architecture (module pur, sans DOM ni horloge système)
   et les détails non écrits dans la conception sont tranchés ici, et
   signalés « [choix] » en commentaire.

   Usage :
     const m = creerMoteur({ onEvenement: e => … });
     m.demarrer();            // attente → échauffement
     m.trame(champsFtms);     // à chaque trame Rower Data décodée
     m.tick(dt);              // horloge propre du jeu, 10 Hz, dt en secondes de jeu
     m.etat();                // instantané pour le rendu (HUD, kraken, son)
     m.retry();               // après échec ou capture : garde la VR, repart à l'Effort 1

   L'horloge du jeu n'est faite que de la somme des dt reçus : le replay
   accéléré et les tests en temps virtuel donnent le même résultat. */

/* Paramètres réglables — valeurs de départ de la conception v0.5 §8. */
export const PRM = Object.freeze({
  tickHz: 10,                 // boucle de jeu (§2 : tick interne 10 Hz)
  dtMax: 0.25,                // clamp du dt d'intégration (rafales et trous)
  ecartInitial: 15,           // m
  fenetreVisible: 30,         // m : au-delà, le kraken sort du cadre
  tauArret: 2,                // s : glisse exponentielle vers 0 à l'arrêt
  fraicheurMax: 2,            // s : au-delà, silence = arrêt
  lissageCoups: 4,            // split lissé = moyenne des N derniers coups
  resetLissageApres: 5,       // s sans coup → la fenêtre de lissage repart à zéro
  splitMin: 60, splitMax: 600, // s/500 m : filtre de plausibilité
  echauffement: 90,           // s
  calibrationIgnore: 15,      // s écartées au début de l'échauffement
  calibrationMinCoups: 8,     // sinon run annulée
  derniereChanceDuree: 4,     // s collé au kraken avant l'échec
  derniereChanceSortie: 2,    // m à regagner pour sortir
  codaDepart: 1.06,           // × VR
  codaPente: 0.0035,          // × VR par seconde, sans plafond
  glisseMin: 0.97, glisseMax: 1.05,
  glisseCarotte: 0.005,       // par coup si CV < cvBon
  glisseBaton: 0.010,         // par coup si CV > cvMauvais
  cvBon: 4, cvMauvais: 12,    // %
  cvRegularite: 20,           // régularité = 1 − CV/20, bornée 0–1
  telegraphie: 5,             // s avant chaque montée
});

/* Programme HIIT (v0.3 §8, inchangé) : 90 s d'échauffement + 4 rounds, puis coda. */
export const PROGRAMME = Object.freeze([
  { nom: 'Effort 1', type: 'effort', duree: 60, pct: 0.95 },
  { nom: 'Récup 1',  type: 'recup',  duree: 60, pct: 0.80 },
  { nom: 'Effort 2', type: 'effort', duree: 60, pct: 1.00 },
  { nom: 'Récup 2',  type: 'recup',  duree: 60, pct: 0.80 },
  { nom: 'Effort 3', type: 'effort', duree: 75, pct: 1.03 },
  { nom: 'Récup 3',  type: 'recup',  duree: 60, pct: 0.80 },
  { nom: 'Effort 4', type: 'effort', duree: 75, pct: 1.06 },
  { nom: 'Récup 4',  type: 'recup',  duree: 45, pct: 0.85 },
].map(Object.freeze));

export const DUREE_PROGRAMME = PROGRAMME.reduce((a, s) => a + s.duree, 0); // 495 s

const EPS = 1e-9;
const borne = (x, a, b) => Math.min(b, Math.max(a, x));

export function creerMoteur({ prm = PRM, programme = PROGRAMME, onEvenement = null } = {}) {
  const P = { ...PRM, ...prm };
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
      // entrée rameur
      dernierCount: null, tDerniereTrame: -Infinity, tDernierCoup: -Infinity,
      arretMachine: true, fenetre: [], splitLisse: null, cv: null,
      glisse: 1, vitesse: 0, nbCoups: 0,
      // calibration
      calib: [], vr: null, vRef: null,
      // programme
      iSeg: 0, tSeg: 0, ecart: null, tDC: 0, telegraphiee: -1,
      finProgramme: false,
      // coda et score
      tCoda: 0, matelasCoda: null, regSomme: 0, regN: 0, score: null,
      // dernier seuil appliqué (m/s), pour le HUD
      seuil: 0,
    };
  }
  s = etatInitial();

  /* ---------- entrées ---------- */
  function trame(f) {
    s.tDerniereTrame = s.t;
    const paceValide = f.instPace !== undefined && f.instPace > 0 && f.instPace < 0xFFFF;
    // Détection d'arrêt (§2) : pace 0xFFFF (et 0 défensivement) ou spm 0.
    s.arretMachine = (f.instPace !== undefined && !paceValide) || f.strokeRate === 0;

    // Coup = incrément du strokeCount (uint16, wrap géré).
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
    if (s.t - s.tDernierCoup > P.resetLissageApres) s.fenetre = [];
    s.tDernierCoup = s.t;
    const plausible = paceValide && f.instPace >= P.splitMin && f.instPace <= P.splitMax;
    if (plausible) {
      s.fenetre.push(f.instPace);
      while (s.fenetre.length > P.lissageCoups) s.fenetre.shift();
      const m = s.fenetre.reduce((a, b) => a + b, 0) / s.fenetre.length;
      s.splitLisse = m;
      // [choix] CV calculé sur fenêtre pleine seulement : jamais de verdict
      // de régularité sur un ou deux coups (« jamais punie sur un coup isolé »).
      if (s.fenetre.length === P.lissageCoups) {
        const v = s.fenetre.reduce((a, b) => a + (b - m) * (b - m), 0) / s.fenetre.length;
        s.cv = Math.sqrt(v) / m * 100;
      } else s.cv = null;
    }

    const enJeu = s.phase === 'round' || s.phase === 'derniereChance' || s.phase === 'coda';
    // Glisse (§8) : carotte CV < 4 %, bâton doux CV > 12 %, bornée 0,97–1,05.
    if (enJeu && s.cv != null) {
      if (s.cv < P.cvBon) s.glisse += P.glisseCarotte;
      else if (s.cv > P.cvMauvais) s.glisse -= P.glisseBaton;
      s.glisse = borne(s.glisse, P.glisseMin, P.glisseMax);
    }
    // [choix] régularité moyenne du score = moyenne par coup sur rounds + coda.
    if (enJeu && s.cv != null) { s.regSomme += borne(1 - s.cv / P.cvRegularite, 0, 1); s.regN++; }

    // Calibration VR (§8) : splits au coup, 15 premières secondes écartées.
    if (s.phase === 'echauffement' && plausible && s.tPhase > P.calibrationIgnore + EPS) s.calib.push(f.instPace);

    emettre('coup', { split: paceValide ? f.instPace : null, splitLisse: s.splitLisse, cv: s.cv, glisse: +s.glisse.toFixed(3) });
  }

  /* ---------- horloge ---------- */
  function tick(dtBrut) {
    const dt = borne(dtBrut, 0, P.dtMax);
    s.t += dt;
    s.tPhase += dt;

    // Vitesse joueur : 500 / split lissé × glisse si données fraîches,
    // sinon décroissance exponentielle vers 0 (τ = 2 s).
    const frais = !s.arretMachine && (s.t - s.tDerniereTrame) <= P.fraicheurMax && s.splitLisse;
    if (frais) s.vitesse = 500 / s.splitLisse * s.glisse;
    else s.vitesse *= Math.exp(-dt / P.tauArret);

    switch (s.phase) {
      case 'echauffement':
        if (s.tPhase >= P.echauffement - EPS) finCalibration();
        break;
      case 'round':
      case 'derniereChance':
        avancerProgramme(dt);
        break;
      case 'coda':
        avancerCoda(dt);
        break;
      default: break; // attente, echec, capture, annule : l'entrée continue d'être suivie
    }
  }

  function finCalibration() {
    const n = s.calib.length;
    if (n < P.calibrationMinCoups) {
      changerPhase('annule');
      emettre('annule', { raison: 'calibration', coups: n });
      return;
    }
    s.vr = s.calib.reduce((a, b) => a + b, 0) / n;
    s.vRef = 500 / s.vr;
    emettre('calibration', { vr: +s.vr.toFixed(2), coups: n });
    emettre('apparition');
    lancerRounds();
  }

  function lancerRounds() {
    s.iSeg = 0; s.tSeg = 0; s.ecart = P.ecartInitial; s.tDC = 0;
    s.telegraphiee = -1; s.finProgramme = false;
    s.tCoda = 0; s.matelasCoda = null; s.regSomme = 0; s.regN = 0; s.score = null;
    changerPhase('round');
    emettre('segment', { index: 0, nom: programme[0].nom, pct: programme[0].pct });
  }

  function avancerProgramme(dt) {
    const seg = programme[s.iSeg];
    s.seuil = seg.pct * s.vRef;
    // Écart-intégrale (§8) : écart += (v_joueur − v_seuil) × dt, en mètres.
    s.ecart += (s.vitesse - s.seuil) * dt;
    s.tSeg += dt;

    // Télégraphie : 5 s avant chaque montée du seuil (y compris l'entrée en coda).
    const suivant = programme[s.iSeg + 1];
    const pctSuivant = suivant ? suivant.pct : P.codaDepart;
    if (pctSuivant > seg.pct && s.telegraphiee !== s.iSeg && seg.duree - s.tSeg <= P.telegraphie + EPS) {
      s.telegraphiee = s.iSeg;
      emettre('telegraphie', { vers: suivant ? suivant.nom : 'Coda' });
    }

    // Dernière chance (rounds seulement) : 4 s collé, sortie à +2 m.
    if (s.phase === 'round' && s.ecart <= 0) {
      s.ecart = 0; s.tDC = 0;
      changerPhase('derniereChance');
      emettre('derniereChance');
    } else if (s.phase === 'derniereChance') {
      // [choix] le kraken ne « dépasse » pas la barque : écart borné à 0.
      if (s.ecart < 0) s.ecart = 0;
      s.tDC += dt;
      if (s.ecart >= P.derniereChanceSortie) {
        changerPhase('round');
        emettre('repit');
      } else if (s.tDC >= P.derniereChanceDuree - EPS) {
        changerPhase('echec');
        emettre('echec', { segment: seg.nom, vitesse: +s.vitesse.toFixed(3) });
        emettre('contact');
        return;
      }
    }

    // Fin de segment.
    if (s.tSeg >= seg.duree - EPS) {
      if (s.iSeg < programme.length - 1) {
        s.tSeg -= seg.duree; s.iSeg++;
        const n = programme[s.iSeg];
        emettre('segment', { index: s.iSeg, nom: n.nom, pct: n.pct });
      } else s.finProgramme = true;
    }
    // [choix] si le programme finit pendant une dernière chance, la victoire
    // attend la sortie (le seuil reste celui de la Récup 4).
    if (s.finProgramme && s.phase === 'round') {
      s.matelasCoda = s.ecart;
      emettre('victoire', { matelas: +s.ecart.toFixed(2) });
      changerPhase('coda');
      s.tCoda = 0;
      emettre('coda', { matelas: +s.ecart.toFixed(2) });
    }
  }

  function avancerCoda(dt) {
    s.tCoda += dt;
    s.seuil = (P.codaDepart + P.codaPente * s.tCoda) * s.vRef;
    s.ecart += (s.vitesse - s.seuil) * dt;
    // Écart nul = capture immédiate, sans dernière chance (Bloc 6).
    if (s.ecart <= 0) {
      s.ecart = 0;
      const reg = regulariteMoyenne();
      s.score = Math.max(0, s.matelasCoda) * reg * s.tCoda;
      changerPhase('capture');
      emettre('capture', { tCoda: +s.tCoda.toFixed(2), matelas: +s.matelasCoda.toFixed(2), regularite: +reg.toFixed(3), score: +s.score.toFixed(1) });
      emettre('contact');
    }
  }

  const regulariteMoyenne = () => s.regN ? s.regSomme / s.regN : 0;

  function changerPhase(p) { s.phase = p; s.tPhase = 0; }

  /* ---------- commandes ---------- */
  function demarrer() {
    const garde = { dernierCount: s.dernierCount, tDerniereTrame: s.tDerniereTrame,
      tDernierCoup: s.tDernierCoup, arretMachine: s.arretMachine, fenetre: s.fenetre,
      splitLisse: s.splitLisse, cv: s.cv, vitesse: s.vitesse, t: s.t };
    s = { ...etatInitial(), ...garde };
    changerPhase('echauffement');
    emettre('debut');
  }

  // Retry instantané : conserve la VR, repart directement à l'Effort 1.
  function retry() {
    if (s.vr == null) { demarrer(); return; }
    s.glisse = 1;
    emettre('retry');
    lancerRounds();
  }

  function etat() {
    const seg = (s.phase === 'round' || s.phase === 'derniereChance' || s.phase === 'echec') ? programme[s.iSeg] : null;
    const tProg = s.phase === 'echauffement' ? s.tPhase
      : seg ? P.echauffement + programme.slice(0, s.iSeg).reduce((a, x) => a + x.duree, 0) + Math.min(s.tSeg, seg.duree)
      : (s.phase === 'coda' || s.phase === 'capture') ? P.echauffement + DUREE_PROGRAMME : 0;
    const prox = s.ecart == null ? 0 : borne(1 - s.ecart / P.fenetreVisible, 0, 1);
    const enPoursuite = s.phase === 'round' || s.phase === 'derniereChance' || s.phase === 'coda';
    return {
      phase: s.phase, t: s.t, tPhase: s.tPhase,
      segment: seg ? { index: s.iSeg, ...seg, tSeg: s.tSeg } : null,
      progression: tProg / (P.echauffement + DUREE_PROGRAMME),
      ecart: s.ecart, proximite: prox, visible: s.ecart != null && s.ecart <= P.fenetreVisible,
      vitesse: s.vitesse, seuil: enPoursuite ? s.seuil : null,
      tendance: enPoursuite ? s.vitesse - s.seuil : 0,
      splitLisse: s.splitLisse, cv: s.cv, glisse: s.glisse, nbCoups: s.nbCoups,
      vr: s.vr, coupsCalibration: s.calib.length,
      telegraphie: s.phase === 'round' && s.telegraphiee === s.iSeg,
      tDerniereChance: s.phase === 'derniereChance' ? s.tDC : null,
      tCoda: s.tCoda, matelasCoda: s.matelasCoda,
      regularite: regulariteMoyenne(), score: s.score,
    };
  }

  // Nouvelle source de trames (replay relancé, simulateur) : le compteur de coups
  // repart d'ailleurs, il ne faut pas compter la différence comme un coup.
  function oublierCompteur() { s.dernierCount = null; }

  return { demarrer, retry, trame, tick, etat, oublierCompteur, evenements: () => evts.slice(), prm: P };
}
