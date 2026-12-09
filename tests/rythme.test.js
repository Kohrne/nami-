/* Gate R1 · Le Chef de nage : battement, calibration de latence, jugement. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { rejouerRythme, sessionSurBattement, battementsDe, gauss } from '../src/harnais.js';
import { PARTITION_R1, PRM_RYTHME, verdictPour, creerRythme } from '../src/rythme.js';

const session = JSON.parse(fs.readFileSync(new URL('./fixtures/nami-session-2026-06-12-15-35-11.json', import.meta.url)));
const DEBUT = PRM_RYTHME.debut;
const fin = evts => evts.find(e => e.type === 'fin');
const somme = r => r.net + r.juste + r.large + r.rate + r.manque;

/* Rameur qui vise le battement : biais fixe + bruit gaussien σ, un coup par battement. */
function rameurCale({ partition = PARTITION_R1, sigma, biais = 0.25, graine = 11, puissance } = {}) {
  const bat = battementsDe(partition, DEBUT);
  const duree = partition.reduce((a, p) => a + p.duree, 0) + DEBUT + 2;
  return sessionSurBattement({ duree, graine, puissance,
    coups: (k, alea) => k < bat.length ? bat[k] + biais + sigma * gauss(alea) : null });
}

test('verdicts : seuils net 150 / juste 250 / large 400 ms', () => {
  assert.equal(verdictPour(0.10), 'net');
  assert.equal(verdictPour(0.15), 'net');
  assert.equal(verdictPour(0.20), 'juste');
  assert.equal(verdictPour(0.30), 'large');
  assert.equal(verdictPour(0.45), 'rate');
});

test('rameur calé (σ 60 ms) : latence calibrée, ≥ 80 % de coups juste ou net', () => {
  const { evenements } = rejouerRythme(rameurCale({ sigma: 0.06 }));
  const cal = evenements.find(e => e.type === 'calibration');
  assert.ok(!cal.parDefaut && cal.coups >= 8, `calibration sur ${cal.coups} coups`);
  // biais 250 ms + capteur 50 ms + grille et saut de créneau (~0,1 + 0,1 s en moyenne)
  assert.ok(cal.latence > 0.30 && cal.latence < 0.65, `latence ${cal.latence}`);
  const f = fin(evenements);
  assert.equal(somme(f.resume), f.resume.battements);
  assert.ok(f.resume.pctDansJuste >= 80, `dans ±250 ms : ${f.resume.pctDansJuste} %`);
  assert.ok(Math.abs(f.resume.biais) < 0.08, `biais résiduel ${f.resume.biais}`);
  // les deux passages ont leur tempo : 75 s à 22 puis à 26 coups/min
  assert.deepEqual(f.passages.map(p => p.spm), [22, 26]);
  assert.ok(Math.abs(f.passages[0].battements - 75 * 22 / 60) <= 1.5);
  assert.ok(Math.abs(f.passages[1].battements - 75 * 26 / 60) <= 1.5);
});

test('rameur approximatif (σ 200 ms) : nettement moins bien jugé', () => {
  const bon = fin(rejouerRythme(rameurCale({ sigma: 0.06 })).evenements).resume;
  const moyen = fin(rejouerRythme(rameurCale({ sigma: 0.20 })).evenements).resume;
  assert.ok(moyen.pctDansJuste < bon.pctDansJuste - 15, `${moyen.pctDansJuste} vs ${bon.pctDansJuste}`);
  assert.ok(moyen.pctDansLarge > 60, `dans ±400 ms : ${moyen.pctDansLarge} %`);
});

test('rameur qui ignore le battement (24 coups/min libres) : proche du hasard', () => {
  const s = sessionSurBattement({ duree: 185, coups: k => 0.7 + k * 2.5 });
  const f = fin(rejouerRythme(s).evenements).resume;
  assert.ok(f.pctDansJuste < 45, `dans ±250 ms : ${f.pctDansJuste} %`);
});

test('arrêt : les battements sans coup sont manqués', () => {
  const bat = battementsDe(PARTITION_R1, DEBUT);
  const s = sessionSurBattement({ duree: 185, coups: (k, a) => k < bat.length && (bat[k] < 60 || bat[k] > 90) ? bat[k] + 0.25 + 0.05 * gauss(a) : (k < bat.length ? -1 : null) });
  const { evenements } = rejouerRythme(s);
  const manques = evenements.filter(e => e.type === 'manque' && e.t > 61 && e.t < 92);
  assert.ok(manques.length >= 9, `manqués pendant l'arrêt : ${manques.length}`);
});

test('deux coups sur un battement : battement raté', () => {
  const r = creerRythme({ partition: [{ nom: 'C', duree: 10, spm: 20, calibration: true }, { nom: 'J', duree: 20, spm: 20 }] });
  let n = 0; const coup = () => r.trame({ strokeCount: ++n, instPower: 60 });
  r.trame({ strokeCount: 0 });
  r.demarrer();
  const avance = d => { for (let k = 0; k < Math.round(d / 0.05); k++) r.tick(0.05); };
  // calibration : coups pile à +0,3 s de chaque battement (1 s, 4 s, 7 s, 10 s)
  for (const tb of [1, 4, 7, 10]) { avance(tb + 0.3 - r.etat().t); coup(); }
  avance(11.5 - r.etat().t);
  assert.ok(Math.abs(r.etat().latence - 0.3) < 0.06, `latence ${r.etat().latence}`);
  // battement à 13 s : deux coups
  avance(13.3 - r.etat().t); coup(); avance(0.4); coup();
  avance(1.5);
  const v = r.evenements().filter(e => e.type === 'coup' && e.battement === 4 && e.verdict);
  assert.equal(v.at(-1).verdict, 'rate');
  assert.equal(v.at(-1).double, true);
});

test('nuance : un coup à +40 % de la référence est fort, la référence ne bouge pas', () => {
  const s = rameurCale({ sigma: 0.05, puissance: (j, a) => (j % 8 === 7 ? 84 : 60) + 3 * gauss(a) });
  const coups = rejouerRythme(s).evenements.filter(e => e.type === 'coup' && e.puissance != null);
  const forts = coups.filter(e => e.nuance === 'fort');
  assert.ok(forts.length >= 6, `${forts.length} forts`);
  assert.ok(forts.every(e => e.puissance >= 75), 'aucun faux fort');
});

test('replay de la session de référence, battement imposé à sa cadence médiane (25,5)', () => {
  const partition = [{ nom: 'Calibration', duree: 30, spm: 25.5, calibration: true }, { nom: 'Libre', duree: 300, spm: 25.5 }];
  const a = rejouerRythme(session, { partition });
  const b = rejouerRythme(session, { partition });
  assert.deepEqual(a.evenements, b.evenements, 'déterministe');
  const f = fin(a.evenements);
  assert.equal(somme(f.resume), f.resume.battements);
  const cal = a.evenements.find(e => e.type === 'calibration');
  assert.ok(cal.latence >= PRM_RYTHME.latenceMin && cal.latence <= PRM_RYTHME.latenceMax);
  // Le rameur du 12/06 ne suivait aucun battement : il dérive, le score reste bas.
  console.log('  session de référence :', JSON.stringify({ latence: cal.latence, ...f.resume }));
  assert.ok(f.resume.pctDansJuste < 60);
});
