// Porte-monnaie de l'intervenant : l'argent est gardé par Stripe sur son propre compte (jamais par Confia).
// Lecture du solde, historique, et virement vers sa banque (instantané si sa banque l'accepte, sinon classique).
import { retenue } from "../_shared/retenue.ts";
import { suivi } from "../_shared/suivi.ts";
import { VERSION } from "./version.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { fetchLimite, sansReponse } from "../_shared/delai.ts";

const KEY = Deno.env.get("STRIPE_SECRET_KEY") ?? "";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false }, global: { fetch: fetchLimite } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

// Appel à Stripe au nom du compte de l'intervenant
async function stripe(account: string, method: string, path: string, form?: Record<string, string>, idem?: string) {
  const r = await fetchLimite(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${KEY}`, "Stripe-Version": "2026-12-16.endive", ...(account ? { "Stripe-Account": account } : {}),
      ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}), ...(idem ? { "Idempotency-Key": idem } : {}),
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
  });
  const d = await r.json();
  if (!r.ok) throw new Error(`Stripe ${r.status} ${path}: ${JSON.stringify(d?.error ?? d).slice(0, 600)}`);
  return d;
}

const euros = (l: any[] | undefined) => (l ?? []).filter((x) => x.currency === "eur").reduce((s, x) => s + x.amount, 0);

// Ce qui peut être viré : tout, sauf une somme contestée par le demandeur auprès de sa banque
async function balance(account: string, uid: string) {
  const b = await stripe(account, "GET", "balance?expand[]=instant_available.net_available");
  // net_available ne liste que les comptes bancaires qui acceptent l'instantané
  const nets = (b.instant_available ?? []).filter((x: any) => x.currency === "eur").flatMap((x: any) => x.net_available ?? []);
  const best = nets.sort((x: any, y: any) => y.amount - x.amount)[0];
  const instant = Math.min(best?.amount ?? 0, 999900), brut = euros(b.instant_available);
  // Frais réglés dans Stripe (Connect → tarification des virements instantanés) : Stripe les retire lui-même du virement
  const instant_fee = best?.amount ? Math.round(instant * Math.max(0, brut - best.amount) / best.amount) : 0;
  const dispo = euros(b.available), pending = euros(b.pending), retenu = Math.min(dispo + pending, (await retenue(db, (c) => stripe("", "GET", c), uid)).total);
  const libre = dispo + pending - retenu; // l'instantané retire aussi ses frais du porte-monnaie
  const vite = instant + instant_fee > libre ? Math.max(0, Math.floor(libre * instant / (instant + instant_fee))) : instant;
  return { total: dispo + pending, retenu, available: Math.min(dispo, libre), pending, instant: vite, instant_fee: vite === instant ? instant_fee : Math.max(0, libre - vite), destination: best?.destination as string | undefined };
}

Deno.serve(suivi(VERSION, async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const { data: u } = await db.auth.getUser((req.headers.get("Authorization") ?? "").replace("Bearer ", ""));
    if (!u?.user) return json({ error: "Veuillez vous connecter." }, 401);
    const { data: priv } = await db.from("profiles_private").select("stripe_account_id, payouts_enabled").eq("id", u.user.id).single();
    const account = priv?.stripe_account_id as string | undefined;
    if (!account || !priv?.payouts_enabled) return json({ error: "Ajoutez d'abord votre compte bancaire." }, 409);
    const body = await req.json().catch(() => ({}));

    if (body.action === "payout") {
      const instant = body.method === "instant";
      const b = await balance(account, u.user.id);
      // Le montant est toujours calculé ici, jamais reçu du téléphone
      const amount = instant ? b.instant : b.available;
      if (amount < (instant ? 40 : 100)) return json({ error: "Il n'y a rien à virer pour le moment." }, 409);
      try {
        const p = await stripe(account, "POST", "payouts", {
          amount: String(amount), currency: "eur", method: instant ? "instant" : "standard",
          ...(instant && b.destination ? { destination: b.destination } : {}),
        }, `wallet_${account}_${instant ? "i" : "s"}_${amount}_${Math.floor(Date.now() / 60000)}`);
        return json({ ok: true, amount: p.amount, arrival: p.arrival_date, method: p.method });
      } catch (e) {
        console.error(e);
        if (sansReponse(e)) return json({ error: "Stripe n'a pas répondu : le virement est peut-être parti. Attendez quelques minutes et regardez votre porte-monnaie avant de recommencer." }, 504);
        return json({ error: instant ? "Le virement instantané n'a pas marché. Votre argent est toujours là : essayez le virement classique." : "Le virement n'a pas marché. Votre argent est toujours là, réessayez plus tard." }, 502);
      }
    }

    // L'argent reste dans le porte-monnaie jusqu'à ce que la personne demande un virement
    let manual = false;
    try {
      const s = await stripe(account, "GET", "balance_settings");
      manual = s?.payments?.payouts?.schedule?.interval === "manual";
      if (!manual) { await stripe(account, "POST", "balance_settings", { "payments[payouts][schedule][interval]": "manual" }); manual = true; }
    } catch (e) { console.error("réglage manuel", e); }

    const [b, payouts, pend] = await Promise.all([
      balance(account, u.user.id),
      stripe(account, "GET", "payouts?limit=10"),
      stripe(account, "GET", "balance_transactions?limit=50"),
    ]);
    const next = (pend.data ?? []).filter((t: any) => t.status === "pending" && t.net > 0).map((t: any) => t.available_on).sort()[0] ?? null;
    const { data: auto_jours } = await db.rpc("reglage", { p_cle: "virement_auto_jours", p_defaut: 14, p_min: 1, p_max: 75 });
    return json({
      auto_jours, total: b.total, retenu: b.retenu, available: b.available, pending: b.pending, instant: b.instant, instant_fee: b.instant_fee, next, manual,
      payouts: (payouts.data ?? []).map((p: any) => ({ amount: p.amount, status: p.status, method: p.method, created: p.created, arrival: p.arrival_date })),
    });
  } catch (e) {
    console.error(e);
    return json({ error: "Porte-monnaie indisponible, veuillez réessayer." }, 500);
  }
}));
