// Crée (ou reprend) le compte de versement de l'intervenant chez Stripe.
// Stripe y vérifie aussi son identité et son IBAN : obligatoire pour recevoir de l'argent.
import { admin, currentUser, handler, json, SITE_URL, stripe } from "../_shared/common.ts";

Deno.serve(handler(async (req) => {
  const user = await currentUser(req);
  const { data: priv } = await admin.from("profiles_private").select("stripe_account_id").eq("id", user.id).single();
  let accountId = priv?.stripe_account_id as string | undefined;
  if (!accountId) {
    const acct = await stripe.accounts.create({
      type: "express",
      country: "FR",
      business_type: "individual",
      capabilities: { transfers: { requested: true } },
      metadata: { user_id: user.id },
    });
    accountId = acct.id;
    await admin.from("profiles_private").update({ stripe_account_id: accountId }).eq("id", user.id);
  }
  const link = await stripe.accountLinks.create({
    account: accountId,
    type: "account_onboarding",
    refresh_url: `${SITE_URL}/#versements`,
    return_url: `${SITE_URL}/#versements`,
  });
  return json({ url: link.url });
}));
