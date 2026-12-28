// Banc d'essai : les vraies fonctions du serveur, la vraie base (jetable), les vraies règles d'accès.
// Seuls Stripe, la connexion et le stockage de fichiers sont imités. Aucun appel ne sort de la machine.
import postgres from "npm:postgres@3.4.5";
import Stripe from "npm:stripe@16.12.0";

export const URL_SB = "https://bsdmkjthbebklbwfgbph.supabase.co";
const SECRET = "secret-du-banc-d-essai-confia-0123456789", WH = "whsec_banc";
const PROJET = Deno.env.get("CONFIA_PROJET") ?? new URL("../..", import.meta.url).pathname;
export const sql = postgres("postgres://postgres@127.0.0.1:55432/postgres", { max: 3, onnotice: () => {} });
export const H = 3600_000;
export const dans = (h: number) => new Date(Date.now() + h * H).toISOString();

const b64 = (x: Uint8Array | string) => btoa(typeof x === "string" ? x : String.fromCharCode(...x)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function jwt(p: Record<string, unknown>) {
  const t = `${b64('{"alg":"HS256","typ":"JWT"}')}.${b64(JSON.stringify({ exp: 4102444800, ...p }))}`;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${t}.${b64(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(t))))}`;
}
for (const [k, v] of Object.entries({
  SUPABASE_URL: URL_SB, SUPABASE_SERVICE_ROLE_KEY: await jwt({ role: "service_role" }), STRIPE_SECRET_KEY: "sk_test_banc",
  STRIPE_WEBHOOK_SECRET: WH, SITE_URL: "https://confia-service.fr", RESEND_API_KEY: "x",
})) Deno.env.set(k, v);

// ───────── Faux Stripe : retient tout l'argent qui bouge ─────────
export const S = {
  sessions: new Map<string, any>(), paiements: new Map<string, any>(), identites: new Map<string, any>(),
  remboursements: [] as any[], virements: [] as any[], payouts: new Map<string, any[]>(), mouvements: new Map<string, any[]>(), soldes: new Map<string, number>(),
  autoPayouts: [] as any[], restreints: new Set<string>(), idem: new Map<string, any>(), panne: null as RegExp | null, muet: null as RegExp | null, comptes: [] as string[], lenteur: 0, n: 0,
};
const err = (m: string, code = "", s = 400) => new Response(JSON.stringify({ error: { type: "invalid_request_error", code, message: m } }), { status: s, headers: { "Content-Type": "application/json" } });
const ok = (b: unknown) => new Response(JSON.stringify(b), { headers: { "Content-Type": "application/json", "request-id": "r" } });
const id = (p: string) => `${p}_${++S.n}`;
async function fauxStripe(req: Request): Promise<Response> {
  const u = new URL(req.url), p = u.pathname.replace("/v1/", ""), f = new URLSearchParams(req.method === "POST" ? await req.text() : "");
  if (S.muet?.test(`${req.method} ${p}`)) return new Promise((_, non) => { const fin = () => non(new DOMException("Signal timed out.", "TimeoutError")); if (req.signal.aborted) fin(); req.signal.addEventListener("abort", fin); });
  if (S.lenteur) await new Promise((r) => setTimeout(r, S.lenteur));
  if (S.panne?.test(`${req.method} ${p}`)) return err("Panne simulée", "api_error", 402);
  const cle = req.headers.get("idempotency-key"), dejà = cle && S.idem.get(cle);
  if (dejà) return dejà.f === f.toString() ? ok(dejà.r) : err("Keys for idempotent requests can only be used with the same parameters", "idempotency_error");
  const rend = (r: any) => { if (cle) S.idem.set(cle, { f: f.toString(), r }); return ok(r); };
  let m;
  if (p === "checkout/sessions" && req.method === "POST") {
    const s = { id: id("cs"), object: "checkout.session", status: "open", payment_status: "unpaid", url: "", expires_at: Number(f.get("expires_at")),
      metadata: { job_id: f.get("metadata[job_id]") }, amount_total: Number(f.get("line_items[0][price_data][unit_amount]")), payment_intent: null };
    s.url = `https://checkout.stripe.com/${s.id}`; S.sessions.set(s.id, s); return rend(s);
  }
  if ((m = p.match(/^checkout\/sessions\/(\w+)(\/expire)?$/))) {
    const s = S.sessions.get(m[1]); if (!s) return err("No such session", "resource_missing", 404);
    if (m[2]) { if (s.status !== "open") return err("Only open sessions can be expired"); s.status = "expired"; }
    return ok(s);
  }
  if ((m = p.match(/^payment_intents\/(\w+)$/))) return ok(S.paiements.get(m[1]));
  if (/core\/accounts$/.test(p)) { const r = { id: id("acct") }; S.comptes.push(r.id); return rend(r); }
  if (/core\/account_links$/.test(p)) return ok({ url: "https://connect.stripe.com/x" });
  if ((m = p.match(/core\/accounts\/(\w+)$/))) return ok({ id: m[1], configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { status: S.restreints.has(m[1]) ? "restricted" : "active" } } } } } });
  if (p === "identity/verification_sessions") { const r = { id: id("vs"), status: "requires_input", url: "https://verify.stripe.com/x", last_error: null, metadata: {} }; S.identites.set(r.id, r); return rend(r); }
  if (p === "refunds") {
    const pi = S.paiements.get(f.get("payment_intent")!), reste = pi.amount - pi.rendu, a = f.has("amount") ? Number(f.get("amount")) : reste;
    if (!reste) return err("Charge has already been refunded.", "charge_already_refunded");
    if (a > reste) return err("Refund amount is greater than unrefunded amount");
    pi.rendu += a; const r = { id: id("re"), object: "refund", amount: a, payment_intent: pi.id }; S.remboursements.push(r); return rend(r);
  }
  if (p === "transfers") { const r = { id: id("tr"), object: "transfer", amount: Number(f.get("amount")), destination: f.get("destination"), groupe: f.get("transfer_group") }; S.virements.push(r); return rend(r); }
  if ((m = p.match(/^transfers\/(\w+)$/))) { const t = S.virements.find((x) => x.id === m![1]); return t && !req.headers.get("stripe-account") ? ok(t) : err("No such transfer", "", 404); }
  if ((m = p.match(/^identity\/verification_sessions\/(\w+)$/))) {
    const v = S.identites.get(m[1]), voir = u.search.includes("verified_outputs") || u.search.includes("expand");
    if (voir && v.cleSansDroit) return err("This key may not read verified_outputs", "", 403);
    const { cleSansDroit: _, verified_outputs, ...r } = v; return ok(voir ? { ...r, verified_outputs } : r);
  }
  if ((m = p.match(/^identity\/verification_sessions\/(\w+)\/cancel$/))) { const v = S.identites.get(m[1]); if (v.status !== "requires_input") return err("Cannot cancel"); v.status = "canceled"; return ok(v); }
  const cpt = req.headers.get("stripe-account") ?? "";
  if (p === "balance") return ok({ available: [{ currency: "eur", amount: S.soldes.get(cpt) ?? 0 }], pending: [] });
  if (p === "payouts" && req.method === "GET") return ok({ data: (S.payouts.get(cpt) ?? []).slice(0, Number(u.searchParams.get("limit") ?? 10)), has_more: false });
  if (p === "payouts") { const r = { id: id("po"), amount: Number(f.get("amount")), compte: cpt }; S.autoPayouts.push(r); return rend(r); }
  if (p === "balance_transactions") return ok({ data: S.mouvements.get(cpt) ?? [], has_more: false });
  return err(`Appel Stripe non prévu par le banc : ${req.method} ${p}`, "", 500);
}

// ───────── Aiguillage des appels réseau ─────────
const vrai = globalThis.fetch;
export const fichiers = new Set<string>();
export let rls: { panne: RegExp | null } = { panne: null };
globalThis.fetch = (async (i: any, init?: any) => {
  const r = new Request(i, init), u = new URL(r.url);
  if (u.host === "api.stripe.com") return fauxStripe(r);
  if (u.origin !== URL_SB) throw new Error("Appel réseau interdit pendant les tests : " + u.origin);
  if (u.pathname.startsWith("/rest/v1")) {
    if (rls.panne?.test(`${r.method} ${u.pathname}`)) return new Response('{"message":"base indisponible"}', { status: 503 });
    const h = new Headers(r.headers); h.delete("host");
    return vrai(`http://127.0.0.1:55433${u.pathname.slice(8)}${u.search}`, { method: r.method, headers: h, body: ["GET", "HEAD"].includes(r.method) ? undefined : await r.text() });
  }
  if (u.pathname === "/auth/v1/user") {
    try { const s = JSON.parse(atob((r.headers.get("authorization") ?? "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub; return ok({ id: s, email: "x@x.fr" }); }
    catch { return new Response("{}", { status: 401 }); }
  }
  if (u.pathname === "/auth/v1/admin/users" && r.method === "POST") {
    const b = await r.json(); const [x] = await sql`insert into auth.users(email, email_confirmed_at) values (${b.email}, now()) returning id, email`; return ok(x);
  }
  if (r.method === "GET" && u.pathname.startsWith("/storage/v1/object/")) { const n = decodeURIComponent(u.pathname.split("/object/")[1]); return fichiers.has(n) ? new Response("contenu de " + n) : new Response('{"statusCode":"404","error":"not_found","message":"Object not found"}', { status: 400, headers: { "Content-Type": "application/json" } }); }
  const m = u.pathname.match(/^\/storage\/v1\/object\/(list\/)?([\w-]+)\/?(.*)$/);
  if (m?.[1]) { const b = await r.json(); return ok([...fichiers].filter((x) => x.startsWith(`${m[2]}/${b.prefix}`)).map((x) => ({ name: x.split("/").pop() }))); }
  if (m && r.method === "DELETE") { const b = await r.json(); for (const x of b.prefixes) fichiers.delete(`${m[2]}/${x}`); return ok([]); }
  if (m && r.method === "POST") { fichiers.add(`${m[2]}/${m[3]}`); return ok({ Key: `${m[2]}/${m[3]}`, path: m[3] }); }
  throw new Error("Appel Supabase non prévu par le banc : " + r.method + " " + u.pathname);
}) as typeof fetch;

// ───────── Appeler une fonction du serveur ─────────
const F = new Map<string, (r: Request) => Promise<Response>>();
let file: Promise<unknown> = Promise.resolve(); // une seule fonction chargée à la fois
const fonction = (nom: string) => { const p = file.then(() => charger(nom)); file = p.catch(() => {}); return p; };
async function charger(nom: string) {
  if (!F.has(nom)) {
    let h: any; const avant = Deno.serve; (Deno as any).serve = (x: any) => { h = x; return {}; };
    try { await import(`file://${PROJET}/supabase/functions/${nom}/index.ts`); } finally { (Deno as any).serve = avant; }
    F.set(nom, h);
  }
  return F.get(nom)!;
}
export async function appel(nom: string, body: unknown, qui?: string, methode = "POST", entetes: Record<string, string> = {}) {
  const [{ value }] = await sql`select value from app_config where key = 'cron_secret'`;
  const r = await (await fonction(nom))(new Request(`${URL_SB}/functions/v1/${nom}`, {
    method: methode, headers: { "Content-Type": "application/json", ...entetes, ...(qui ? { Authorization: `Bearer ${await jwt({ sub: qui, role: "authenticated" })}` } : { "x-cron-secret": value }) },
    body: methode === "POST" ? JSON.stringify(body) : undefined }));
  const t = await r.text(); let d: any = t; try { d = JSON.parse(t); } catch { /* texte */ }
  return { status: r.status, d, headers: r.headers };
}
export async function webhook(type: string, objet: unknown, livemode = false) {
  const payload = JSON.stringify({ id: id("evt"), object: "event", type, livemode, data: { object: objet } });
  const sig = await new Stripe("sk_test_x").webhooks.generateTestHeaderStringAsync({ payload, secret: WH });
  const r = await (await fonction("stripe-webhook"))(new Request("https://x/", { method: "POST", headers: { "stripe-signature": sig }, body: payload }));
  return r.status;
}
/** La personne valide sa carte sur la page Stripe. Renvoie faux si la page n'est plus valable. */
export async function payer(session: string) {
  const s = S.sessions.get(session); if (s.status !== "open") return false;
  const pi = { id: id("pi"), object: "payment_intent", latest_charge: id("ch"), amount: s.amount_total, rendu: 0, metadata: s.metadata };
  S.paiements.set(pi.id, pi); Object.assign(s, { status: "complete", payment_status: "paid", payment_intent: pi.id });
  return { statut: await webhook("checkout.session.completed", s), pi, session: s };
}

// ───────── Agir comme un membre, avec les vraies règles d'accès ─────────
export async function api(qui: string | null, methode: string, chemin: string, body?: unknown) {
  const h: Record<string, string> = { "Content-Type": "application/json", Prefer: "return=representation" };
  if (qui) h.Authorization = `Bearer ${await jwt({ sub: qui, role: "authenticated" })}`;
  const r = await vrai(`http://127.0.0.1:55433/${chemin}`, { method: methode, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let d: any = t; try { d = JSON.parse(t); } catch { /* vide */ }
  return { ok: r.ok, status: r.status, d };
}
export const rpc = (qui: string | null, f: string, b: unknown = {}) => api(qui, "POST", `rpc/${f}`, b);

let tel = 10000000 + Math.floor((Date.now() / 10) % 8e7);
export async function membre(o: { adresse?: string; verifie?: boolean; prenom?: string; admin?: boolean } = {}) {
  const [{ id: u }] = await sql`insert into auth.users(email, email_confirmed_at) values (${crypto.randomUUID() + "@x.fr"}, now()) returning id`;
  await sql`update profiles set first_name = ${o.prenom ?? "Alex"}, last_initial = 'D', id_verified = ${o.verifie ?? true}, is_admin = ${o.admin ?? false},
    avatar_url = ${`${URL_SB}/storage/v1/object/public/avatars/${u}/1.jpg`} where id = ${u}`;
  await sql`update profiles_private set last_name = 'Dupont', phone = ${"+336" + ++tel}, birthdate = '1980-01-01', postal_address = '1 rue de la Paix, Lyon',
    address_status = ${o.adresse ?? "ok"}, payouts_enabled = true, stripe_account_id = ${"acct_" + u.slice(0, 8)}, location_consent_at = now() where id = ${u}`;
  return u as string;
}
export async function mission(demandeur: string, o: { debut?: number; fin?: number; cat?: string; proche?: number } = {}) {
  const [m] = await sql`insert into missions(requester, category, title, description, price_cents, city, slot_start, slot_end, created_at, proche_id)
    values (${demandeur}, ${o.cat ?? "menage"}, 'Ménage maison', 'Deux heures de ménage', 5000, 'Lyon', ${dans(o.debut ?? 72)}, ${dans(o.fin ?? (o.debut ?? 72) + 2)}, now() - interval '3 days' + interval '1 second' * 0, ${o.proche ?? null}) returning id`.catch(async () =>
    await sql`insert into missions(requester, category, title, description, price_cents, city, slot_start, slot_end, proche_id)
    values (${demandeur}, ${o.cat ?? "menage"}, 'Ménage maison', 'Deux heures de ménage', 5000, 'Lyon', ${dans(o.debut ?? 72)}, ${dans(o.fin ?? (o.debut ?? 72) + 2)}, ${o.proche ?? null}) returning id`);
  await sql`insert into mission_private(mission_id, address, lat, lng) values (${m.id}, '1 rue de la Paix', 45.76, 4.85)`;
  return Number(m.id);
}
/** Fait avancer le temps : déplace le créneau (en heures par rapport à maintenant). */
export const creneau = (m: number, debut: number, fin: number) =>
  sql.begin(async (t) => { await t`set local session_replication_role = replica`; await t`update missions set slot_start = ${dans(debut)}, slot_end = ${dans(fin)}, created_at = ${dans(Math.min(debut, 0) - 48)} where id = ${m}`; });
export async function postuler(m: number, w: string, prix = 5000) {
  const r = await api(w, "POST", "offers", { mission_id: m, worker: w, price_cents: prix });
  if (!r.ok) throw new Error("Candidature refusée : " + JSON.stringify(r.d));
  return Number(r.d[0].id);
}
export async function accepter(offre: number, d: string) {
  const r = await rpc(d, "accept_offer", { p_offer: offre });
  if (!r.ok) throw new Error("Acceptation refusée : " + JSON.stringify(r.d));
  return Number(r.d);
}
export const job = async (j: number) => (await sql`select * from jobs where id = ${j}`)[0];
export const session = async (j: number, d: string) => { const r = await appel("pay", { job_id: j }, d); return r.d.url?.split("/").pop() as string; };
/** Mission réservée et payée. `payeAvant` : combien d'heures avant le début le paiement a eu lieu. */
export async function payee(o: { cat?: string; debut?: number; fin?: number; payeAvant?: number; proche?: boolean } = {}) {
  const d = await membre(), w = await membre();
  const m = await mission(d, { cat: o.cat }), of = await postuler(m, w), j = await accepter(of, d);
  const p = await payer(await session(j, d)) as any;
  if ((await job(j)).status !== "paid") throw new Error("Mise en place : paiement non pris en compte");
  if (o.debut !== undefined) { await creneau(m, o.debut, o.fin ?? o.debut + 2); await sql`update jobs set paid_at = ${dans(o.debut - (o.payeAvant ?? 48))} where id = ${j}`; }
  return { d, w, m, of, j, pi: p.pi };
}
export const cartons = async (u: string) => (await sql`select yellow_cards, excluded, banned_until from profiles where id = ${u}`)[0];
export const alertes = async (genre: string) => await sql`select * from alertes where genre = ${genre} and fermee_at is null`;
export async function remise() {
  await sql`update jobs set status = 'cancelled', refund_id = 'x', transfer_id = 'x' where status in ('paid','in_review','awaiting_payment','disputed')`;
  await sql.unsafe("do $$ begin if to_regclass('public.alertes') is not null then delete from public.alertes; end if; end $$");
  S.remboursements.length = S.virements.length = S.autoPayouts.length = 0; S.panne = S.muet = null; S.lenteur = 0; S.comptes.length = 0; rls.panne = null;
}
