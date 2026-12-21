// Appelée automatiquement toutes les 15 minutes (GitHub Actions) :
// paie les missions dont le délai de validation (6 h) est passé sans signalement.
import { admin, json, releaseToWorker } from "../_shared/common.ts";

Deno.serve(async (req) => {
  const { data: cfg } = await admin.from("app_config").select("value").eq("key", "cron_secret").single();
  if (!cfg?.value || req.headers.get("x-cron-secret") !== cfg.value) return new Response("non", { status: 401 });
  const { data: due } = await admin.from("jobs").select("id")
    .eq("status", "in_review").lt("review_deadline", new Date().toISOString()).limit(50);
  const done: number[] = [], failed: number[] = [];
  for (const j of due ?? []) {
    try { await releaseToWorker(j.id); done.push(j.id); }
    catch (e) { console.error(j.id, e); failed.push(j.id); }
  }
  // paiements jamais faits : on libère la mission au bout de 24 h
  const old = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { data: stale } = await admin.from("jobs").update({ status: "cancelled" })
    .eq("status", "awaiting_payment").lt("created_at", old).select("mission_id");
  for (const s of stale ?? []) await admin.from("missions").update({ status: "open" }).eq("id", s.mission_id);
  return json({ released: done, failed, reopened: stale?.length ?? 0 });
});
