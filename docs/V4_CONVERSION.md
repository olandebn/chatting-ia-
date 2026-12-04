# Relais IA V4 — Lot A (diagnostic + instrumentation) et début du Lot B

Branche `feat/v4-conversion`. **Rien n'est déployé en production** : la migration a seulement été testée dans une transaction annulée.

## 1. Diagnostic sur les données réelles (11 nov. → 4 déc. 2026)

| Mesure | Valeur |
|---|---|
| Discussions | 82 (80 avec des messages du contact) |
| Messages reçus / réponses IA envoyées | 2 951 / 1 649 |
| Contacts ayant demandé photo, vidéo ou contenu | 45 |
| Contacts ayant parlé de prix, lien ou paiement | 15, dont **13 sans aucune offre envoyée** |
| Aperçus gratuits envoyés | 22 |
| Offres (lien Dropp) envoyées | 5 |
| Paiements enregistrés (`payments`, ventes manuelles) | 0 |
| Réponses IA en échec | 220, dont **205 faute de crédit NoTrack** |
| Réponses envoyées le 3 et le 4 décembre | **1**. Les 90 autres ont échoué : l'IA est en panne. |

### Les trois causes principales

1. **Panne de l'IA non signalée.** Le crédit NoTrack est épuisé. Depuis le 3 décembre, plus aucun contact ne reçoit de réponse, y compris les plus intéressés. Aucune alerte n'était envoyée.
2. **Le parcours bloque les demandes d'achat explicites.**
   - Une offre n'est envoyée qu'après un aperçu, puis au moins 12 messages, puis une formule comme « encore une photo » dans les 4 derniers messages.
   - Si quelqu'un demande « c'est combien ? » avant l'aperçu, l'IA reçoit la consigne « ni URL ni prix ».
   - Toute réponse qui mentionne « payant » est remplacée par « Mdr tu es curieux toi 😄 » (3 % des réponses IA).
   - Résultat : 13 contacts sur 15 qui ont posé une question commerciale n'ont jamais reçu d'offre.
3. **Aucune mesure après l'envoi du lien.** Le paiement se fait hors de Telegram, sur Dropp.fans (nouveau compte, vérification d'âge, carte). Aucun clic ni paiement n'est enregistré : la table `payments` est vide. On ne peut donc pas savoir où les gens abandonnent. L'échelle 10/20/50 € dépend de paiements confirmés qui n'arrivent jamais : elle ne peut pas fonctionner.

Qualité des messages IA sur les 10 derniers jours : 80 % contiennent un emoji, 46 % se terminent par une question, 100 caractères en moyenne.

## 2. Ce qui a été implémenté

- `functions/worker/v4.ts` (pur, testé) :
  - **classificateur d'intentions** typé avec score de confiance (16 intentions) ; en cas de doute, il retombe sur la conversation normale ;
  - **décision d'offre** ;
  - **contrôle qualité** : emojis limités, tournures robotiques retirées, répétitions et quasi-doublons bloqués, pas de question à chaque message, longueur bornée ;
  - **catégorisation des erreurs IA**.
- `functions/worker/core.ts` (base = version déployée v23, synchronisée dans un commit séparé) :
  - les messages du contact reçus depuis la dernière réponse sont traités en un seul lot, avec une intention enregistrée ;
  - **offre sur demande explicite** (prix, lien, contenu privé) : liens Dropp actifs avec un prix valide, triés par prix, au plus une fois par 24 h. Bloquée après un refus (sauf nouvelle demande explicite), en cas d'indice de minorité ou en mode observation ;
  - le refus et la demande d'arrêt sont respectés immédiatement (`ai_stopped`) ;
  - problème de paiement, « j'ai payé » ou réclamation : alerte au propriétaire. Rien n'est débloqué sur simple déclaration ;
  - **alerte de panne IA** envoyée au propriétaire, au plus une fois toutes les 3 h ;
  - consignes de style plus naturelles et contrôle qualité après génération ;
  - journal de consommation dans `ai_usage` (tokens ; aucun coût inventé).
- `functions/go/index.ts` : lien d'offre suivi qui redirige vers Dropp.fans et compte les clics (au plus un par heure, robots d'aperçu exclus).
- `supabase/migrations/20261204120000_v4_conversion_funnel.sql` (non appliquée) : `funnel_events`, `tracked_links`, `track_link_click`, `get_conversion_funnel`, et 4 réglages dans `bot_settings`.
- `app.js`, `styles.css` : bloc « Tunnel de conversion » dans Statistiques, avec des alertes de diagnostic qui citent leur source.

## 3. Tests

- `deno test functions/worker/v4_test.ts` : 11/11.
- `deno check` du worker et de `go` : OK.
- Test à blanc de la migration sur la base réelle, dans une transaction annulée : création, déduplication des clics (2 clics → 1 événement), refus d'un lien non Dropp, refus d'un type d'événement inconnu, lecture du tunnel par le propriétaire. Vérifié ensuite : aucune table créée.

## 4. Pas encore fait (lots suivants)

- **Telegram Stars** : en Telegram Business, `sendPaidMedia` crédite le bot et non le compte, ce qui doit être vérifié avant de concevoir quoi que ce soit. Pour l'instant, le paiement reste sur Dropp.fans, sans confirmation automatique (pas d'API connue). Les ventes doivent être saisies dans le CRM.
- Moteur de relances (Phase 4), catalogue administrable avec historique, tests A/B, refonte de l'onglet Conversations, détection des consignes contradictoires.
- Attribution Instagram → Telegram : impossible à mesurer avec un compte Telegram Business.

## 5. Déploiement

État au 4 déc. 2026, 14:04 UTC : migration `v4_conversion_funnel` appliquée, `worker` v24 et `go` v1 déployés (vérifiés). Interface non publiée (branche non fusionnée).

1. Recharger le crédit NoTrack. C'est indépendant du code et c'est la priorité absolue.
2. Appliquer la migration `20261204120000_v4_conversion_funnel.sql`.
3. Déployer `worker` (avec `v4.ts`) puis `go` (verify_jwt = false).
4. Fusionner la branche pour publier l'interface sur GitHub Pages.
5. Retour arrière : redéployer le `core.ts` du commit `d72f71c` (v23). La migration est additive et peut rester en place.

## 6. À surveiller pendant les 7 premiers jours

- Réponses en échec par catégorie (cible : 0 `no_credit`).
- Demandes commerciales → offres présentées (et raisons des offres non présentées).
- Offres → liens ouverts.
- Liens ouverts → paiements saisis ou confirmés.
- Refus et demandes d'arrêt (un taux qui monte signale une offre trop insistante).
- Corrections qualité par type.
- Tokens consommés par jour.
