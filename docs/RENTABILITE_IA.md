# Relais IA V6 — Rentabilité des conversations

Branche : `feat/ai-commercial-budget`.

**État au 6 décembre 2026, 17 h 23 UTC (déployé avec ton accord, en simulation) :**
migration `contact_ai_budget` appliquée (mode `simulate`, 15 appels, 0,03 $, ×2, évocation désactivée) ;
worker **v43** et webhook **v19** déployés depuis `b7f840a` ; API **v22** déployée depuis `b7f840a` + le commit
`44fc879` (centre Qualité IA, déjà en production en v21 ; seul conflit : les imports de `api/index.ts`).
Retour arrière : worker v42, webhook v18, API v21 (les nouvelles colonnes peuvent rester, l'ancien code les ignore).
Le tableau de bord (réglages, rentabilité, filtre « À examiner ») est publié sur GitHub Pages (fusion de cette
branche dans `main`, avec ton accord, le 6 décembre 2026).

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

`deno test --allow-read --allow-env worker api` (depuis `functions/`) : **276 réussis, 0 échec**, dont 12 nouveaux
(`worker/profit_test.ts`) et 3 (`api/profit_test.ts`) : refus explicite, hésitation, question de prix,
contact intéressé, contact neutre (évocation unique), budget dépassé (actif / simulation / sans tarif), réponse de
sécurité jamais bloquée, achat confirmé, intervention humaine, suspension pendant l'envoi, réactivation,
aucune sollicitation après refus / arrêt / minorité. `deno check */index.ts` : OK.

## Déploiement (avec ton accord)

1. Migration `20261212090000_contact_ai_budget.sql` (additive ; mode `simulate` par défaut, évocation désactivée).
2. Fonctions `worker`, `api`, `telegram-webhook` (le worker lit les nouvelles colonnes : migration d'abord).
3. Tableau de bord (fusion dans `main`, GitHub Pages).
4. Pendant 7 jours : simulation. Puis, si les chiffres conviennent : mode actif et évocation unique.
