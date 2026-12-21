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
      // Données vérifiées par Stripe sur la pièce d'identité
      const full: any = await stripe.identity.verificationSessions.retrieve(v.id, {
        expand: ["verified_outputs", "verified_outputs.dob"],
      });
      const o = full.verified_outputs ?? {};
      const norm = (x: string) => (x ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]/g, "");
      const dob = o.dob ? `${o.dob.year}-${o.dob.month}-${o.dob.day}` : "";
      let hash: string | null = null;
      // En mode test, Stripe renvoie la même fausse identité à tous : le contrôle « un compte par personne »
      // ne s'applique qu'en production (clés live).
      if (event.livemode && o.last_name && o.first_name && dob) {
        const bytes = new TextEncoder().encode(`${norm(o.last_name)}|${norm(o.first_name)}|${dob}`);
        hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))).map((b) => b.toString(16).padStart(2, "0")).join("");
      }
      // Un compte par personne : la même pièce déjà utilisée sur un autre compte → blocage
      if (hash) {
        const { data: other } = await admin.from("profiles_private").select("id").eq("identity_hash", hash).neq("id", uid).maybeSingle();
        if (other) {
          await admin.from("profiles_private").update({ identity_status: "duplicate" }).eq("id", uid);
          break;
        }
      }
      await admin.from("profiles_private").update({
        identity_status: "verified", identity_hash: hash,
        ...(o.last_name ? { last_name: o.last_name } : {}),
      }).eq("id", uid);
      // le nom affiché devient celui de la pièce d'identité
      await admin.from("profiles").update({
        id_verified: true,
        ...(o.first_name ? { first_name: o.first_name } : {}),
        ...(o.last_name ? { last_initial: o.last_name.trim()[0].toUpperCase() } : {}),
      }).eq("id", uid);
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
