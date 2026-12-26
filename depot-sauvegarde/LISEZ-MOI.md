# Copies de secours de Confia

Une copie chiffrée par nuit, gardée 30 jours, dans « Releases ». Gratuit. Sans la phrase secrète, personne ne peut l'ouvrir, **nous non plus**.

## Mise en place (une seule fois)
1. Créer un dépôt GitHub **privé** « confia-sauvegardes », avec la double authentification activée sur le compte.
2. Y mettre `nuit.yml` et `sauvegarde.py` (copie de `outils/sauvegarde.py`).
3. Appliquer la migration `20261226000500_sauvegarde.sql`, déployer la fonction `copie-fichier`, puis donner un long mot de passe au compte `sauvegarde`.
4. Dans GitHub → Settings → Secrets → Actions, deux secrets : `BASE_URL` (adresse « Session pooler », compte `sauvegarde.<projet>`) et `PHRASE_SECRETE`.
5. Garder la phrase secrète **ailleurs que dans GitHub** : gestionnaire de mots de passe, et sur papier.
6. Lancer une première copie à la main, puis l'essayer dans un projet Supabase vide.

## Restaurer
1. Créer un projet Supabase vide et y jouer toutes les migrations.
2. Télécharger la copie, régler `PHRASE_SECRETE` et `BASE_URL` (nouveau projet, compte `postgres`), puis `python3 sauvegarde.py restaurer <fichier> <dossier>`.
3. Régler `SUPABASE_URL` et `CLE_FICHIERS` du nouveau projet, puis `python3 sauvegarde.py renvoyer <fichier>`.
4. Remettre à la main ce que la copie ne contient pas : les clés secrètes des fonctions (Stripe, Resend…), les mots de passe des comptes (la connexion par code reçu par email marche sans), la table des réglages `app_config` (les notifications sont à réactiver sur chaque téléphone), les réglages de connexion, les fonctions (elles sont dans le dépôt Confia).
5. Remplacer l'ancienne adresse Supabase par la nouvelle : `web/config.js`, tâches programmées, adresse des photos de profil, webhook Stripe.
6. Comparer avec Stripe : tout ce qui s'est passé depuis la copie (24 h au plus) y est encore, pas dans la base.

## À savoir
- Un compte supprimé reste jusqu'à 30 jours dans les anciennes copies. Après une restauration, refaire les suppressions demandées depuis.
- Silence de 36 h : alerte dans l'écran de modération de Confia.
