// Appelée automatiquement toutes les 15 minutes (tâche programmée de Supabase) :
// paie les missions dont le délai de validation (6 h) est passé sans signalement.
import { suivi } from "../_shared/suivi.ts";
import { VERSION } from "./version.ts";
import { ABANDON_HOURS, admin, alerteFinie, alerter, type Decision, eur, fermerPaiement, json, NO_SHOW_GRACE_HOURS, openDispute, metres, prevenuATemps, reglerAnnulation, reglerMission, sur, yellowCard } from "../_shared/common.ts";

Deno.serve(suivi(VERSION, async (req) => {
  const { data: cfg } = await admin.from("app_config").select("value").eq("key", "cron_secret").single();
  if (!cfg?.value || req.headers.get("x-cron-secret") !== cfg.value) return new Response("non", { status: 401 });
  const maintenant = new Date().toISOString();
  const due = sur(await admin.from("jobs").select("id, price_cents")
    .eq("status", "in_review").is("position_flag", null).lt("review_deadline", maintenant).limit(50));
  const done: number[] = [], failed: number[] = [];
  for (const j of due ?? []) {
    try { await reglerMission(j.id, "release", ["in_review"]); done.push(j.id); await alerteFinie("versement_rate", j.id); }
    catch (e) {
      // réglée ou signalée par quelqu'un au même instant : ce n'est pas une panne
      const s: any = (await admin.from("jobs").select("status").eq("id", j.id).maybeSingle()).data;
      if (s && s.status !== "in_review") continue;
      failed.push(j.id);
      await alerter("versement_rate", j.id, `Mission ${j.id} : ${eur(j.price_cents)} validés mais l'intervenant n'a pas pu être payé. Nouvel essai toutes les 15 minutes. (${String((e as any)?.message ?? e).slice(0, 200)})`);
    }
  }
  // Décision commencée puis interrompue (panne) : on la termine, jamais une autre
  for (const j of sur(await admin.from("jobs").select("id, decision").not("decision", "is", null).in("status", ["paid", "in_review", "disputed"])
    .lt("decision_at", new Date(Date.now() - 5 * 60_000).toISOString()).limit(50)) as any[]) {
    try { await reglerMission(j.id, j.decision as Decision, ["paid", "in_review", "disputed"]); await alerteFinie("decision_inachevee", j.id); }
    catch (e) { await alerter("decision_inachevee", j.id, `Mission ${j.id} : une décision d'argent a commencé mais n'arrive pas à se terminer. Nouvel essai toutes les 15 minutes. (${String((e as any)?.message ?? e).slice(0, 200)})`); }
  }

  // Rappel au demandeur 2 h avant la fin du délai (une seule fois)
  await admin.from("jobs").update({ review_reminded_at: new Date().toISOString() })
    .eq("status", "in_review").is("review_reminded_at", null)
    .gt("review_deadline", new Date().toISOString()).lt("review_deadline", new Date(Date.now() + 2 * 3600_000).toISOString());

  // Position des photos douteuse et demandeur silencieux depuis 48 h : l'équipe Confia tranche
  const { data: doubtful } = await admin.from("jobs").select("id, position_flag").eq("status", "in_review")
    .not("position_flag", "is", null).lt("ended_at", new Date(Date.now() - 48 * 3600_000).toISOString()).limit(50);
  for (const j of doubtful ?? []) await openDispute(j.id, `À vérifier : ${j.position_flag}. Pas de réponse du demandeur sous 48 h.`, null).catch((e) => console.error(j.id, e));

  // Litige sans réponse de l'équipe après le délai (14 jours) : décision automatique seulement si les preuves sont claires et que chacun a été prévenu la veille
  for (const d of sur(await admin.from("disputes").select("id, job_id, jobs(missions(title))").eq("status", "open").lt("limite_at", maintenant).limit(200)) as any[]) {
    try {
      const issue = sur(await admin.rpc("litige_auto", { p_dispute: d.id })) as Decision | null;
      if (!issue) continue; // douteux : l'administrateur (alertes fortes par la veille), et remboursement seulement 85 jours après le paiement
      await reglerMission(d.job_id, issue, ["disputed"]);
      const n: any = sur(await admin.from("disputes").select("note").eq("id", d.id).single());
      await alerter("litige_auto", d.id, `Litige « ${d.jobs?.missions?.title ?? d.job_id} » : ${issue === "release" ? "l'intervenant a été payé" : "le demandeur a été remboursé"}. ${n.note}`);
    } catch (e) { await alerter("decision_inachevee", d.job_id, `Litige ${d.id} : la décision automatique n'a pas pu se terminer. Nouvel essai toutes les 15 minutes. (${String((e as any)?.message ?? e).slice(0, 200)})`); }
  }

  // Annulations dont l'argent n'est pas encore rendu (panne de Stripe) : on réessaie
  for (const j of sur(await admin.from("jobs").select("*").eq("status", "cancelled").not("paid_at", "is", null).is("refund_id", null).limit(50)) ?? []) await reglerAnnulation(j);
  for (const j of sur(await admin.from("jobs").select("*").eq("status", "cancelled").gt("cancel_fee_cents", 0).not("refund_id", "is", null).is("transfer_id", null).limit(50)) ?? []) await reglerAnnulation(j);

  // « Commencer » jamais touché et créneau terminé : on prévient l'intervenant, il a NO_SHOW_GRACE_HOURS pour dire qu'il a travaillé
  const fini = sur(await admin.from("jobs").select("*, missions!inner(slot_start, slot_end)").eq("status", "paid").is("started_at", null).is("decision", null)
    .lt("missions.slot_end", maintenant).limit(200)) as any[];
  // Absence signalée par le demandeur pendant le créneau : même règle, sans attendre la fin
  // (seulement une fois le créneau fini : quelqu'un qui travaille sans regarder son téléphone ne doit pas tout perdre)
  const signales = sur(await admin.from("jobs").select("*, missions!inner(slot_start, slot_end)").eq("status", "paid").is("started_at", null).is("decision", null)
    .lt("missions.slot_end", maintenant).lt("absence_signalee_at", new Date(Date.now() - NO_SHOW_GRACE_HOURS * 3600_000).toISOString()).limit(200)) as any[];
  for (const j of fini.filter((x) => !x.absence_prevenu_at)) await admin.from("jobs").update({ absence_prevenu_at: maintenant }).eq("id", j.id).is("absence_prevenu_at", null);

  const noShow: number[] = [];
  const mur = fini.filter((j) => Date.now() - Date.parse(j.missions.slot_end) >= NO_SHOW_GRACE_HOURS * 3600_000);
  for (const j of [...mur, ...signales.filter((s) => !mur.some((m) => m.id === s.id))]) {
    try {
      // Une trace de sa présence ? Alors ce n'est pas une absence : l'équipe tranche, l'argent reste bloqué.
      const trace = await presence(j);
      if (trace) { await openDispute(j.id, `« Commencer » jamais touché, mais ${trace}. L'intervenant a peut-être travaillé.`, null); continue; }
      const carton = prevenuATemps(j, Date.parse(j.missions.slot_start));
      const ok = sur(await admin.from("jobs").update({
        status: "cancelled", cancel_reason: carton ? "no_show" : "no_show_sans_carton", cancel_fee_cents: 0, closed_at: maintenant,
      }).eq("id", j.id).eq("status", "paid").is("started_at", null).is("decision", null).select("*"));
      if (ok?.length) {
        await admin.from("missions").update({ status: "closed" }).eq("id", j.mission_id);
        await reglerAnnulation(ok[0]);
        if (carton) await yellowCard(j.worker);
        noShow.push(j.id);
      }
    } catch (e) { await alerter("absence_ratee", j.id, `Mission ${j.id} : le traitement de l'absence a échoué. (${String((e as any)?.message ?? e).slice(0, 200)})`); }
  }

  // Commencée, jamais terminée, et personne ne répond depuis 72 h : l'équipe tranche (l'argent reste bloqué, rien ne part tout seul)
  const abandon = sur(await admin.from("jobs").select("id, mission_id, start_lat, start_lng, missions!inner(slot_end)").eq("status", "paid").not("started_at", "is", null).is("decision", null)
    .lt("missions.slot_end", new Date(Date.now() - ABANDON_HOURS * 3600_000).toISOString()).limit(50)) as any[];
  for (const j of abandon) {
    const a: any = sur(await admin.from("mission_private").select("lat, lng").eq("mission_id", j.mission_id).maybeSingle());
    const m = j.start_lat != null && a?.lat != null ? metres(j.start_lat, j.start_lng, a.lat, a.lng) : null;
    await openDispute(j.id, `Mission commencée mais jamais terminée, sans réponse depuis ${ABANDON_HOURS} h. « Commencer » touché ${m == null ? "sans position" : m <= 500 ? "sur place" : `à ${(m / 1000).toFixed(1).replace(".", ",")} km de l'adresse`}.`, null).catch((e) => console.error(j.id, e));
  }

  // Relance quotidienne du demandeur : mission commencée, créneau passé, toujours sans réponse
  const { data: waiting } = await admin.from("jobs").select("id, reminded_at, missions!inner(slot_end)").eq("status", "paid").not("started_at", "is", null)
    .lt("missions.slot_end", maintenant).limit(200);
  const reminded: number[] = [];
  for (const j of waiting ?? []) {
    if (j.reminded_at && Date.now() - Date.parse(j.reminded_at) < 24 * 3600_000) continue;
    await admin.from("jobs").update({ reminded_at: new Date().toISOString() }).eq("id", j.id);
    reminded.push(j.id);
  }

  // Paiements jamais faits (24 h, ou créneau commencé) : la mission repart en ligne avec tous ses candidats
  const attente = sur(await admin.from("jobs").select("id, mission_id, checkout_session_id, created_at, missions(slot_start)").eq("status", "awaiting_payment").limit(500)) as any[];
  let reopened = 0;
  for (const j of attente) {
    if (Date.parse(j.created_at) > Date.now() - 24 * 3600_000 && Date.parse(j.missions.slot_start) > Date.now()) continue;
    try { // une mission qui coince n'empêche pas les autres
    const ok = sur(await admin.from("jobs").update({ status: "cancelled", cancel_reason: "non_paye", closed_at: maintenant }).eq("id", j.id).eq("status", "awaiting_payment").select("id"));
    if (!ok?.length) continue;
    await fermerPaiement(j);
    sur(await admin.rpc("remettre_en_ligne", { p_mission: j.mission_id, p_garder: true })); reopened++;
    } catch (e) { await alerter("reouverture_ratee", j.id, `Mission ${j.id} : jamais payée, et la remise en ligne a échoué. (${String((e as any)?.message ?? e).slice(0, 200)})`); }
  }
  sur(await admin.rpc("tache_ok", { p_nom: "release-due" }));
  return json({ released: done, failed, no_show: noShow, reminded, reopened });
}));

// Preuves que l'intervenant était sur place, même sans avoir touché « Commencer »
async function presence(j: any): Promise<string | null> {
  if (j.before_path) return "une photo a été envoyée";
  if (sur(await admin.from("code_attempts").select("id").eq("job_id", j.id).limit(1))?.length) return "un code a été saisi";
  const l: any = sur(await admin.from("job_locations").select("lat, lng").eq("job_id", j.id).maybeSingle());
  const a: any = sur(await admin.from("mission_private").select("lat, lng").eq("mission_id", j.mission_id).maybeSingle());
  if (l?.lat != null && a?.lat != null && metres(l.lat, l.lng, a.lat, a.lng) <= 500) return "son téléphone était sur place";
  return null;
}
