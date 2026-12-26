# Corrections du 26/12/2026 : mise en place

Base et 14 fonctions du serveur : en place depuis le 26/12/2026.

**Reste à faire dans Stripe** : ajouter au webhook `charge.dispute.created`, `charge.dispute.closed` et `checkout.session.async_payment_succeeded`. Sans cela, les contestations bancaires restent invisibles.

La fonction `inventaire`, vide, peut être supprimée dans Supabase.

Avant l'argent réel : donner à la clé Stripe le droit de lire le nom et la date de naissance des pièces d'identité. Sinon toutes les inscriptions s'arrêtent, volontairement, avec une alerte.

## Règles choisies pendant la correction (faciles à changer)
| Règle | Valeur | Où |
|---|---|---|
| Un carton jaune s'efface | après 12 mois | `carton_jaune` dans la migration |
| Pas de carton si la mission est payée tard | moins de 2 h avant le début | `NOTICE_HOURS` |
| Code accepté après le créneau | 2 h | `CODE_GRACE_HOURS` |
| Travailler | seulement après accord sur le justificatif de domicile | `can_work` |
| Nouvelle photo de profil | visible après accord | `verrou_profil` |
| Nom, date de naissance, téléphone | modifiables par l'administrateur seulement | `admin_corriger` |

## Deuxième audit (26/12/2026)
Mauvaise foi, sécurité des personnes et abus. Chaque erreur corrigée a son test dans `tests/abus.test.ts` ; `tests/hasard.test.ts` joue des missions au hasard et vérifie chaque centime.
Migrations : `20261226000200_corrections_audit2.sql` puis, une fois le site en ligne, `20261226000300_profils_prives.sql`.
