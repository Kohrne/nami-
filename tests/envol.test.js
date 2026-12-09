/* L'Envol : rebond par la puissance, arches, vent de face, kraken poursuivant. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { jouerEnvol, PROFILS_ENVOL, politiqueEnvol, rejouerEnvol } from '../src/harnais.js';
import { genererArches, PRM_ENVOL, creerEnvol } from '../src/envol.js';
import { PROGRAMME } from '../src/moteur.js';

const session = JSON.parse(fs.readFileSync(new URL('./fixtures/nami-session-2026-06-12-15-35-11.json', import.meta.url)));
const med = a => [...a].sort((x, y) => x - y)[a.length >> 1];
function profil(nom, n = 10) {
  return Array.from({ length: n }, (_, g) => {
    const r = jouerEnvol({ politique: politiqueEnvol(PROFILS_ENVOL[nom]), graine: (g + 1) * 7, prm: { graine: g + 1 } });
    return { ...r, fin: r.evenements.find(e => e.type === 'arrivee' || e.type === 'defaite') };
  });
}
const pertes = (r, cause) => r.evenements.filter(e => e.type === 'vie' && e.cause === cause).length;

test('parcours : une arche toutes les 10 s, bornées, sauts ≤ 20 %, niveau 0 aux changements de segment', () => {
  const a = genererArches(PROGRAMME, PRM_ENVOL), b = genererArches(PROGRAMME, PRM_ENVOL);
  assert.deepEqual(a, b, 'déterministe');
  assert.ok(a.length >= 48 && a.length <= 50, `${a.length} arches`);
  a.forEach((x, i) => {
    assert.ok(Math.abs(x.centre) <= PRM_ENVOL.amplitudeEffort + 1e-9);
    if (i) { assert.ok(Math.abs(x.t - a[i - 1].t - 10) < 1e-9); assert.ok(Math.abs(x.centre - a[i - 1].centre) <= PRM_ENVOL.sautMax + 1e-9); }
  });
  let d = PRM_ENVOL.echauffement; const bornes = PROGRAMME.map(s => (d += s.duree));
  for (const x of a) if (bornes.some(b => Math.abs(x.t - b) < PRM_ENVOL.transition)) assert.equal(x.centre, 0);
  assert.notDeepEqual(a, genererArches(PROGRAMME, { ...PRM_ENVOL, graine: 2 }), 'une autre graine change le parcours');
});

test('pilote (règle chaque coup sur l\'arche qui vient, à l\'allure) : arrive au bout sans heurt', () => {
  const rs = profil('pilote');
  assert.ok(rs.every(r => r.fin.type === 'arrivee'));
  assert.ok(rs.every(r => r.etat.passees >= 47), `passées ${rs.map(r => r.etat.passees)}`);
});

test('force brute (110 % VR, irrégulier) : heurte le haut des arches et perd vite', () => {
  const rs = profil('brute');
  assert.ok(rs.every(r => r.fin.type === 'defaite'));
  assert.ok(med(rs.map(r => r.fin.t)) < 200);
  const h = rs.flatMap(r => r.evenements.filter(e => e.type === 'arche' && e.resultat.startsWith('heurt')));
  assert.ok(h.filter(e => e.resultat === 'heurtHaut').length / h.length > 0.7, 'surtout par le haut');
});

test('régulier qui ignore les arches : passe les arches proches de sa ligne, pas les autres', () => {
  const p = profil('pilote'), r = profil('regulier');
  assert.ok(med(r.map(x => x.etat.passees)) < med(p.map(x => x.etat.passees)) * 0.6);
  assert.ok(r.every(x => x.fin.type === 'defaite'));
});

test('3 % sous l\'allure : les arches passent, mais le kraken rattrape', () => {
  const rs = profil('paresseux');
  assert.ok(rs.filter(r => pertes(r, 'kraken') >= 1).length >= 8);
});

test('vent de face annoncé 5 s avant chacun des 4 efforts', () => {
  const r = profil('pilote', 1)[0];
  const vents = r.evenements.filter(e => e.type === 'vent');
  assert.equal(vents.length, 4);
  const efforts = r.evenements.filter(e => e.type === 'segment' && e.vent);
  vents.forEach((v, i) => { const e = efforts.find(x => x.t > v.t); assert.ok(Math.abs(e.t - v.t - 5) < 0.3, `${v.t} → ${e.t}`); });
});

test('plus de coup pendant 5 s : à l\'eau, une vie de moins', () => {
  const m = creerEnvol({ prm: { echauffement: 20, calibrationIgnore: 0, calibrationMinCoups: 3 } });
  let n = 0;
  m.trame({ strokeCount: 0, instPace: 160, strokeRate: 22 }); m.demarrer();
  for (let k = 0; k < 250; k++) { m.trame({ strokeCount: k % 25 === 0 ? ++n : n, instPace: 160, instPower: 60, strokeRate: 22 }); m.tick(0.1); }
  assert.equal(m.etat().phase, 'jeu');
  for (let k = 0; k < 60; k++) { m.trame({ strokeCount: n, instPace: 0xFFFF, strokeRate: 0 }); m.tick(0.1); }
  const v = m.evenements().filter(e => e.type === 'vie');
  assert.equal(v[0]?.cause, 'eau');
  assert.ok(m.etat().alEau);
});

test('replay de la session de référence : déterministe', () => {
  const a = rejouerEnvol(session), b = rejouerEnvol(session);
  assert.deepEqual(a.evenements, b.evenements);
  const cal = a.evenements.find(e => e.type === 'calibration');
  assert.ok(Math.abs(cal.vr - 160) < 1 && cal.pRef > 0);
  console.log('  référence :', a.evenements.filter(e => e.type !== 'coup').map(e => `${Math.round(e.t)} ${e.type}${e.resultat ? ':' + e.resultat : ''}${e.cause ? ':' + e.cause : ''}`).join(' · '));
});

test('module pur : aucune dépendance au DOM ni à l\'horloge système', () => {
  const src = fs.readFileSync(new URL('../src/envol.js', import.meta.url), 'utf8');
  for (const mot of ['document', 'window', 'Date.now', 'performance', 'setTimeout', 'setInterval', 'Math.random']) assert.ok(!src.includes(mot), mot);
});
