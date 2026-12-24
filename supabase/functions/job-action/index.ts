// Toutes les actions sur une mission en cours, vérifiées côté serveur :
// photo avant / après, envoi pour validation, code, confirmation, signalement.
import {
  admin, compensateWorker, currentUser, handler, HttpError, json, LATE_CANCEL_FEE, LATE_CANCEL_HOURS, LATE_CANCEL_WORKER_SHARE,
  MAX_CODE_TRIES, openDispute,
  refund, releaseToWorker, REVIEW_HOURS, yellowCard,
} from "../_shared/common.ts";

const deadline = () => new Date(Date.now() + REVIEW_HOURS * 3600_000).toISOString();

// Contrôle de position des photos : plus de 500 m de l'adresse, ou position absente → pas de paiement automatique
const MAX_PHOTO_DISTANCE_M = 500;
function meters(aLat: number, aLng: number, bLat: number, bLng: number) {
  const r = Math.PI / 180, h = Math.sin((bLat - aLat) * r / 2) ** 2
    + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin((bLng - aLng) * r / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}
async function positionFlag(job: any): Promise<string | null> {
  const pts = [[job.before_lat, job.before_lng], [job.after_lat, job.after_lng]];
  if (pts.some(([a, b]) => a == null || b == null)) return "Position absente sur une photo";
  const { data: p } = await admin.from("mission_private").select("lat, lng").eq("mission_id", job.mission_id).maybeSingle();
  if (p?.lat == null || p?.lng == null) return null; // adresse introuvable sur la carte : on ne pénalise pas l'intervenant
  const d = Math.max(...pts.map(([a, b]) => meters(a, b, p.lat, p.lng)));
  if (d <= MAX_PHOTO_DISTANCE_M) return null;
  return `Photo prise à environ ${d < 1000 ? `${Math.round(d / 100) * 100} m` : `${(d / 1000).toFixed(1).replace(".", ",")} km`} de l'adresse`;
}

Deno.serve(handler(async (req) => {
  const user = await currentUser(req);
  const body = await req.json();
  const { data: job } = await admin.from("jobs").select("*, missions(slot_start, slot_end, title)").eq("id", body.job_id).single();
  if (!job) throw new HttpError(404, "Mission introuvable.");
  const isWorker = job.worker === user.id, isRequester = job.requester === user.id;
  const lat = typeof body.lat === "number" ? body.lat : null;
  const lng = typeof body.lng === "number" ? body.lng : null;

  const needStarted = () => { if (!job.started_at) throw new HttpError(409, "Touchez d'abord « Commencer la mission »."); };
  const slotStart = Date.parse(job.missions.slot_start), slotEnd = Date.parse(job.missions.slot_end);

  switch (body.action) {
    // L'intervenant commence la mission (à partir de 1 h avant le début, jusqu'à la fin du créneau)
    case "start": {
      if (!isWorker || job.status !== "paid") throw new HttpError(403, "Action impossible.");
      if (job.started_at) throw new HttpError(409, "Mission déjà commencée.");
      // Sur une mission validée par photos, l'état des lieux d'arrivée passe avant tout.
      if (job.validation === "photo" && !job.before_path)
        throw new HttpError(409, "Prenez d'abord la photo avant de commencer.");
      const now = Date.now();
      if (now < slotStart - 3600_000) throw new HttpError(409, "Trop tôt : vous pourrez commencer 1 h avant le début.");
      if (now > slotEnd) throw new HttpError(409, "Le créneau est terminé.");
      await admin.from("jobs").update({ started_at: new Date().toISOString(), start_lat: lat, start_lng: lng }).eq("id", job.id);
      return json({ ok: true });
    }

    // Annulation par l'intervenant ou le demandeur, tant que la mission n'a pas commencé
    case "cancel": {
      if (!isWorker && !isRequester) throw new HttpError(403, "Action impossible.");
      if (!["awaiting_payment", "paid"].includes(job.status) || job.started_at)
        throw new HttpError(409, "Cette mission ne peut plus être annulée.");
      const late = slotStart - Date.now() < LATE_CANCEL_HOURS * 3600_000;
      const reason = String(body.reason ?? "").trim().slice(0, 500) || null;
      let fee = 0, red = false;
      if (job.status === "paid") {
        // l'intervenant annule : remboursement total ; le demandeur annule tard : frais retenus
        fee = isRequester && late ? Math.round(job.price_cents * LATE_CANCEL_FEE) : 0;
        await refund(job, fee ? job.price_cents - fee : undefined);
        // l'intervenant qui s'était libéré touche sa part des frais
        if (fee) await compensateWorker(job, Math.round(job.price_cents * LATE_CANCEL_WORKER_SHARE));
      }
      const { data: done } = await admin.from("jobs").update({
        status: "cancelled", cancelled_by: user.id, cancel_reason: reason, cancel_fee_cents: fee,
        closed_at: new Date().toISOString(),
      }).eq("id", job.id).in("status", ["awaiting_payment", "paid"]).is("started_at", null).select("id");
      if (!done?.length) throw new HttpError(409, "Mission déjà modifiée.");
      if (isWorker) {
        // la mission repart en ligne si le créneau n'est pas passé
        await admin.from("missions").update({ status: slotStart > Date.now() ? "open" : "closed" }).eq("id", job.mission_id);
        await admin.from("offers").update({ status: "withdrawn" }).eq("id", job.offer_id);
        if (late) red = await yellowCard(user.id);
      } else {
        await admin.from("missions").update({ status: "cancelled" }).eq("id", job.mission_id);
      }
      return json({ ok: true, fee_cents: fee, yellow_card: isWorker && late, red_card: red });
    }

    // L'intervenant a déposé une photo dans le stockage : on enregistre l'heure du serveur et la position
    case "proof": {
      if (!isWorker || job.status !== "paid" || job.validation !== "photo") throw new HttpError(403, "Action impossible.");
      const kind = body.kind === "after" ? "after" : "before";
      // La photo « avant » se prend en arrivant, donc avant d'appuyer sur Commencer.
      // La photo « après » ne se prend qu'une fois la mission commencée.
      if (kind === "after") {
        needStarted();
        if (!job.before_path) throw new HttpError(409, "Envoyez d'abord la photo avant.");
      } else if (Date.now() < slotStart - 3600_000) {
        throw new HttpError(409, "Trop tôt : vous pourrez envoyer la photo 1 h avant le début.");
      }
      if (job[`${kind}_path`]) throw new HttpError(409, "Photo déjà envoyée.");
      const path = String(body.path ?? "");
      if (!path.startsWith(`${job.id}/`)) throw new HttpError(400, "Fichier invalide.");
      const { data: f } = await admin.storage.from("proofs").list(String(job.id), { search: path.split("/")[1] });
      if (!f?.length) throw new HttpError(400, "Photo introuvable, veuillez réessayer.");
      await admin.from("jobs").update({
        [`${kind}_path`]: path, [`${kind}_at`]: new Date().toISOString(), [`${kind}_lat`]: lat, [`${kind}_lng`]: lng,
      }).eq("id", job.id);
      return json({ ok: true });
    }

    // Photos avant + après envoyées : le demandeur a REVIEW_HOURS heures pour valider ou signaler
    case "submit": {
      if (!isWorker || job.status !== "paid" || !job.before_path || !job.after_path) throw new HttpError(409, "Il manque une photo.");
      const flag = await positionFlag(job);
      await admin.from("jobs").update({
        status: "in_review", position_flag: flag, review_deadline: deadline(),
        ended_at: new Date().toISOString(), end_lat: lat, end_lng: lng,
      }).eq("id", job.id);
      return json({ ok: true, review_deadline: deadline(), flagged: !!flag });
    }

    // Code donné par le demandeur à la fin de la mission
    case "code": {
      if (!isWorker || job.status !== "paid" || job.validation !== "code") throw new HttpError(403, "Action impossible.");
      needStarted();
      const { count } = await admin.from("code_attempts").select("id", { count: "exact", head: true }).eq("job_id", job.id);
      if ((count ?? 0) >= MAX_CODE_TRIES) throw new HttpError(429, "Trop d'essais : la saisie est bloquée.");
      const entered = String(body.code ?? "").trim();
      const { data: secret } = await admin.from("job_secrets").select("code").eq("job_id", job.id).single();
      const now = Date.now();
      const ok = entered === secret?.code;
      const inSlot = now >= Date.parse(job.missions.slot_start) && now <= Date.parse(job.missions.slot_end);
      await admin.from("code_attempts").insert({ job_id: job.id, code_entered: entered, ok, in_slot: inSlot, lat, lng });
      const tries = (count ?? 0) + 1;

      if (!ok) {
        if (tries >= MAX_CODE_TRIES) {
          await openDispute(job.id, `${MAX_CODE_TRIES} codes faux saisis.`, null);
          return json({ result: "blocked" });
        }
        return json({ result: "wrong", left: MAX_CODE_TRIES - tries });
      }
      if (!inSlot) {
        await openDispute(job.id, "Code bon mais saisi hors du créneau prévu.", null);
        return json({ result: "out_of_slot" });
      }
      await admin.from("jobs").update({
        status: "in_review", review_deadline: deadline(),
        ended_at: new Date().toISOString(), end_lat: lat, end_lng: lng,
      }).eq("id", job.id);
      return json({ result: "ok", review_deadline: deadline() });
    }

    // Le demandeur confirme : paiement immédiat
    // Le demandeur confirme : paiement immédiat.
    // Possible aussi après la fin du créneau si l'intervenant n'a rien envoyé (« la mission a bien eu lieu »)
    case "confirm": {
      const slotOver = Date.now() > Date.parse(job.missions.slot_end);
      if (!isRequester || !(job.status === "in_review" || (job.status === "paid" && slotOver)))
        throw new HttpError(409, "Rien à confirmer pour le moment.");
      await releaseToWorker(job.id);
      return json({ ok: true });
    }

    // Le demandeur signale un problème : l'argent reste bloqué, l'admin tranche
    case "report": {
      if (!isRequester || !["paid", "in_review"].includes(job.status)) throw new HttpError(409, "Signalement impossible.");
      if (job.status === "in_review" && !job.position_flag && Date.parse(job.review_deadline) < Date.now())
        throw new HttpError(409, "Le délai de validation est dépassé.");
      const reason = String(body.reason ?? "").trim().slice(0, 1000);
      if (reason.length < 5) throw new HttpError(400, "Expliquez le problème en quelques mots.");
      await openDispute(job.id, reason, user.id);
      return json({ ok: true });
    }

    // L'intervenant peut aussi ouvrir un litige (ex. le demandeur refuse de donner le code)
    case "worker_report": {
      if (!isWorker || job.status !== "paid") throw new HttpError(409, "Signalement impossible.");
      const reason = String(body.reason ?? "").trim().slice(0, 1000);
      if (reason.length < 5) throw new HttpError(400, "Expliquez le problème en quelques mots.");
      await openDispute(job.id, reason, user.id);
      return json({ ok: true });
    }
  }
  throw new HttpError(400, "Action inconnue.");
}));
