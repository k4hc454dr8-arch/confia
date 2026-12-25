// Ménage quotidien des données d'inscription abandonnées.
//
// Pourquoi : la photo de profil est envoyée AVANT la création du compte. Si la personne
// abandonne en route, son visage restait indéfiniment dans un dossier public. On ne garde
// une photo d'inscription que tant que l'inscription existe, et une inscription inachevée
// que 24 h.
import { suivi } from "../_shared/suivi.ts";
import { VERSION } from "./version.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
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

  if (!rate) await admin.rpc("tache_ok", { p_nom: "menage" });
  return json({ ok: !rate, inscriptions_perimees: perimees.length, photos_vues: photos.length, photos_effacees: efface });
}));
