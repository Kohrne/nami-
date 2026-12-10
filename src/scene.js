/* Nami · scène de l'affût (PixiJS 8.23.0, global PIXI)

   Reconstruction du banc V4 (perdu) à partir du banc gate 1 du 5/07
   (code-recupere/nami-affut-ui-gate1) et du manifeste §1, §3.1, §4.
   La scène ne décide rien : elle lit l'état du moteur (moteur.etat()) et
   ses événements, et la phase du cœur (sons.phaseCoeur()) pour l'œil.

   Les détails que ni le manifeste ni le banc gate 1 ne fixent sont marqués
   [choix] ; tous sont réglables dans SCENE. */

export const SCENE = {
  cadre: { w: 2880, h: 1440 }, safe: 1920, barqueXpct: 0.72,
  // Couches et facteurs de base validés le 5/07 (manifeste §1).
  couches: [
    { cle: 'sky',   fichier: 'assets/img/layers/layer-01-sky.png',   facteur: 0.03 },
    { cle: 'far',   fichier: 'assets/img/layers/layer-02-far.png',   facteur: 0.01 },
    { cle: 'mid',   fichier: 'assets/img/layers/layer-03-mid.png',   facteur: 0.05 },
    { cle: 'water', fichier: 'assets/img/layers/layer-04-water.png', facteur: 0.40 },
  ],
  // [choix] coefficient(vitesse joueur) : px de cadre par mètre parcouru.
  // 70 px/m donne ~220 px/s à 3,1 m/s, la vitesse par défaut du banc gate 1.
  pxParMetre: 70,
  kraken: {
    dossier: 'assets/img/kraken/affut/',
    pivotX: 432, pivotY: 864,        // banc gate 1
    course: 1000,                    // px parcourus de proximité 0 à 1 (banc gate 1)
    hauteur: 0, taille: 1.00,        // calage validé 5/07
    fondu: 1.5,                      // s, apparition à la fin de la calibration [choix]
  },
  // Rig affût validé en banc (manifeste §3.1).
  rig: {
    souffleAmp: 0.03, souffleHz: 0.2,
    brasAmp: 30, brasHz: 0.15, brasBosses: 1.2, brasPhases: [0, 1.7], grilleBras: [6, 16],
    oeilEclat: [0.15, 0.90], oeilHz: [0.4, 2.5],
    ecumeAmp: 6, ecumeHz: 0.5, grilleEcume: [24, 6],
    seuilAlpha: 2,                   // pixels à alpha ≤ 2 ignorés pour le cadrage des maillages (audit)
  },
  // [choix] états sans pièces chargées : dérivés de l'affût.
  cabre: { monte: 0.06, echelle: 1.06, duree: 0.8 },         // télégraphie : le groupe se cabre
  furie: { secousse: 6, secousseHz: 9, brasAmp: 2.5, brasVitesse: 3 }, // coda
  barque: {
    dossier: 'assets/img/barque/',
    hauteur: 8, taille: 0.98,        // calage validé 5/07
    flottaisonVecteur: 1180,         // [choix] y de la barque vectorielle de secours : dans l'eau (y ≥ 996)
  },
};

const PIECES_KRAKEN = ['tentacule-1', 'tentacule-2', 'corps', 'oeil', 'ecume']; // fond → avant (§3.1)
const PIECES_BARQUE = ['coque', 'rameur', 'rame', 'ecume'];                     // fond → avant (§4)
const EMBER = 0xE08A3C, ECUME = 0xEDE4D3, TEAL = 0x2D6E8E, TEAL_VIF = 0x4A9BBF, INDIGO = 0x213A5C;

export async function chargerTextures(base = '', rapport = () => {}) {
  const t = {};
  const charger = async (cle, url) => {
    // Build autonome : les images sont embarquées dans la page (NAMI_ASSETS).
    const embarque = globalThis.NAMI_ASSETS?.[url];
    if (globalThis.NAMI_ASSETS && !embarque) { rapport(url, false); return; }
    try { t[cle] = await PIXI.Assets.load(embarque ? { src: embarque, format: 'png', loadParser: 'loadTextures' } : base + url); rapport(url, true); }
    catch (e) { rapport(url, false); }
  };
  for (const c of SCENE.couches) await charger('couche:' + c.cle, c.fichier);
  for (const p of PIECES_KRAKEN) await charger('kraken:' + p, `${SCENE.kraken.dossier}kraken-01-affut-${p}.png`);
  const nb = ['01', '02', '03', '04'];
  for (let i = 0; i < PIECES_BARQUE.length; i++) await charger('barque:' + PIECES_BARQUE[i], `${SCENE.barque.dossier}barque-${nb[i]}-${PIECES_BARQUE[i]}.png`);
  return t;
}

/* Boîte englobante des pixels visibles d'une pièce plein cadre. */
function boite(tex, seuil) {
  const res = tex.source.resource, w = tex.source.width, h = tex.source.height;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(res, 0, 0);
  const d = ctx.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (d[(y * w + x) * 4 + 3] > seuil) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return null;
  const k = SCENE.cadre.w / w;     // pièces plein cadre, éventuellement à une autre résolution
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, k };
}

/* Maillage-grille sur la boîte de la pièce (manifeste §8.6 : positions au repos mémorisées). */
function maillage(tex, grille, seuil) {
  const b = boite(tex, seuil);
  if (!b || !PIXI.MeshPlane) return null;
  const sous = new PIXI.Texture({ source: tex.source, frame: new PIXI.Rectangle(b.x, b.y, b.w, b.h) });
  const m = new PIXI.MeshPlane({ texture: sous, verticesX: grille[0], verticesY: grille[1] });
  m.position.set(b.x * b.k, b.y * b.k); m.scale.set(b.k);
  const buf = m.geometry.getAttribute('aPosition').buffer;
  return { m, buf, repos: Float32Array.from(buf.data), w: b.w, h: b.h, k: b.k, b };
}

export function creerScene(app, tex, { phaseCoeur = () => null } = {}) {
  const C = SCENE.cadre, SAFE_X0 = (C.w - SCENE.safe) / 2, BARQUE_X = SAFE_X0 + SCENE.barqueXpct * SCENE.safe;
  const R = SCENE.rig;
  const monde = new PIXI.Container(); app.stage.addChild(monde);
  const rapport = [];

  // Cadrage « contain » comme le banc gate 1 (le passage en « cover » attend ta validation).
  function cadrer() {
    const s = Math.min(app.renderer.width / C.w, app.renderer.height / C.h);
    monde.scale.set(s); monde.position.set((app.renderer.width - C.w * s) / 2, (app.renderer.height - C.h * s) / 2);
  }
  app.renderer.on('resize', cadrer);
  const masque = new PIXI.Graphics().rect(0, 0, C.w, C.h).fill(0xffffff); monde.addChild(masque); monde.mask = masque;

  /* ---------- couches ---------- */
  const couches = [];
  for (const c of SCENE.couches) {
    const t = tex['couche:' + c.cle];
    if (!t) continue;
    const s = new PIXI.TilingSprite({ texture: t, width: C.w, height: C.h });
    s.tileScale.set(C.h / t.height); s.facteur = c.facteur;
    monde.addChild(s); couches.push(s);
  }

  /* ---------- kraken (affût) ---------- */
  const K = SCENE.kraken;
  const kraken = new PIXI.Container(); kraken.pivot.set(K.pivotX, K.pivotY);
  const plein = t => { const s = new PIXI.Sprite(t); s.scale.set(C.w / t.width); return s; };
  const bras = [];
  ['tentacule-1', 'tentacule-2'].forEach((p, i) => {
    const t = tex['kraken:' + p]; if (!t) return;
    const mm = maillage(t, R.grilleBras, R.seuilAlpha);
    if (mm) { mm.phase = R.brasPhases[i]; bras.push(mm); kraken.addChild(mm.m); rapport.push(`${p} : maillage ${R.grilleBras.join('×')} sur ${mm.w}×${mm.h} px`); }
    else { kraken.addChild(plein(t)); rapport.push(`${p} : sprite fixe (MeshPlane indisponible)`); }
  });
  const souffle = new PIXI.Container(); kraken.addChild(souffle);   // corps + œil groupés
  let hauteurCorps = 560;
  if (tex['kraken:corps']) {
    souffle.addChild(plein(tex['kraken:corps']));
    const b = boite(tex['kraken:corps'], R.seuilAlpha); if (b) hauteurCorps = b.h * b.k;
  }
  let oeilEmber = null;
  if (tex['kraken:oeil']) {
    souffle.addChild(plein(tex['kraken:oeil']));
    oeilEmber = plein(tex['kraken:oeil']); oeilEmber.tint = EMBER; oeilEmber.blendMode = 'add'; oeilEmber.alpha = 0;
    souffle.addChild(oeilEmber);
  } else rapport.push('oeil absent : pas de pouls ember');
  let ecume = null;
  if (tex['kraken:ecume']) {
    ecume = maillage(tex['kraken:ecume'], R.grilleEcume, R.seuilAlpha);
    kraken.addChild(ecume ? ecume.m : plein(tex['kraken:ecume']));
  }
  kraken.alpha = 0;
  monde.addChild(kraken);

  /* ---------- barque ---------- */
  const B = SCENE.barque;
  const barque = new PIXI.Container();
  const piecesB = {};
  for (const p of PIECES_BARQUE) if (tex['barque:' + p]) { piecesB[p] = plein(tex['barque:' + p]); barque.addChild(piecesB[p]); }
  const enPieces = Object.keys(piecesB).length > 0;
  let rame = null, rameur = null, sillage = null, baseY;
  if (enPieces) {
    baseY = 864; barque.pivot.set(BARQUE_X, 864);
    // [choix] pivots de l'animation de coup : centre bas du buste, centre du buste pour la rame.
    for (const [p, ref] of [['rameur', 'rameur'], ['rame', 'rameur']]) {
      const s = piecesB[p], b = piecesB[ref] && boite(tex['barque:' + ref], R.seuilAlpha);
      if (s && b) { const px = (b.x + b.w / 2) * b.k, py = (b.y + (p === 'rameur' ? b.h : b.h / 2)) * b.k;
        s.pivot.set(px / s.scale.x, py / s.scale.y); s.position.set(px, py); }
    }
    rameur = piecesB.rameur; rame = piecesB.rame; sillage = piecesB.ecume;
    rapport.push('barque : pièces générées');
  } else {
    // Secours vectoriel (banc gate 1), posé dans l'eau.
    baseY = B.flottaisonVecteur;
    const W = 320, H = 96, coque = new PIXI.Graphics();
    coque.moveTo(-W / 2, 0).bezierCurveTo(-W / 2, H * 0.9, -W * 0.28, H, 0, H)
      .bezierCurveTo(W * 0.34, H, W / 2, H * 0.55, W * 0.6, 0).lineTo(-W / 2, 0).closePath().fill(INDIGO);
    coque.moveTo(-W / 2, 0).lineTo(W * 0.6, 0).stroke({ width: 5, color: ECUME, alpha: 0.9 });
    rameur = new PIXI.Graphics(); rameur.circle(-6, -46, 20).fill(TEAL); rameur.roundRect(-30, -30, 48, 46, 10).fill(TEAL);
    rameur.pivot.set(-6, 16); rameur.position.set(-6, 16);
    rame = new PIXI.Graphics(); rame.moveTo(0, 0).lineTo(114, 64).stroke({ width: 7, color: ECUME, alpha: 0.85 }); rame.ellipse(120, 68, 20, 9).fill(ECUME);
    rame.position.set(6, -34);
    sillage = new PIXI.Graphics();
    for (const [px, py, r] of [[-150, 6, 22], [-105, 12, 17], [-55, 3, 26], [0, 10, 20], [55, 4, 24], [110, 12, 18], [150, 6, 20]])
      sillage.circle(px, H * 0.9 + py, r).fill({ color: ECUME, alpha: 0.92 });
    barque.addChild(coque, rameur, rame, sillage);
    rapport.push('barque : vectoriel (pièces absentes)');
  }
  barque.scale.set(B.taille);
  monde.addChild(barque);

  /* ---------- surcouche danger + HUD vectoriel ---------- */
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 4;
  const g2 = cv.getContext('2d'), grad = g2.createLinearGradient(0, 0, 256, 0);
  grad.addColorStop(0, 'rgba(224,138,60,1)'); grad.addColorStop(1, 'rgba(224,138,60,0)');
  g2.fillStyle = grad; g2.fillRect(0, 0, 256, 4);
  const voile = new PIXI.Sprite(PIXI.Texture.from(cv)); voile.height = C.h; voile.alpha = 0;
  monde.addChild(voile);
  const hud = new PIXI.Graphics(); monde.addChild(hud);
  const bandeau = new PIXI.Text({ text: '', style: { fontFamily: 'system-ui, sans-serif', fontSize: 64, fontWeight: '600', fill: ECUME, align: 'center' } });
  bandeau.anchor.set(0.5, 0); bandeau.position.set(C.w / 2, 120); monde.addChild(bandeau);

  cadrer();

  /* ---------- horloge de coup (jumeaux rameur / rame / tick) ---------- */
  let tCoup = -10, periode = 2.5, tAnim = 0;
  function coup() {
    const ecart = tAnim - tCoup;
    if (ecart > 0.8 && ecart < 6) periode = ecart;   // période = intervalle entre les deux derniers coups
    tCoup = tAnim;
  }

  /* ---------- boucle ---------- */
  let temps = 0, bob = 0, apparu = 0, cabre = 0, ecartAff = null, vitesseAff = 0, contactT = null;
  function maj(j, dt) {
    temps += dt; tAnim += dt; bob += dt * 2;
    // vitesse affichée lissée (le split change une fois par coup) [choix τ = 1 s]
    vitesseAff += (j.vitesse - vitesseAff) * Math.min(1, dt / 1);
    for (const s of couches) s.tilePosition.x -= vitesseAff * SCENE.pxParMetre * s.facteur * dt;

    // kraken : présent dès l'apparition, placé par l'écart (fenêtre 30 m = course du banc gate 1)
    const enPoursuite = j.phase === 'round' || j.phase === 'derniereChance' || j.phase === 'coda';
    const fin = j.phase === 'echec' || j.phase === 'capture';
    apparu = (enPoursuite || fin) ? Math.min(1, apparu + dt / K.fondu) : Math.max(0, apparu - dt / K.fondu);
    kraken.alpha = apparu;
    if (j.ecart != null) ecartAff = ecartAff == null ? j.ecart : ecartAff + (j.ecart - ecartAff) * Math.min(1, dt * 4);
    const prox = ecartAff == null ? 0 : 1 - ecartAff / 30;        // > 30 m : le kraken recule hors du cadre
    if (fin && contactT == null) contactT = temps;
    if (!fin) contactT = null;
    const ruee = contactT != null ? Math.min(1, (temps - contactT) / 0.6) * 0.2 : 0;  // contact : le kraken se jette sur la barque
    const furie = j.phase === 'coda' || j.phase === 'capture';
    const sec = furie ? SCENE.furie.secousse * Math.sin(temps * 2 * Math.PI * SCENE.furie.secousseHz) : 0;
    cabre += ((j.telegraphie ? 1 : 0) - cabre) * Math.min(1, dt / SCENE.cabre.duree * 3);
    kraken.position.set(K.pivotX + K.course * (Math.min(1, prox) + ruee) + sec,
      K.pivotY + K.hauteur + Math.sin(bob * 0.9) * 6 - cabre * SCENE.cabre.monte * C.h);
    kraken.scale.set(K.taille * (1 + (SCENE.cabre.echelle - 1) * cabre));

    // souffle : translation verticale de corps + œil, 3 % de la hauteur du corps, 0,2 Hz
    souffle.y = Math.sin(temps * 2 * Math.PI * R.souffleHz) * R.souffleAmp * hauteurCorps;

    // bras : onde qui voyage de la racine (bas) vers la pointe, amplitude nulle à la racine
    const ampMul = furie ? SCENE.furie.brasAmp : 1, vitMul = furie ? SCENE.furie.brasVitesse : 1;
    for (const b of bras) {
      const d = b.buf.data, r = b.repos, amp = R.brasAmp * ampMul / b.k;   // amplitude en px de cadre
      for (let i = 0; i < d.length; i += 2) {
        const u = 1 - r[i + 1] / b.h;
        d[i] = r[i] + amp * u * Math.sin(2 * Math.PI * (R.brasHz * vitMul * temps - R.brasBosses * u) + b.phase);
      }
      b.buf.update();
    }
    // écume : frémissement vertical, onde horizontale + seconde onde plus rapide
    if (ecume) {
      const d = ecume.buf.data, r = ecume.repos, a = R.ecumeAmp / ecume.k;
      for (let i = 0; i < d.length; i += 2) {
        const x = r[i] / ecume.w;
        d[i + 1] = r[i + 1] + a * Math.sin(2 * Math.PI * (R.ecumeHz * temps - 1.5 * x))
          + a * 0.4 * Math.sin(2 * Math.PI * (1.3 * temps - 4 * x) + 1);
      }
      ecume.buf.update();
    }
    // œil : pouls ember, même proximité que le cœur, en phase avec ses battements
    if (oeilEmber) {
      const p = Math.max(0, Math.min(1, prox)), eclat = R.oeilEclat[0] + (R.oeilEclat[1] - R.oeilEclat[0]) * p;
      const ph = phaseCoeur(), hz = R.oeilHz[0] + (R.oeilHz[1] - R.oeilHz[0]) * p;
      oeilEmber.alpha = eclat * (ph == null ? 0.5 + 0.5 * Math.sin(temps * 2 * Math.PI * hz) : Math.exp(-4 * ph));
    }

    // barque : bob, coup de rame sur l'horloge de coup, sillage piloté par la vitesse
    barque.position.set(BARQUE_X, baseY + (enPieces ? B.hauteur : 0) + Math.sin(bob) * 7 + (fin ? Math.min(40, (temps - contactT) * 40) : 0));
    const phaseCoup = Math.min(1, (tAnim - tCoup) / periode), cyc = Math.sin(2 * Math.PI * phaseCoup) * (phaseCoup < 1 ? 1 : 0);
    if (rameur) rameur.rotation = -0.06 * cyc;
    if (rame) rame.rotation = 0.22 * cyc;
    const sp = Math.min(1, vitesseAff / 5);
    if (sillage) sillage.alpha = enPieces ? 0.55 + 0.45 * sp : 0.2 + 0.7 * sp;

    // voile ember depuis la gauche (proximité), jamais de rouge hors kraken
    const pv = enPoursuite || fin ? Math.max(0, Math.min(1, prox)) : 0;
    voile.width = C.w * (0.08 + 0.55 * pv); voile.alpha = pv > 0 ? 0.12 + 0.5 * pv : 0;

    // HUD : ligne de progression du programme + flèche gagner / perdre
    hud.clear();
    const x0 = SAFE_X0, x1 = SAFE_X0 + SCENE.safe, y = 70;
    hud.rect(x0, y - 4, x1 - x0, 8).fill({ color: INDIGO, alpha: 0.8 });
    hud.rect(x0, y - 4, (x1 - x0) * Math.min(1, j.progression), 8).fill({ color: ECUME, alpha: 0.9 });
    hud.circle(x0 + (x1 - x0) * Math.min(1, j.progression), y, 14).fill(ECUME);
    if (j.seuil != null && Math.abs(j.tendance) > 0.03) {
      const gagne = j.tendance > 0, k = Math.min(1, Math.abs(j.tendance) / 0.6), s = gagne ? 1 : -1;
      const cx = BARQUE_X, cy = baseY - 260;
      hud.poly([cx - 60 * s, cy - 16, cx + 20 * s, cy - 16, cx + 20 * s, cy - 38, cx + 70 * s, cy, cx + 20 * s, cy + 38, cx + 20 * s, cy + 16, cx - 60 * s, cy + 16])
        .fill({ color: gagne ? TEAL_VIF : EMBER, alpha: 0.45 + 0.55 * k });
    }
    const t = {
      attente: 'Connecte le rameur, puis « Démarrer »',
      echauffement: `Échauffement · ${Math.max(0, Math.ceil(90 - j.tPhase))} s`,
      derniereChance: 'Dernière chance',
      echec: 'Le kraken t\'a rattrapé',
      capture: `Programme complété · ${Math.round(j.tCoda)} s de coda`,
      annule: 'Run annulée : pas assez de coups',
    }[j.phase] || '';
    if (bandeau.text !== t) bandeau.text = t;
    bandeau.style.fill = (j.phase === 'derniereChance' || j.phase === 'echec' || j.phase === 'annule') ? EMBER : ECUME;
  }

  return { maj, coup, rapport, monde };
}
