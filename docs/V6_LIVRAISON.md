# Relais IA V6 — Rapport de livraison de la refonte UI

Branche : `feat/relais-ia-v6-ui-redesign` (non poussée, non déployée).
Audit et matrice fonctionnelle complète : [V6_REFONTE_AUDIT.md](V6_REFONTE_AUDIT.md).

## Ce qui change

| Domaine | Avant (V5) | Après (V6) |
|---|---|---|
| Navigation | Barre latérale plate, pages empilant de nombreuses sections | 4 groupes (Principal, Contenu & ventes, IA, Administration), fil d'Ariane, onglets internes, compteurs (interventions, erreurs) |
| Design | Bricolage/Instrument, couleurs hétérogènes | Inter, palette #111827 / #283A61 / #F5F7FB / #FFFFFF / #64748B, bordures fines, ombres légères, rayons 6/8/12 |
| Conversations | Liste + discussion | 3 colonnes (liste, discussion, fiche contact repliable), filtres Toutes / Non lues / Intervention / Erreurs / Offres, messages IA et humains distingués |
| Bibliothèque média | Pages séparées (médias, aperçu, coffre) | Une page à onglets, grille/liste, recherche, filtres Gratuit/Payant/Inactif/Jamais envoyées, tiroir d'édition avec historique d'envoi confirmé et offres liées |
| Offres & paiements | Liens, Stars et réglages dispersés | Onglets Vue d'ensemble / Offres / Transactions / Configuration, édition d'offre en modale |
| Configuration IA | Contrôle + moteur + budgets séparés | Onglets Modèle / Comportement / Consommation / Fiabilité, réglages avancés repliés |
| Dialogues | `confirm()` / `prompt()` du navigateur | Dialogues natifs accessibles (focus piégé, Échap, retour du focus), confirmation renforcée pour la suppression de compte |
| Mobile | Débordements ponctuels | Menu hors-champ, conversation liste/discussion alternées, fiche contact en panneau, aucun débordement horizontal |

Anciennes adresses redirigées : `controle`, `apprentissage`, `liens`, `preview-sales`, `photos`, `compte`, `social`.

## Ce qui ne change pas

Aucune modification de schéma Supabase, de politique RLS, d'Edge Function, du worker, du webhook Telegram, des règles Telegram Stars, des quotas de photos gratuites ni des secrets. Le frontend appelle exactement les mêmes actions `api`, RPC et fonctions qu'en V5 ; tous les contrôles administrateur restent côté serveur.

Garde-fous conservés et visibles dans l'interface :
- une commande n'est « payée » qu'après confirmation Telegram (`paid`, `delivered`, `delivery_failed`) ;
- un média n'est « envoyé » que si Telegram a renvoyé un identifiant de message ;
- mode test Stars limité au contact marqué, réconciliation réservée à l'administrateur ;
- clés API en écriture seule, jamais réaffichées.

Les réglages Stars et les plafonds IA sont désormais sur deux pages ; l'enregistrement relit la ligne existante et renvoie toutes les valeurs, pour ne jamais effacer un réglage de l'autre page.

## Tests réalisés

Environnement : copie locale (`http://localhost:5173`), connecté au vrai projet Supabase avec le compte administrateur, en lecture seule. Aucun message Telegram, aucune offre, aucun paiement, aucune publication déclenchés.

- Syntaxe de tous les modules (`node --check`) et cohérence import/export : OK.
- 22 routes de l'application + 3 anciennes adresses : chaque page s'affiche, fil d'Ariane correct, aucune erreur JavaScript.
- Largeurs testées : 1920×1080, 1366×768, tablette 768×1024, mobile 375×812 — aucun débordement horizontal sur aucune page.
- Interactions sans effet métier : ouverture de conversation, fiche contact (ouverture/fermeture), menu mobile (Échap), tiroir média (focus, Échap).

Défauts trouvés pendant les tests et corrigés :
- fiche contact fermée qui recouvrait l'écran sous 1280 px ;
- libellés invisibles de tableau qui élargissaient la page (Administration) ;
- URL longues débordant en mobile (Qualité des réponses) ;
- identifiants techniques affichés à la place d'un titre (médias sans légende, dernier envoi) ;
- messages d'erreur très longs limités à deux lignes (texte complet au survol).

### Non vérifié en local

Les fonctions `preview-sales`, `photo-vault` et `social-api` n'acceptent que l'origine `https://olandebn.github.io` (protection CORS volontairement laissée intacte). Depuis localhost, ces sections affichent proprement leur état d'erreur, mais leur contenu réel reste à vérifier une fois en ligne :
- Bibliothèque média → Photo d'aperçu et Coffre privé ;
- Automatisations ;
- Publications sociales.

## Captures

Les captures avant/après ont été prises pendant la revue mais ne sont pas versionnées : elles contiennent des conversations et des photos réelles, et le dépôt est public.

## Mise en production (à faire uniquement avec autorisation)

1. Fusionner `feat/relais-ia-v6-ui-redesign` dans `main` (merge ou pull request), sans inclure les fichiers non suivis (`*.bak*`, `supabase/.temp/`, anciennes migrations).
2. Pousser `main` : GitHub Pages publie automatiquement. Aucun déploiement Supabase n'est nécessaire.
3. Sur le site en ligne, recharger sans cache, puis vérifier : Photo d'aperçu, Coffre privé, Automatisations, Publications sociales, ouverture d'une conversation, onglet Transactions.
4. Retour arrière : `git revert` des commits V6 sur `main` puis push ; les données ne sont pas touchées par la refonte.
