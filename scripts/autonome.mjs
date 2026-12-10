/* Versions autonomes en un seul fichier, sans serveur ni GitHub Pages :
     dist/nami.html        console de banc (moteur, sons, jauge vectorielle)
     dist/nami-scene.html  scène de l'affût (PixiJS et images embarqués)
   Elles s'ouvrent par double-clic dans Chrome/Edge, ou se déposent telles
   quelles sur un hébergement HTTPS pour Bluefy.  Usage : npm run autonome */
import fs from 'node:fs';
const racine = new URL('../', import.meta.url);
const lire = f => fs.readFileSync(new URL(f, racine), 'utf8');
const sansModule = src => src.replace(/^import [\s\S]*?;$/gm, '').replace(/^export (const|function|let|async function)/gm, '$1');

function construire(page, modules, sortie, { pixi = false, images = [] } = {}) {
  let html = lire(page);
  const entete = /<script type="module">\n(\/\*[^\n]*\*\/\n)?(import [^\n]*\n)+/;
  if (!entete.test(html)) throw new Error('imports introuvables dans ' + page);
  const code = modules.map(m => `/* ---- ${m} ---- */\n` + sansModule(lire(m))).join('\n');
  let prelude = '';
  if (images.length) {
    const table = Object.fromEntries(images.map(f => [f, 'data:image/png;base64,' + fs.readFileSync(new URL(f, racine)).toString('base64')]));
    prelude = `<script>globalThis.NAMI_ASSETS = ${JSON.stringify(table)};</script>\n`;
  }
  html = html.replace(entete, () => prelude + '<script type="module">\n/* Build autonome : modules inlinés */\n' + code + '\n');
  if (pixi) html = html.replace('<script src="vendor/pixi-8.23.0.min.js"></script>',
    () => '<script>/* PixiJS 8.23.0 (MIT) */\n' + lire('vendor/pixi-8.23.0.min.js').replace(/<\/script/gi, '<\\/script') + '\n</script>');
  fs.mkdirSync(new URL('dist/', racine), { recursive: true });
  fs.writeFileSync(new URL(sortie, racine), html);
  console.log(sortie, (html.length / 1e6).toFixed(1), 'Mo');
}

const liste = d => fs.existsSync(new URL(d, racine)) ? fs.readdirSync(new URL(d, racine), { recursive: true })
  .filter(f => f.endsWith('.png')).map(f => d + f.replace(/\\/g, '/')) : [];

construire('index.html', ['src/ftms.js', 'src/moteur.js', 'src/sons.js'], 'dist/nami.html');
construire('scene.html', ['src/ftms.js', 'src/moteur.js', 'src/sons.js', 'src/sources.js', 'src/scene.js'], 'dist/nami-scene.html',
  { pixi: true, images: [...liste('assets/img/layers/'), ...liste('assets/img/kraken/affut/'), ...liste('assets/img/barque/')] });
