// L'argent ne peut pas rester plus de 90 jours sur le compte Stripe d'un intervenant (règle Stripe, France).
// L'intervenant peut virer son argent quand il veut. S'il l'oublie, cette fonction (chaque jour) le vire au bout de
// `virement_auto_jours` (réglage, 75 au plus pour garder 15 jours de marge). Compte fermé : dès que l'argent est disponible,
// mais pas dans les 14 jours qui suivent une mission payée. Une somme contestée à la banque est retenue, elle seule (voir retenue.ts).
import { ALERTE, retenue } from "../_shared/retenue.ts";
import { suivi } from "../_shared/suivi.ts";
import { VERSION } from "./version.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { fetchLimite } from "../_shared/delai.ts";

const KEY = Deno.env.get("STRIPE_SECRET_KEY") ?? "";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false }, global: { fetch: fetchLimite } });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const JOUR = 86400;
const eur = (l: any[] | undefined) => (l ?? []).filter((x: any) => x.currency === "eur").reduce((s: number, x: any) => s + x.amount, 0);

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
  if (!r.ok) throw new Error(`Stripe ${r.status} ${path}: ${JSON.stringify(d?.error ?? d).slice(0, 400)}`);
  return d;
}

async function peutRecevoir(account: string): Promise<boolean | null> {
  try {
    const r = await fetchLimite(`https://api.stripe.com/v2/core/accounts/${account}?include[0]=configuration.recipient`, { headers: { Authorization: `Bearer ${KEY}`, "Stripe-Version": "2026-12-16.endive" } });
    if (!r.ok) return null;
    const s = (await r.json())?.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status;
    return s ? s === "active" : null; // réponse inattendue : on ne change rien
  } catch { return null; }
}

const notify = (type: string, id: string, extra: Record<string, unknown> = {}) =>
  db.from("app_config").select("value").eq("key", "cron_secret").single().then(({ data }) =>
    fetchLimite(`${Deno.env.get("SUPABASE_URL")}/functions/v1/notify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-cron-secret": String(data?.value ?? "") },
      body: JSON.stringify({ type, id, ...extra }),
    }).catch((e) => console.error("notify", String(e).slice(0, 200))));

// Depuis quand l'argent attend : le plus ancien encaissement qui suit le dernier virement.
// Sur le compte de l'intervenant, l'argent reçu apparaît en « payment » ; « advance » correspond à un virement instantané déjà payé.
async function depuis(account: string): Promise<{ debut: number | null; dernier: number }> {
  // Un virement raté rend l'argent : il ne compte pas, sinon il remettrait les 90 jours à zéro
  const po = await stripe(account, "GET", "payouts?limit=50");
  const dernier = (po.data ?? []).find((x: any) => !["failed", "canceled"].includes(x.status))?.created ?? 0;
  // Stripe renvoie les mouvements du plus récent au plus ancien, 100 par page.
  // Ne lire que la première page ferait croire que l'argent est plus récent
  // qu'il ne l'est, et le virement automatique partirait trop tard.
  let plusAncien: number | null = null, apres = "", pages = 0;
  while (pages++ < 20) {
    const tx = await stripe(account, "GET", `balance_transactions?limit=100${apres}`);
    const lot = tx.data ?? [];
    for (const t of lot) {
      // Encaissé avant le dernier virement mais pas encore disponible ce jour-là : cet argent attend toujours
      if (Math.max(t.created, t.available_on ?? 0) > dernier && t.amount > 0 && (t.type === "payment" || t.type === "transfer")) {
        if (plusAncien === null || t.created < plusAncien) plusAncien = t.created;
      }
    }
    // Inutile de remonter plus loin : tout le reste précède le dernier virement.
    if (!tx.has_more || !lot.length || lot[lot.length - 1].created <= dernier - 30 * JOUR) break;
    apres = `&starting_after=${lot[lot.length - 1].id}`;
  }
  return { debut: plusAncien, dernier };
}

Deno.serve(suivi(VERSION, async (req) => {
  const { data: cfg } = await db.from("app_config").select("value").eq("key", "cron_secret").single();
  if (!cfg?.value || req.headers.get("x-cron-secret") !== cfg.value) return new Response("non", { status: 401 });

  const body = await req.json().catch(() => ({} as any));
  const { data: gens, error } = await db.from("profiles_private")
    .select("id, stripe_account_id, payouts_enabled, payout_warned_at, profiles(closed_at)").not("stripe_account_id", "is", null);
  if (error) throw error; // la tâche n'est pas notée réussie : la veille préviendra
  const { data: jours, error: e2 } = await db.rpc("reglage", { p_cle: "virement_auto_jours", p_defaut: 14, p_min: 1, p_max: 75 });
  if (e2) throw e2;
  const now = Math.floor(Date.now() / 1000), out: Record<string, unknown>[] = [];

  for (const p of gens ?? []) {
    try {
      // Stripe peut désactiver un compte après coup : sans ce contrôle, l'intervenant accepterait des missions sans pouvoir être payé
      const actif = await peutRecevoir(p.stripe_account_id!);
      if (actif !== null && actif !== !!p.payouts_enabled) { p.payouts_enabled = actif; if (!body.dry) await db.from("profiles_private").update({ payouts_enabled: actif }).eq("id", p.id); }
      const b = await stripe(p.stripe_account_id!, "GET", "balance");
      const attente = eur(b.pending), brut = eur(b.available);
      if (brut + attente <= 0) continue;
      const r = await retenue(db, (c) => stripe("", "GET", c), p.id), dispo = Math.max(0, Math.min(brut, brut + attente - r.total));
      // Une somme contestée va se libérer : l'administrateur est prévenu dès le 45e jour (un mois avant), puis 14 et 3 jours avant
      const jourFr = (t: number) => new Date(t * 1000).toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: "Europe/Paris" });
      for (const x of body.dry ? [] : r.retenues) {
        const quoi = `Mission ${x.job} : ${(x.somme / 100).toFixed(2).replace(".", ",")} € contestés à la banque${x.perdue ? " (contestation PERDUE)" : ""} sont encore retenus chez l'intervenant.`;
        const dire = async (genre: string, m: string) => { const { error } = await db.rpc("alerter", { p_genre: genre, p_ref: String(x.job), p_message: m }); if (error) throw error; };
        if (!x.prevenu && now >= x.verse + ALERTE) {
          await db.rpc("alerte_finie", { p_genre: "liberation_proche", p_ref: String(x.job) }); // une ancienne alerte encore ouverte empêcherait la nouvelle
          await dire("liberation_proche", `URGENT : ${quoi} Cette somme pourra partir vers sa banque le ${jourFr(x.libre)}. Si elle doit revenir à Confia, annulez le transfert dans Stripe avant cette date : Stripe ne permet pas de la garder plus de 90 jours.`);
          const { error: e4 } = await db.from("jobs").update({ banque_prevenu_at: new Date().toISOString() }).eq("id", x.job); if (e4) throw e4;
        } else if (x.prevenu && x.libre - now <= 14 * JOUR) await dire(x.libre - now <= 3 * JOUR ? "liberation_3_jours" : "liberation_14_jours", `URGENT, ${x.libre - now <= 3 * JOUR ? "DERNIER RAPPEL" : "RAPPEL"} : ${quoi} Elle pourra partir le ${jourFr(x.libre)}.`);
      }
      const { debut: premier, dernier } = await depuis(p.stripe_account_id!);
      // Somme libérée après une contestation et jamais virée depuis : elle attend depuis son versement, même si d'autres virements sont partis
      const attendent = [...(premier ? [premier] : []), ...r.liberees.filter((l) => l.libre > dernier).map((l) => l.verse)];
      const debut = attendent.length ? Math.min(...attendent) : null;
      const ferme = !!(p as any).profiles?.closed_at, AUTO = ferme ? 0 : Number(jours) * JOUR, RAPPEL = AUTO > 21 * JOUR ? AUTO - 15 * JOUR : AUTO;
      if (!debut) continue;
      const age = now - debut;
      if (body.dry) { out.push({ id: p.id, jours: Math.round(age / JOUR), dispo, attente, banque: !!p.payouts_enabled }); continue; }
      if (age < RAPPEL) continue;
      if (ferme && age < 75 * JOUR) {
        const { data: recente, error: e3 } = await db.rpc("mission_payee_recente", { p_user: p.id });
        if (e3) throw e3;
        if (recente) { out.push({ id: p.id, action: "retenu", raison: "mission_recente" }); continue; }
      }
      if (ferme && r.total) await db.rpc("alerter", { p_genre: "compte_ferme_bloque", p_ref: p.id, p_message: `Compte fermé : ${(r.total / 100).toFixed(2).replace(".", ",")} € contestés à la banque sont retenus. Si cet argent doit revenir à Confia, reprenez-le dans Stripe. Vous serez prévenu un mois avant qu'il puisse partir.` });
      else await db.rpc("alerte_finie", { p_genre: "compte_ferme_bloque", p_ref: p.id });

      // un seul message par semaine et par personne
      const prevenu = p.payout_warned_at ? (now - Math.floor(new Date(p.payout_warned_at).getTime() / 1000)) : Infinity;

      if (age >= AUTO && p.payouts_enabled && dispo > 0) {
        await stripe(p.stripe_account_id!, "POST", "payouts",
          { amount: String(dispo), currency: "eur", description: "Virement automatique Confia" },
          `auto-${p.id}-${dernier}-${dispo}`);
        await db.from("profiles_private").update({ payout_warned_at: new Date().toISOString() }).eq("id", p.id);
        await notify("payout_auto", p.id, { amount: dispo });
        out.push({ id: p.id, action: "vire", dispo });
      } else if (!ferme && prevenu > 7 * JOUR && !(p.payouts_enabled && age >= AUTO)) {
        await db.from("profiles_private").update({ payout_warned_at: new Date().toISOString() }).eq("id", p.id);
        await notify("payout_warn", p.id, { amount: dispo + attente, bank: !!p.payouts_enabled, jours: Math.max(0, Math.round((AUTO - age) / JOUR)) });
        out.push({ id: p.id, action: "rappel", jours: Math.round((AUTO - age) / JOUR) });
      }
      await db.rpc("alerte_finie", { p_genre: "virement_rate", p_ref: p.id });
    } catch (e) {
      console.error("payout-due", p.id, String(e).slice(0, 300));
      await db.rpc("alerter", { p_genre: "virement_rate", p_ref: p.id, p_message: `Le porte-monnaie d'un intervenant n'a pas pu être contrôlé ou viré. (${String(e).slice(0, 250)})` });
    }
  }
  if (!body.dry) await db.rpc("tache_ok", { p_nom: "payout-due" });
  return json({ ok: true, traite: (gens ?? []).length, out });
}));
