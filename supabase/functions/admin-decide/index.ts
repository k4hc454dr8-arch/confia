// Décision de l'admin sur un litige : payer l'intervenant, rembourser, ou partager 50/50.
import { suivi } from "../_shared/suivi.ts";
import { VERSION } from "./version.ts";
import { admin, currentUser, handler, HttpError, json, reglerMission, sur } from "../_shared/common.ts";

Deno.serve(suivi(VERSION, handler(async (req) => {
  const user = await currentUser(req);
  const { data: me } = await admin.from("profiles").select("is_admin").eq("id", user.id).single();
  if (!me?.is_admin) throw new HttpError(403, "Admin uniquement.");
  const { dispute_id, decision, note } = await req.json();
  const { data: d } = await admin.from("disputes").select("*").eq("id", dispute_id).single();
  if (!d || d.status !== "open") throw new HttpError(409, "Litige déjà tranché.");

  const d2 = ({ pay_worker: "release", refund: "refund", split: "split" } as const)[decision as "split"];
  if (!d2) throw new HttpError(400, "Décision inconnue.");
  // Litige resté ouvert alors que l'argent est déjà parti : on le ferme sur ce qui s'est vraiment passé
  const j: any = sur(await admin.from("jobs").select("status").eq("id", d.job_id).single());
  const fait = ({ released: "pay_worker", refunded: "refund", cancelled: "refund", split: "split" } as Record<string, string>)[j.status];
  if (fait) {
    sur(await admin.from("disputes").update({ status: fait, decided_by: user.id, decided_at: new Date().toISOString(), note: "Déjà réglé" }).eq("id", d.id));
    throw new HttpError(409, "Cette mission était déjà réglée : le litige est refermé.");
  }
  sur(await admin.from("disputes").update({ decided_by: user.id, note: String(note ?? "").slice(0, 1000) || null }).eq("id", d.id));
  await reglerMission(d.job_id, d2, ["paid", "in_review", "disputed"]); // ferme aussi le litige
  return json({ ok: true });
})));
