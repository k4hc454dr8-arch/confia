// Ménage quotidien des données d'inscription abandonnées.
//
// Pourquoi : la photo de profil est envoyée AVANT la création du compte. Si la personne
// abandonne en route, son visage restait indéfiniment dans un dossier public. On ne garde
// une photo d'inscription que tant que l'inscription existe, et une inscription inachevée
// que 24 h.
import { suivi } from "../_shared/suivi.ts";
import { VERSION } from "./version.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { fetchLimite } from "../_shared/delai.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false }, global: { fetch: fetchLimite } });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

const JOUR = 86400_000;

Deno.serve(suivi(VERSION, async (req) => {
  const { data: cfg } = await admin.from("app_config").select("value").eq("key", "cron_secret").single();
  if (!cfg?.value || req.headers.get("x-cron-secret") !== cfg.value) return new Response("non", { status: 401 });

  const avant = new Date(Date.now() - JOUR).toISOString();

  // 1. Les inscriptions inachevées de plus de 24 h sont abandonnées : on les retire.
  const { data: vieilles, error: e1 } = await admin.from("signups").select("id")
    .neq("status", "done").lt("created_at", avant).limit(500);
  if (e1) throw e1;
  const perimees = (vieilles ?? []).map((s: { id: string }) => s.id);
  if (perimees.length) await admin.from("signups").delete().in("id", perimees);

  // 2. Toute photo du dossier signup/ sans inscription correspondante est effacée.
  // Si cette liste manque, on arrête : sans elle, on effacerait les photos de tout le monde.
  const { data: vivantes, error: e2 } = await admin.from("signups").select("id").limit(5000);
  if (e2) throw e2;
  const gardees = new Set((vivantes ?? []).map((s: { id: string }) => `signup/${s.id}.jpg`));

  let photos: string[] = [], page = 0, efface = 0;
  while (page < 20) {
    const { data: lot } = await admin.storage.from("avatars")
      .list("signup", { limit: 100, offset: page * 100 });
    if (!lot?.length) break;
    photos = photos.concat(lot.map((f: { name: string }) => `signup/${f.name}`));
    if (lot.length < 100) break;
    page++;
  }
  let rate = false;
  const aEffacer = photos.filter((p) => !gardees.has(p));
  for (let i = 0; i < aEffacer.length; i += 100) {
    const { error } = await admin.storage.from("avatars").remove(aEffacer.slice(i, i + 100));
    if (error) { console.error("remove", error); rate = true; }
    else efface += aEffacer.slice(i, i + 100).length;
  }

  // 3. Durées annoncées dans la page Confidentialité : justificatif 1 an, photos et positions des missions 3 ans.
  const an = (n: number) => new Date(Date.now() - n * 365 * JOUR).toISOString();
  const { data: docs, error: e3 } = await admin.from("profiles_private").select("id, address_doc_path")
    .eq("address_status", "ok").not("address_doc_path", "is", null).lt("address_checked_at", an(1)).limit(200);
  if (e3) throw e3;
  for (const d of docs ?? []) {
    const { error } = await admin.storage.from("address-docs").remove([d.address_doc_path]);
    if (error) { console.error("justificatif", error); rate = true; continue; }
    await admin.from("profiles_private").update({ address_doc_path: null }).eq("id", d.id);
  }
  const { data: vieux, error: e4 } = await admin.from("jobs").select("id, before_path, after_path").not("before_path", "is", null).lt("closed_at", an(3)).limit(200);
  if (e4) throw e4;
  for (const j of vieux ?? []) {
    const { error } = await admin.storage.from("proofs").remove([j.before_path, j.after_path].filter(Boolean) as string[]);
    if (error) { console.error("preuves", error); rate = true; continue; }
    await admin.from("jobs").update({ before_path: null, after_path: null }).eq("id", j.id);
  }
  const { data: vl, error: e6 } = await admin.from("dispute_versions").select("id, photos").neq("photos", "{}").lt("at", an(3)).limit(200);
  if (e6) throw e6;
  for (const v of vl ?? []) {
    const { error } = await admin.storage.from("proofs").remove(v.photos);
    if (error) { console.error("photos de litige", error); rate = true; continue; }
    await admin.from("dispute_versions").update({ photos: [] }).eq("id", v.id);
  }
  const { error: e5 } = await admin.from("jobs").update({ before_lat: null, before_lng: null, after_lat: null, after_lng: null, start_lat: null, start_lng: null, end_lat: null, end_lng: null })
    .lt("closed_at", an(3)).not("start_lat", "is", null);
  if (e5) throw e5;

  // 4. Fichiers que plus rien n'utilise : justificatif remplacé, ou resté après la fermeture d'un compte
  const { data: restes, error: e7 } = await admin.rpc("fichiers_a_effacer");
  if (e7) throw e7;
  for (const bucket of ["address-docs", "avatars"]) {
    const noms = (restes ?? []).filter((f: { bucket: string }) => f.bucket === bucket).map((f: { nom: string }) => f.nom);
    for (let i = 0; i < noms.length; i += 100) {
      const { error } = await admin.storage.from(bucket).remove(noms.slice(i, i + 100));
      if (error) { console.error("fichiers inutilisés", error); rate = true; }
    }
  }

  if (!rate) await admin.rpc("tache_ok", { p_nom: "menage" });
  return json({ ok: !rate, inscriptions_perimees: perimees.length, photos_vues: photos.length, photos_effacees: efface });
}));
