# Nami

Jeu sur rameur connecté (FTMS) : **La Poursuite**, un kraken qui chasse la barque, l'écart étant piloté par l'allure et la régularité du rameur.

Ce dépôt est la référence pour le code et les paramètres. La conception (`Nami-conception-v0_5.md`) et le manifeste des assets restent dans le projet Claude.

## Contenu

| Fichier | Rôle |
|---|---|
| `index.html` | Console de banc : connexion BLE (rameur + ceinture FC), décodage, caractérisation du flux, enregistrement / replay `nami-session-v1`, simulateur, **partie jouable** (moteur v0 + jauge analogique vectorielle). |
| `src/ftms.js` | Décodeur / encodeur FTMS Rower Data et Heart Rate, purs. |
| `src/moteur.js` | Moteur de la Poursuite v0 : objet `PRM`, programme HIIT, machine à états `attente → échauffement → rounds ⇄ dernière chance → coda → capture`, branches `échec` et `annule`, `retry`. Module pur, sans DOM ni horloge système. |
| `src/sons.js` | Maquettes sonores des 8 sons du §9 en synthèse Web Audio (la nappe est différée), mixeur branché sur les événements du moteur : tick à chaque coup, cœur piloté par la proximité (tempo) et la tendance (filtre), en phase avec le pouls de l'œil. |
| `scene.html`, `src/scene.js` | Scène de l'affût en PixiJS 8.23.0 (épinglé dans `vendor/`) : couches de parallaxe, rig du kraken (souffle, bras en `MeshPlane` 6 × 16, pouls de l'œil, frémissement de l'écume), barque, voile ember et HUD, pilotés par le moteur. |
| `src/sources.js` | Sources de trames : Web Bluetooth, replay, simulateur (interface unique `onTrame`). |
| `assets/img/` | Images aux noms du manifeste. |
| `src/harnais.js` | Replay d'une session dans le moteur en temps virtuel (10 Hz) et sessions synthétiques. |
| `tests/` | Tests de non-régression sur la session de référence du 12/06/2026 (`node --test`). |

## Lancer

- Tests : `npm test` (Node 20 ou plus, aucune dépendance).
- Console : servir le dossier en HTTP (`python3 -m http.server 8000`, puis `http://localhost:8000/`), ou GitHub Pages. Web Bluetooth : Chrome/Edge sur ordinateur, Bluefy sur iPad. Les modules ES exigent un serveur : `file://` ne fonctionne pas.

## Jouer

1. Connecter le rameur (ou charger une session en Replay, ou lancer le simulateur).
2. « Démarrer la partie » : 90 s d'échauffement calibrent la VR, puis 4 rounds effort / récup, puis la coda.
3. Après un échec ou une capture, « Retry » garde la VR et repart à l'Effort 1.

Le replay accéléré accélère aussi l'horloge du jeu.

## Version autonome (sans serveur)

`npm run autonome` produit `dist/nami.html` (console) et `dist/nami-scene.html` (scène, PixiJS et images embarqués), chacun en un seul fichier. Elle s'ouvre directement dans Chrome ou Edge (double-clic) et peut être déposée telle quelle sur n'importe quel hébergement HTTPS pour Bluefy.
