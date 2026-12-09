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
