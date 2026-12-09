/* Nami · harnais de replay (pur, Node et navigateur)
   Rejoue une session nami-session-v1 dans le moteur en temps virtuel :
   les trames brutes repassent par le décodeur réel, l'horloge du jeu
   avance par pas fixes de 100 ms (10 Hz) entre les trames. */
import { parseRowerData, hexVersDataView, encodeRowerData, hex } from './ftms.js';
import { creerMoteur } from './moteur.js';

/* La partie démarre au premier tick (100 ms) après l'arrivée des données,
   comme un joueur qui lance la run dès que le rameur émet. */
export function rejouerSession(session, { prm, tickMs = 100, demarrerA = tickMs, trace = false, surEtat = null } = {}) {
  const trames = session.events.filter(e => e.src === 'ftms');
  const moteur = creerMoteur({ prm });
  if (!trames.length) return { moteur, evenements: [], traces: [] };
  const t0 = trames[0].t;
  const fin = trames[trames.length - 1].t - t0;
  const traces = [];
  let i = 0, demarre = false;
  for (let T = 0; T <= fin + tickMs; T += tickMs) {
    while (i < trames.length && trames[i].t - t0 <= T) {
      const r = parseRowerData(hexVersDataView(trames[i].raw));
      moteur.trame(r.fields || {});
      i++;
    }
    if (!demarre && T >= demarrerA) { moteur.demarrer(); demarre = true; }
    moteur.tick(tickMs / 1000);
    if (trace || surEtat) {
      const e = moteur.etat();
      if (trace) traces.push({ T: T / 1000, phase: e.phase, ecart: e.ecart, vitesse: e.vitesse, seuil: e.seuil });
      if (surEtat) surEtat(moteur, e, T / 1000);
    }
  }
  return { moteur, evenements: moteur.evenements(), traces };
}

/* Session synthétique au format nami-session-v1 : split(t) en s/500 m,
   cadence fixe, trames à 5 Hz encodées puis décodées (aller-retour réel).
   split(t) peut renvoyer null pour un arrêt (pace 0xFFFF, plus de coups). */
export function sessionSynthetique({ duree, split, spm = 24, hz = 5, graine = 1, bruit = 0 }) {
  let x = graine >>> 0;
  const alea = () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32; };
  const events = [];
  const dtT = 1000 / hz, periode = 60000 / spm;
  let count = 0, prochainCoup = periode, dist = 0, pace = null;
  for (let t = 0; t <= duree * 1000; t += dtT) {
    const cible = split(t / 1000);
    if (cible == null) { pace = 0xFFFF; prochainCoup = t + periode; }
    else if (t >= prochainCoup) {
      count++; prochainCoup += periode;
      pace = Math.round(cible + (alea() * 2 - 1) * bruit);
    }
    if (pace && pace !== 0xFFFF) dist += 500 / pace * dtT / 1000;
    const dv = encodeRowerData({ strokeRate: cible == null ? 0 : spm, strokeCount: count,
      totalDistance: Math.round(dist), instPace: pace ?? 0xFFFF, instPower: 0, elapsedTime: Math.round(t / 1000) });
    events.push({ t, src: 'ftms', raw: hex(dv) });
  }
  return { format: 'nami-session-v1', startedAt: 'synthetique', device: { ftms: 'synthetique' }, events };
}

/* ---------- Le Chef de nage (rythme) ---------- */
import { creerRythme } from './rythme.js';

/* Replay au temps exact de réception : l'horloge avance par pas ≤ 100 ms
   jusqu'à l'instant de chaque trame, puis la trame est livrée. Le jugement
   d'un coup n'est donc pas quantifié par le pas de la boucle. */
export function rejouerRythme(session, { prm, partition, tickMs = 100, demarrerA = 0 } = {}) {
  const trames = session.events.filter(e => e.src === 'ftms');
  const r = creerRythme({ prm, partition });
  if (!trames.length) return { rythme: r, evenements: [] };
  const t0 = trames[0].t, pas = tickMs / 1000;
  let t = 0, demarre = false;
  const dem = demarrerA / 1000;
  const avancerA = cible => {
    while (t < cible - 1e-9) {
      if (!demarre && t >= dem - 1e-9) { r.demarrer(); demarre = true; }
      let dt = Math.min(pas, cible - t);
      if (!demarre) dt = Math.min(dt, dem - t);
      r.tick(dt); t += dt;
    }
  };
  for (const e of trames) {
    avancerA((e.t - t0) / 1000);
    if (!demarre && t >= dem - 1e-9) { r.demarrer(); demarre = true; }
    r.trame(parseRowerData(hexVersDataView(e.raw)).fields || {});
  }
  const duree = r.partition.reduce((a, p) => a + p.duree, 0);
  avancerA(Math.max(t, dem) + duree + 5);
  return { rythme: r, evenements: r.evenements() };
}

/* Rameur synthétique qui suit (ou non) un battement imposé.
   - coups(k) → instant du k-ième coup réel (s) ;
   - le rameur émet ses trames sur une grille de 195,3 ms (mesure du 12/06) ;
     la trame qui porte le coup part au premier créneau après le coup + `retardCapteur`,
     et un créneau sur deux en moyenne est sauté (trou médian mesuré de 390 ms). */
export function sessionSurBattement({ duree, coups, puissance = () => 60, graine = 7, retardCapteur = 0.05, sautCreneau = 0.5 }) {
  let x = graine >>> 0;
  const alea = () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32; };
  const grille = 0.1953;
  const tCoups = []; for (let k = 0; ; k++) { const t = coups(k, alea); if (t == null || t > duree) break; tCoups.push(t); }
  // créneau de livraison de chaque coup
  const livraison = tCoups.map(t => { let c = Math.ceil((t + retardCapteur) / grille); if (alea() < sautCreneau) c++; return c; });
  const events = []; let count = 0, j = 0, pw = 0;
  for (let c = 0; c * grille <= duree; c++) {
    while (j < livraison.length && livraison[j] <= c) { count++; pw = Math.round(puissance(j, alea)); j++; }
    const dv = encodeRowerData({ strokeRate: 24, strokeCount: count, totalDistance: count * 9, instPace: 150, instPower: pw, elapsedTime: Math.round(c * grille) });
    events.push({ t: Math.round(c * grille * 1000), src: 'ftms', raw: hex(dv) });
  }
  return { format: 'nami-session-v1', startedAt: 'synthetique', device: { ftms: 'synthetique' }, events, tCoups };
}

/* Instants des battements d'une partition (même règle que rythme.js). */
export function battementsDe(partition, debut) {
  const out = []; let t = debut, fin = debut;
  const bornes = partition.map(p => (fin += p.duree));
  for (;;) { const i = bornes.findIndex(b => t < b); if (i < 0) break; out.push(t); t += 60 / partition[i].spm; }
  return out;
}

/* Bruit gaussien (Box-Muller) à partir d'un générateur uniforme. */
export const gauss = alea => Math.sqrt(-2 * Math.log(Math.max(1e-12, alea()))) * Math.cos(2 * Math.PI * alea());

/* ---------- L'Affrontement (combat) ---------- */
import { creerCombat } from './combat.js';

/* Replay d'une session enregistrée dans le moteur de combat (temps virtuel, 10 Hz). */
export function rejouerCombat(session, { prm, tickMs = 100, demarrerA = tickMs } = {}) {
  const trames = session.events.filter(e => e.src === 'ftms');
  const c = creerCombat({ prm });
  if (!trames.length) return { combat: c, evenements: [] };
  const t0 = trames[0].t, fin = trames[trames.length - 1].t - t0;
  let i = 0, demarre = false;
  for (let T = 0; T <= fin + tickMs; T += tickMs) {
    while (i < trames.length && trames[i].t - t0 <= T) { c.trame(parseRowerData(hexVersDataView(trames[i].raw)).fields || {}); i++; }
    if (!demarre && T >= demarrerA) { c.demarrer(); demarre = true; }
    c.tick(tickMs / 1000);
  }
  return { combat: c, evenements: c.evenements() };
}

/* Partie en boucle fermée : un rameur synthétique décide de chaque coup en
   voyant l'état du jeu (comme un joueur voit l'écran). Trames FTMS à 5 Hz,
   encodées puis décodées par le vrai décodeur.
   politique(etat, alea) → { split, spm } ou null (arrêt). Puissance = 2,80 / (split/500)³. */
export function jouerCombat({ politique, graine = 3, dureeMax = 700, prm } = {}) {
  let x = graine >>> 0;
  const alea = () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32; };
  const c = creerCombat({ prm });
  const dt = 0.2;
  let t = 0, count = 0, dist = 0, prochain = 0.5, pace = 0xFFFF, spm = 0, puissance = 0;
  c.trame({ strokeCount: 0, instPace: 0xFFFF, strokeRate: 0 });
  c.demarrer();
  while (t < dureeMax) {
    const e = c.etat();
    if (e.phase === 'fin' || e.phase === 'annule') break;
    if (t >= prochain) {
      const d = politique(e, alea);
      if (d) {
        count++; pace = Math.round(d.split); spm = d.spm ?? 24;
        puissance = Math.round(2.8 / Math.pow(d.split / 500, 3));
        prochain = t + 60 / spm;
      } else { pace = 0xFFFF; spm = 0; prochain = t + 1; }
    }
    if (pace !== 0xFFFF) dist += 500 / pace * dt;
    const f = parseRowerData(encodeRowerData({ strokeRate: spm, strokeCount: count, totalDistance: Math.round(dist),
      instPace: pace, instPower: pace === 0xFFFF ? 0 : puissance, elapsedTime: Math.round(t) })).fields;
    c.trame(f);
    for (let k = 0; k < 2; k++) c.tick(dt / 2);
    t += dt;
  }
  return { combat: c, evenements: c.evenements(), etat: c.etat() };
}

/* Profils de joueurs (VR d'échauffement 2:40/500 m). bruit = écart-type relatif du split. */
export const PROFILS_COMBAT = {
  // suit le programme avec régularité et répond à chaque attaque
  assidu: { cible: 1.02, recup: 0.75, bruit: 0.015, reagit: true },
  // même allure, ne réagit à aucune attaque
  passif: { cible: 1.02, recup: 0.75, bruit: 0.015, reagit: false },
  // allure constante à 100 % VR, efforts et récups confondus
  constant: { fixe: 1.00, bruit: 0.015, reagit: false },
  // force brute : 112 % VR partout, irrégulier, réagit aux fouets
  brute: { fixe: 1.12, bruit: 0.06, reagit: true },
  // 112 % VR partout mais régulier
  surregime: { fixe: 1.12, bruit: 0.015, reagit: true },
  // suit le programme mais s'arrête dans les récups
  decrocheur: { cible: 1.02, recup: 0.75, bruit: 0.015, reagit: true, arretRecup: true },
};

export function politiqueProfil(pr, { vrEchauffement = 160 } = {}) {
  let accel = 0, forts = 0, dejaVu = null, arretDebut = null;
  return (e, alea) => {
    const bruit = s => s * (1 + pr.bruit * gauss(alea));
    if (e.phase === 'echauffement' || !e.vRef) return { split: bruit(vrEchauffement), spm: 22 };
    let v;
    if (pr.fixe) v = pr.fixe * e.vRef;
    else if (e.phase === 'recup') {
      if (pr.arretRecup) { if (arretDebut == null || arretDebut.seg !== e.segment.index) arretDebut = { seg: e.segment.index }; if (e.segment.tSeg < 25) return null; }
      v = pr.recup * e.vRef;
    } else v = pr.cible * e.cible;
    let reg = 1;
    if (pr.reagit) {
      const a = e.attaque;
      const cle = a ? a.type + ':' + e.segment?.index + ':' + (a.etat) : null;
      if (a && a.type === 'fouet' && a.etat === 'annonce' && dejaVu !== 'f' + e.segment?.index + a.ref) { dejaVu = 'f' + e.segment?.index + a.ref; accel = 3; }
      if (e.breche && forts === 0 && e.breche.coups === 0) forts = 3;
      if (a && a.type === 'etreinte' && a.etat !== undefined) reg = 0.4; // se concentre : moins de bruit
      void cle;
    }
    let split = 500 / v;
    if (accel > 0) { split /= 1.16; accel--; }
    else if (forts > 0) { split /= Math.cbrt(1.4); forts--; }
    const s = 500 / v === split ? split * (1 + pr.bruit * reg * gauss(alea)) : split * (1 + pr.bruit * reg * gauss(alea));
    return { split: s, spm: e.phase === 'recup' ? 20 : 26 };
  };
}

/* ---------- L'Envol ---------- */
import { creerEnvol } from './envol.js';

/* Partie en boucle fermée générique (combat, envol) : voir jouerCombat. */
export function jouerBoucle(fabrique, { politique, graine = 3, dureeMax = 700 } = {}) {
  let x = graine >>> 0;
  const alea = () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32; };
  const m = fabrique();
  const dt = 0.2;
  let t = 0, count = 0, dist = 0, prochain = 0.5, pace = 0xFFFF, spm = 0, puissance = 0;
  m.trame({ strokeCount: 0, instPace: 0xFFFF, strokeRate: 0 });
  m.demarrer();
  while (t < dureeMax) {
    const e = m.etat();
    if (e.phase === 'fin' || e.phase === 'annule') break;
    if (t >= prochain) {
      const d = politique(e, alea);
      if (d) { count++; pace = Math.round(d.split); spm = d.spm ?? 24; puissance = Math.round(2.8 / Math.pow(d.split / 500, 3)); prochain = t + 60 / spm; }
      else { pace = 0xFFFF; spm = 0; prochain = t + 1; }
    }
    if (pace !== 0xFFFF) dist += 500 / pace * dt;
    m.trame(parseRowerData(encodeRowerData({ strokeRate: spm, strokeCount: count, totalDistance: Math.round(dist),
      instPace: pace, instPower: pace === 0xFFFF ? 0 : puissance, elapsedTime: Math.round(t) })).fields);
    m.tick(dt / 2); m.tick(dt / 2);
    t += dt;
  }
  return { moteur: m, evenements: m.evenements(), etat: m.etat() };
}

export const jouerEnvol = ({ prm, ...o } = {}) => jouerBoucle(() => creerEnvol({ prm }), o);

/* Rejoue une session enregistrée dans L'Envol (temps virtuel, 10 Hz). */
export function rejouerEnvol(session, { prm, tickMs = 100 } = {}) {
  const trames = session.events.filter(e => e.src === 'ftms');
  const m = creerEnvol({ prm });
  const t0 = trames[0].t, fin = trames[trames.length - 1].t - t0;
  let i = 0, demarre = false;
  for (let T = 0; T <= fin + tickMs; T += tickMs) {
    while (i < trames.length && trames[i].t - t0 <= T) { m.trame(parseRowerData(hexVersDataView(trames[i].raw)).fields || {}); i++; }
    if (!demarre && T >= tickMs) { m.demarrer(); demarre = true; }
    m.tick(tickMs / 1000);
  }
  return { moteur: m, evenements: m.evenements() };
}

/* Profils L'Envol. vise : règle la puissance du coup sur l'arche qui arrive ;
   allure : multiplicateur de la vitesse cible ; bruit : écart-type relatif du split. */
export const PROFILS_ENVOL = {
  pilote: { vise: true, allure: 1.0, bruit: 0.012 },
  approximatif: { vise: true, allure: 1.0, bruit: 0.03 },
  regulier: { vise: false, allure: 1.0, bruit: 0.012 },       // tient l'allure, ignore les arches
  brute: { vise: false, allure: 1.10, bruit: 0.05 },          // tire fort partout
  paresseux: { vise: true, allure: 0.97, bruit: 0.012 },      // vise, mais 3 % sous l'allure : passe les arches, le kraken le rattrape
};

export function politiqueEnvol(pr, { vrEchauffement = 160 } = {}) {
  return (e, alea) => {
    if (e.phase === 'echauffement' || !e.vRef) return { split: vrEchauffement * (1 + 0.012 * gauss(alea)), spm: 22 };
    let h = 0;
    if (pr.vise) {
      const a = e.arches.find(a => a.dans >= 0.4);
      if (a) h = a.centre + 0.02;                // compense l'affaissement
    }
    // puissance visée = Pcible × (1 + h)  ⇔  vitesse = cible × allure × (1 + h)^(1/3)
    const v = e.cible * pr.allure * Math.cbrt(1 + h);
    return { split: 500 / v * (1 + pr.bruit * gauss(alea)), spm: e.vent ? 26 : 22 };
  };
}
