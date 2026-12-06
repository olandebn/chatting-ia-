# Déploiement V6 — audit IA, mémoire par contact, « Pas payé »

Branche : `feat/ia-v6-release`. Rien n'est déployé tant que le propriétaire ne l'a pas autorisé, étape par étape.

## Vérifié avant déploiement

- 165 tests Deno (`functions/worker` + `functions/api`) : tous passent.
- `deno check` : worker, api et telegram-webhook compilent.
- Frontend : `node --check` sans erreur.
- Données de test 100 % synthétiques ; aucune conversation réelle dans le dépôt.

## Avant de déployer (décisions du propriétaire)

1. **Plafond quotidien d'appels IA.** Le correctif du journal d'usage rend `ai_daily_max_calls` (200 aujourd'hui) réellement effectif.
   Le 5 décembre, environ 600 réponses ont été envoyées en 7 heures : sans relèvement, l'IA s'arrêterait en milieu de journée.
2. **Prix NoTrack.** Vérifier le tarif réel sur le compte du fournisseur, puis renseigner `ai_price_per_mtok` (sinon le coût reste vide, les appels sont quand même comptés).
3. **Mention IA** (`ai_notice_enabled`, actuellement désactivée) : à réactiver.
4. **Médias** : seuls 4 médias, sans description ; à décrire et compléter.

## Ordre de déploiement

| # | Élément | Effet | Retour arrière |
|---|---------|-------|----------------|
| 1 | Migration `20261209090000_not_paid_ai_suspension.sql` | Colonnes `ai_suspended*`, statut `NOT_PAID`, RPC `suspend_ai_not_paid` (service_role), garde dans `schedule_reply` | Additive ; les anciennes fonctions ignorent les nouvelles colonnes |
| 2 | Edge function `worker` | Audit (promesses, appels, langue, journal d'usage), mémoire `contact_memory`, suspension Pas payé | Redéployer la v35 (`main:functions/worker`) |
| 3 | Edge function `api` | Reprise/suspension manuelle, catégorie, envoi manuel, refus d'envoyer un brouillon à un contact suspendu | Redéployer la v17 |
| 4 | Edge function `telegram-webhook` | Demande de reprise signalée au propriétaire (jamais de réactivation automatique) | Redéployer la v15 |
| 5 | Frontend (push sur `main` → GitHub Pages) | Filtre « Pas payé », fiche de reprise manuelle | `git revert` |

La migration doit précéder le worker : le worker appelle la RPC `suspend_ai_not_paid`.

## Contrôles après chaque étape

- Journaux de la fonction : aucune erreur au démarrage, inserts `ai_usage` acceptés.
- `conversation_actions` : actions `SUSPEND_AI` uniquement après un refus explicite.
- `contact_memory` : lignes créées sans numéro, e-mail ni texte libre.
- Aucun message envoyé à un vrai contact pendant les contrôles.
