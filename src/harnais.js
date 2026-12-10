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
