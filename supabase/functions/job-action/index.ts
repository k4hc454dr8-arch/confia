// Toutes les actions sur une mission en cours, vérifiées côté serveur :
// photo avant / après, envoi pour validation, code, confirmation, signalement.
import {
  admin, currentUser, handler, HttpError, json, MAX_CODE_TRIES, openDispute, releaseToWorker, REVIEW_HOURS,
} from "../_shared/common.ts";

const deadline = () => new Date(Date.now() + REVIEW_HOURS * 3600_000).toISOString();

Deno.serve(handler(async (req) => {
  const user = await currentUser(req);
  const body = await req.json();
  const { data: job } = await admin.from("jobs").select("*, missions(slot_start, slot_end)").eq("id", body.job_id).single();
  if (!job) throw new HttpError(404, "Mission introuvable.");
  const isWorker = job.worker === user.id, isRequester = job.requester === user.id;
  const lat = typeof body.lat === "number" ? body.lat : null;
  const lng = typeof body.lng === "number" ? body.lng : null;

  switch (body.action) {
    // L'intervenant a déposé une photo dans le stockage : on enregistre l'heure du serveur et la position
    case "proof": {
      if (!isWorker || job.status !== "paid" || job.validation !== "photo") throw new HttpError(403, "Action impossible.");
      const kind = body.kind === "after" ? "after" : "before";
      if (kind === "after" && !job.before_path) throw new HttpError(409, "Envoyez d'abord la photo avant.");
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
      await admin.from("jobs").update({ status: "in_review", review_deadline: deadline() }).eq("id", job.id);
      return json({ ok: true, review_deadline: deadline() });
    }

    // Code donné par le demandeur à la fin de la mission
    case "code": {
      if (!isWorker || job.status !== "paid" || job.validation !== "code") throw new HttpError(403, "Action impossible.");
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
      await admin.from("jobs").update({ status: "in_review", review_deadline: deadline() }).eq("id", job.id);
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
      if (job.status === "in_review" && Date.parse(job.review_deadline) < Date.now())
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
