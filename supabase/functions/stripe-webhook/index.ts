// Reçoit les confirmations de Stripe (paiement reçu, identité vérifiée, compte de versement prêt).
// Signature vérifiée : personne d'autre ne peut se faire passer pour Stripe.
import { suivi } from "../_shared/suivi.ts";
import { VERSION } from "./version.ts";
import { admin, alerteFinie, alerter, applyIdentity, compterIdentite, eur, openDispute, stripe, sur } from "../_shared/common.ts";

// Deux points d'arrivée possibles chez Stripe : ton compte, et les comptes connectés (intervenants)
const secrets = [Deno.env.get("STRIPE_WEBHOOK_SECRET"), Deno.env.get("STRIPE_WEBHOOK_SECRET_CONNECT")].filter(Boolean) as string[];

// Paiement reçu. S'il ne peut servir à rien (mission annulée, déjà payée, créneau commencé), il est rendu aussitôt.
async function paiementRecu(s: any) {
  if (s.payment_status !== "paid") return;
  const pi = await stripe.paymentIntents.retrieve(s.payment_intent), id = Number(s.metadata?.job_id);
  if (!id) return;
  const job: any = sur(await admin.from("jobs").select("*, missions(slot_start)").eq("id", id).maybeSingle());
  if (job?.payment_intent_id === pi.id) return; // Stripe répète parfois ses messages
  const aTemps = job && Date.parse(job.missions.slot_start) > Date.now();
  if (aTemps) {
    const pris = sur(await admin.from("jobs").update({
      status: "paid", payment_intent_id: pi.id, charge_id: pi.latest_charge, paid_at: new Date().toISOString(),
    }).eq("id", id).eq("status", "awaiting_payment").select("id"));
    if (pris?.length) return;
    // un message identique traité au même instant
    const encore: any = sur(await admin.from("jobs").select("payment_intent_id").eq("id", id).maybeSingle());
    if (encore?.payment_intent_id === pi.id) return;
  }
  await stripe.refunds.create({ payment_intent: pi.id }, { idempotencyKey: `orphelin_${pi.id}` })
    .catch((e: any) => { if (e?.code !== "charge_already_refunded") throw e; });
  if (job?.status === "awaiting_payment") {
    sur(await admin.from("jobs").update({ status: "cancelled", cancel_reason: "paiement_tardif", closed_at: new Date().toISOString() }).eq("id", id).eq("status", "awaiting_payment"));
    sur(await admin.rpc("remettre_en_ligne", { p_mission: job.mission_id, p_garder: false }));
  }
  await alerter("paiement_orphelin", pi.id, `Un paiement de ${eur(pi.amount)} est arrivé pour la mission ${id}, qui ne pouvait plus être payée. Il a été remboursé automatiquement.`);
}

// Le demandeur conteste le paiement auprès de sa banque
async function contestation(d: any, close: boolean) {
  const job: any = d.payment_intent ? sur(await admin.from("jobs").select("id, status, requester").eq("payment_intent_id", d.payment_intent).maybeSingle()) : null;
  if (!close) {
    if (job) {
      sur(await admin.from("jobs").update({ banque: "ouverte", banque_at: new Date().toISOString() }).eq("id", job.id));
      sur(await admin.from("profiles_private").update({ paiement_bloque: true }).eq("id", job.requester)); // plus de nouvelle demande en attendant
      if (["paid", "in_review"].includes(job.status)) await openDispute(job.id, "Contestation bancaire du demandeur. L'argent reste bloqué jusqu'à la réponse de la banque.", null);
    }
    return alerter("contestation_bancaire", d.id, `Contestation bancaire${job ? ` sur la mission ${job.id}` : ""}${d.amount ? ` (${eur(d.amount)})` : ""}. ${job?.status === "released" ? "L'intervenant est déjà payé : s'il n'a pas encore viré cette somme, elle est retenue dans son porte-monnaie. " : ""}Envoyez vite les preuves (photos, code, horaires) dans Stripe, rubrique Litiges : le délai est court.`);
  }
  const perdue = d.status === "lost";
  if (job) {
    sur(await admin.from("jobs").update({ banque: perdue ? "perdue" : "gagnee", banque_at: new Date().toISOString() }).eq("id", job.id));
    // gagnée : il peut de nouveau demander ; perdue : seul l'administrateur peut rouvrir
    if (!perdue) sur(await admin.from("profiles_private").update({ paiement_bloque: false }).eq("id", job.requester));
    if (perdue) {
      // la banque a déjà rendu l'argent au demandeur : on clôt sans rembourser une deuxième fois
      const clos = sur(await admin.from("jobs").update({ status: "refunded", refund_id: "banque", closed_at: new Date().toISOString() })
        .eq("id", job.id).in("status", ["paid", "in_review", "disputed"]).select("mission_id"));
      if (clos?.length) {
        sur(await admin.from("missions").update({ status: "closed" }).eq("id", (clos[0] as any).mission_id));
        sur(await admin.from("disputes").update({ status: "refund", decided_at: new Date().toISOString(), note: "Tranché par la banque" }).eq("job_id", job.id).eq("status", "open"));
      }
    }
  }
  await alerteFinie("contestation_bancaire", d.id);
  await alerter("contestation_resultat", d.id, `Contestation bancaire ${perdue ? "perdue : la banque a rendu l'argent au demandeur, qui ne peut plus faire de demande. Si l'intervenant avait été payé et ne doit pas garder l'argent, reprenez-le dans Stripe (annuler le transfert)" : "gagnée : vous pouvez trancher le litige normalement"}${job ? ` (mission ${job.id})` : ""}.`);
}

// Stripe n'a pas pu rendre l'argent (carte fermée, par exemple) : il revient chez Confia et le demandeur n'a rien reçu
async function remboursementEchoue(r: any) {
  if (r.status !== "failed") return;
  const job: any = r.payment_intent ? sur(await admin.from("jobs").select("id").eq("payment_intent_id", r.payment_intent).maybeSingle()) : null;
  await alerter("remboursement_echoue", r.id, `Le remboursement de ${eur(r.amount)}${job ? ` de la mission ${job.id}` : ""} n'est pas arrivé : la banque l'a refusé. Le demandeur n'a rien reçu et l'argent est revenu sur le compte Stripe de Confia. Contactez-le pour le rembourser autrement.`);
}

Deno.serve(suivi(VERSION, async (req) => {
  const raw = await req.text(), sig = req.headers.get("stripe-signature") ?? "";
  let event;
  for (const secret of secrets) {
    try { event = await stripe.webhooks.constructEventAsync(raw, sig, secret); break; } catch { /* essai suivant */ }
  }
  if (!event) return new Response("signature invalide", { status: 400 });

  // En cas de panne on répond « erreur » : Stripe réessaie pendant 3 jours. Répondre « ok » perdrait le paiement.
  try { switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": await paiementRecu(event.data.object); break;
    case "charge.dispute.created": await contestation(event.data.object, false); break;
    case "charge.dispute.closed": await contestation(event.data.object, true); break;
    case "refund.failed":
    case "charge.refund.updated": await remboursementEchoue(event.data.object); break;
    case "identity.verification_session.verified":
    case "identity.verification_session.requires_input": {
      await compterIdentite(event.data.object, event.id);
      await applyIdentity((event.data.object as any).id);
      break;
    }
    case "account.updated": {
      const a: any = event.data.object;
      await admin.from("profiles_private")
        .update({ payouts_enabled: !!(a.payouts_enabled && a.capabilities?.transfers === "active") })
        .eq("stripe_account_id", a.id);
      break;
    }
  } } catch (e) { console.error(event.type, e); return new Response("erreur, à renvoyer", { status: 500 }); }
  return new Response("ok");
}));
