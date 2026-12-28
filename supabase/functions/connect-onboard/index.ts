// Crée (ou reprend) le compte de versement de l'intervenant chez Stripe (Accounts v2, rôle « recipient »).
// Stripe y vérifie son identité et son IBAN : obligatoire pour recevoir de l'argent.
import { suivi } from "../_shared/suivi.ts";
import { VERSION } from "./version.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { fetchLimite, sansReponse } from "../_shared/delai.ts";

const SITE_URL = Deno.env.get("SITE_URL") ?? "https://confia-service.fr";
const KEY = Deno.env.get("STRIPE_SECRET_KEY") ?? "";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false }, global: { fetch: fetchLimite } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

class Refus extends Error {} // Stripe a répondu non : rien n'a été créé
async function v2(method: string, path: string, body?: unknown, cle?: string) {
  const r = await fetchLimite(`https://api.stripe.com${path}`, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, "Stripe-Version": "2026-12-16.endive", "Content-Type": "application/json", ...(cle ? { "Idempotency-Key": cle } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json();
  if (!r.ok) throw new (r.status < 500 && ![409, 429].includes(r.status) ? Refus : Error)(`Stripe ${r.status}: ${JSON.stringify(d?.error ?? d).slice(0, 800)}`);
  return d;
}

const sha = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))).slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");

Deno.serve(suivi(VERSION, async (req) => {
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
      const a = await v2("GET", `/v2/core/accounts/${accountId}?include[0]=configuration.recipient&include[1]=requirements`);
      const ok = a?.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status === "active";
      await db.from("profiles_private").update({ payouts_enabled: ok }).eq("id", user.id);
      // todo : reste-t-il quelque chose à remplir par la personne ? (sinon, c'est Stripe qui vérifie)
      const todo = !ok && (a?.requirements?.entries ?? []).some((r: any) =>
        r.awaiting_action_from === "user" && ["currently_due", "past_due"].includes(r.minimum_deadline?.status));
      return json({ payouts_enabled: ok, todo });
    }

    if (!accountId) {
      const base = {
        contact_email: user.email,
        display_name: [pub?.first_name, priv?.last_name].filter(Boolean).join(" ") || undefined,
        dashboard: "express",
        identity: { country: "FR", entity_type: "individual" },
        defaults: { responsibilities: { fees_collector: "application", losses_collector: "application" } },
        configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } } },
        metadata: { user_id: user.id },
      };
      // Site et activité remplis d'avance : une question de moins. Si Stripe les refuse, on crée le compte sans.
      const profile = { business_url: "https://confia-service.fr", product_description: "Services à la personne entre particuliers, réservés sur Confia (ménage, courses, bricolage, compagnie)." };
      // Même demande = même clé : deux touches en même temps, ou un nouvel essai après une coupure, donnent un seul compte
      const creer = async (b: unknown) => v2("POST", "/v2/core/accounts", b, `connect_${user.id}_${await sha(JSON.stringify(b))}`);
      const acct = await creer({ ...base, defaults: { ...base.defaults, profile } })
        .catch((e) => { if (!(e instanceof Refus)) throw e; console.error("profil prérempli refusé", e); return creer(base); });
      // Le premier compte enregistré gagne : un autre appel ne peut plus le remplacer
      const { data: pris, error } = await db.from("profiles_private").update({ stripe_account_id: acct.id }).eq("id", user.id).is("stripe_account_id", null).select("id");
      if (error) throw error;
      if (pris?.length) accountId = acct.id;
      else accountId = (await db.from("profiles_private").select("stripe_account_id").eq("id", user.id).single()).data?.stripe_account_id;
      if (!accountId) throw new Error("compte de versement non enregistré");
    }
    const link = await v2("POST", "/v2/core/account_links", {
      account: accountId,
      use_case: {
        type: "account_onboarding",
        account_onboarding: { refresh_url: `${SITE_URL}/#versements`, return_url: `${SITE_URL}/#versements` },
      },
    });
    return json({ url: link.url });
  } catch (e) {
    console.error(e);
    if (sansReponse(e)) return json({ error: "Stripe n'a pas répondu. Réessayez dans une minute." }, 504);
    return json({ error: "Erreur serveur, veuillez réessayer." }, 500);
  }
}));
