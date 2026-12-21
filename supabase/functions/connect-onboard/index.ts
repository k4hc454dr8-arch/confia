// Crée (ou reprend) le compte de versement de l'intervenant chez Stripe (Accounts v2, rôle « recipient »).
// Stripe y vérifie son identité et son IBAN : obligatoire pour recevoir de l'argent.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const SITE_URL = Deno.env.get("SITE_URL") ?? "https://k4hc454dr8-arch.github.io/confia";
const KEY = Deno.env.get("STRIPE_SECRET_KEY") ?? "";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": new URL(SITE_URL).origin,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function v2(method: string, path: string, body?: unknown) {
  const r = await fetch(`https://api.stripe.com${path}`, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, "Stripe-Version": "2026-12-16.endive", "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json();
  if (!r.ok) throw new Error(`Stripe ${r.status}: ${JSON.stringify(d?.error ?? d).slice(0, 800)}`);
  return d;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const { data: u } = await db.auth.getUser(token);
    const user = u?.user;
    if (!user) return json({ error: "Veuillez vous connecter." }, 401);
    const { data: priv } = await db.from("profiles_private").select("stripe_account_id, last_name").eq("id", user.id).single();
    const { data: pub } = await db.from("profiles").select("first_name").eq("id", user.id).single();
    let accountId = priv?.stripe_account_id as string | undefined;
    const body = await req.json().catch(() => ({}));

    // Au retour de Stripe : le compte peut-il recevoir des virements ?
    if (body.check) {
      if (!accountId) return json({ payouts_enabled: false });
      const a = await v2("GET", `/v2/core/accounts/${accountId}?include=configuration.recipient`);
      const ok = a?.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status === "active";
      await db.from("profiles_private").update({ payouts_enabled: ok }).eq("id", user.id);
      return json({ payouts_enabled: ok });
    }

    if (!accountId) {
      const acct = await v2("POST", "/v2/core/accounts", {
        contact_email: user.email,
        display_name: [pub?.first_name, priv?.last_name].filter(Boolean).join(" ") || undefined,
        dashboard: "express",
        identity: { country: "FR", entity_type: "individual" },
        defaults: { responsibilities: { fees_collector: "application", losses_collector: "application" } },
        configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } } },
        metadata: { user_id: user.id },
      });
      accountId = acct.id;
      await db.from("profiles_private").update({ stripe_account_id: accountId }).eq("id", user.id);
    }
    const link = await v2("POST", "/v2/core/account_links", {
      account: accountId,
      use_case: {
        type: "account_onboarding",
        account_onboarding: { configurations: ["recipient"], refresh_url: `${SITE_URL}/#versements`, return_url: `${SITE_URL}/#versements` },
      },
    });
    return json({ url: link.url });
  } catch (e) {
    console.error(e);
    return json({ error: "Erreur serveur, veuillez réessayer." }, 500);
  }
});
