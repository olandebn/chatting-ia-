# Relais IA — achat test Telegram Stars (procédure)

La vente Stars reste **désactivée pour tous les clients** (`bot_settings.stars_enabled = false`).
Le mode test ouvre les offres à **un seul contact**, choisi par l'administrateur : ton propre second compte Telegram.

## Ce que fait le système
- `chats.stars_test` : modifiable uniquement via l'Edge Function `api` (action `stars_test_set`, administrateur, un seul contact à la fois, refusé si le contact a demandé à ne plus être contacté).
- Le worker n'active les offres Stars que si `stars_enabled` **ou** `stars_test` est vrai (`starsActiveFor`).
- Aucun contenu n'est livré avant un événement officiel Telegram (`successful_payment`, `purchased_paid_media`) ou une transaction trouvée dans `getStarTransactions` avec notre payload.
- Le webhook enregistre la **structure** (noms de champs, jamais le contenu) des mises à jour liées aux paiements : `star_payment_events.kind = 'diagnostic'`.
- Bouton « Vérifier les paiements Telegram » (action `stars_reconcile`, administrateur) : lit l'historique officiel des Stars du bot, confirme une commande ouverte si le paiement y figure, affiche les soldes du bot et du compte Business.

## Étapes (toi seul déclenches le paiement)
1. Dashboard → Conversations → ouvre la discussion de ton **second compte** → « Contact de test Stars ».
2. Aperçus & ventes → crée une offre à **1 ⭐** avec une photo « Payante » (pas de contenu 18+). Ne coche **pas** « Activer les offres en Stars ».
3. Depuis ton second compte, écris à ton compte Business : « c'est combien ? ».
4. Le contact de test reçoit l'offre (média payant flouté ou bouton de paiement). **Tu décides toi-même** de payer 1 ⭐.
5. Vérifications (je les fais avec toi) :
   - `star_orders` : `offered` → `paid` → `delivered` ;
   - `star_payment_events` : `successful_payment` ou `purchased_paid_media`, ou à défaut `diagnostic` ;
   - « Vérifier les paiements Telegram » : la transaction apparaît-elle dans l'historique du **bot** ou seulement dans le solde **Business** ?
   - pour un pack après paiement : les médias arrivent seulement après la confirmation.
6. Retire le contact du test, et désactive ou supprime l'offre à 1 ⭐.

## Questions que ce test tranche
- Qui reçoit les Stars d'un média payant envoyé via Telegram Business : le bot ou le compte Business ?
- Telegram envoie-t-il `purchased_paid_media` / `successful_payment` au bot dans ce cas ?
- Si aucun événement n'arrive, la réconciliation par `getStarTransactions` suffit-elle (seulement si les Stars vont au bot) ?
