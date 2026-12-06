# Déploiement — fiabilité des envois Telegram

Branche `fix/telegram-unconfirmed`. **Rien n'est déployé sans autorisation explicite.**
Aucun secret dans ce document : les commandes utilisent la session CLI déjà connectée.

Versions en production avant le déploiement : worker **v39** (commit `57018df`), API **v18**, webhook **v16**.
État au 6 décembre 2026, 02:18 UTC : migration appliquée ; worker **v41**, webhook **v17** et API **v19** déployés depuis le commit `53d95b4` ; tableau de bord publié à la fusion dans `main` (GitHub Pages).
Retour arrière immédiat possible : worker v39 ou v40, webhook v16, API v18.

## Principe

- La migration est **additive** : elle élargit la liste des statuts autorisés et ajoute deux index.
- L'ancien code reste compatible avec elle : il n'écrit jamais les nouveaux statuts.
- Le nouveau code **exige** la migration : sans elle, le passage en `sending` est refusé et aucun envoi ne part.
- D'où l'ordre : la migration d'abord, le code ensuite.

## Ordre et contrôles

### 0. Avant de commencer

- La PR est fusionnée, le CI est vert sur `main`, et aucun envoi n'est en cours :
  `select count(*) from replies where status = 'generating'` doit être bas ou nul.
- Instantané à noter :
  - nombre de réponses par statut ;
  - les 3 contacts « Pas payé » (`ai_suspended`) ;
  - `stars_enabled = false` ;
  - le plafond NoTrack.

### 1. Migration SQL — `supabase/migrations/20261210090000_send_states.sql`

- **Pré-requis :** aucun.
- **Testée** dans une transaction forcée à l'annulation sur la base de production :
  - mêmes lignes et mêmes comptes par statut ;
  - RLS et politiques identiques (35) ;
  - nouveaux statuts acceptés, statut inconnu refusé ;
  - idempotente (exécutée deux fois) ;
  - `claim_due_replies` ne reprend ni `sending` ni `unconfirmed`.
- **Contrôle après :** la contrainte `replies_status_check` contient `sending` et `unconfirmed`, et les deux index existent.
- **Compatibilité :** le worker v39, l'API v18 et le webhook v16 fonctionnent sans changement (ils n'utilisent que des statuts déjà autorisés).

### 2. Worker

- **Pré-requis :** étape 1 faite.
- **Contrôle après 10 à 15 minutes de trafic réel :**
  - des réponses `sent` existent ;
  - 0 `sending` de plus de 2 minutes ;
  - 0 « CPU Time exceeded » ;
  - les coûts NoTrack correspondent aux tokens ;
  - les contacts « Pas payé » n'ont reçu aucun message de l'IA.
- **Compatibilité :** avec le webhook v16, un message du propriétaire n'annule plus les réponses « generating ». Le nouveau worker vérifie l'intervention juste avant l'envoi, donc la protection est active dès cette étape.

### 3. Webhook

- **Pré-requis :** étape 1 faite (les brouillons validés passent par `sending`).
- **Contrôle après :**
  - les messages des contacts arrivent toujours (`messages`, rôle `contact`) ;
  - un message du propriétaire annule aussi les réponses « generating ».

### 4. API

- **Pré-requis :** étape 1 faite.
- **Nouvelles actions :** `resolve_unconfirmed` et `retry_failed`.
- **Contrôle après :** le tableau de bord se charge et `send_draft` fonctionne. Ne pas envoyer de brouillon à un client pour tester.

### 5. Tableau de bord (GitHub Pages)

- **Pré-requis :** étape 4 faite. Sinon, les boutons « Il est bien arrivé », « Il n'est pas arrivé » et « Réessayer » appelleraient des actions absentes.
- **Contrôle après :** la page Conversations s'affiche et les compteurs d'erreurs incluent `unconfirmed`.

### Ajouts du commit de stabilisation (worker et API, aucune migration)

- **Worker :** une ligne de mesure par exécution, sans texte ni identifiant de contact :
  `{"queue":{"due":…,"lag_s":…,"sending":…,"unconfirmed":…,"alert":…},"handled":…,"ms":…}`.
  Alerte `file en retard` si la plus ancienne réponse due attend plus de 180 s.
  Coût : 3 lectures indexées par minute.
- **Worker :** les formules courtes (« oui », « merci », « bonne nuit ») ne sont plus bloquées par l'anti-répétition.
  Avant, un « oui » déjà dit dans les 6 dernières réponses était supprimé et l'IA se taisait.
- **API :** `retry_failed` refuse :
  - un échec ancien sur délai Telegram (message peut-être arrivé) ;
  - un contenu refusé pour mineurs ;
  - un contact désactivé.
  Les identifiants `reply_id` sont validés (entier positif) dans `send_draft`, `discard_draft`, `retry_failed` et `resolve_unconfirmed`.
- **Contrôle après déploiement du worker :** les journaux montrent la ligne `queue` à chaque minute, avec `lag_s` proche de 0 hors pic.

## Retour arrière

Pour chaque composant, il suffit de redéployer la version précédente :

| Composant | Version de repli |
|---|---|
| Worker | v39, fichiers de `57018df` |
| Webhook | v16 |
| API | v18 |
| Tableau de bord | commit précédent |

**On garde la migration.** Elle est compatible avec l'ancien code, et c'est elle qui garde lisibles les réponses `sending` et `unconfirmed` déjà créées.

Après un retour arrière du code :

- Les réponses `sending` ou `unconfirmed` existantes ne sont **jamais reprises** : l'ancien `claim_due_replies` ne reprend que `scheduled` et `generating`. Aucun renvoi automatique n'est donc possible.
- Elles restent visibles pour vérification manuelle :
  `select id, chat_id, status, error from replies where status in ('sending', 'unconfirmed')`.
- Retour arrière du schéma (rarement utile) : il n'est possible que si aucune ligne n'a les nouveaux statuts. Il a été testé dans la même transaction annulée. Avant de rétablir l'ancienne contrainte, clore ces lignes à la main, par exemple :
  `update replies set status = 'failed', error = 'Clos au retour arrière : vérifier la conversation' where status in ('sending', 'unconfirmed')`.

## Protections à revérifier après chaque étape

- Les 3 contacts « Pas payé » restent suspendus, avec 0 message de l'IA depuis la suspension.
- Une réponse manuelle bloque toute génération IA concurrente.
- Aucune réponse `unconfirmed` n'est renvoyée automatiquement.
- Le plafond NoTrack est respecté et aucune réservation n'est ouverte depuis plus de 10 minutes.
- Les quotas de photos gratuites sont conservés (index uniques `media_send_history`).
- `stars_enabled = false`, aucune nouvelle commande Stars.
- Aucun message de test envoyé à un client.
