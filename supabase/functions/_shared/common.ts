// Outils communs aux fonctions serveur
import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import Stripe from "npm:stripe@16.12.0";

export const SITE_URL = Deno.env.get("SITE_URL") ?? "https://confia-service.fr";
export const REVIEW_HOURS = Number(Deno.env.get("REVIEW_HOURS") ?? "6"); // délai de validation
export const MAX_CODE_TRIES = 5;
export const LATE_CANCEL_HOURS = 24;      // annulation « au dernier moment » = moins de 24 h avant le début
export const LATE_CANCEL_FEE = 0.30;      // frais pour le demandeur qui annule tard : 30 % du prix…
export const LATE_CANCEL_WORKER_SHARE = 0.15; // …dont 15 % reversés à l'intervenant qui s'était libéré (le reste pour Confia)
export const BAN_HOURS = 48;              // carton jaune : pas de candidature pendant 48 h
export const NO_SHOW_GRACE_HOURS = 2;     // sans « Commencer » 2 h après la fin du créneau = absence
export const NOTICE_HOURS = 2;            // carton seulement si la mission était payée au moins 2 h avant le début (sinon : prévenu trop tard)
export const CODE_GRACE_HOURS = 2;        // le code reste accepté 2 h après la fin du créneau
export const RED_CARD_AFTER = 2;          // 2 cartons jaunes = carton rouge (exclusion définitive)

export const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY") ?? "", {
  apiVersion: "2024-06-20",
  httpClient: Stripe.createFetchHttpClient(),
});

// Client « admin » : contourne les règles RLS, à n'utiliser que côté serveur
export const admin: SupabaseClient = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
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
const banqueEnCours = (job: any) => {
  if (job.banque === "ouverte") throw new HttpError(409, "La banque n'a pas encore tranché la contestation : attendez sa réponse.");
};

async function loadJob(jobId: number) {
  const { data: job, error } = await admin.from("jobs").select("*").eq("id", jobId).single();
  if (error || !job) throw new HttpError(404, "Mission introuvable.");
  return job;
}

async function workerAccount(workerId: string) {
  const { data } = await admin.from("profiles_private").select("stripe_account_id").eq("id", workerId).single();
  if (!data?.stripe_account_id) throw new HttpError(409, "L'intervenant n'a pas de compte de versement.");
  return data.stripe_account_id as string;
}

async function finish(job: any, status: string, extra: Record<string, unknown> = {}) {
  // mise à jour conditionnelle : évite de payer deux fois si deux appels arrivent en même temps
  const { data } = await admin.from("jobs")
    .update({ status, closed_at: new Date().toISOString(), ...extra })
    .eq("id", job.id).in("status", ["paid", "in_review", "disputed"]).select("id");
  if (!data?.length) throw new HttpError(409, "Mission déjà clôturée.");
  await admin.from("missions").update({ status: "closed" }).eq("id", job.mission_id);
}

// Verse à l'intervenant : prix − commission 15 %
export async function releaseToWorker(jobId: number) {
  const job = await loadJob(jobId);
  if (!["paid", "in_review", "disputed"].includes(job.status)) throw new HttpError(409, "Paiement impossible dans cet état.");
  banqueEnCours(job);
  const destination = await workerAccount(job.worker);
  const transfer = await stripe.transfers.create({
    amount: job.price_cents - job.fee_cents,
    currency: "eur",
    destination,
    source_transaction: job.charge_id,
    transfer_group: `job_${job.id}`,
  }, { idempotencyKey: `release_${job.id}` });
  await finish(job, "released", { transfer_id: transfer.id });
  const { data: p } = await admin.from("profiles").select("missions_done").eq("id", job.worker).single();
  await admin.from("profiles").update({ missions_done: (p?.missions_done ?? 0) + 1 }).eq("id", job.worker);
  return transfer.id;
}

// Rembourse le demandeur en totalité
export async function refundRequester(jobId: number) {
  const job = await loadJob(jobId);
  if (!["paid", "in_review", "disputed"].includes(job.status)) throw new HttpError(409, "Mission déjà clôturée.");
  banqueEnCours(job);
  const refund = await stripe.refunds.create({ payment_intent: job.payment_intent_id },
    { idempotencyKey: `refund_${job.id}` });
  await finish(job, "refunded", { refund_id: refund.id });
  return refund.id;
}

// Partage 50/50 : moitié remboursée au demandeur, moitié (moins commission) à l'intervenant
export async function splitHalf(jobId: number) {
  const job = await loadJob(jobId);
  if (!["paid", "in_review", "disputed"].includes(job.status)) throw new HttpError(409, "Mission déjà clôturée.");
  banqueEnCours(job);
  const half = Math.floor(job.price_cents / 2);
  const destination = await workerAccount(job.worker);
  const refund = await stripe.refunds.create({ payment_intent: job.payment_intent_id, amount: half },
    { idempotencyKey: `split_refund_${job.id}` });
  const transfer = await stripe.transfers.create({
    amount: half - Math.round(half * 0.15), currency: "eur", destination,
    source_transaction: job.charge_id, transfer_group: `job_${job.id}`,
  }, { idempotencyKey: `split_transfer_${job.id}` });
  await finish(job, "split", { refund_id: refund.id, transfer_id: transfer.id });
}

export async function openDispute(jobId: number, reason: string, openedBy: string | null) {
  // seulement si l'argent est encore bloqué : une mission déjà payée ou remboursée ne peut pas redevenir un litige
  const ok = sur(await admin.from("jobs").update({ status: "disputed" }).eq("id", jobId).in("status", ["paid", "in_review"]).select("id"));
  if (!ok?.length) throw new HttpError(409, "Mission déjà clôturée.");
  sur(await admin.from("disputes").insert({ job_id: jobId, reason, opened_by: openedBy }));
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
  return !!sur(await q.limit(1))?.length || !!sur(await admin.from("closed_identities").select("identity_hash").eq("identity_hash", hash).limit(1))?.length;
}

// Applique le résultat d'une vérification d'identité Stripe (appelé par le webhook ET par l'appli au retour)
export async function applyIdentity(sessionId: string) {
  const { v, o, refus, hash, naissance } = await lireIdentite(sessionId);
  const uid = v.metadata?.user_id;
  if (!uid) return "unknown";
  const note = (x: Record<string, unknown>) => admin.from("profiles_private").update(x).eq("id", uid).then(sur);
  if (v.status === "requires_input") { await note({ identity_status: "failed" }); return "failed"; }
  if (v.status !== "verified") return v.status;
  if (refus) { await note({ identity_status: refus }); return refus; }
  if (await identiteDejaPrise(hash, uid)) { await note({ identity_status: "duplicate" }); return "duplicate"; }
  // En production, le nom et la date de naissance deviennent ceux de la pièce ; en test (fausse identité), on garde ceux saisis
  await note({ identity_status: "verified", identity_hash: hash, ...(v.livemode ? { last_name: o.last_name, birthdate: naissance } : {}) });
  sur(await admin.from("profiles").update({
    id_verified: true, ...(v.livemode ? { first_name: o.first_name, last_initial: o.last_name.trim()[0].toUpperCase() } : {}),
  }).eq("id", uid));
  return "verified";
}

// Distance entre deux points, en mètres
export function metres(aLat: number, aLng: number, bLat: number, bLng: number) {
  const r = Math.PI / 180, h = Math.sin((bLat - aLat) * r / 2) ** 2
    + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin((bLng - aLng) * r / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}
