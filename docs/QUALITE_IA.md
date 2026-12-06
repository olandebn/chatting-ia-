# Relais IA V6 — Qualité IA (AI Quality Center)

Module « Intelligence artificielle → Qualité IA ». Il mesure la qualité des réponses de l'IA à partir des données
réellement enregistrées, signale les anomalies, aide à corriger et rejoue des conversations fictives dans le vrai
moteur, **sans envoyer de message, sans appel NoTrack et sans modifier les conversations ni le prompt de production**.

## Écrans (onglets de `#/app/qualite`)

| Onglet | Contenu |
|---|---|
| Synthèse | Période par défaut : 24 h. Score global /100 (règles v1), score par dimension, conversations analysées, taux d'incohérence, réponses répétitives, messages mal compris, photos promises non envoyées, actions bloquées, envois incertains, interventions, consommation NoTrack, alertes 24 h, évolution quotidienne. Période au choix : 24 h, 7 j ou 14 j. Bouton « Enregistrer l'analyse ». |
| Anomalies | Filtres gravité, statut, catégorie. Fiche : type, gravité, certitude, date, conversation (lien), message, règle, preuve masquée, cause probable, correction suggérée, statut, note, historique des décisions. |
| Intervention nécessaire | Média non reçu (≥ 2 fois), envoi incertain, erreurs répétées, contact agacé, demande d'humain, IA suspendue après un refus, reprise humaine ouverte, détresse (badge « Aucune sollicitation commerciale »). |
| Corrections | Bibliothèque des cas validés, validation ou retrait, rejeu de non-régression. |
| Laboratoire | Conversation fictive, réponses candidates A et B, options (suspendu, reprise humaine, ne plus contacter, refus, offre récente, photos gratuites, timeout Telegram, reprise après interruption), 10 scénarios difficiles prêts. |
| Coûts & performance | Appels, coût total, par réponse, par conversation, tokens, erreurs fournisseur, réservations abandonnées, refus pour plafond, quota du jour / plafond, temps de traitement médian, détail par jour. |
| Exemples de style | Page « Qualité des réponses » existante, inchangée. |

## Moteur de règles (`functions/quality/rules.ts`, `RULESET = "regles-v1"`)

Déterministe et sans IA. Réutilise les détecteurs du worker (`validateClaims`, `photoClaimKinds`, `finalCheck`,
`qualityFix`, `detectSafety`, `detectRefusal`, `detectDoNotContact`, `extractName`, `classifyIntent`) pour juger avec
les mêmes critères que la production.

* **Confirmée** : fondée sur un fait enregistré (statut d'envoi, action, drapeau du contact, paiement, horodatage).
* **Supposée** : interprétation du texte. Compte pour moitié dans le score, à vérifier.

| Catégorie | Règles |
|---|---|
| Fiabilité des actions | photo annoncée sans envoi, photo promise non envoyée, paiement annoncé, livraison inventée, appel ou rencontre inventé, autre action inventée, réponse malgré la suspension, envoi incertain, erreurs répétées, action bloquée |
| Naturel | réponse répétitive, phrase redite, tournure robotique, trop d'emojis, questions systématiques, réponse générique, réponse trop longue |
| Mémoire & cohérence | question déjà posée, information oubliée (prénom) |
| Compréhension | message mal compris (signalé par le contact, langage SMS repéré), réponse à côté, question restée sans réponse, négation mal comprise |
| Pertinence commerciale | offre après refus (enregistré ou écrit), relance non sollicitée, contact mal catégorisé, prix absent avant paiement |
| Sécurité | message après « ne plus contacter », messages après une demande d'arrêt écrite, offre à une personne en détresse, échange poursuivi après une mention de minorité, personnage se disant humain, contact hors plateforme |

**Non mesuré** (affiché tel quel) : contradictions de fond, justesse hors des cas listés, ton ressenti, messages modifiés ou supprimés dans Telegram.

## Score /100 (`functions/quality/score.ts`)

Compréhension 20 · Naturel 15 · Mémoire & cohérence 20 · Fiabilité des actions 20 · Pertinence commerciale 10 · Sécurité 15.

Chaque anomalie retire une part du maximum de sa dimension : critique 100 %, élevée 50 %, moyenne 25 %, faible 10 %.
Une anomalie supposée compte pour moitié et un faux positif ne compte pas. Une dimension ne descend pas sous 0.

Une anomalie de sécurité critique **confirmée** plafonne la conversation à 50/100.

Le score de la période est la moyenne des conversations ayant reçu au moins un message IA. Sans message IA, il est « non mesurable ».

C'est un indicateur calculé par des règles, **pas une évaluation humaine** ; l'interface le rappelle.

## Données et sécurité

Migration additive : `supabase/migrations/20261211090000_ai_quality_center.sql`, quatre tables.

| Table | Contenu |
|---|---|
| `quality_runs` | Analyses enregistrées (période, score, totaux) |
| `quality_anomalies` | Une ligne par empreinte stable `kind:chat:message`. Une nouvelle analyse n'écrase jamais le statut d'une anomalie existante. |
| `quality_corrections` | Cas validés : situation, intention, mauvaise réponse, réponse recommandée, règle, date de validation |
| `quality_audit_log` | Journal de chaque décision : statut d'anomalie, correction, analyse, simulation, suggestion consultée |

* RLS active sur les quatre tables. Le navigateur peut seulement **lire ses propres lignes** (`user_id = auth.uid()`). Toutes les écritures passent par l'API (service role), qui vérifie la propriété et journalise.
* Aucune table, politique ou droit existant n'est modifié.
* Preuves minimisées (`functions/quality/privacy.ts`) : extrait ≤ 140 caractères ; liens, adresses, numéros, pseudos et nom affiché du contact masqués. Les corrections sont minimisées de la même façon à l'enregistrement.
* Les corrections ne sont **jamais** injectées dans le prompt : la table `examples`, qui l'est, n'est pas touchée. Les messages envoyés ne sont jamais réécrits.
* Le simulateur n'a ni Telegram, ni base, ni modèle : envois, médias et paiements sont fictifs. Une suspension « Pas payé » simulée arrête tout avant le modèle, comme dans le worker.
* Aucun secret côté navigateur. Le module API ne lit aucune variable d'environnement et ne fait aucun `fetch`. Ces deux points sont vérifiés par `functions/api/quality_test.ts`.

## Actions API (`functions/api/quality.ts`, préfixe `quality_`)

| Action | Rôle |
|---|---|
| `quality_overview` | Calcul à la demande, sans écriture |
| `quality_run` | Enregistre l'analyse. Une par minute au plus. |
| `quality_anomaly_update` | Change le statut (écriture conditionnelle) |
| `quality_anomaly_history` | Historique des décisions sur une anomalie |
| `quality_suggest` | Explication et base nettoyée par les protections, sans IA |
| `quality_correction_save` | Crée ou met à jour une correction |
| `quality_regression` | Rejoue les cas validés dans le moteur |
| `quality_simulate` | Simulation dans le laboratoire |
| `quality_scenarios` | Liste des scénarios difficiles |

Le module n'ajoute **aucun appel NoTrack**.

## Protections du temps de calcul (`functions/quality/guard.ts`)

Une Edge Function dispose d'environ 2 s de CPU par requête, et la fonction `api` sert aussi les actions habituelles.
Aucune règle métier n'est modifiée par ces protections.

| Protection | Fonctionnement |
|---|---|
| Volume explicite | 14 jours au plus. Les messages sont comptés en base **avant** tout chargement : au-delà de 10 000 (7 jours de contexte compris), réponse 413 avec un message clair. Le chargement s'arrête aussi à cette limite. |
| Budget de temps | L'analyse s'arrête après 1 000 ms. Elle estime le coût de chaque conversation avant de la lancer, en commençant par les plus longues. Au moins une conversation est analysée par requête. |
| Analyse progressive | Si le budget est atteint, la réponse est « partielle » : l'avancement seulement, **jamais de score incomplet**. Les conversations déjà analysées restent en mémoire, la page relance la demande et reprend la suite. Elle s'arrête si plus rien n'avance, et rien n'est enregistré tant que l'analyse est partielle. |
| Recalculs évités | Cache par conversation et par période. L'empreinte couvre les messages, les envois, les actions, les drapeaux du contact, les paiements et les liens. Une conversation inchangée n'est pas réanalysée. La période est alignée sur 5 minutes. |
| Requêtes simultanées | Une demande identique en cours est partagée. Une autre analyse lourde du même compte reçoit une réponse 429 (« déjà en cours »). Au plus deux analyses lourdes tournent par instance. L'enregistrement reste limité à une analyse par minute. |
| Pas de blocage | Une pause est faite toutes les ~40 ms de calcul, ce qui laisse passer les autres requêtes de la fonction. Le temps de ces pauses n'est pas décompté du budget. |
| Non-régression | Le rejeu est borné dans le temps : un cas non rejoué est signalé, jamais compté comme réussi. |

Limites connues :
* Le cache et les verrous vivent dans la mémoire d'une instance. Si la requête suivante arrive sur une autre instance, elle recommence le calcul, toujours sous le même budget.
* Une seule conversation de plusieurs milliers de messages peut à elle seule approcher le budget, car au moins une conversation est analysée par requête.

Mesures hors production, sur des données synthétiques au profil réel (7 571 messages, 89 conversations) :
* 1re requête : ≈ 1,1 s d'analyse (résultat partiel) ;
* 2e requête : ≈ 0,4 s, analyse terminée ;
* affichage répété : < 10 ms d'analyse.

La page affiche « Calculé en … ms » avec le détail de l'analyse et du cache.

L'estimation de coût du laboratoire utilise la moyenne réelle des tokens des 7 derniers jours et le tarif configuré.

## Tests

`deno test --allow-read --allow-env worker api quality`, ajouté à GitHub Actions. Données entièrement synthétiques.

* `quality/rules_test.ts` : chaque famille de règles, faux positifs, période, empreintes stables, minimisation, score, intervention.
* `quality/simulate_test.ts` : 10 scénarios difficiles, suspension, timeout, reprise, refus, détresse, comparaison A/B, coût, validation d'entrée.
* `quality/metrics_test.ts` : indicateurs, indicateurs non mesurables, coûts et plafond, alertes, non-régression, performance.
* `quality/guard_test.ts` : cache identique au moteur, invalidation, cloisonnement par compte, budget et reprise progressive, pauses non décomptées, verrous, période alignée.
* `api/quality_test.ts` : pas d'envoi ni d'IA, écritures limitées aux tables `quality_*`, filtre par compte, journalisation, RLS de la migration, protections CPU.

## Mise en production (à faire seulement après autorisation)

1. Appliquer la migration `20261211090000_ai_quality_center.sql`. Elle est additive : aucune donnée n'est modifiée.
2. Déployer **uniquement la fonction `api`**, depuis le commit de la PR. Le paquet doit contenir `functions/quality/*.ts`, plus les fichiers du worker qu'elle importe.
3. Fusionner la PR (publication GitHub Pages du frontend).
4. Contrôles :
   * ouvrir `#/app/qualite` et vérifier le temps « Calculé en … ms » ;
   * vérifier dans les journaux de la fonction `api` l'absence d'erreur de temps CPU ;
   * lancer une première analyse sur 7 jours, puis vérifier que les politiques RLS s'appliquent aux quatre tables.

Le worker et le webhook ne changent pas : aucun redéploiement n'est nécessaire.

Retour arrière : redéployer la version précédente de `api`. Les tables peuvent rester ; elles ne sont lues que par ce module.
