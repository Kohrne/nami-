/* L'Affrontement : moteur de combat (règles §11), profils synthétiques et replay. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { jouerCombat, PROFILS_COMBAT, politiqueProfil, rejouerCombat } from '../src/harnais.js';
import { creerCombat, SCRIPT_COMBAT, PRM_COMBAT } from '../src/combat.js';
import { PROGRAMME } from '../src/moteur.js';

const session = JSON.parse(fs.readFileSync(new URL('./fixtures/nami-session-2026-06-12-15-35-11.json', import.meta.url)));
const issue = evts => evts.find(e => ['victoire', 'defaite', 'fuite'].includes(e.type));
function profil(nom, n = 10) {
  return Array.from({ length: n }, (_, g) => {
    const r = jouerCombat({ politique: politiqueProfil(PROFILS_COMBAT[nom]), graine: (g + 1) * 7 });
    return { fin: issue(r.evenements), etat: r.etat, evts: r.evenements };
  });
}
const compte = (rs, type) => rs.filter(r => r.fin.type === type).length;
const med = a => [...a].sort((x, y) => x - y)[a.length >> 1];

test('script : ≥ 15 s entre attaques, aucune avant 10 s, tout tient dans l\'effort', () => {
  for (const seg of PROGRAMME.filter(s => s.type === 'effort')) {
    const at = SCRIPT_COMBAT[seg.nom];
    assert.ok(at && at.length, seg.nom);
    at.forEach((a, i) => {
      assert.ok(a.a >= 10, `${seg.nom} : attaque à ${a.a} s`);
      assert.ok(a.a + (a.duree ?? PRM_COMBAT.esquiveDelai) <= seg.duree, `${seg.nom} : déborde`);
      if (i) assert.ok(a.a - at[i - 1].a >= 15, `${seg.nom} : ${at[i - 1].a} → ${a.a}`);
      if (i && at[i - 1].duree) assert.ok(a.a - PRM_COMBAT.telegraphie >= at[i - 1].a + at[i - 1].duree, 'annonce pendant une étreinte');
    });
  }
  const n = t => Object.values(SCRIPT_COMBAT).flat().filter(a => a.type === t).length;
  assert.equal(n('fouet'), 6); assert.equal(n('etreinte'), 4);
});

test('assidu (suit le programme, régulier, répond aux attaques) : bat le kraken vers la fin de l\'Effort 4', () => {
  const rs = profil('assidu');
  assert.equal(compte(rs, 'victoire'), rs.length);
  const t = med(rs.map(r => r.fin.t));
  // Effort 4 : 450 à 540 s (échauffement 90 s compris), coda à 585 s
  assert.ok(t > 480 && t < 585, `victoire médiane à ${t} s`);
  assert.ok(rs.every(r => r.etat.coque >= 4));
});

test('passif (même allure, ne réagit pas) : encaisse les attaques, le kraken s\'enfuit', () => {
  const rs = profil('passif');
  assert.equal(compte(rs, 'victoire'), 0);
  assert.ok(med(rs.map(r => r.evts.filter(e => e.type === 'touche').length)) >= 5);
});

test('allure constante 100 % VR : défaite (le défaut de l\'audit ne paie plus)', () => {
  const rs = profil('constant');
  assert.equal(compte(rs, 'defaite'), rs.length);
  assert.ok(rs.every(r => r.etat.score < 50));
});

test('décrocheur (s\'arrête en récup) : le kraken récupère, pas de victoire', () => {
  const rs = profil('decrocheur');
  assert.equal(compte(rs, 'victoire'), 0);
  assert.ok(med(rs.map(r => r.etat.pv)) > 20);
});

test('force brute (112 % VR, irrégulier) : gagne plus tard et marque moins que l\'assidu', () => {
  const a = profil('assidu'), b = profil('brute');
  assert.ok(med(b.filter(r => r.fin.type === 'victoire').map(r => r.fin.t)) > med(a.map(r => r.fin.t)));
  assert.ok(med(b.map(r => r.etat.score)) < med(a.map(r => r.etat.score)));
  assert.ok(med(b.map(r => r.etat.regularite)) < med(a.map(r => r.etat.regularite)));
});

test('esquive : accélérer de +10 % sur 2 coups ouvre une brèche, 3 coups forts = critique', () => {
  const r = profil('assidu', 1)[0].evts;
  const fouets = r.filter(e => e.type === 'annonce' && e.attaque === 'fouet').length;
  assert.ok(fouets >= 5, `${fouets} fouets avant la victoire`);
  const esquives = r.filter(e => e.type === 'esquive').length;
  assert.ok(esquives >= fouets - 1, `${esquives} esquives / ${fouets} fouets (le dernier peut tomber après la victoire)`);
  assert.equal(r.filter(e => e.type === 'critique').length, esquives);
  assert.equal(r.filter(e => e.type === 'touche').length, 0);
});

test('récup : ramer dans la bande rend la coque, pas au-dessus', () => {
  const c = creerCombat({ prm: { echauffement: 20, calibrationIgnore: 0, calibrationMinCoups: 3 } });
  let n = 0;
  const coup = split => { c.trame({ strokeCount: ++n, instPace: split, instPower: 60, strokeRate: 20 }); };
  c.trame({ strokeCount: 0, instPace: 160, strokeRate: 20 }); c.demarrer();
  const ramer = (sec, split) => { for (let k = 0; k < sec * 10; k++) { if (k % 30 === 0) coup(split); else c.trame({ strokeCount: n, instPace: split, strokeRate: 20 }); c.tick(0.1); } };
  ramer(20.1, 160);                         // calibration : VR 160
  assert.equal(c.etat().phase, 'effort');
  ramer(60, 300);                           // effort 1 sous la cible : fouet → coque 4
  assert.equal(c.etat().coque, 4);
  assert.equal(c.etat().phase, 'recup');
  ramer(41, 210);                           // 76 % VR : dans la bande 70–80 % → +1 coque en 20 s
  assert.equal(c.etat().coque, 5);
  const c2 = c.evenements().filter(e => e.type === 'soin').length;
  assert.equal(c2, 1, 'coque plafonnée à 5');
});

test('replay de la session de référence : déterministe, défaite pendant la phase erratique', () => {
  const a = rejouerCombat(session), b = rejouerCombat(session);
  assert.deepEqual(a.evenements, b.evenements);
  const cal = a.evenements.find(e => e.type === 'calibration');
  assert.ok(Math.abs(cal.vr - 160) < 1, `VR ${cal.vr}`);
  const fin = issue(a.evenements);
  assert.equal(fin.type, 'defaite');
  console.log('  référence :', a.evenements.filter(e => !['coup', 'impact'].includes(e.type)).map(e => `${Math.round(e.t)} ${e.type}${e.cause ? ':' + e.cause : ''}${e.nom ? ':' + e.nom : ''}`).join(' · '));
});

test('module pur : aucune dépendance au DOM ni à l\'horloge système', () => {
  const src = fs.readFileSync(new URL('../src/combat.js', import.meta.url), 'utf8');
  for (const mot of ['document', 'window', 'Date.now', 'performance', 'setTimeout', 'setInterval']) assert.ok(!src.includes(mot), mot);
});
