# Relais IA V6 — rapport de finalisation (6 décembre 2026, ~00:20 UTC)

Branche : `feat/ia-v6-release` (locale, non poussée). Aucune donnée de conversation dans ce document.

## A. Déployé et vérifié en production

| Élément | État | Preuve |
|---|---|---|
| Migration `20261209090000_not_paid_ai_suspension` | Appliquée | 5 colonnes `ai_suspended*` présentes ; RPC `suspend_ai_not_paid` exécutable par `service_role` uniquement (anon/authenticated : non) ; `schedule_reply` refuse les contacts suspendus ou arrêtés |
| Worker v36 (commit `5412951`) | En ligne depuis 00:02 UTC | 35 appels IA journalisés, 0 erreur SQL `ai_usage` (contre une erreur à chaque appel en v35) ; 34 réponses envoyées ; 1 affirmation non confirmée bloquée ; 0 contact suspendu |
| Plafond `ai_daily_max_calls` | 1 500 | Valeur relue en base. **Attention** : en v36 le comptage est tronqué à 1 000 lignes, donc ce plafond ne se déclencherait pas. Corrigé dans `ad4c541`, non déployé |
| Mémoire par contact | Active | 4 fiches écrites par la v36, une par contact, rattachées au bon compte, aucun numéro ni e-mail, aucun appel NoTrack supplémentaire |

Consommation réelle v36 : 35 appels, 144 893 tokens entrants, 756 sortants, aucun appel sans tokens.
Au tarif confirmé (0,15 / 0,50 USD par million) : environ 0,022 USD au total, 0,00063 USD par appel, soit environ 0,95 USD pour 1 500 appels.
Le coût enregistré reste 0 tant que `ai_price_per_mtok` n'est pas renseigné.

## B. Développé, testé, non déployé

Commit `ad4c541`, en plus des commits déjà livrés au worker v36.

- **Consommation NoTrack**
  - chaque appel réserve d'abord sa ligne `ai_usage`, puis prend un rang unique dans la journée ;
  - plus de comptage tronqué à 1 000 lignes, plus de dépassement par appels simultanés ;
  - tokens absents → ligne marquée `usage_missing`, tarif absent → `price_missing` : l'appel n'est jamais perdu ;
  - budget en dollars calculé sur toutes les lignes ;
  - comptage indisponible → réponse différée de 5 min, jamais de blocage général.
- **Compréhension** : « je l'attends », « j'attends toujours » ; « pas de photo », « sans photo », « pas besoin de selfie » ne sont plus des demandes ; « pourquoi tu m'envoies pas de photo ? » en reste une.
- **Actions inventées bloquées** : appel passé ou manqué, rappel, paiement « arrivé », pack ou commande livrés, « je suis une vraie personne ».
  Sur 1 427 messages IA réels des 3 derniers jours, ces nouvelles règles n'auraient coupé aucun message supplémentaire.
- **Transparence**
  - une question directe (« t'es une IA ? ») reçoit une réponse honnête et variée ;
  - la mention de l'offre n'apparaît qu'une fois par contact au lieu de chaque lien.
- **Médias** : mots-clés de description en un clic (selfie, miroir, de face, de dos, visage, tenue, lingerie, ambiance). Rien n'est pré-rempli.
- **API** (Pas payé) : réactiver ou suspendre l'IA, changer de catégorie, envoyer un message manuel. Un envoi manuel ne réactive jamais l'IA, et « ne plus contacter » ne peut pas être levé depuis le tableau de bord.
- **Webhook** : une demande de reprise est signalée au propriétaire, sans réactivation automatique.
- **Frontend** : filtre et fiche « Pas payé » (sur la refonte V6 déjà publiée), mots-clés médias.

Tests : 185 réussis, dont :
- 60 scénarios du laboratoire ;
- 12 tests de mémoire et 2 de mémoire longue ;
- 11 tests de consommation ;
- 13 tests « Pas payé » ;
- les tests Stars, de 1 à 10.

Les fichiers Stars (`stars.ts`, `stars_db.ts`, `commercial.ts`, `stars_settings.ts`) sont inchangés par rapport à `main`.

Mesure privée sur messages réels étiquetés :

| Mesure | Résultat |
|---|---|
| Demandes de photo reconnues | 58/61 |
| Faux positifs | 1/26 |
| « Je n'ai rien reçu » reconnus | 15/15 |

Ce sont des résultats de laboratoire, pas une preuve de fiabilité en production.

## C. Non réalisé, risques, décisions

1. **Tarif NoTrack non renseigné.** Il faut écrire `0.15/0.5` dans `ai_price_per_mtok`, ce qui demande ton accord. Le tarif n'a pas pu être vérifié directement sur le compte NoTrack ; le modèle journalisé est `notrack-uncensored`.
2. **Ventes Stars actives.** `stars_enabled = true` et 1 offre active : les réglages ont été modifiés à 00:10 UTC, pas par cette session. Aucune action Stars depuis. À confirmer.
3. **Mention IA désactivée** (`ai_notice_enabled = false`). Les réponses d'identité et la mention de l'offre restent actives.
4. **Médias.** Les 4 médias n'ont aucune description : une demande précise (miroir, de face…) reçoit honnêtement « pas disponible ».
5. **Contacts « ne plus contacter ».** L'IA répond encore s'ils réécrivent (sans offre ni relance ; aucun message spontané n'existe). Le silence total reste possible si tu le souhaites.
6. **CPU dépassé.** Environ 4 fois par heure, déjà présent en v35 ; la réponse concernée est reprise plus tard.
7. **Plafond d'appels.** Il reste une marge théorique d'un appel ou deux si deux réservations sont validées dans la même milliseconde. Une fonction SQL avec verrou supprimerait ce cas, mais demande une migration.
8. **Non faits** : page « Qualité IA », réponses fixes multilingues, reprise humaine après refus de contenu du fournisseur (déjà en place : handoff).
9. **Écran « Pas payé ».** Non testé dans le navigateur, faute d'API déployée.

## Plan de déploiement et retour arrière

| # | Action | Retour arrière |
|---|---|---|
| 1 | `ai_price_per_mtok = '0.15/0.5'` | Remettre `null` |
| 2 | Worker v37 depuis `ad4c541` | Redéployer `5412951` (v36) ou `main` (v35) |
| 3 | API depuis `ad4c541` (embarque `worker/stars_db.ts` et `worker/nopay.ts`) | Redéployer `functions/api` de `main` |
| 4 | Webhook depuis `ad4c541` | Redéployer `functions/telegram-webhook` de `main` |
| 5 | Pousser la branche, ouvrir une PR vers `main`, fusion → GitHub Pages | `git revert` du merge |

Les trois fonctions et le frontend proviennent du même commit, donc de la même version fonctionnelle.
