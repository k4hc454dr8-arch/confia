// Outils communs aux fonctions serveur
import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import Stripe from "npm:stripe@16.12.0";
import { fetchLimite } from "./delai.ts";

export const SITE_URL = Deno.env.get("SITE_URL") ?? "https://confia-service.fr";
export const REVIEW_HOURS = Number(Deno.env.get("REVIEW_HOURS") ?? "6"); // délai de validation
export const MAX_CODE_TRIES = 5;
export const LATE_CANCEL_HOURS = 24;      // annulation « au dernier moment » = moins de 24 h avant le début
export const LATE_CANCEL_FEE = 0.30;      // frais pour le demandeur qui annule tard : 30 % du prix…
export const LATE_CANCEL_WORKER_SHARE = 0.15; // …dont 15 % reversés à l'intervenant qui s'était libéré (le reste pour Confia)
export const BAN_HOURS = 48;              // carton jaune : pas de candidature pendant 48 h
export const NO_SHOW_GRACE_HOURS = 2;     // sans « Commencer » 2 h après la fin du créneau = absence
export const NOTICE_HOURS = 2;            // carton seulement si la mission était payée au moins 2 h avant le début (sinon : prévenu trop tard)
export const RETARD_MIN = 15;              // le demandeur peut dire « il n'est pas venu » 15 min après le début
export const ABANDON_HOURS = 72;          // commencée, jamais terminée, personne ne répond : l'équipe tranche après 72 h
export const CODE_GRACE_HOURS = 2;        // le code reste accepté 2 h après la fin du créneau
export const RED_CARD_AFTER = 2;          // 2 cartons jaunes = carton rouge (exclusion définitive)

export const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY") ?? "", {
  apiVersion: "2024-06-20",
  httpClient: Stripe.createFetchHttpClient(),
  timeout: 20_000, maxNetworkRetries: 2, // le SDK garde la même clé quand il réessaie : jamais deux paiements
});

// Client « admin » : contourne les règles RLS, à n'utiliser que côté serveur
export const admin: SupabaseClient = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false }, global: { fetch: fetchLimite } },
);

export const cors = {
  "Access-Control-Allow-Origin": "*", // accès par jeton (pas de cookie) : toute origine peut appeler, seul un jeton valide agit
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

// Identifie l'utilisateur à partir de son jeton de connexion
export async function currentUser(req: Request) {
  const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, "Veuillez vous connecter.");
  return data.user;
}

export function handler(fn: (req: Request) => Promise<Response>) {
  return async (req: Request) => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
    try { return await fn(req); }
    catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      console.error(e);
      return json({ error: e instanceof HttpError ? e.message : "Erreur serveur, veuillez réessayer." }, status);
    }
  };
}

// Une erreur de la base ne doit jamais passer inaperçue
export function sur<T>(r: { data: T; error: any }): T {
  if (r.error) throw new Error("base : " + (r.error.message ?? r.error));
  return r.data;
}
// Prévient l'administrateur (une seule alerte ouverte par sujet)
export async function alerter(genre: string, ref: string | number, message: string) {
  console.error("ALERTE", genre, ref, message);
  const { error } = await admin.rpc("alerter", { p_genre: genre, p_ref: String(ref), p_message: message });
  if (error) console.error("alerte non enregistrée", error);
}
export const alerteFinie = (genre: string, ref: string | number) => admin.rpc("alerte_finie", { p_genre: genre, p_ref: String(ref) });
export const eur = (c: number) => (c / 100).toFixed(2).replace(".", ",") + " €";
// Le paiement est arrivé assez tôt pour que l'intervenant ait pu s'organiser
export const prevenuATemps = (job: any, slotStart: number) => !!job.paid_at && slotStart - Date.parse(job.paid_at) >= NOTICE_HOURS * 3600_000;

async function workerAccount(workerId: string) {
  const { data } = await admin.from("profiles_private").select("stripe_account_id").eq("id", workerId).single();
  if (!data?.stripe_account_id) throw new HttpError(409, "L'intervenant n'a pas de compte de versement.");
  return data.stripe_account_id as string;
}

export type Decision = "release" | "refund" | "split";
const SUITE = { release: "released", refund: "refunded", split: "split" } as const;
const refus = (e: any) => e?.statusCode >= 400 && e.statusCode < 500 && ![409, 429].includes(e.statusCode); // Stripe a dit non : rien n'a bougé

// Le seul endroit où l'argent bloqué bouge. La décision est réservée dans la base AVANT d'appeler Stripe :
// deux personnes ne peuvent pas décider deux choses différentes, et une décision interrompue ne peut que se terminer.
// `etats` : dans quels états cette demande est permise. Peut être rappelée sans risque.
export async function reglerMission(jobId: number, d: Decision, etats: string[]) {
  const r = sur(await admin.rpc("decider", { p_job: jobId, p_decision: d, p_etats: etats })) as string;
  if (r === "banque") throw new HttpError(409, "La banque n'a pas encore tranché la contestation : attendez sa réponse.");
  if (r === "autre") throw new HttpError(409, "Une autre décision est déjà en cours pour cette mission : elle doit d'abord se terminer.");
  if (r !== "ok") throw new HttpError(409, "Mission déjà clôturée, ou en litige.");
  const job: any = sur(await admin.from("jobs").select("*").eq("id", jobId).single());
  const moitie = Math.floor(job.price_cents / 2);
  let refund: string | null = null, transfer: string | null = null;
  try {
    const destination = d === "refund" ? "" : await workerAccount(job.worker);
    if (d !== "release") {
      try {
        refund = (await stripe.refunds.create({ payment_intent: job.payment_intent_id, ...(d === "split" ? { amount: moitie } : {}) },
          { idempotencyKey: `${d === "split" ? "split_refund" : "refund"}_${job.id}` })).id;
      } catch (e: any) { if (d !== "refund" || e?.code !== "charge_already_refunded") throw e; refund = "deja-rembourse"; }
    }
    if (d !== "refund") transfer = (await stripe.transfers.create({
      amount: d === "split" ? moitie - Math.round(moitie * 0.15) : job.price_cents - job.fee_cents, currency: "eur", destination,
      source_transaction: job.charge_id, transfer_group: `job_${job.id}`,
    }, { idempotencyKey: `${d === "split" ? "split_transfer" : "release"}_${job.id}` })).id;
  } catch (e) {
    // rien n'est parti et Stripe a refusé : une autre décision redevient possible. Sinon release-due la terminera.
    if (!refund && (e instanceof HttpError || refus(e))) sur(await admin.rpc("decision_annulee", { p_job: jobId, p_decision: d }));
    throw e;
  }
  const clos = sur(await admin.rpc("cloturer", { p_job: jobId, p_status: SUITE[d], p_refund: refund, p_transfer: transfer }));
  // le même règlement lancé deux fois en même temps : Stripe n'a payé qu'une fois, et l'autre a déjà tout noté
  if (!clos && (sur(await admin.from("jobs").select("status").eq("id", jobId).single()) as any).status !== SUITE[d]) throw new HttpError(409, "Mission déjà clôturée.");
}

export async function openDispute(jobId: number, reason: string, openedBy: string | null) {
  // seulement si l'argent est encore bloqué et qu'aucun paiement n'est en train de partir
  const ok = sur(await admin.rpc("ouvrir_litige", { p_job: jobId, p_reason: reason, p_by: openedBy }));
  if (!ok) throw new HttpError(409, "Mission déjà clôturée.");
}

// Carton jaune : pas de candidature pendant BAN_HOURS. Au 2e en 12 mois : carton rouge = exclusion.
export const yellowCard = async (userId: string) =>
  !!sur(await admin.rpc("carton_jaune", { p_user: userId, p_heures: BAN_HOURS, p_rouge: RED_CARD_AFTER }));

// Règle l'argent d'une mission annulée : remboursement du demandeur, puis dédommagement éventuel de l'intervenant.
// Peut être rappelée sans risque : ce qui est déjà fait est noté et n'est jamais refait.
export async function reglerAnnulation(job: any) {
  if (!job.payment_intent_id || job.status !== "cancelled") return;
  const frais = job.cancel_fee_cents ?? 0;
  try {
    if (!job.refund_id) {
      let id: string;
      try {
        id = (await stripe.refunds.create({ payment_intent: job.payment_intent_id, ...(frais ? { amount: job.price_cents - frais } : {}) },
          { idempotencyKey: `cancel_refund_${job.id}` })).id;
      } catch (e: any) { if (e?.code !== "charge_already_refunded") throw e; id = "deja-rembourse"; }
      sur(await admin.from("jobs").update({ refund_id: id }).eq("id", job.id));
    }
    if (frais && !job.transfer_id) {
      const { data } = await admin.from("profiles_private").select("stripe_account_id").eq("id", job.worker).single();
      const t = data?.stripe_account_id ? await stripe.transfers.create({
        amount: Math.round(job.price_cents * LATE_CANCEL_WORKER_SHARE), currency: "eur", destination: data.stripe_account_id,
        source_transaction: job.charge_id, transfer_group: `job_${job.id}`,
      }, { idempotencyKey: `cancel_comp_${job.id}` }) : { id: "aucun-compte" };
      sur(await admin.from("jobs").update({ transfer_id: t.id }).eq("id", job.id));
    }
    await alerteFinie("remboursement_rate", job.id);
  } catch (e) {
    await alerter("remboursement_rate", job.id, `Mission ${job.id} annulée : le remboursement n'est pas passé. Nouvel essai automatique toutes les 15 minutes. (${String((e as any)?.message ?? e).slice(0, 200)})`);
  }
}

// Ferme la page de paiement Stripe encore ouverte : on ne peut plus payer une mission annulée
export async function fermerPaiement(job: any) {
  if (!job.checkout_session_id) return;
  try { await stripe.checkout.sessions.expire(job.checkout_session_id); } catch { /* déjà payée ou expirée : le webhook remboursera */ }
}

// Ouvre la page de contrôle d'identité, dans la limite permise (réglages identite_par_compte et identite_par_jour).
// `cles` : empreintes de la personne (son compte, ou son email et son téléphone). `ancienne` : sa page précédente.
export const empreinte = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}|${s}`)))).map((b) => b.toString(16).padStart(2, "0")).join("");
// Une box en IPv6 a des milliards d'adresses : on garde la partie commune (/64), sinon elle compterait pour autant de connexions
export function memeConnexion(ip: string) {
  if (!ip.includes(":") || /^::ffff:\d+\./i.test(ip)) return ip.replace(/^::ffff:/i, "");
  const [g, d = ""] = ip.toLowerCase().split("%")[0].split("::"), a = g ? g.split(":") : [], z = d ? d.split(":") : [];
  return [...a, ...(ip.includes("::") ? Array(Math.max(0, 8 - a.length - z.length)).fill("0") : []), ...z].slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}
export async function ouvrirIdentite(cles: string[], connexion: string | null, metadata: Record<string, string>, retour: string, ancienne?: string | null) {
  // Page déjà ouverte mais jamais utilisée : on rouvre la même, cela ne coûte rien et ne compte pas
  if (ancienne) try {
    const v: any = await stripe.identity.verificationSessions.retrieve(ancienne);
    if (v.status === "requires_input" && !v.last_error && v.url) return { id: v.id as string, url: v.url as string };
  } catch (e) { console.error("ancienne page d'identité", e); }
  const r = sur(await admin.rpc("identite_essai", { p_cles: await Promise.all(cles.map(empreinte)), p_connexion: connexion ? await empreinte(connexion) : null })) as any;
  if (r.refus) throw new HttpError(429, r.refus === "compte" ? "Vous avez atteint le nombre de vérifications permis par jour. Réessayez dans 24 h."
    : r.refus === "connexion" ? "Trop de vérifications depuis cette connexion aujourd'hui. Réessayez demain."
    : "Les inscriptions sont en pause pour aujourd'hui. L'équipe est prévenue : réessayez demain.");
  let s: any;
  try {
    s = await stripe.identity.verificationSessions.create({
      type: "document", metadata,
      options: { document: { allowed_types: ["id_card", "passport", "driving_license"], require_live_capture: true, require_matching_selfie: true } },
      return_url: retour,
    });
  } catch (e) { await admin.from("identite_essais").delete().eq("id", r.id); throw e; } // panne de Stripe : l'essai est rendu
  sur(await admin.from("identite_essais").update({ session_id: s.id }).eq("id", r.id));
  return { id: s.id as string, url: s.url as string };
}
// Stripe vient de contrôler une pièce (contrôle payant) : on le compte, et on ferme la page si la limite est atteinte
export async function compterIdentite(v: any, message: string) {
  if (v.status !== undefined && v.status !== "verified" && !v.last_error) return;
  const trop = sur(await admin.rpc("identite_envoi", { p_session: v.id, p_message: message, p_rate: v.status !== "verified" }));
  if (trop && v.status === "requires_input") try { await stripe.identity.verificationSessions.cancel(v.id); } catch (e) { console.error("fermeture de la page d'identité", e); }
}

// Lit la pièce contrôlée par Stripe et décide. En production, une pièce qu'on ne peut pas lire n'est jamais acceptée.
export async function lireIdentite(sessionId: string) {
  let v: any = await stripe.identity.verificationSessions.retrieve(sessionId);
  if (v.status !== "verified") return { v, o: {} as any, refus: null, hash: null, naissance: null };
  try { v = await stripe.identity.verificationSessions.retrieve(sessionId, { expand: ["verified_outputs", "verified_outputs.dob"] }); } catch (e) { console.error("expand", e); }
  const o = v.verified_outputs ?? {}, d = o.dob;
  const naissance = d?.year && d?.month && d?.day ? `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}` : null;
  const lim = new Date(); lim.setFullYear(lim.getFullYear() - 18);
  if (naissance && new Date(naissance) > lim) return { v, o, refus: "minor" as const, hash: null, naissance };
  // En mode test, Stripe donne la même fausse identité à tout le monde : pas de contrôle des doublons
  if (!v.livemode) return { v, o, refus: null, hash: null, naissance };
  if (!o.first_name || !o.last_name || !naissance) {
    await alerter("identite_illisible", "stripe", "Une pièce d'identité est vérifiée chez Stripe, mais Confia n'a pas le droit d'en lire le nom et la date de naissance. Les inscriptions sont bloquées : donnez ce droit à la clé Stripe.");
    return { v, o, refus: "incomplete" as const, hash: null, naissance };
  }
  const norm = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]/g, "");
  const octets = new TextEncoder().encode(`${norm(o.last_name)}|${norm(o.first_name)}|${d.year}-${d.month}-${d.day}`);
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", octets))).map((b) => b.toString(16).padStart(2, "0")).join("");
  return { v, o, refus: null, hash, naissance };
}
// La même personne a-t-elle déjà un compte, ou un compte fermé après un carton ?
export async function identiteDejaPrise(hash: string | null, sauf?: string) {
  if (!hash) return false;
  let q = admin.from("profiles_private").select("id").eq("identity_hash", hash);
  if (sauf) q = q.neq("id", sauf);
  return !!sur(await q.limit(1))?.length || !!sur(await admin.rpc("identite_bloquee", { p_hash: hash }));
}

// Applique le résultat d'une vérification d'identité Stripe (appelé par le webhook ET par l'appli au retour)
export async function applyIdentity(sessionId: string) {
  const { v, o, refus, hash, naissance } = await lireIdentite(sessionId);
  const uid = v.metadata?.user_id;
  if (!uid) return "unknown";
  const note = (x: Record<string, unknown>) => admin.from("profiles_private").update(x).eq("id", uid).then(sur);
  if (v.status === "requires_input" || v.status === "canceled") { await note({ identity_status: "failed" }); return "failed"; }
  if (v.status !== "verified") return v.status;
  if (refus) { await note({ identity_status: refus }); return refus; }
  if (await identiteDejaPrise(hash, uid)) { await note({ identity_status: "duplicate" }); return "duplicate"; }
  // En production, le nom et la date de naissance deviennent ceux de la pièce ; en test (fausse identité), on garde ceux saisis
  await note({ identity_status: "verified", identity_hash: hash, ...(v.livemode ? { last_name: o.last_name, birthdate: naissance } : {}) });
  sur(await admin.from("profiles").update({
    id_verified: true, ...(v.livemode ? { first_name: o.first_name, last_initial: [...o.last_name.trim()][0].toUpperCase() } : {}),
  }).eq("id", uid));
  return "verified";
}

// Distance entre deux points, en mètres
export function metres(aLat: number, aLng: number, bLat: number, bLng: number) {
  const r = Math.PI / 180, h = Math.sin((bLat - aLat) * r / 2) ** 2
    + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin((bLng - aLng) * r / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}
