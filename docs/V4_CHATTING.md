# Relais IA V4 — Correction du chatting Telegram et des envois de médias

**État au 4 déc. 2026, 15:28 UTC :**
- Migration `v4_actions_media` appliquée.
- `worker` v25, `telegram-webhook` v10 et `media-catalog` v1 déployés et vérifiés (worker en 200, webhook en 403 sans secret, catalogue en 401 sans connexion).
- Interface (`app.js`) **non publiée**.
- Aucun média réel envoyé pendant les tests.

## 1. Audit (données réelles)

- **Actions inventées par l'IA.** Exemples relevés :
  - discussion du 2 déc. : « Je t'ajoute sur WhatsApp tout de suite », « Je viens de te renvoyer un petit message coucou sur WhatsApp », « Regarde ton WhatsApp », « Le réseau est vraiment capricieux », « tu as vu les vidéos que je t'ai envoyées ? » ;
  - autre discussion : « je t'ai envoyé la photo juste avant », « Voilà une photo de moi en entier ».
  - Aucun de ces envois n'a eu lieu.
- **Causes :**
  - le modèle produisait du texte libre, sans couche d'actions ;
  - les filtres ne couvraient que les photos, et seulement pendant le parcours d'aperçu (WhatsApp, messages et réseau n'étaient pas couverts) ;
  - une seule image d'aperçu par compte, et un index qui n'autorise qu'un aperçu par discussion ;
  - une étape de confirmation inutile (« Tu veux que je t'en envoie un ? ») ;
  - des phrases toutes faites insérées par le code (« Mdr tu es curieux toi 😄… ») ;
  - un délai aléatoire de 60 à 300 s au lieu d'un anti-rebond.
- **Fournisseur IA :** le crédit NoTrack est épuisé et aucun secours n'est opérationnel. OpenAI n'a pas de crédit et aucune clé Anthropic n'est configurée.

## 2. Ce qui a été construit

| Fichier | Rôle |
|---|---|
| `functions/worker/understand.ts` | Normalisation du français approximatif, regroupement des messages, contexte récent, clarification si ambigu, détection prioritaire des situations sensibles. Aucune lecture de la nationalité. |
| `functions/worker/actions.ts` | Registre typé des 8 actions, validation stricte, identifiant d'opération unique, choix d'un média sans répétition, validateur d'affirmations. |
| `functions/worker/engine.ts` | Décision du contexte (9 contextes) puis exécution avec preuve. La photo part avec sa légende : le texte n'arrive que si Telegram renvoie un `message_id`. En cas d'échec certain : « Oups, ma photo n'est pas passée, je réessaie 🤍 » et un seul nouvel essai. Si la réponse de Telegram est incertaine : pas de nouvel essai et intervention humaine. |
| `functions/worker/providers.ts` | Secours IA contrôlé : un essai par réponse, plafond quotidien, jamais pour contourner un refus de contenu. |
| `functions/worker/core.ts` | Branchement réel (Telegram, base, IA). L'ancien parcours d'aperçu et les phrases de remplacement sont retirés. Une réponse devenue obsolète est recalculée. En cas de panne IA, nouvelles tentatives à 5, 15 puis 30 min : aucun message perdu. |
| `functions/telegram-webhook/index.ts` | Anti-rebond de 4 s par défaut (réglable de 1 à 30 s) via `schedule_reply` (une seule réponse ouverte par discussion, échéance repoussée à chaque message) et réveil immédiat du worker. |
| `functions/media-catalog/index.ts` | Nouvelle fonction : ajout et retrait de photos gratuites ou payantes dans le bucket privé `relais-preview-media`. Le coffre-fort n'est jamais utilisé. |
| `supabase/migrations/20261205090000_v4_actions_media.sql` | Tables `conversation_actions` (journal, `operation_id` unique) et `media_items` (l'aperçu existant y est repris). Ajouts : `chats.handoff_*`, `bot_settings.debounce_seconds` et `free_media_max`, `schedule_reply`, nouveaux événements. Migration additive. |
| `app.js`, `styles.css` | **Conversations** : résumé (contexte, intention, dernière action, médias, paiement, erreurs), lignes techniques distinctes des messages, bandeau « Intervention humaine nécessaire » avec « Rendre la main à l'IA ». **Aperçus & ventes** : catalogue de médias et réglages. |

## 3. Preuves

- `deno test functions/worker/` : **25/25**. Ce total comprend les 10 tests exigés (`engine_test.ts`), avec Telegram, la base et l'IA simulés.
- `deno check` : worker, telegram-webhook, media-catalog et go sont OK. `node --check app.js` est OK.
- Migration testée à blanc sur la vraie base, dans une transaction annulée :
  - 4 messages ont donné **1 seule réponse**, avec une échéance repoussée à +6,9 s ;
  - pendant une génération, un nouveau message ne crée pas de seconde réponse ;
  - un `operation_id` en double est refusé, de même qu'une action inconnue ;
  - l'aperçu existant a été repris dans le catalogue.
  - Vérifié ensuite : aucune table créée.
- Rejeu du validateur sur les 7 phrases inventées réelles : les 7 sont bloquées.

## 4. Limites connues

- Il n'y a qu'**une** photo gratuite (l'aperçu actuel). Il faut en ajouter dans « Aperçus & ventes » pour en envoyer une différente à chaque demande.
- Aucun secours IA ne fonctionne tant qu'un fournisseur n'a pas de crédit. Pour en configurer un : `app_config.ai_fallback_provider` (`openai` ou `anthropic`) et `ai_fallback_daily_max` (100 par défaut).
- Pas de vidéo (les buckets n'acceptent que des images) : l'IA le dit simplement.
- Paiements Dropp.fans : pas de confirmation automatique. Un média payant ne part qu'après une ligne `payments` confirmée ou une vente saisie dans le CRM.
- Le délai aléatoire « humain » (60 à 300 s) est remplacé par l'anti-rebond. Il suffit d'augmenter `debounce_seconds` pour répondre plus lentement.

## 5. Déploiement (sur autorisation explicite uniquement)

1. Appliquer la migration `20261205090000_v4_actions_media.sql`.
2. Déployer `worker` (avec `engine.ts`, `actions.ts`, `understand.ts`, `providers.ts`, `v4.ts`), puis `telegram-webhook`, puis `media-catalog` (avec vérification du JWT).
3. Publier `app.js`, `styles.css` et `index.html`.
4. Retour arrière : redéployer `worker` v24 et `telegram-webhook` v9. La migration peut rester en place.

## 6. Règle anti-répétition stricte des photos gratuites (déployée le 4 déc. 2026)

- Journal `media_send_history` (contact, média, type, date, statut de livraison, `message_id` Telegram). Il sert de seule base au choix des photos.
- Jamais deux fois la même photo gratuite au même contact, même s'il la redemande. La base le garantit par un index unique.
- Une seule photo gratuite par contact et par jour (jour calendaire de Paris). La base le garantit aussi par un index unique.
- Seul un envoi confirmé par Telegram compte comme « envoyé » :
  - un échec certain est journalisé `failed` et la photo reste éligible ;
  - une réponse incertaine est journalisée `unconfirmed` : elle n'est pas comptée, mais la photo est exclue par prudence.
- Choix de la photo : tirage aléatoire pondéré parmi les photos inédites pour ce contact, les moins envoyées globalement étant favorisées.
- Si le contact a tout vu : « Je t'ai déjà montré mes petits aperçus disponibles pour l'instant 🤭 ». S'il redemande, une autre formulation est utilisée et la conversation passe en intervention humaine.
- Reprise de l'existant : les 22 aperçus déjà envoyés par l'ancien parcours sont inscrits dans le journal et ne seront jamais renvoyés.
- Interface :
  - **Conversations** : disponibles, déjà envoyées, inédites restantes, dernière photo envoyée, quota du jour.
  - **Aperçus & ventes** : nombre de photos gratuites disponibles.
