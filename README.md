# Nami

Jeu sur rameur connecté (FTMS) : **La Poursuite**, un kraken qui chasse la barque, l'écart étant piloté par l'allure et la régularité du rameur ; **Le Chef de nage**, mode rythme (gate R1 : battement et jugement des coups) ; **L'Affrontement**, duel contre le kraken calé sur le programme HIIT ; **L'Envol**, un poisson volant dont la hauteur suit la puissance de chaque coup, à faire passer sous des arches.

Ce dépôt est la référence pour le code et les paramètres. La conception (`Nami-conception-v0_5.md`) et le manifeste des assets restent dans le projet Claude.

## Contenu

| Fichier | Rôle |
|---|---|
| `index.html` | Console de banc : connexion BLE (rameur + ceinture FC), décodage, caractérisation du flux, enregistrement / replay `nami-session-v1`, simulateur, **partie jouable** (moteur v0 + jauge analogique vectorielle). |
| `src/ftms.js` | Décodeur / encodeur FTMS Rower Data et Heart Rate, purs. |
| `src/moteur.js` | Moteur de la Poursuite v0 : objet `PRM`, programme HIIT, machine à états `attente → échauffement → rounds ⇄ dernière chance → coda → capture`, branches `échec` et `annule`, `retry`. Module pur, sans DOM ni horloge système. |
| `src/sons.js` | Maquettes sonores des 8 sons du §9 en synthèse Web Audio (la nappe est différée), mixeur branché sur les événements du moteur : tick à chaque coup, cœur piloté par la proximité (tempo) et la tendance (filtre), en phase avec le pouls de l'œil. |
| `src/rythme.js` | Le Chef de nage, gate R1 : battement imposé par la partition, calibration de latence (30 s), verdict par coup (net ≤ 150 ms, juste ≤ 250, large ≤ 400, raté, manqué), PLL sur les coups réels, nuance normal / fort (+25 % de la puissance de référence). Module pur. |
| `src/combat.js` | L'Affrontement : calibration VR et puissance, frappe = base × régularité à l'allure cible (plafonnée), fouet → esquive (+10 % sur 2 coups) → brèche (3 coups forts = critique ×3), étreinte (CV < 5 %), récups qui réparent la coque, coda 30 s. Script d'attaques fixe, `PRM_COMBAT`. Module pur. |
| `src/envol.js` | L'Envol : hauteur du rebond = puissance du coup ÷ (puissance de référence × pct³) − 1, arches toutes les 10 s (ouverture ±15 %), vent de face sur les efforts, kraken poursuivant invisible tant que l'allure est bonne (écart plafonné à 30 m), 3 vies. Parcours déterministe par graine. Module pur. |
| `src/harnais.js` | Replay d'une session dans le moteur en temps virtuel (10 Hz), replay du Chef de nage à l'instant exact des trames, sessions synthétiques (dont un rameur qui suit un battement, trames sur la grille de 195,3 ms). |
| `tests/` | Tests de non-régression sur la session de référence du 12/06/2026 (`node --test`). |

## Lancer

- Tests : `npm test` (Node 20 ou plus, aucune dépendance).
- Console : servir le dossier en HTTP (`python3 -m http.server 8000`, puis `http://localhost:8000/`), ou GitHub Pages. Web Bluetooth : Chrome/Edge sur ordinateur, Bluefy sur iPad. Les modules ES exigent un serveur : `file://` ne fonctionne pas.

## Jouer

1. Connecter le rameur (ou charger une session en Replay, ou lancer le simulateur).
2. « Démarrer la partie » : 90 s d'échauffement calibrent la VR, puis 4 rounds effort / récup, puis la coda.
3. Après un échec ou une capture, « Retry » garde la VR et repart à l'Effort 1.

Le replay accéléré accélère aussi l'horloge du jeu.

## L'Affrontement

« Démarrer le combat (10 min) » : 90 s d'échauffement calibrent la VR et la puissance, puis les 4 efforts et 4 récups du programme HIIT, puis 30 s de coda. L'enregistrement démarre tout seul ; « Exporter la session » à la fin. Les tests jouent six profils de rameurs synthétiques qui voient l'écran et réagissent aux annonces (`jouerCombat`, `PROFILS_COMBAT`).

## Le Chef de nage (gate R1)

1. Connecter le rameur, puis « Démarrer (3 min) » dans le panneau Le Chef de nage. L'enregistrement démarre tout seul.
2. Ramer un coup par battement, au tick (accent tous les 4 temps). 30 s de calibration à 22 coups/min, puis 75 s à 22 et 75 s à 26.
3. À la fin, le bilan par passage s'affiche ; « Exporter la session » donne le fichier qui fixera les fenêtres définitives.

Sans rameur : le simulateur, case « calé sur le battement » cochée, rame ~250 ms après chaque battement (bruit = irrégularité × 10 ms).

## Tester sans rameur

« Rame à la main » : chaque clic sur « Coup » (ou la barre d'espace) envoie un coup au décodeur, avec des trames FTMS à 5 Hz comme le vrai rameur. La durée d'appui règle la force (appui bref ≈ 75 % de puissance, ~0,45 s ≈ 100 %, 0,9 s ≈ 145 %), et le split du coup suit la puissance au cube. Le curseur règle l'allure de base. Après 5 s sans coup, la machine passe à l'arrêt. Tous les modes fonctionnent ainsi.

## Version autonome (sans serveur)

`npm run autonome` produit `dist/nami.html`, la console en un seul fichier (modules inlinés). Elle s'ouvre directement dans Chrome ou Edge (double-clic) et peut être déposée telle quelle sur n'importe quel hébergement HTTPS pour Bluefy.
