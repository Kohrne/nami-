/* Tests de non-régression du moteur v0 — node --test tests/
   Référence : session réelle du 12/06/2026 (Domyos-ROW-4618, 988 trames). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseRowerData, encodeRowerData, hexVersDataView } from '../src/ftms.js';
import { rejouerSession, sessionSynthetique } from '../src/harnais.js';
import { creerMoteur, PRM, PROGRAMME, DUREE_PROGRAMME } from '../src/moteur.js';

const SESSION = JSON.parse(fs.readFileSync(new URL('./fixtures/nami-session-2026-06-12-15-35-11.json', import.meta.url)));
const sansCoups = evts => evts.filter(e => e.type !== 'coup');
const premier = (evts, type) => evts.find(e => e.type === type);

test('décodeur : 988 trames de la session de référence, 0 écart avec le décodé enregistré', () => {
  const trames = SESSION.events.filter(e => e.src === 'ftms');
  assert.equal(trames.length, 988);
  for (const e of trames) {
    const r = parseRowerData(hexVersDataView(e.raw));
    assert.ok(!r.truncated && !r.lengthMismatch);
    assert.deepEqual(r.fields, e.data);
  }
});

test('décodeur : aller-retour encodeur → décodeur', () => {
  const f = { strokeRate: 23.5, strokeCount: 65535, totalDistance: 70000, instPace: 0xFFFF, instPower: 85, elapsedTime: 433 };
  assert.deepEqual(parseRowerData(encodeRowerData(f)).fields, f);
});

test('programme HIIT : 90 s + 8 segments = 9 min 45', () => {
  assert.equal(PROGRAMME.length, 8);
  assert.equal(PRM.echauffement + DUREE_PROGRAMME, 585);
});

test('replay de référence : VR 2:40/500 m calibrée sur 28 coups', () => {
  const { evenements } = rejouerSession(SESSION);
  const c = premier(evenements, 'calibration');
  assert.ok(c, 'calibration atteinte');
  assert.equal(c.coups, 28);
  assert.equal(Math.round(c.vr), 160); // 2:40
});

test('replay de référence : paliers enchaînés puis échec pendant l\'arrêt de 44 s', () => {
  const { evenements, traces } = rejouerSession(SESSION, { trace: true });
  const evts = sansCoups(evenements);
  const types = evts.map(e => e.type);
  // Effort 1 → Récup 1 → dernière chance → échec (une seule dernière chance)
  assert.deepEqual(types, ['debut', 'calibration', 'apparition', 'segment', 'segment', 'derniereChance', 'echec', 'contact']);
  assert.equal(evts[4].nom, 'Récup 1');
  // L'arrêt du rameur dure de 174,0 s à 217,4 s après la première trame.
  const dc = premier(evts, 'derniereChance'), ech = premier(evts, 'echec');
  assert.ok(dc.t > 174 && ech.t < 217.4, `échec pendant l'arrêt (${dc.t} → ${ech.t})`);
  assert.ok(Math.abs(ech.t - dc.t - PRM.derniereChanceDuree) < 0.15, 'échec 4 s après l\'entrée en dernière chance');
  // Décélération : la barque glisse vers 0 au lieu de geler.
  const avant = traces.find(x => x.T >= 175 && x.T < 175.1), apres = traces.find(x => x.T >= 180 && x.T < 180.1);
  assert.ok(avant.vitesse > apres.vitesse && apres.vitesse < 0.1);
  assert.ok(ech.vitesse < 0.05);
});

test('retry instantané : garde la VR et repart à l\'Effort 1 avec 15 m', () => {
  let fait = false, apres = null;
  rejouerSession(SESSION, { surEtat: (m, e) => {
    if (!fait && e.phase === 'echec') { fait = true; m.retry(); apres = m.etat(); }
  } });
  assert.ok(fait);
  assert.equal(apres.phase, 'round');
  assert.equal(apres.segment.nom, 'Effort 1');
  assert.equal(apres.ecart, PRM.ecartInitial);
  assert.equal(Math.round(apres.vr), 160);
});

test('run forte synthétique : victoire des 4 rounds → coda → capture → score', () => {
  const s = sessionSynthetique({ duree: 1500, split: t => t < 90 ? 160 : 145, bruit: 2, graine: 7 });
  const { moteur, evenements } = rejouerSession(s);
  const types = sansCoups(evenements).map(e => e.type);
  assert.equal(types.filter(t => t === 'segment').length, 8);
  assert.equal(types.filter(t => t === 'telegraphie').length, 4); // avant E2, E3, E4 et la coda
  const v = premier(evenements, 'victoire'), cap = premier(evenements, 'capture');
  assert.ok(v && cap && cap.t > v.t);
  assert.ok(Math.abs(v.t - 0.1 - 585) < 0.15, 'victoire à 9 min 45');
  assert.ok(Math.abs(cap.score - cap.matelas * cap.regularite * cap.tCoda) / cap.score < 0.01);
  assert.equal(moteur.etat().phase, 'capture');
  assert.ok(!types.includes('derniereChance'), 'pas de dernière chance dans la coda');
});

test('dernière chance : regagner 2 m à temps fait sortir, sinon échec', () => {
  const run = (finArret) => sansCoups(rejouerSession(sessionSynthetique({ duree: 200, spm: 30,
    split: t => t < 90 ? 160 : (t >= 100 && t < finArret) ? null : t >= finArret ? 105 : 160 })).evenements).map(e => e.type);
  const sortie = run(107);
  assert.ok(sortie.includes('derniereChance') && sortie.includes('repit') && !sortie.includes('echec'));
  const echec = run(110);
  assert.ok(echec.includes('derniereChance') && echec.includes('echec') && !echec.includes('repit'));
});

test('calibration : moins de 8 coups valides → run annulée', () => {
  const s = sessionSynthetique({ duree: 120, split: t => t < 20 ? 160 : null });
  const a = premier(rejouerSession(s).evenements, 'annule');
  assert.ok(a && a.raison === 'calibration');
});

test('glisse bornée 0,97–1,05 et déterminisme du replay', () => {
  const s = sessionSynthetique({ duree: 400, split: t => 150, bruit: 30, graine: 3 });
  const a = rejouerSession(s).evenements, b = rejouerSession(s).evenements;
  assert.deepEqual(a, b);
  for (const e of a.filter(e => e.type === 'coup')) assert.ok(e.glisse >= 0.97 && e.glisse <= 1.05);
});

test('module pur : aucune dépendance au DOM ni à l\'horloge système', () => {
  const src = fs.readFileSync(new URL('../src/moteur.js', import.meta.url), 'utf8');
  for (const interdit of ['document', 'window', 'Date.now', 'performance.now', 'setTimeout', 'setInterval'])
    assert.ok(!src.includes(interdit), interdit);
  const m = creerMoteur(); m.demarrer(); m.tick(0.1);
  assert.equal(m.etat().phase, 'echauffement');
});

test('oublierCompteur : une nouvelle source de trames ne crée pas de faux coup', () => {
  const m = creerMoteur(); m.demarrer();
  m.trame({ strokeCount: 500, instPace: 150, strokeRate: 24 });
  m.oublierCompteur();
  m.trame({ strokeCount: 3, instPace: 150, strokeRate: 24 });
  m.trame({ strokeCount: 900, instPace: 150, strokeRate: 24 }); // seul coup compté
  assert.equal(m.etat().nbCoups, 1);
});

test('sons : 8 sons produits (la nappe est différée), module chargeable sans Web Audio', async () => {
  const { SONS } = await import('../src/sons.js');
  assert.deepEqual(Object.keys(SONS).sort(), ['alarme', 'apparition', 'coda', 'coeur', 'contact', 'cri', 'repit', 'tick']);
});
