# Relais IA — Telegram Stars, respect des refus, économies IA

**État au 4 déc. 2026, 16:30 UTC : déployé et vérifié en production.**
- Migration `stars_commercial_costs` appliquée. Reprise des statuts : 78 ACTIVE, 5 OFFER_SENT, 1 OFFER_DECLINED.
- `worker`, `telegram-webhook` et `api` redéployés. `api` a été repris de la version en production, qui contenait des réglages admin absents du dépôt, puis complété.
- Webhook Telegram réenregistré avec `pre_checkout_query` et `purchased_paid_media`, sans perte (`drop_pending_updates: false`, aucune mise à jour en attente). Commandes `/terms` et `/paysupport` publiées.
- Fausse mise à jour de paiement envoyée deux fois au webhook : un seul événement enregistré (`unknown_payload`), rien livré. La ligne de test a ensuite été supprimée.
- Stars **désactivé par défaut** (`stars_enabled = false`) : aucune offre ne part tant que tu ne l'as pas activé et n'as pas créé d'offre.

## 1. Audit de départ

- **Relances :** le système n'a aucune relance automatique. Une réponse n'est programmée que par un message entrant (`schedule_reply`), et le seul cron du worker traite ces réponses. Il n'y avait donc pas de relance « parce que 15 minutes sont passées » à supprimer. Le nouveau code l'interdit explicitement : un lot sans message du contact ne déclenche aucune génération.
- **Refus :** seul « non merci / pas intéressé » était repéré. Il passait l'aperçu en « declined », sans distinguer une offre refusée d'un refus général.
- **Demande d'arrêt :** elle coupait l'IA définitivement (`ai_stopped`). Si le contact revenait de lui-même, il n'obtenait plus aucune réponse.
- **Coûts IA :** `ai_usage` est vide (0 ligne), car NoTrack refuse les appels (crédit épuisé). Aucun coût n'était calculé. Une erreur de crédit était réessayée 3 fois **pour chaque réponse** (5, 15 puis 30 min), donc 3 appels perdus par message reçu pendant une panne.
- **Paiements :** l'outil ne connaissait que des liens externes (Dropp.fans), sans confirmation automatique.

## 2. Compatibilité Telegram (Bot API 10.5, 22 nov. 2026)

| Besoin | Méthode | Compatible avec Telegram Business ? |
|---|---|---|
| Vendre des photos dans la discussion | `sendPaidMedia` (de 1 à 25 000 ⭐, jusqu'à 10 médias, `payload`) | **Oui** (`business_connection_id`). Telegram floute le média jusqu'au paiement. |
| Pack livré après paiement | `sendInvoice` (XTR) | **Non**, pas de `business_connection_id`. On utilise `createInvoiceLink` (Stars, `business_connection_id`) et un bouton dans la discussion. |
| Confirmation d'un achat de média payant | mise à jour `purchased_paid_media` (`payload`) | Documentée pour un « chat non-canal ». Rien n'est dit sur les envois Business. |
| Confirmation d'une facture | `pre_checkout_query` (réponse sous 10 s), puis `successful_payment` | Oui |
| Remboursement | `refundStarPayment(user_id, telegram_payment_charge_id)` | Factures uniquement : un achat de média payant ne fournit pas d'identifiant remboursable. |
| Règles | Biens numériques **en XTR uniquement**. `/terms` et `/paysupport` obligatoires. Livrer seulement après `successful_payment`. | Respectées |

## 3. Ce qui a été construit

| Fichier | Rôle |
|---|---|
| `supabase/migrations/20261206090000_stars_commercial_costs.sql` | Migration additive : statuts clients (`chats.contact_status`, `commercial_optout`, `do_not_contact`), historique `contact_status_events`, `star_offers` et `star_offer_media` (offres liées au catalogue), `offer_declines`, `star_orders` (une seule offre ouverte par contact et par offre), `star_payment_events` (un paiement n'est enregistré qu'une fois), coûts dans `ai_usage`, disjoncteur `ai_provider_state`, réglages Stars et budget, RPC `commercial_dashboard` et `set_commercial_optout`, reprise des statuts existants. |
| `functions/worker/commercial.ts` | Détection des refus et des demandes d'arrêt, statuts, réponses courtes sans IA. |
| `functions/worker/stars.ts` | Présentation d'une offre (prix et description d'abord) et traitement des événements officiels : pré-validation stricte (commande, montant, devise XTR, offre active), paiement, achat de média payant, remboursement, doublons. |
| `functions/worker/stars_db.ts` | Branchement réel : base, livraison unique par média (`star:<commande>:<média>`), passage au statut CUSTOMER, notification du propriétaire. |
| `functions/worker/budget.ts` | Disjoncteur par fournisseur, plafonds quotidiens, calcul du coût (uniquement avec un tarif configuré). |
| `functions/worker/engine.ts`, `actions.ts`, `core.ts`, `providers.ts` | Refus enregistrés, jamais discutés. Offres seulement sur demande explicite. Aucune génération sans message entrant. File d'attente plafonnée à 24 h. |
| `functions/telegram-webhook/index.ts` | Dédoublonnage par `update_id` (table `processed_updates`, inutilisée jusque-là), événements de paiement, `/terms` et `/paysupport`. |
| `functions/api/index.ts` | Action `stars_refund` (propriétaire uniquement). Ajout de `pre_checkout_query` et `purchased_paid_media` à `allowed_updates`. Commandes `/terms` et `/paysupport`. |
| `app.js`, `index.html` | **Statistiques :** contacts actifs, intéressés, offres, refus, achats et CA en Stars, relances évitées, appels IA économisés, coût IA par conversation et par achat. **Conversations :** filtre « Ont refusé les offres » et par statut, badge de statut, bloc « Statut commercial » (coupure ou rétablissement manuel, commandes, remboursement). **Aperçus & ventes :** offres Stars (prix, description, médias), conditions, plafonds et tarif IA. |

## 4. Règles appliquées

- **« Trop cher », « non merci »** après une offre : l'offre concernée est refusée et n'est plus représentée.
- **Refus général** (« je ne veux pas payer », « j'ai pas d'argent », « je n'achète pas », « laisse tomber », « pas intéressé ») :
  - plus aucune sollicitation (COMMERCIAL_OPTOUT) ;
  - les factures ouvertes et les réponses programmées sont annulées ;
  - le propriétaire est prévenu.
  - Seule une nouvelle demande explicite du contact (prix, achat) rouvre les propositions.
- **Réponse à un refus :** si le message n'est qu'un refus, la réponse est courte et fixe (« Pas de souci 🙂 »), sans appel IA. Sinon, l'IA répond au reste du message avec l'interdiction de parler de prix ou d'offre.
- **Retour après un refus :** la conversation reprend normalement, sans proposition.
- **« Ne me contacte plus » :**
  - DO_NOT_CONTACT est enregistré de façon persistante ;
  - une seule confirmation est envoyée ;
  - un simple « ok / merci » ne reçoit ensuite aucune réponse ni appel IA ;
  - si le contact reprend de lui-même la conversation, il reçoit une réponse, sans offre.
  - **Changement par rapport à avant** : l'ancien comportement coupait l'IA pour toujours. Voir 7.4.
- **Paiement :**
  - aucun LLM ne confirme un paiement ;
  - rien n'est livré avant l'événement officiel de Telegram ;
  - une déclaration du contact ne débloque rien ;
  - les contenus marqués 18+ ne sont jamais vendus en Stars.
- **IA :**
  - une seule génération par lot de messages (anti-rebond de 4 s inchangé) ;
  - après une erreur de crédit ou de clé, le fournisseur est mis en pause 30 min, puis 1 h, 2 h, 4 h, et jusqu'à 6 h au maximum ;
  - pendant la pause, aucun appel n'est fait : les réponses attendent, et une seule requête d'essai est lancée à l'échéance ;
  - les plafonds quotidiens (appels, USD) bloquent la génération, et tu es prévenu ;
  - le secours n'est utilisé que s'il est configuré, comme avant.

## 5. Tests

`deno test functions/worker/` : **43/43**. Ce total comprend les 31 tests existants (inchangés) et 12 nouveaux dans `stars_test.ts` (Telegram et base simulés) :

1. Le client accepte une offre : `sendPaidMedia` (Business, 250 ⭐, 2 médias, payload) ou lien de facture XTR, avec prix et description, sans appel IA.
2. Le client paie : la pré-validation est acceptée, le paiement enregistré, les 2 médias livrés et le statut passe à CUSTOMER. L'achat d'un média payant est aussi enregistré.
3. Le paiement échoue : un montant falsifié, une autre devise ou une commande inconnue sont refusés. « J'ai payé » sans preuve ne débloque rien. Une livraison en échec est marquée `delivery_failed`, jamais « livrée ».
4. Le client refuse (les 6 phrases du cahier des charges) : refus enregistré, facture annulée, aucun appel IA, aucune offre ensuite.
5. Le client écrit après un refus : réponse normale, sans offre. Une nouvelle demande explicite rouvre les propositions.
6. « Ne me contacte plus » : une seule confirmation, puis silence sur « ok merci », et réponse sans offre s'il revient de lui-même.
7. Quatre messages successifs donnent **un seul** appel IA.
8. Panne de crédit NoTrack sur 24 h, avec un message par minute : **≤ 8 appels au lieu de 1 440**.
9. Après un redémarrage du worker, la préférence relue depuis la base bloque toujours les offres.
10. Deux webhooks identiques : une seule livraison, et une seule offre ouverte (pas de double commande).

Contrôles complémentaires :
- `deno check` est OK pour worker, telegram-webhook, api et media-catalog.
- `node --check app.js` est OK.
- Essai à blanc de la migration sur la vraie base, dans une transaction annulée :
  - une double commande est bloquée ;
  - un double paiement est bloqué ;
  - un statut invalide est bloqué ;
  - reprise des statuts : 78 ACTIVE, 5 OFFER_SENT, 1 OFFER_DECLINED ;
  - `commercial_dashboard` répond.
- Vérifié ensuite : aucune table n'a été créée.

## 6. Économies mesurables

- **Panne de crédit :**
  - avant : 3 appels perdus par message reçu (environ 4 300 pour 1 440 messages en 24 h) ;
  - après : 8 appels au plus sur toute la panne (simulation du test 8).
- **Refus, demandes d'arrêt, offres, « ok merci » après une demande d'arrêt :** 0 appel IA au lieu de 1. Chaque cas est compté dans « Appels IA économisés ».
- **Aucun message entrant :** 0 génération.
- **Coûts réels :** dès que NoTrack répond, chaque appel enregistre ses tokens. Le coût en USD apparaît une fois un tarif saisi (format « entrée/sortie » par million de tokens). Aucun tarif n'a été inventé.
- Il n'existe aujourd'hui **aucune mesure réelle** : le crédit NoTrack est épuisé et `ai_usage` est vide.

## 7. Blocages et points à décider

1. **À vérifier en conditions réelles, avec ton accord :**
   - Telegram ne documente pas qui reçoit les Stars d'un média payant envoyé au nom d'un compte Business (ton compte ou le bot).
   - Il ne documente pas non plus si `purchased_paid_media` arrive bien pour ces envois.
   - Même incertitude pour `successful_payment` d'un lien de facture créé avec `business_connection_id`.
   - Un achat test de 1 ⭐, fait par toi depuis un second compte, le dirait.
   - Sans cette confirmation, la vente reste sûre (Telegram ne débloque qu'après paiement), mais le tableau de bord pourrait ne pas compter les achats de médias payants.
2. **Remboursements :** possibles depuis le tableau de bord pour les packs (factures). Pour les médias payants, ils se font depuis Telegram.
3. **Contenus adultes :** les offres marquées 18+ ne sont jamais vendues en Stars, par prudence face aux règles de Telegram sur les biens numériques.
4. **Changement de comportement « ne me contacte plus » :** l'IA ne se coupe plus pour toujours. Elle se tait sur les simples accusés de lecture et répond, sans aucune offre, si le contact revient de lui-même. Pour garder l'ancien comportement, il suffit de réactiver `ai_stopped` dans `setContactStatus`.
5. **Déploiement :**
   - Ordre : migration, puis worker (avec `budget.ts`, `commercial.ts`, `stars.ts`, `stars_db.ts`), puis telegram-webhook (qui importe `../worker/stars_db.ts`), puis api, puis publication de l'interface.
   - Il faut ensuite réenregistrer le webhook pour recevoir `pre_checkout_query` et `purchased_paid_media`.
   - Attention : le bouton actuel de l'admin le fait avec `drop_pending_updates: true`, ce qui supprime les messages Telegram en attente. Mieux vaut le faire à un moment calme.
6. **NoTrack** reste sans crédit : aucune réponse IA tant qu'il n'est pas rechargé. Les réponses sans IA (refus, offres Stars, demandes d'arrêt) fonctionnent quand même.
