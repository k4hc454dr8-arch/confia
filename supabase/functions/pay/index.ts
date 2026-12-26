// Le demandeur paie la mission. L'argent reste sur le compte de la plateforme (chez Stripe)
// jusqu'à la validation, puis il est versé à l'intervenant moins 15 %.
import { suivi } from "../_shared/suivi.ts";
import { VERSION } from "./version.ts";
import { admin, currentUser, handler, HttpError, json, SITE_URL, stripe, sur } from "../_shared/common.ts";

Deno.serve(suivi(VERSION, handler(async (req) => {
  const user = await currentUser(req);
  const { job_id } = await req.json();
  const lire = async () => (await admin.from("jobs").select("*, missions(title, slot_start)").eq("id", job_id).single()).data as any;
  const job = await lire();
  if (!job || job.requester !== user.id) throw new HttpError(404, "Mission introuvable.");
  if (job.status !== "awaiting_payment") throw new HttpError(409, job.status === "cancelled" ? "Cette mission a été annulée." : "Déjà payée.");
  const w: any = sur(await admin.from("profiles").select("excluded, closed_at").eq("id", job.worker).single());
  if (w.excluded || w.closed_at) throw new HttpError(409, "Cet intervenant n'est plus sur Confia. Annulez et choisissez quelqu'un d'autre.");
  if (Date.parse(job.missions.slot_start) <= Date.now()) throw new HttpError(409, "Le créneau est déjà commencé : publiez une nouvelle demande.");

  // Une seule page de paiement par mission : on rouvre celle qui existe
  const rouvrir = async (id: string | null) => {
    if (!id) return null;
    const s = await stripe.checkout.sessions.retrieve(id);
    if (s.status === "complete") throw new HttpError(409, "Votre paiement est en cours de confirmation. Patientez une minute.");
    return s.status === "open" ? s.url : null;
  };
  const deja = await rouvrir(job.checkout_session_id);
  if (deja) return json({ url: deja });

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
  // Deux touches en même temps : la première enregistrée gagne, l'autre page est fermée
  let q = admin.from("jobs").update({ checkout_session_id: session.id }).eq("id", job.id).eq("status", "awaiting_payment");
  q = job.checkout_session_id ? q.eq("checkout_session_id", job.checkout_session_id) : q.is("checkout_session_id", null);
  const { data: garde, error } = await q.select("id");
  if (error || !garde?.length) {
    await stripe.checkout.sessions.expire(session.id);
    if (error) sur({ data: null, error });
    const url = await rouvrir((await lire())?.checkout_session_id);
    if (!url) throw new HttpError(409, "Cette mission vient de changer. Actualisez la page.");
    return json({ url });
  }
  return json({ url: session.url });
})));
