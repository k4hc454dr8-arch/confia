// Toutes les actions sur une mission en cours, vérifiées côté serveur :
// photo avant / après, envoi pour validation, code, confirmation, signalement.
import { suivi } from "../_shared/suivi.ts";
import { VERSION } from "./version.ts";
import {
  admin, CODE_GRACE_HOURS, currentUser, fermerPaiement, handler, HttpError, json, LATE_CANCEL_FEE, LATE_CANCEL_HOURS,
  MAX_CODE_TRIES, metres, openDispute, prevenuATemps, reglerAnnulation, reglerMission, RETARD_MIN, REVIEW_HOURS, sur, yellowCard,
} from "../_shared/common.ts";

const deadline = () => new Date(Date.now() + REVIEW_HOURS * 3600_000).toISOString();

// Contrôle de position des photos : plus de 500 m de l'adresse, ou position absente → pas de paiement automatique
const MAX_PHOTO_DISTANCE_M = 500;
function tropVite(job: any): string | null {
  // Un travail fini en quelques minutes sur un créneau de plusieurs heures : le demandeur doit regarder avant de payer
  const creneau = Date.parse(job.missions.slot_end) - Date.parse(job.missions.slot_start), duree = Date.now() - Date.parse(job.started_at ?? job.before_at);
  if (duree < Math.min(creneau / 4, 30 * 60_000)) return `Mission terminée en ${Math.max(1, Math.round(duree / 60_000))} min pour un créneau de ${creneau < 3600_000 ? `${Math.round(creneau / 60_000)} min` : `${(creneau / 3600_000).toFixed(1).replace(".0", "").replace(".", ",")} h`}`;
  return null;
}
async function positionFlag(job: any): Promise<string | null> {
  const pts = [[job.before_lat, job.before_lng], [job.after_lat, job.after_lng]];
  if (pts.some(([a, b]) => a == null || b == null)) return "Position absente sur une photo";
  const { data: p } = await admin.from("mission_private").select("lat, lng").eq("mission_id", job.mission_id).maybeSingle();
  if (p?.lat == null || p?.lng == null) return null; // adresse introuvable sur la carte : on ne pénalise pas l'intervenant
  const d = Math.max(...pts.map(([a, b]) => metres(a, b, p.lat, p.lng)));
  if (d <= MAX_PHOTO_DISTANCE_M) return null;
  return `Photo prise à environ ${d < 1000 ? `${Math.round(d / 100) * 100} m` : `${(d / 1000).toFixed(1).replace(".", ",")} km`} de l'adresse`;
}

Deno.serve(suivi(VERSION, handler(async (req) => {
  const user = await currentUser(req);
  const body = await req.json();
  const { data: job } = await admin.from("jobs").select("*, missions(slot_start, slot_end, title)").eq("id", body.job_id).single();
  if (!job) throw new HttpError(404, "Mission introuvable.");
  const isWorker = job.worker === user.id, isRequester = job.requester === user.id;
  const lat = typeof body.lat === "number" ? body.lat : null;
  const lng = typeof body.lng === "number" ? body.lng : null;

  const needStarted = () => { if (!job.started_at) throw new HttpError(409, "Touchez d'abord « Commencer la mission »."); };
  const slotStart = Date.parse(job.missions.slot_start), slotEnd = Date.parse(job.missions.slot_end);

  // Change la mission seulement si elle est encore dans l'état lu au départ
  const changer = async (x: Record<string, unknown>) => {
    let q = admin.from("jobs").update(x).eq("id", job.id).eq("status", job.status).is("decision", null);
    if (!job.started_at) q = q.is("started_at", null);
    const r = sur(await q.select("*"));
    if (!r?.length) throw new HttpError(409, "La mission vient de changer. Actualisez la page.");
    return r[0] as any;
  };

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
      await changer({ started_at: new Date().toISOString(), start_lat: lat, start_lng: lng });
      return json({ ok: true });
    }

    // Annulation par l'intervenant ou le demandeur, tant que la mission n'a pas commencé
    case "cancel": {
      if (!isWorker && !isRequester) throw new HttpError(403, "Action impossible.");
      if (!["awaiting_payment", "paid"].includes(job.status) || job.started_at)
        throw new HttpError(409, "Cette mission ne peut plus être annulée.");
      // L'heure est passée, ou l'intervenant est déjà là : ce n'est plus une annulation (ni 30 % pour un absent, ni 70 % rendus sur un travail fait)
      if (isRequester && job.status === "paid" && job.before_path) throw new HttpError(409, "L'intervenant est déjà sur place. En cas de souci, touchez « Signaler un problème ».");
      if (isRequester && job.status === "paid" && Date.now() >= slotStart) throw new HttpError(409, "La mission devait déjà commencer. Si personne n'est venu, touchez « L'intervenant n'est pas venu » : c'est gratuit pour vous.");
      const late = slotStart - Date.now() < LATE_CANCEL_HOURS * 3600_000;
      const reason = String(body.reason ?? "").trim().slice(0, 500) || null;
      const fee = job.status === "paid" && isRequester && late ? Math.round(job.price_cents * LATE_CANCEL_FEE) : 0;
      // Carton : seulement si la mission était payée, et assez tôt pour être une vraie parole donnée
      const carton = isWorker && late && job.status === "paid" && prevenuATemps(job, slotStart);
      // On annule d'abord, on rembourse ensuite : personne ne peut commencer une mission en cours de remboursement
      const annulee = await changer({
        status: "cancelled", cancelled_by: user.id, cancel_reason: reason, cancel_fee_cents: fee, closed_at: new Date().toISOString(),
      });
      if (job.status === "awaiting_payment") await fermerPaiement(job); else await reglerAnnulation(annulee);
      if (isWorker) sur(await admin.rpc("remettre_en_ligne", { p_mission: job.mission_id, p_garder: false }));
      else sur(await admin.from("missions").update({ status: "cancelled" }).eq("id", job.mission_id));
      const red = carton ? await yellowCard(user.id) : false;
      return json({ ok: true, fee_cents: fee, yellow_card: carton, red_card: red });
    }

    // Le demandeur dit que personne n'est venu : l'intervenant a 2 h pour répondre, sinon release-due rembourse tout
    case "absent": {
      if (!isRequester || job.status !== "paid" || job.started_at || job.before_path) throw new HttpError(409, "L'intervenant a signalé son arrivée. En cas de souci, touchez « Signaler un problème ».");
      if (Date.now() < slotStart + RETARD_MIN * 60_000) throw new HttpError(409, `Attendez ${RETARD_MIN} minutes après l'heure prévue.`);
      if (!job.absence_signalee_at) { const h = new Date().toISOString(); await changer({ absence_signalee_at: h, absence_prevenu_at: job.absence_prevenu_at ?? h }); }
      return json({ ok: true });
    }

    // L'intervenant a déposé une photo dans le stockage : on enregistre l'heure du serveur et la position
    case "proof": {
      if (!isWorker || job.status !== "paid" || job.validation !== "photo") throw new HttpError(403, "Action impossible.");
      if (Date.now() > slotEnd + CODE_GRACE_HOURS * 3600_000) throw new HttpError(409, "Le créneau est terminé depuis trop longtemps. Touchez « J'ai travaillé » ou écrivez à l'équipe.");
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
      const photo: any = f?.find((x: any) => x.name === path.slice(String(job.id).length + 1));
      if (!photo) throw new HttpError(400, "Photo introuvable, veuillez réessayer.");
      // La même image avant et après ne prouve rien
      if (kind === "after") {
        const { data: l } = await admin.storage.from("proofs").list(String(job.id), { search: job.before_path.split("/")[1] });
        const avant: any = l?.find((x: any) => `${job.id}/${x.name}` === job.before_path), e = photo.metadata?.eTag;
        if (path === job.before_path || (e && e === avant?.metadata?.eTag)) throw new HttpError(409, "C'est la même photo qu'avant la mission. Prenez-en une nouvelle.");
      }
      await changer({
        [`${kind}_path`]: path, [`${kind}_at`]: new Date().toISOString(), [`${kind}_lat`]: lat, [`${kind}_lng`]: lng,
      });
      return json({ ok: true });
    }

    // Photos avant + après envoyées : le demandeur a REVIEW_HOURS heures pour valider ou signaler
    case "submit": {
      if (!isWorker || job.status !== "paid" || !job.before_path || !job.after_path) throw new HttpError(409, "Il manque une photo.");
      // Le code donné par le demandeur à la fin. Sans lui, les photos partent quand même mais rien n'est payé tout seul.
      let code_fin = "sans";
      if (body.code !== undefined) {
        const res = sur(await admin.rpc("essayer_code", {
          p_job: job.id, p_code: String(body.code).trim().slice(0, 10), p_max: MAX_CODE_TRIES, p_marge: `${CODE_GRACE_HOURS} hours`, p_lat: lat, p_lng: lng,
        })) as string;
        if (res === "ferme") throw new HttpError(409, "La mission vient de changer. Actualisez la page.");
        if (res.startsWith("faux:")) return json({ result: "wrong", left: Number(res.slice(5)) });
        code_fin = res === "bloque" ? "faux" : res === "hors_creneau" ? "tard" : "bon";
      }
      // Le bon code vaut mieux que la position. Il n'efface pas une mission finie trop vite : on a pu le demander en arrivant.
      const vite = tropVite(job);
      const flag = vite ?? (code_fin === "bon" ? null : code_fin === "faux" ? `${MAX_CODE_TRIES} codes de fin faux` : code_fin === "tard" ? "Code de fin saisi trop tard"
        : ["Pas de code de fin", await positionFlag(job)].filter(Boolean).join(". "));
      await changer({
        code_fin, status: "in_review", position_flag: flag, review_deadline: deadline(),
        ended_at: new Date().toISOString(), end_lat: lat, end_lng: lng,
      });
      return json({ ok: true, review_deadline: deadline(), flagged: !!flag });
    }

    // Code donné par le demandeur à la fin de la mission
    case "code": {
      if (!isWorker || job.status !== "paid" || job.validation !== "code") throw new HttpError(403, "Action impossible.");
      if (Date.now() < slotStart - 3600_000) throw new HttpError(409, "Trop tôt : le code se saisit à la fin de la mission.");
      const res = sur(await admin.rpc("essayer_code", {
        p_job: job.id, p_code: String(body.code ?? "").trim().slice(0, 10), p_max: MAX_CODE_TRIES, p_marge: `${CODE_GRACE_HOURS} hours`, p_lat: lat, p_lng: lng,
      })) as string;
      if (res === "ferme") throw new HttpError(409, "La mission vient de changer. Actualisez la page.");
      if (res.startsWith("faux:")) return json({ result: "wrong", left: Number(res.slice(5)) });
      if (res === "bloque") {
        await openDispute(job.id, `${MAX_CODE_TRIES} codes faux saisis.`, null).catch((e) => { if (!(e instanceof HttpError)) throw e; });
        return json({ result: "blocked" });
      }
      if (res === "hors_creneau") {
        await openDispute(job.id, `Code bon mais saisi plus de ${CODE_GRACE_HOURS} h après le créneau.`, null);
        return json({ result: "out_of_slot" });
      }
      // Le bon code prouve la présence : l'oubli de « Commencer » ne compte plus
      await changer({
        status: "in_review", review_deadline: deadline(), started_at: job.started_at ?? new Date().toISOString(),
        ended_at: new Date().toISOString(), end_lat: lat, end_lng: lng,
      });
      return json({ result: "ok", review_deadline: deadline() });
    }

    // Le demandeur confirme : paiement immédiat.
    // Possible aussi après la fin du créneau si l'intervenant n'a rien envoyé (« la mission a bien eu lieu »)
    case "confirm": {
      const slotOver = Date.now() > Date.parse(job.missions.slot_end);
      if (!isRequester || !(job.status === "in_review" || (job.status === "paid" && slotOver)))
        throw new HttpError(409, "Rien à confirmer pour le moment.");
      await reglerMission(job.id, "release", ["paid", "in_review"]);
      return json({ ok: true });
    }

    // Le demandeur signale un problème : l'argent reste bloqué, l'admin tranche
    case "report": {
      if (!isRequester || !["paid", "in_review"].includes(job.status)) throw new HttpError(409, "Signalement impossible.");
      if (job.status === "in_review" && !job.position_flag && Date.parse(job.review_deadline) < Date.now())
        throw new HttpError(409, "Le délai de validation est dépassé.");
      // Avant l'heure, on annule. Sinon « signaler » servirait à éviter les 30 % ou à bloquer l'argent des semaines à l'avance.
      if (job.status === "paid" && !job.started_at && !job.before_path && Date.now() < slotStart) throw new HttpError(409, "La mission n'a pas commencé : annulez-la, ou écrivez à l'équipe dans Mon Confia.");
      const reason = String(body.reason ?? "").trim().slice(0, 1000);
      if (reason.length < 5) throw new HttpError(400, "Expliquez le problème en quelques mots.");
      await openDispute(job.id, reason, user.id);
      return json({ ok: true });
    }

    // L'intervenant peut aussi ouvrir un litige (ex. le demandeur refuse de donner le code)
    case "worker_report": {
      if (!isWorker || job.status !== "paid") throw new HttpError(409, "Signalement impossible.");
      if (!job.started_at && !job.before_path && Date.now() < slotStart) throw new HttpError(409, "La mission n'a pas commencé : annulez-la, ou écrivez à l'équipe dans Mon Confia.");
      const reason = String(body.reason ?? "").trim().slice(0, 1000);
      if (reason.length < 5) throw new HttpError(400, "Expliquez le problème en quelques mots.");
      await openDispute(job.id, reason, user.id);
      return json({ ok: true });
    }
  }
  throw new HttpError(400, "Action inconnue.");
})));
