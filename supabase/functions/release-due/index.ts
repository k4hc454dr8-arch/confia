// Appelée automatiquement toutes les 15 minutes (GitHub Actions) :
// paie les missions dont le délai de validation (6 h) est passé sans signalement.
import { admin, json, NO_SHOW_GRACE_HOURS, openDispute, refund, releaseToWorker, yellowCard } from "../_shared/common.ts";

Deno.serve(async (req) => {
  const { data: cfg } = await admin.from("app_config").select("value").eq("key", "cron_secret").single();
  if (!cfg?.value || req.headers.get("x-cron-secret") !== cfg.value) return new Response("non", { status: 401 });
  const { data: due } = await admin.from("jobs").select("id")
    .eq("status", "in_review").is("position_flag", null).lt("review_deadline", new Date().toISOString()).limit(50);
  const done: number[] = [], failed: number[] = [];
  for (const j of due ?? []) {
    try { await releaseToWorker(j.id); done.push(j.id); }
    catch (e) { console.error(j.id, e); failed.push(j.id); }
  }
  // Rappel au demandeur 2 h avant la fin du délai (une seule fois)
  await admin.from("jobs").update({ review_reminded_at: new Date().toISOString() })
    .eq("status", "in_review").is("review_reminded_at", null)
    .gt("review_deadline", new Date().toISOString()).lt("review_deadline", new Date(Date.now() + 2 * 3600_000).toISOString());

  // Position des photos douteuse et demandeur silencieux depuis 48 h : l'équipe Confia tranche
  const { data: doubtful } = await admin.from("jobs").select("id, position_flag").eq("status", "in_review")
    .not("position_flag", "is", null).lt("ended_at", new Date(Date.now() - 48 * 3600_000).toISOString()).limit(50);
  for (const j of doubtful ?? []) await openDispute(j.id, `Position à vérifier : ${j.position_flag}. Pas de réponse du demandeur sous 48 h.`, null);

  // Intervenant absent : jamais touché « Commencer », créneau fini depuis NO_SHOW_GRACE_HOURS
  // → remboursement total du demandeur + carton jaune à l'intervenant
  const { data: paid } = await admin.from("jobs").select("*, missions(slot_end)").eq("status", "paid").is("started_at", null).limit(100);
  const noShow: number[] = [];
  for (const j of paid ?? []) {
    if (Date.now() - Date.parse(j.missions.slot_end) < NO_SHOW_GRACE_HOURS * 3600_000) continue;
    try {
      await refund(j);
      const { data: ok } = await admin.from("jobs").update({
        status: "cancelled", cancel_reason: "no_show", cancel_fee_cents: 0, closed_at: new Date().toISOString(),
      }).eq("id", j.id).eq("status", "paid").is("started_at", null).select("id");
      if (ok?.length) {
        await admin.from("missions").update({ status: "closed" }).eq("id", j.mission_id);
        await yellowCard(j.worker);
        noShow.push(j.id);
      }
    } catch (e) { console.error("no-show", j.id, e); }
  }

  // Relance quotidienne du demandeur : mission commencée, créneau passé, toujours sans réponse
  const { data: waiting } = await admin.from("jobs").select("id, reminded_at, missions(slot_end)").eq("status", "paid").not("started_at", "is", null).limit(100);
  const reminded: number[] = [];
  for (const j of waiting ?? []) {
    if (Date.now() < Date.parse((j as any).missions.slot_end)) continue;
    if (j.reminded_at && Date.now() - Date.parse(j.reminded_at) < 24 * 3600_000) continue;
    await admin.from("jobs").update({ reminded_at: new Date().toISOString() }).eq("id", j.id);
    reminded.push(j.id);
  }

  // paiements jamais faits : on libère la mission au bout de 24 h
  const old = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { data: stale } = await admin.from("jobs").update({ status: "cancelled" })
    .eq("status", "awaiting_payment").lt("created_at", old).select("mission_id");
  for (const s of stale ?? []) await admin.from("missions").update({ status: "open" }).eq("id", s.mission_id);
  return json({ released: done, failed, no_show: noShow, reminded, reopened: stale?.length ?? 0 });
});
