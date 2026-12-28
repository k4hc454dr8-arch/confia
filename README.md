# Confia — services entre particuliers vérifiés

Application web installable sur iPhone et Android (bouton « Partager » → « Sur l'écran d'accueil »).

## Comment ça marche

| Étape | Qui | Ce qui se passe |
|---|---|---|
| Inscription | Tous | Email confirmé (SMS au lancement) + mobile obligatoire → nom → pièce d'identité photographiée en direct + selfie comparé (Stripe Identity) → justificatif de domicile. Sans ça : visite seulement. |
| Questionnaire | Facultatif | 8 questions avec idées à toucher. +5 % de vérification par réponse. |
| Versements | Intervenant | Compte de versement Stripe (IBAN vérifié) obligatoire pour postuler. |
| Candidature | Intervenant | Accepte le prix ou propose un autre prix avec un message. |
| Paiement | Demandeur | Accepte une candidature → paie tout de suite par carte. L'argent reste bloqué chez Stripe. |
| Mission en cours | Intervenant | Écran avec carte et position. **Commencer la mission** (dès 1 h avant), puis **Terminer** avec photos ou code. L'écran s'ouvre tout seul à l'heure prévue et reste affiché tant que la mission n'est pas commencée, terminée ou annulée. |
| Annulation | Les deux | Intervenant : gratuite jusqu'à 24 h avant ; après, **carton jaune** + 48 h sans candidature. Demandeur : gratuite jusqu'à 24 h avant ; après, **30 % de frais** (15 % pour Confia, 15 % pour l'intervenant). |
| Carton rouge | Tous | **2 cartons jaunes en 12 mois = exclusion définitive** (plus de publication, de paiement ni de candidature). |
| Un compte par personne | Tous | Même pièce d'identité (nom + prénom + date de naissance vérifiés), même numéro ou même email déjà utilisés sur un autre compte → bloqué. |
| Absence | Intervenant | Pas de « Commencer » 2 h après la fin du créneau → demandeur remboursé + carton jaune. L'intervenant est prévenu à la fin du créneau. S'il reste une trace de sa présence (photo, code, position) → litige. |
| Réalisation | Intervenant | Travaux / ménage / jardin : photo avant + photo après (heure du serveur + GPS). Sorties / courses / informatique : code à 4 chiffres saisi **au plus tard 2 h après la fin du créneau**. |
| Validation | Demandeur | Une fois les photos ou le bon code envoyés : **6 heures** pour valider ou signaler. Sans réponse : paiement automatique à l'intervenant (prix − 15 %). |
| Sans nouvelles | Demandeur / admin | Créneau passé et rien reçu de l'intervenant : l'argent reste bloqué. Le demandeur voit « La mission a-t-elle eu lieu ? » (Oui → paiement, Non → litige) et un bandeau à chaque ouverture. Après 24 h, la mission apparaît dans « Sans nouvelles » de l'espace admin, avec le téléphone du demandeur pour le relancer. |
| Litige | Toi (admin) | Code hors créneau, 5 codes faux, signalement → l'argent reste bloqué. Tu vois photos, heures, GPS, essais de code et tu choisis : payer, rembourser ou 50/50. |

## Ce qu'il y a dans le projet

- `web/` : l'application (ce que voient les utilisateurs).
- `supabase/migrations/` : la base de données et toutes les règles de sécurité.
- `supabase/functions/` : le serveur (paiement, code, délai de 6 h, litiges, vérification d'identité).
- `.github/workflows/` : mise en ligne automatique du site.

Ce que le navigateur **ne peut pas** faire : changer un statut, voir un code qui n'est pas le sien, déclencher un paiement, lire les preuves ou justificatifs des autres. Tout passe par le serveur.

## Mise en ligne

Déjà fait : la base de données, les règles de sécurité, les 7 fonctions serveur et les paiements automatiques
(toutes les 15 minutes) sont installés sur le projet Supabase `bsdmkjthbebklbwfgbph`.

Reste à faire :
1. **GitHub** : *Settings → Pages → Source* : **GitHub Actions**. Le site sera sur `https://k4hc454dr8-arch.github.io/confia`.
2. **Connexion** : pendant les tests, par email (lien ou code). Supabase → *Authentication → URL Configuration* →
   Site URL = `https://k4hc454dr8-arch.github.io/confia`. Au lancement : brancher un fournisseur SMS payant
   (*Authentication → Sign In / Providers → Phone*) pour confirmer le mobile.
3. **Stripe** (compte séparé « Confia ») : activer Connect (comptes Express) et Identity, puis 1 webhook vers
   `https://bsdmkjthbebklbwfgbph.supabase.co/functions/v1/stripe-webhook` avec
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.dispute.created`, `charge.dispute.closed`, `refund.failed`,
   `identity.verification_session.verified`, `identity.verification_session.requires_input`.
   L'état des comptes de versement est vérifié par l'appli elle-même (pas de 2e webhook).
4. **Clés secrètes des fonctions** (Supabase → *Edge Functions → Secrets*) :
   `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`.

### Devenir admin
Dans Supabase → *SQL Editor*, après t'être inscrit sur le site avec ton numéro :
```sql
update profiles set is_admin = true
where id = (select id from auth.users where phone = '33612345678');  -- ton numéro sans le +
```
Le bouton **Espace modération** apparaît dans ton profil.

### Tester avant de lancer
Garde les clés Stripe **test** au début. Carte de test : `4242 4242 4242 4242`, date future, CVC au hasard.
Fais le parcours complet avec deux téléphones : un demandeur, un intervenant.

## Réglages
- Délai de validation : 6 h (`REVIEW_HOURS` dans `supabase/functions/_shared/common.ts`).
- Commission : 15 % (`0.15` dans la migration SQL et `common.ts`, `COM` dans `web/app.js`).
- Essais de code : `MAX_CODE_TRIES = 5` dans `common.ts`.

## Avant d'ouvrir au public (obligatoire)
- Faire valider le modèle par un avocat : statut des intervenants, services à la personne, travaux (assurance décennale), conditions générales, mentions légales.
- Prévoir dans l'appli le prélèvement des cotisations des micro-entrepreneurs par la plateforme (obligation annoncée pour 2027 : à confirmer avec l'avocat ou l'expert-comptable).
- RGPD : politique de confidentialité, registre des traitements, durée de conservation des justificatifs.
- Assurance responsabilité civile de la plateforme.

## Tests
`tests/lancer.sh` rejoue chaque erreur de l'audit du 25/12/2026 sur une base jetable. GitHub le lance à chaque modification : si un test est rouge, le site n'est pas mis en ligne.
Après une modification du serveur : `python3 outils/versions.py`. Pour savoir si le serveur en ligne est à jour : `python3 outils/versions.py --en-ligne`.
