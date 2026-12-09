/* Construit dist/nami.html : la console en un seul fichier, modules inlinés.
   Utile pour jouer sans serveur ni GitHub Pages (ouverture directe dans
   Chrome, ou dépôt sur n'importe quel hébergement HTTPS pour Bluefy).
   Usage : node scripts/autonome.mjs */
import fs from 'node:fs';
const lire = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const sansModule = src => src.replace(/^import .*$/gm, '').replace(/^export (const|function|let)/gm, '$1');
let html = lire('index.html');
const imports = /<script type="module">\n[\s\S]*?(?=\nconst \$ = )/;
if (!imports.test(html)) throw new Error('en-tête de module introuvable dans index.html');
html = html.replace(imports, () => '<script type="module">\n/* Build autonome : src/ftms.js, moteur.js, sons.js, rythme.js, combat.js et envol.js inlinés */\n'
  + sansModule(lire('src/ftms.js')) + '\n' + sansModule(lire('src/moteur.js')) + '\n' + sansModule(lire('src/sons.js')) + '\n' + sansModule(lire('src/rythme.js')) + '\n' + sansModule(lire('src/combat.js')) + '\n' + sansModule(lire('src/envol.js')) + '\n');
fs.mkdirSync(new URL('../dist/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../dist/nami.html', import.meta.url), html);
console.log('dist/nami.html', html.length, 'octets');
