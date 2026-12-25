// Décision de l'admin sur un litige : payer l'intervenant, rembourser, ou partager 50/50.
import { suivi } from "../_shared/suivi.ts";
import { VERSION } from "./version.ts";
import { admin, currentUser, handler, HttpError, json, refundRequester, releaseToWorker, splitHalf } from "../_shared/common.ts";

Deno.serve(suivi(VERSION, handler(async (req) => {
  const user = await currentUser(req);
  const { data: me } = await admin.from("profiles").select("is_admin").eq("id", user.id).single();
  if (!me?.is_admin) throw new HttpError(403, "Admin uniquement.");
  const { dispute_id, decision, note } = await req.json();
  const { data: d } = await admin.from("disputes").select("*").eq("id", dispute_id).single();
  if (!d || d.status !== "open") throw new HttpError(409, "Litige déjà tranché.");

  if (decision === "pay_worker") await releaseToWorker(d.job_id);
  else if (decision === "refund") await refundRequester(d.job_id);
  else if (decision === "split") await splitHalf(d.job_id);
  else throw new HttpError(400, "Décision inconnue.");

  await admin.from("disputes").update({
    status: decision, decided_by: user.id, decided_at: new Date().toISOString(), note: note ?? null,
  }).eq("id", d.id);
  return json({ ok: true });
})));
