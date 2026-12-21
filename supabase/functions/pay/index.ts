// Le demandeur paie la mission. L'argent reste sur le compte de la plateforme (chez Stripe)
// jusqu'à la validation, puis il est versé à l'intervenant moins 15 %.
import { admin, currentUser, handler, HttpError, json, SITE_URL, stripe } from "../_shared/common.ts";

Deno.serve(handler(async (req) => {
  const user = await currentUser(req);
  const { job_id } = await req.json();
  const { data: job } = await admin.from("jobs").select("*, missions(title)").eq("id", job_id).single();
  if (!job || job.requester !== user.id) throw new HttpError(404, "Mission introuvable.");
  if (job.status !== "awaiting_payment") throw new HttpError(409, "Déjà payée.");

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    locale: "fr",
    line_items: [{
      quantity: 1,
      price_data: { currency: "eur", unit_amount: job.price_cents, product_data: { name: job.missions.title } },
    }],
    payment_intent_data: { transfer_group: `job_${job.id}`, metadata: { job_id: String(job.id) } },
    metadata: { job_id: String(job.id) },
    success_url: `${SITE_URL}/#suivi`,
    cancel_url: `${SITE_URL}/#suivi`,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  });
  await admin.from("jobs").update({ checkout_session_id: session.id }).eq("id", job.id);
  return json({ url: session.url });
}));
