# Confia — services entre particuliers vérifiés

Application web installable sur iPhone et Android (bouton « Partager » → « Sur l'écran d'accueil »).

## Comment ça marche

| Étape | Qui | Ce qui se passe |
|---|---|---|
| Inscription | Tous | SMS de confirmation → nom → pièce d'identité photographiée en direct + selfie comparé (Stripe Identity) → justificatif de domicile. Sans ça : visite seulement. |
| Questionnaire | Facultatif | 8 questions avec idées à toucher. +5 % de vérification par réponse. |
| Versements | Intervenant | Compte de versement Stripe (IBAN vérifié) obligatoire pour postuler. |
| Candidature | Intervenant | Accepte le prix ou propose un autre prix avec un message. |
| Paiement | Demandeur | Accepte une candidature → paie tout de suite par carte. L'argent reste bloqué chez Stripe. |
| Réalisation | Intervenant | Travaux / ménage / jardin : photo avant + photo après (heure du serveur + GPS). Sorties / courses / informatique : code à 4 chiffres saisi **pendant le créneau**. |
| Validation | Demandeur | **6 heures** pour valider ou signaler. Sans réponse : paiement automatique à l'intervenant (prix − 15 %). |
| Litige | Toi (admin) | Code hors créneau, 5 codes faux, signalement → l'argent reste bloqué. Tu vois photos, heures, GPS, essais de code et tu choisis : payer, rembourser ou 50/50. |

## Ce qu'il y a dans le projet

- `web/` : l'application (ce que voient les utilisateurs).
- `supabase/migrations/` : la base de données et toutes les règles de sécurité.
- `supabase/functions/` : le serveur (paiement, code, délai de 6 h, litiges, vérification d'identité).
- `.github/workflows/` : mise en ligne automatique + paiements automatiques toutes les 15 minutes.

Ce que le navigateur **ne peut pas** faire : changer un statut, voir un code qui n'est pas le sien, déclencher un paiement, lire les preuves ou justificatifs des autres. Tout passe par le serveur.

## Mise en ligne (tout se fait depuis un navigateur, même sur téléphone)

### 1. Supabase (base de données + SMS)
1. Crée un compte sur supabase.com → **New project** → région **Europe (Paris ou Frankfurt)**. Note le **mot de passe de la base**.
2. Dans *Project Settings → General* : note le **Project ref** (les lettres dans l'adresse du projet).
3. Dans *Project Settings → API* : note la clé **anon public**.
4. Dans ton compte (*Account → Access Tokens*) : crée un **access token**.
5. SMS : *Authentication → Sign In / Providers → Phone* → active-le et choisis **Twilio** (crée un compte twilio.com, achète un numéro ou un « Messaging Service », colle le SID, le token et le Messaging Service SID). Chaque SMS est payant (quelques centimes).
6. *Authentication → URL Configuration* : **Site URL** = l'adresse de ton site (étape 3).

### 2. Stripe (paiements + identité)
1. Crée un compte sur stripe.com et active-le (ton entreprise, ton IBAN).
2. Active **Connect** (type de plateforme : marketplace, comptes **Express**).
3. Active **Identity**.
4. *Développeurs → Clés API* : note la **clé secrète** (`sk_test_…` pour tester, `sk_live_…` pour le vrai).
5. *Développeurs → Webhooks* → **Ajouter un endpoint** :
   - URL : `https://TON_PROJECT_REF.supabase.co/functions/v1/stripe-webhook`
   - Événements : `checkout.session.completed`, `identity.verification_session.verified`, `identity.verification_session.requires_input`
   - Note le **secret de signature** (`whsec_…`).
6. Ajoute un **deuxième endpoint** avec la même URL, en cochant **« Événements sur les comptes connectés »**, événement `account.updated`. Note son secret aussi.

### 3. GitHub (site + mise en ligne automatique)
1. Mets ce projet dans un dépôt GitHub (de préférence **privé**).
2. *Settings → Pages → Source* : **GitHub Actions**. L'adresse du site sera `https://TON_PSEUDO.github.io/NOM_DU_DEPOT`.
3. *Settings → Secrets and variables → Actions → New repository secret*, ajoute :

| Nom | Valeur |
|---|---|
| `SUPABASE_PROJECT_REF` | Project ref |
| `SUPABASE_ANON_KEY` | clé anon public |
| `SUPABASE_ACCESS_TOKEN` | access token |
| `SUPABASE_DB_PASSWORD` | mot de passe de la base |
| `STRIPE_SECRET_KEY` | clé secrète Stripe |
| `STRIPE_WEBHOOK_SECRET` | secret du 1er webhook |
| `STRIPE_WEBHOOK_SECRET_CONNECT` | secret du 2e webhook |
| `CRON_SECRET` | une longue suite de lettres et chiffres au hasard (40 caractères) |
| `SITE_URL` | l'adresse du site, sans `/` à la fin |

4. *Actions → Mise en ligne → Run workflow*. Quand c'est vert, le site est en ligne.

### 4. Devenir admin
Dans Supabase → *SQL Editor*, après t'être inscrit sur le site avec ton numéro :
```sql
update profiles set is_admin = true
where id = (select id from auth.users where phone = '33612345678');  -- ton numéro sans le +
```
Le bouton **Espace modération** apparaît dans ton profil.

### 5. Tester avant de lancer
Garde les clés Stripe **test** au début. Carte de test : `4242 4242 4242 4242`, date future, CVC au hasard.
Fais le parcours complet avec deux téléphones : un demandeur, un intervenant.

## Réglages
- Délai de validation : `REVIEW_HOURS=6` dans `.github/workflows/deploy.yml`.
- Commission : 15 % (`0.15` dans la migration SQL et `common.ts`, `COM` dans `web/app.js`).
- Essais de code : `MAX_CODE_TRIES = 5` dans `common.ts`.

## Avant d'ouvrir au public (obligatoire)
- Faire valider le modèle par un avocat : statut des intervenants, services à la personne, travaux (assurance décennale), conditions générales, mentions légales.
- Prévoir dans l'appli le prélèvement des cotisations des micro-entrepreneurs par la plateforme (obligation annoncée pour 2027 : à confirmer avec l'avocat ou l'expert-comptable).
- RGPD : politique de confidentialité, registre des traitements, durée de conservation des justificatifs.
- Assurance responsabilité civile de la plateforme.
