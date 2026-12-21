// Outils communs aux fonctions serveur
import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import Stripe from "npm:stripe@16.12.0";

export const SITE_URL = Deno.env.get("SITE_URL") ?? "https://k4hc454dr8-arch.github.io/confia";
export const REVIEW_HOURS = Number(Deno.env.get("REVIEW_HOURS") ?? "6"); // délai de validation
export const MAX_CODE_TRIES = 5;
export const LATE_CANCEL_HOURS = 24;      // annulation « au dernier moment » = moins de 24 h avant le début
export const LATE_CANCEL_FEE = 0.15;      // frais pour le demandeur qui annule tard (part du prix gardée)
export const BAN_HOURS = 48;              // carton jaune : pas de candidature pendant 48 h
export const NO_SHOW_GRACE_HOURS = 2;     // sans « Commencer » 2 h après la fin du créneau = absence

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
  "Access-Control-Allow-Origin": SITE_URL ? new URL(SITE_URL).origin : "*",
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
  const refund = await stripe.refunds.create({ payment_intent: job.payment_intent_id },
    { idempotencyKey: `refund_${job.id}` });
  await finish(job, "refunded", { refund_id: refund.id });
  return refund.id;
}

// Partage 50/50 : moitié remboursée au demandeur, moitié (moins commission) à l'intervenant
export async function splitHalf(jobId: number) {
  const job = await loadJob(jobId);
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
  await admin.from("jobs").update({ status: "disputed" }).eq("id", jobId);
  await admin.from("disputes").insert({ job_id: jobId, reason, opened_by: openedBy });
}

// Carton jaune : avertissement + interdiction de proposer ses services pendant BAN_HOURS
export async function yellowCard(userId: string) {
  const { data: p } = await admin.from("profiles").select("yellow_cards").eq("id", userId).single();
  await admin.from("profiles").update({
    yellow_cards: (p?.yellow_cards ?? 0) + 1,
    banned_until: new Date(Date.now() + BAN_HOURS * 3600_000).toISOString(),
  }).eq("id", userId);
}

// Remboursement (total ou partiel) d'une mission payée
export async function refund(job: any, amount?: number) {
  if (!job.payment_intent_id) return null;
  const r = await stripe.refunds.create(
    { payment_intent: job.payment_intent_id, ...(amount !== undefined ? { amount } : {}) },
    { idempotencyKey: `cancel_refund_${job.id}` });
  return r.id;
}
