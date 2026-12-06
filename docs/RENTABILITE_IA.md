# Relais IA V6 — Rentabilité des conversations

Branche : `feat/ai-commercial-budget`.

**État au 6 décembre 2026, 18 h 05 UTC (déployé avec ton accord, en simulation) :**
worker **v44**, webhook **v20**, API **v23** déployés depuis `main` (`d6f13fd`, PR #9) ; l'API contient aussi le centre
Qualité IA tel qu'il était en production (`44fc879`, sans les protections CPU `167ef71`). Code déployé vérifié fichier par
fichier contre `main`. Migrations appliquées : `contact_ai_budget` (mode `simulate`) et `event_kinds` (types d'événements
`budget_would_suspend`, `soft_offer_attempt`, `ai_suspended_budget`, `ai_suspended_not_paid`, `resume_requested`,
`ai_resumed`, `ai_resumed_purchase` : jusque-là refusés, la simulation n'enregistrait rien avant 18 h 03 UTC).
Retour arrière : worker v43, webhook v19, API v22. Tableau de bord publié sur GitHub Pages.

Le passage en mode actif exige une confirmation explicite côté serveur (`confirm_active`), en plus de la fenêtre de
confirmation et du droit administrateur ; le navigateur n'a aucun droit d'écriture sur ces réglages.

## Durcissement (après validation de la stratégie)

Paramètres validés : évocation vers 6 messages (si le contexte s'y prête, désactivée tant que tu ne l'actives pas),
15 appels sans intérêt clair, 30 pour un contact réellement intéressé, 0,03 $ (0,06 $ si intérêt), refus explicite →
« Pas payé », plafond atteint sans refus → « À examiner » (catégorie inchangée). **Mode par défaut : simulation.**

| Point vérifié | Constat | Correction |
|---|---|---|
| Appels simultanés | Une seule réponse ouverte par discussion (index unique), mais le budget ne comptait que les appels terminés : une réponse reprise après expiration pouvait tourner en parallèle. | En mode actif, chaque réservation d'appel re-vérifie le plafond du contact par **rang** (appels réussis + réservations en cours, depuis la réactivation). À la limite, un seul tour passe ; l'autre place le contact « À examiner » sans appel facturé. Comptage impossible : réponse différée, jamais d'appel. |
| Statut « Intéressé » | **Défaut trouvé** : un contact au statut Intéressé / Offre présentée échappait toujours au budget (la limite de 30 ne s'appliquait jamais). | Seul un intérêt exprimé **dans le message en cours** (prix, achat, paiement) passe outre ; le statut élargit la limite (×2), il ne la supprime pas. |
| Offre réelle | Intention d'achat claire → l'offre du catalogue part telle quelle (prix compris), sans appel IA, même budget épuisé. Catalogue vide → aucun prix ni média inventé. | Tests ajoutés. |
| Après achat | Aucune limite pour un client confirmé (paiement, commande Stars payée, vente saisie). Mais un contact déjà « À examiner » qui achetait restait suspendu. | Le webhook lève la suspension **budget** dès qu'un achat confirmé existe (nouveau budget, propriétaire prévenu). Jamais pour « Pas payé », une suspension manuelle ou « ne plus contacter ». |
| Statistiques | Ventes confirmées uniquement ; commandes offertes, annulées, remboursées exclues ; devises séparées, Stars non convertis ; marge seulement sur un CA en $. | Paiement sans devise : « DEVISE INCONNUE » (plus « ? »), jamais converti. |

Une réponse peut encore faire jusqu'à deux appels de correction (répétition, affirmation non prouvée) après le premier :
ils comptent ensuite dans le total, donc un contact peut dépasser la limite de 2 appels au plus sur son dernier tour.

### Simulation sur tout l'historique disponible (4 déc. 17 h → 6 déc. 17 h 50 UTC)

20 contacts avec appels IA, 1 129 appels, 0,688 $. Aucun acheteur sur la période. Limite ×2 pour les contacts au statut
Intéressé / Offre présentée ; filet 0,03 $ (0,06 $).

| Appels max sans intérêt | Contacts « À examiner » | Appels évités | Coût évité | Dont intérêt exprimé après le seuil | Dont statut Intéressé |
|---|---|---|---|---|---|
| 10 | 10 | 953 | 0,599 $ | 2 | 2 |
| **15 (retenu)** | **9** | **897** | **0,568 $** | **2** | **2** |
| 20 | 8 | 845 | 0,538 $ | 2 | 2 |
| 30 | 6 | 753 | 0,479 $ | 2 | 2 |

Faux positifs possibles : avec 15, **2 des 9 contacts** ont manifesté un intérêt (prix, achat, offre) **après** le moment où
ils auraient été suspendus. Avec la nouvelle règle, un message montrant cet intérêt passe quand même et reçoit l'offre réelle ;
mais l'IA ne relance pas d'elle-même entre-temps, et un contact « À examiner » ne reçoit plus de réponse ordinaire.
**L'effet sur les ventes reste inconnu** : aucune vente confirmée sur la période, et la simulation ne peut pas savoir ce que
ces conversations auraient rapporté. Aucun des trois contacts « Pas payé » n'atteint le seuil.

## Ce qui change

| Besoin | Réalisation | Où |
|---|---|---|
| Qualification rapide | `qualifyCommercial` : client, ne plus contacter, refus, intéressé, question de prix, difficulté de paiement, hésitation, neutre. Ne pas avoir acheté n'est jamais un refus. | `functions/worker/profit.ts` |
| Refus de paiement | Détecteur « Pas payé » étendu : « je paie pas », « j'ai pas envie d'acheter », « je veux rien payer », « je suis là juste pour parler », « c'est gratuit ou rien », « je n'achèterai pas » (+ écritures SMS). « Pas les moyens », « je sais pas trop », « pas maintenant », « c'est combien ? » ne suspendent jamais. | `functions/worker/nopay.ts` |
| Offre plus tôt | Intérêt clair (prix, achat) : l'offre exacte part comme avant, sans appel IA. Discussion ordinaire : **une seule** phrase évoquant les contenus payants, sans prix ni lien, après N messages du contact (réglable, désactivée par défaut). Jamais après un refus, une demande d'arrêt, un achat, un indice de minorité, une situation sensible, une demande de média ou une offre déjà présentée. | `engine.ts` (`softOffer`), `profit.ts` |
| Budget par contact | Appels IA et coût cumulés par contact depuis la dernière réactivation (`ai_usage`). Limites multipliées si intérêt exprimé (statut Intéressé / Offre présentée). Aucune limite pour un client ayant payé. Contrôlé **juste avant l'appel au modèle** : les réponses sans modèle (sécurité, refus, offre exacte) ne sont jamais bloquées. | `core.ts` (`loadProfit`), `engine.ts` |
| « À examiner » | Budget atteint en mode actif : IA suspendue (`ai_suspended`, origine `budget`), réponses en file annulées, propriétaire prévenu. **La catégorie commerciale ne change pas** : jamais « Pas payé » sans refus explicite. Filtre « À examiner » dans Conversations. La réactivation ouvre un nouveau budget. | migration, `core.ts`, `api/index.ts`, `pages/conversations.js` |
| Simulation | Mode par défaut après migration : on journalise `budget_would_suspend`, rien ne change pour les contacts. | `bot_settings.contact_budget_mode` |
| Contrôles avant appel | Existants conservés (suspension, ne plus contacter, plafond quotidien 1 500, génération en cours, message déjà traité, réponse manuelle, aucun message entrant) + budget par contact. Aucun appel IA supplémentaire pour décider. | `core.ts`, `engine.ts` |
| Statistiques | Conversations, coût IA total et par contact, contacts avec offre / intéressés, refus, suspendus pour budget (réels et en simulation), ventes confirmées, CA confirmé (par devise ; Stars non convertis), coût par vente, marge après coût IA (seulement pour un CA en $). Ventes saisies à la main montrées à part, exclues. | `api/profit.ts`, Configuration IA › Consommation |
| Réglages admin | Mode, appels max, $ max, multiplicateur d'intérêt, évocation unique et son seuil. Écriture par l'API (administrateurs), aucun droit navigateur ajouté. | `pages/ai.js`, action `profit_settings_save` |

Les trois contacts « Pas payé » existants ne sont pas touchés. Les ventes Stars restent désactivées.

## Mesures réelles (lecture seule, base de production)

Période disponible dans `ai_usage` : **4 déc. 17 h → 6 déc. 17 h (≈ 2 jours)**, 18 contacts avec appels IA,
1 113 appels, **0,679 $** au total. Tarif configuré : 0,15 $ / 0,50 $ par million de tokens (entrée / sortie).

- ≈ 4 150 tokens d'entrée et 17 de sortie par appel → **≈ 0,00061 $ par appel** (l'entrée fait ~99 % du coût).
- Médiane : 17,5 appels par contact ; 90ᵉ centile : 167 ; maximum : 344.
- Aucune vente confirmée sur la période (une seule commande Stars, annulée).

### Simulation rétrospective des seuils (intérêt ×2, aucun client à exempter dans les données)

| Appels max sans achat | Contacts suspendus (sur 18) | Appels évités | Coût évité |
|---|---|---|---|
| 10 | 10 | 943 (85 %) | 0,578 $ |
| **15** | **9** | **887 (80 %)** | **0,544 $** |
| 20 | 8 | 835 (75 %) | 0,512 $ |
| 30 | 6 | 743 (67 %) | 0,455 $ |
| 50 | 6 | 583 (52 %) | 0,358 $ |

Évocation unique à 6 messages : 58 contacts sur 98 auraient été éligibles (≥ 6 messages, aucune offre, pas de refus).

## Seuils proposés

| Réglage | Proposition | Commentaire |
|---|---|---|
| Première évocation | **6 messages** (dans ta fourchette 5–8) | Une seule fois, sans prix ni lien. |
| Appels IA max sans achat | **15** | Ton choix. ≈ 0,009 $ par contact. |
| Budget $ par contact | **0,03 $** | Filet de sécurité : au tarif actuel il correspond à ~49 appels, donc la limite de 15 appels se déclenche avant. Il ne servira que si le prompt grossit ou si le tarif change. |
| Multiplicateur si intérêt | **2** (30 appels) | Évite de couper un contact qui a demandé un prix. |
| Après refus clair | **Arrêt IA** (« Pas payé ») | Déjà en production. |
| Mode | **Simulation 7 jours, puis actif** | Lis « en simulation » dans Consommation avant d'activer. |

## Limites des estimations

- Deux jours de données et 18 contacts : les pourcentages sont indicatifs, pas des prévisions.
- La simulation suppose que la conversation se serait arrêtée au seuil ; elle ne mesure pas les ventes perdues
  (aucune vente confirmée sur la période, donc l'effet sur le chiffre d'affaires est **inconnu**).
- Les tokens de sortie déclarés par le fournisseur (17 en moyenne) semblent bas : s'ils sont sous-déclarés,
  le coût réel est un peu plus élevé, mais l'entrée reste dominante.
- Le détecteur de refus est déterministe (expressions + contexte) : des formulations inédites peuvent passer
  inaperçues ; en cas de doute, il ne suspend pas.
- L'évocation unique dépend du modèle : la consigne est donnée une fois ; si le modèle ne la suit pas, elle
  n'est pas retentée (événement `soft_offer_attempt` avec `mentioned: false`).

## Tests

`deno test --allow-read --allow-env worker api` (depuis `functions/`) : **283 réussis, 0 échec**, dont 12 + 6 nouveaux
(`worker/profit_test.ts`, `worker/profit_hardening_test.ts`) et 4 (`api/profit_test.ts`) : refus explicite, hésitation, question de prix,
contact intéressé, contact neutre (évocation unique), budget dépassé (actif / simulation / sans tarif), réponse de
sécurité jamais bloquée, achat confirmé, intervention humaine, suspension pendant l'envoi, réactivation,
aucune sollicitation après refus / arrêt / minorité. `deno check */index.ts` : OK.

## Déploiement (avec ton accord)

1. Migration `20261212090000_contact_ai_budget.sql` (additive ; mode `simulate` par défaut, évocation désactivée).
2. Fonctions `worker`, `api`, `telegram-webhook` (le worker lit les nouvelles colonnes : migration d'abord).
3. Tableau de bord (fusion dans `main`, GitHub Pages).
4. Pendant 7 jours : simulation. Puis, si les chiffres conviennent : mode actif et évocation unique.
