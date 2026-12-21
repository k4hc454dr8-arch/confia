// Reçoit les confirmations de Stripe (paiement reçu, identité vérifiée, compte de versement prêt).
// Signature vérifiée : personne d'autre ne peut se faire passer pour Stripe.
import { admin, stripe } from "../_shared/common.ts";

// Deux points d'arrivée possibles chez Stripe : ton compte, et les comptes connectés (intervenants)
const secrets = [Deno.env.get("STRIPE_WEBHOOK_SECRET"), Deno.env.get("STRIPE_WEBHOOK_SECRET_CONNECT")].filter(Boolean) as string[];

Deno.serve(async (req) => {
  const raw = await req.text(), sig = req.headers.get("stripe-signature") ?? "";
  let event;
  for (const secret of secrets) {
    try { event = await stripe.webhooks.constructEventAsync(raw, sig, secret); break; } catch { /* essai suivant */ }
  }
  if (!event) return new Response("signature invalide", { status: 400 });

  switch (event.type) {
    case "checkout.session.completed": {
      const s: any = event.data.object;
      if (s.payment_status !== "paid") break;
      const pi = await stripe.paymentIntents.retrieve(s.payment_intent);
      await admin.from("jobs").update({
        status: "paid",
        payment_intent_id: pi.id,
        charge_id: pi.latest_charge,
        paid_at: new Date().toISOString(),
      }).eq("id", Number(s.metadata.job_id)).eq("status", "awaiting_payment");
      break;
    }
    case "identity.verification_session.verified": {
      const v: any = event.data.object;
      const uid = v.metadata.user_id;
      await admin.from("profiles_private").update({ identity_status: "verified" }).eq("id", uid);
      await admin.from("profiles").update({ id_verified: true }).eq("id", uid);
      break;
    }
    case "identity.verification_session.requires_input": {
      const v: any = event.data.object;
      await admin.from("profiles_private").update({ identity_status: "failed" }).eq("id", v.metadata.user_id);
      break;
    }
    case "account.updated": {
      const a: any = event.data.object;
      await admin.from("profiles_private")
        .update({ payouts_enabled: !!(a.payouts_enabled && a.capabilities?.transfers === "active") })
        .eq("stripe_account_id", a.id);
      break;
    }
  }
  return new Response("ok");
});
