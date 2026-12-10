/* Nami · sources de trames rameur (navigateur)
   Interface unique demandée par la conception §3 : chaque source appelle
   onTrame(champsDécodés) ; le passage Web Bluetooth → plugin Capacitor sera
   un échange de fichier. Trois sources : BLE, replay d'une session, simulateur. */
import { SVC_FTMS, CHR_ROWER, parseRowerData, hexVersDataView, encodeRowerData } from './ftms.js';

const decrisErreur = e => !e ? 'erreur vide (rejet non standard du navigateur)'
  : (e.name ? e.name + ' — ' : '') + (e.message || String(e));

/* Web Bluetooth : recherche filtrée FTMS, repli scan large (Bluefy), UUID 128 bits. */
export async function connecterRameur({ onTrame, journal = () => {}, onDeconnexion = () => {} }) {
  if (!navigator.bluetooth) { journal('Web Bluetooth absent de ce navigateur', 'err'); return null; }
  let dev;
  try {
    dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [SVC_FTMS] }], optionalServices: [SVC_FTMS] });
  } catch (e1) {
    if (e1 && /cancel|annul/i.test(e1.message || '')) { journal('Sélection annulée'); return null; }
    journal('Recherche filtrée échouée (' + decrisErreur(e1) + ') → scan de tous les appareils');
    try { dev = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: [SVC_FTMS] }); }
    catch (e2) { journal('Connexion rameur : ' + decrisErreur(e2), 'err'); return null; }
  }
  try {
    dev.addEventListener('gattserverdisconnected', () => { journal('Rameur déconnecté', 'err'); onDeconnexion(); });
    const serveur = await dev.gatt.connect();
    const svc = await serveur.getPrimaryService(SVC_FTMS);
    const car = await svc.getCharacteristic(CHR_ROWER);
    await car.startNotifications();
    car.addEventListener('characteristicvaluechanged', e => {
      const r = parseRowerData(e.target.value);
      if (!r.error) onTrame(r.fields);
    });
    journal('Rameur connecté : ' + (dev.name || 'sans nom'), 'ok');
    return dev;
  } catch (e) { journal('Connexion rameur : ' + decrisErreur(e), 'err'); return null; }
}

/* Replay d'une session nami-session-v1 : un seul ordonnanceur (fiable sur mobile).
   vitesse() est relue à chaque pas, pour pouvoir changer en cours. */
export function rejouer(session, { onTrame, vitesse = () => 1, onFin = () => {} }) {
  const evts = session.events.filter(e => e.src === 'ftms');
  const tBase = evts.length ? evts[0].t : 0;
  let i = 0, tVirtuel = 0, derniere = performance.now();
  const id = setInterval(() => {
    const m = performance.now();
    tVirtuel += (m - derniere) * vitesse(); derniere = m;
    while (i < evts.length && evts[i].t - tBase <= tVirtuel) {
      const r = parseRowerData(hexVersDataView(evts[i++].raw));
      if (!r.error) onTrame(r.fields);
    }
    if (i >= evts.length) { clearInterval(id); onFin(); }
  }, 50);
  return { arreter: () => clearInterval(id) };
}

/* Simulateur : trames encodées FTMS qui repassent par le décodeur réel. */
export function simuler({ onTrame, reglages }) {
  let count = 0, dist = 0, dernierCoup = performance.now(), split = reglages().split;
  const t0 = performance.now();
  const id = setInterval(() => {
    const m = performance.now(), { spm, split: cible, bruit } = reglages();
    if (m - dernierCoup >= 60000 / spm) { dernierCoup = m; count++; split = cible + (Math.random() * 2 - 1) * bruit; }
    dist += 500 / split * 0.2;
    const dv = encodeRowerData({ strokeRate: spm, strokeCount: count, totalDistance: Math.round(dist),
      instPace: Math.round(split), instPower: 0, elapsedTime: Math.round((m - t0) / 1000) });
    onTrame(parseRowerData(dv).fields);
  }, 200);
  return { arreter: () => clearInterval(id) };
}
