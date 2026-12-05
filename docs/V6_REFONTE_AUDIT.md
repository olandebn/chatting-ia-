# Relais IA V6 — Audit fonctionnel de la refonte UX/UI

Branche : `feat/relais-ia-v6-ui-redesign` (depuis `e567a86`). Périmètre : frontend uniquement (`index.html`, `app.js`, `social.js`, `styles.css`, `social.css`).
Aucune modification des schémas Supabase, des politiques RLS, des Edge Functions, du worker, du webhook Telegram, des règles Stars, des quotas de photos gratuites ni des secrets.

## 1. Constat de départ

| Page actuelle | Sections empilées | Problème |
|---|---|---|
| Accueil | abonnement, mode, mise en route, brouillons | correcte, mais aucune alerte (interventions, erreurs, ventes) |
| Contrôle IA | moteur (admin), mode, délai, style, suspension IA, reprise, mention IA, présentation | mélange moteur technique, comportement et personnalité |
| Conversations | liste + 4 filtres déroulants, détail avec fiche CRM complète, mémoire, actions, photos, statut commercial, fil | détail très long, fil relégué en bas, pas de filtres « non lues / intervention / erreurs » |
| Aperçus & ventes | parcours auto, paliers PPV, photo d'aperçu, anti-rebond, catalogue média, Stars (activation, conditions, /paysupport, budget IA, tarif tokens, compte de test, offres), envoi manuel | **11 sujets sur une page** |
| Liens de vente | activation + liens | offres séparées des offres Stars |
| Photos privées | coffre PIN | média éclaté sur 3 pages |
| Statistiques | activité, tunnel, ventes Stars, coûts IA | coûts IA et ventes noyés dans les stats |
| Mon compte | profil, Telegram, abonnements, données, code admin | connexions mélangées aux paramètres |
| Administration | statut plateforme, secrets, moteur, clients, offres d'abonnement | correcte, mais statut technique non consultable ailleurs |

## 2. Matrice « fonctionnalité → page actuelle → nouvelle page → composant → API → permission »

Permission : **propriétaire** = lignes de l'utilisateur via RLS ; **admin (serveur)** = contrôle `is_admin` dans l'Edge Function ; **admin (UI)** = section seulement affichée aux administrateurs, le serveur revérifie.

| # | Fonctionnalité | Page actuelle | Nouvelle page › section | Composant | API utilisée | Permission |
|---|---|---|---|---|---|---|
| 1 | Abonnement, quota consommé | Accueil | Vue d'ensemble | StatCard | `rpc my_overview` | propriétaire |
| 2 | Mode actuel et délai | Accueil | Vue d'ensemble (+ lien Configuration IA) | StatCard | `bot_settings` select | propriétaire |
| 3 | Mise en route (4 étapes, lier Telegram, actualiser les droits) | Accueil | Vue d'ensemble (checklist masquée une fois prête) + Connexions & intégrations | SettingsPanel | `api refresh_rights` | propriétaire |
| 4 | Brouillons à valider (éditer, envoyer, ignorer, ouvrir la discussion) | Accueil | Vue d'ensemble | carte brouillon | `replies` select, `api send_draft`, `api discard_draft` | propriétaire |
| 5 | Choix du moteur IA (fournisseur, modèles) | Contrôle IA + Administration | Configuration IA › Modèle et fournisseur | SettingsPanel | `api admin_status`, `api admin_save` | admin (serveur) |
| 6 | Statut des clés et du modèle | Administration | Configuration IA › Modèle et fournisseur ; Connexions & intégrations | badges | `api admin_status` | admin (serveur) |
| 7 | IA suspendue / reprendre | Contrôle IA | Configuration IA › Modèle (+ alerte Vue d'ensemble) | bannière | `api resume_ai` | propriétaire |
| 8 | Mode de réponse (levier) | Contrôle IA | Configuration IA › Comportement | levier | `bot_settings` update | propriétaire |
| 9 | Délai de réponse | Contrôle IA | Configuration IA › Comportement | chips | `bot_settings` update | propriétaire |
| 10 | Style (longueur, emojis, ton, registre) | Contrôle IA | Configuration IA › Comportement | formulaire | `bot_settings` update | propriétaire |
| 11 | Reprise après mes réponses | Contrôle IA | Configuration IA › Comportement | formulaire | `bot_settings` update | propriétaire |
| 12 | Mention de l'IA | Contrôle IA | Configuration IA › Comportement | switch + texte | `bot_settings` update | propriétaire |
| 13 | Anti-rebond | Aperçus & ventes | Configuration IA › Comportement › Avancé | champ | `bot_settings` update | propriétaire |
| 14 | Appels IA max/jour, budget/jour, tarif tokens | Aperçus & ventes | Configuration IA › Consommation › Avancé | formulaire | `api stars_settings_save` (envoi fusionné, voir §4) | admin (serveur) |
| 15 | Consommation observée (appels, tokens, coût, appels économisés) | Statistiques | Configuration IA › Consommation | StatCard | `rpc commercial_dashboard`, `rpc get_relais_v2_stats` | propriétaire |
| 16 | Fiabilité : actions refusées, échecs média, réponses en échec, affirmations bloquées | (absent) | Configuration IA › Fiabilité | StatCard + DataTable | `conversation_actions`, `replies` select | propriétaire (lecture seule) |
| 17 | Présentation (persona) | Contrôle IA | Personnalité & mémoire | SettingsPanel | `bot_settings` update | propriétaire |
| 18 | Consignes (ajouter, activer, supprimer) | Apprentissage | Personnalité & mémoire | liste | `instructions` CRUD | propriétaire |
| 19 | Exemples à valider / validés, style observé | Apprentissage | Qualité des réponses | liste | `examples` select/update/delete | propriétaire |
| 20 | Parcours automatique photo → offre, légendes, lien actif, activation de la page | Aperçus & ventes | Automatisations | SettingsPanel | `preview-sales configure` | propriétaire (serveur) |
| 21 | Paliers PPV 5/10/20/50 € | Aperçus & ventes | Automatisations | SettingsPanel | `preview-sales configure_ladder` | propriétaire (serveur) |
| 22 | Liste des discussions, recherche, tri, filtres rôle/statut | Conversations | Conversations (colonne 1) + Contacts | FilterBar, SearchInput | `chats` select | propriétaire |
| 23 | Filtres Toutes / Non lues / Intervention / Erreurs / Ont demandé une offre | (absent) | Conversations | FilterBar (onglets) | `chats`, `conversation_actions`, `replies` select | propriétaire |
| 24 | Fil de discussion + lignes techniques distinctes | Conversations | Conversations (colonne 2) | thread | `messages`, `conversation_actions` select | propriétaire |
| 25 | Épingler, mode par discussion, pause 1 h / reprendre | Conversations | Conversations (en-tête du fil) | barre d'actions | `chats` update | propriétaire |
| 26 | Réactiver après /stopai, rendre la main à l'IA, annuler la réponse prévue, réessayer | Conversations | Conversations (bannières du fil) | bannière + ConfirmationDialog | `chats` update, `api cancel_scheduled`, `api retry_failed` | propriétaire |
| 27 | Mémoire du contact (résumé, effacer ; effacer la discussion) | Conversations | Conversations › fiche contact › Mémoire | section | `contact_memory` select/delete, `api clear_chat_memory` | propriétaire |
| 28 | Résumé V4 (contexte, intention, dernière action, erreurs) | Conversations | Conversations › fiche contact › Activité | liste de faits | `conversation_actions` select | propriétaire |
| 29 | Photos gratuites du contact (quota, inédites, historique confirmé) | Conversations | Conversations › fiche contact › Médias | grille | `media-catalog contact_media` | propriétaire (serveur) |
| 30 | Statut commercial, coupure des sollicitations | Conversations | Conversations › fiche contact › Ventes | section | `rpc set_commercial_optout` | propriétaire |
| 31 | Commandes Stars du contact, remboursement | Conversations | Conversations › fiche contact › Ventes + Offres & paiements › Transactions | DataTable | `star_orders` select, `api stars_refund` | propriétaire (serveur) |
| 32 | Contact de test Stars, envoi d'une offre de test, vérification des paiements | Conversations | Conversations › fiche contact › Ventes (compte de test seulement) ; vérification aussi dans Transactions | section admin | `api stars_test_set`, `api stars_send_test_offer`, `api stars_reconcile` | admin (serveur) |
| 33 | Envoi manuel de l'aperçu / du lien (consentement, âge, confirmation) | Aperçus & ventes | Conversations › fiche contact › Actions manuelles | formulaire + ConfirmationDialog | `preview-sales send_preview / send_offer / contact_history` | propriétaire (serveur) |
| 34 | Fiche client CRM (nom interne, étiquettes, rôle, notes) | Conversations | Conversations › fiche contact › Fiche | formulaire | `crm_contact_profiles` upsert | propriétaire |
| 35 | Achats saisis manuellement, paiements Dropp vérifiés | Conversations | Conversations › fiche contact › Fiche | liste | `crm_manual_sales` insert/delete, `payments` select | propriétaire |
| 36 | Seuils des rôles CRM | Conversations (dans chaque fiche) | Contacts › Seuils | SettingsPanel | `crm_tier_settings` upsert | propriétaire |
| 37 | Vue tabulaire des contacts (rôle, total suivi, statut, étiquettes) | (absent) | Contacts | DataTable | `chats` + tables CRM select | propriétaire |
| 38 | Statistiques : périodes, KPI, tunnel, activité par jour | Statistiques | Statistiques | StatCard, graphique | `rpc get_stats`, `get_relais_v2_stats`, `get_conversion_funnel` | propriétaire |
| 39 | Ventes Stars (offres présentées, refus, achats, CA) | Statistiques | Offres & paiements › Vue d'ensemble | StatCard | `rpc commercial_dashboard`, `star_orders` select | propriétaire |
| 40 | Activation des ventes en Stars, conditions, /paysupport, compte de test | Aperçus & ventes | Offres & paiements › Configuration | SettingsPanel | `api stars_settings_save` (envoi fusionné) | admin (serveur) |
| 41 | Offres Stars : liste, activer, supprimer, créer (médias payants liés) | Aperçus & ventes | Offres & paiements › Offres | DataTable + Modal | `star_offers`, `star_offer_media` | propriétaire (RLS) |
| 42 | Liens de vente externes + activation `buy_enabled` | Liens de vente | Offres & paiements › Offres (liens) / Configuration (activation) | DataTable + Modal | `links` CRUD, `bot_settings` update | propriétaire |
| 43 | Historique des commandes, statuts, référence Telegram, erreurs | (partiel, par contact) | Offres & paiements › Transactions | DataTable | `star_orders` select | propriétaire |
| 44 | Catalogue média IA : ajout, gratuit/payant, légende, description interne, activer, retirer, compteur d'envois | Aperçus & ventes | Bibliothèque média › Catalogue | MediaCard, Drawer, Modal | `media-catalog list/upload/describe/delete`, `media_items` update (active) | propriétaire (serveur + droits par colonne) |
| 45 | Historique d'envoi d'un média, photos jamais envoyées | (absent) | Bibliothèque média › Drawer / filtre « Jamais envoyées » | Drawer | `media_send_history` select | propriétaire (lecture) |
| 46 | Photo d'aperçu (fichier séparé) | Aperçus & ventes | Bibliothèque média › Photo d'aperçu | carte | `preview-sales upload_preview / preview_url` | propriétaire (serveur) |
| 47 | Coffre privé (PIN, dossiers, flou, import, renommer, déplacer, supprimer) | Photos privées | Bibliothèque média › Coffre privé | module existant | `photo-vault` | propriétaire (PIN serveur) |
| 48 | Social Automation (créateurs, Instagram, médias, rédaction, publications, calendrier, Buffer) | Social Automation | Publications sociales | module existant `social.js` | `social-api`, `buffer-bridge` | propriétaire / admin (Buffer) |
| 49 | Compte Telegram : lier, actualiser les droits, délier | Mon compte | Connexions & intégrations | SettingsPanel | `api refresh_rights / unlink_telegram` | propriétaire |
| 50 | Token du bot, clé Anthropic (saisie write-only), webhook | Administration | Connexions & intégrations (admin) | SettingsPanel | `api admin_save / admin_status` | admin (serveur) |
| 51 | Profil, abonnements, effacer mes données, supprimer le compte, déconnexion, code admin | Mon compte | Paramètres | SettingsPanel + ConfirmationDialog | `profiles` update, `api delete_my_data / delete_account`, `rpc claim_admin` | propriétaire |
| 52 | Clients : attribuer un abonnement ; offres d'abonnement | Administration | Administration (admin) | DataTable | `rpc admin_list_users / admin_set_plan`, `plans` update | admin (serveur/RLS) |
| 53 | Journal technique (actions refusées/échouées, réponses en échec, commandes en erreur, webhook) | (absent) | Journaux & diagnostics | DataTable + FilterBar | `conversation_actions`, `replies`, `star_orders` select, `api admin_status` | propriétaire / admin |
| 54 | Guide, site public, connexion, inscription, mot de passe | site public | inchangé (restylé) ; Guide accessible depuis la barre latérale | — | `auth` | public |

**Aucune fonctionnalité supprimée.** Les seuls déplacements de responsabilité :
- le formulaire « Moteur IA » de Contrôle IA et celui d'Administration sont fusionnés dans Configuration IA › Modèle (les secrets restent dans Connexions) ;
- les seuils des rôles CRM, autrefois répétés dans chaque fiche, deviennent un réglage unique dans Contacts ;
- l'envoi manuel aperçu/lien passe d'un sélecteur de contact à la fiche du contact concerné (mêmes cases, même confirmation, même API).

## 3. Nouvelle navigation

```
PRINCIPAL                 Vue d'ensemble · Conversations · Contacts · Statistiques
CONTENU & VENTES          Bibliothèque média · Offres & paiements · Publications sociales
INTELLIGENCE ARTIFICIELLE Configuration IA · Personnalité & mémoire · Qualité des réponses · Automatisations
ADMINISTRATION            Connexions & intégrations · Paramètres · Journaux & diagnostics · Administration (admin)
```

Anciennes adresses redirigées : `controle → ia`, `apprentissage → qualite`, `liens → offres/offres`, `preview-sales → medias`, `photos → medias/coffre`, `compte → parametres`, `stats` inchangé, `social → publications`.

## 4. Points de vigilance techniques (vérifiés dans le code)

- `api stars_settings_save` réécrit **tous** ses champs à chaque appel (champ absent = vidé). Les réglages Stars (Offres & paiements) et le budget IA (Configuration IA) étant désormais sur deux pages, chaque enregistrement relit la ligne `bot_settings` puis renvoie l'ensemble fusionné. `stars_test_tg_user_id` n'est envoyé que depuis Offres & paiements (absent = inchangé côté serveur).
- `star_payment_events` n'est pas lisible depuis le navigateur (révoqué) : les transactions s'appuient sur `star_orders` (statut, référence de paiement, erreur) et sur `api stars_reconcile` (admin).
- Un média n'est affiché « envoyé » que si `media_send_history.delivery_status = 'sent'` (confirmation Telegram). Une commande n'est « payée » que si son statut vient du serveur (`paid`, `delivered`, `delivery_failed`).
- Les `confirm()`/`prompt()` natifs sont remplacés par une ConfirmationDialog accessible (focus piégé, Échap, retour du focus). Les suppressions et envois gardent une confirmation explicite ; la suppression du compte garde la saisie « SUPPRIMER ».
