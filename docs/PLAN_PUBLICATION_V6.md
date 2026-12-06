# Relais IA V6 — plan final de publication

Source unique : commit `db06fbe` de `feat/ia-v6-release`. Chaque étape demande l'accord explicite du propriétaire.

## Déjà en production (6 décembre 2026)

| Élément | Version / valeur | Vérifié |
|---|---|---|
| Migration « Pas payé » | `20261209090000` | Colonnes, RPC réservée au serveur, garde `schedule_reply` |
| Worker | v37 (`db06fbe`), 00:24 UTC | Appels comptés et réservés, coût exact, 0 erreur, mémoire active |
| Tarif NoTrack | `0.15/0.5` | Coût enregistré = calcul attendu, 0 écart |
| Plafond d'appels | 1 500 / jour (UTC) | Simulation en transaction annulée : 1 495 + 20 simultanés → 5 acceptés, 15 refusés |
| Ventes Stars automatiques | Désactivées | Commandes existantes inchangées |

## Étapes restantes

| # | Étape | Contrôle après | Retour arrière |
|---|---|---|---|
| 1 | API v18 depuis `db06fbe` (inclut `worker/stars_db.ts`, `worker/nopay.ts` et leurs dépendances) | Tableau de bord chargé ; appel sans session → 401 ; aucune erreur dans les journaux | Redéployer `functions/api` de `main` (v17) |
| 2 | Webhook v16 depuis `db06fbe` | Messages entrants enregistrés ; réponses programmées ; aucune erreur | Redéployer `functions/telegram-webhook` de `main` (v15) |
| 3 | Frontend : pousser `feat/ia-v6-release`, ouvrir une PR vers `main`, relire, fusionner → GitHub Pages | Filtre « Pas payé », fiche de reprise, mots-clés médias, sans erreur console | Revert du merge |
| 4 | (Décision) Suspendre les 3 contacts ayant refusé avant V6 | Catégorie « Pas payé », IA suspendue, réactivation possible depuis la fiche | « Réactiver l'IA » depuis la fiche |
| 5 | (Propriétaire) Mention « créatrice virtuelle » dans les conditions Stars et les descriptions de liens | Affichée avant l'achat | Texte précédent |

Ordre : l'API avant le frontend, puisque le frontend appelle `chat_ai_resume`, `chat_ai_suspend`, `chat_set_category` et `send_manual`. L'étape 4 seulement après l'API, pour que la réactivation soit possible depuis le tableau de bord.

## Compatibilité vérifiée

- **Worker v37 avec l'API v17 et le webhook v15 actuels :** aucun contrat modifié. `schedule_reply` (base) et le worker bloquent déjà toute réponse aux contacts suspendus.
- **API v18 et webhook v16 :** compilent depuis un dossier de publication isolé, avec les mêmes fichiers worker que la v37.
- **Frontend :** appelle les nouvelles actions de l'API v18. La page Médias n'utilise que l'action `describe` existante de `media-catalog` v5.

## Formulation proposée (non appliquée)

Conditions d'achat Stars, affichées avant chaque achat :

> Contenus proposés par Elyna, créatrice virtuelle ; ses réponses sont assistées par une IA. Paiement en Telegram Stars, livraison dans cette conversation dès que le paiement est confirmé.

Description courte d'un lien de paiement :

> Contenu numérique d'une créatrice virtuelle.
