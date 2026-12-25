// Inscription en 3 temps, AVANT la création du compte :
//  start  : formulaire (nom, prénom, naissance, email, mobile, photo) -> session Stripe Identity (pièce + selfie)
//  finish   : au retour de Stripe, l'identité est-elle vérifiée ?
//  complete : adresse postale + justificatif -> création du compte (l'appli envoie ensuite l'email de connexion)
//  retry  : nouvelle tentative de vérification pour la même inscription
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import Stripe from "npm:stripe@16.12.0";

const SITE_URL = Deno.env.get("SITE_URL") ?? "https://confia-service.fr";
const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY") ?? "", { apiVersion: "2024-06-20", httpClient: Stripe.createFetchHttpClient() });
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const sha = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))).map((b) => b.toString(16).padStart(2, "0")).join("");
const norm = (x: string) => (x ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]/g, "");
const clean = (x: unknown, max = 80) => String(x ?? "").trim().replace(/\s+/g, " ").slice(0, max);

async function newSession(id: string) {
  const s = await stripe.identity.verificationSessions.create({
    type: "document",
    metadata: { signup_id: id },
    options: { document: { allowed_types: ["id_card", "passport", "driving_license"], require_live_capture: true, require_matching_selfie: true } },
    return_url: `${SITE_URL}/#inscription-retour`,
  });
  await db.from("signups").update({ identity_session_id: s.id, status: "identity" }).eq("id", id);
  return s.url;
}

async function load(b: any) {
  const { data } = await db.from("signups").select("*").eq("id", String(b.id ?? "")).maybeSingle();
  if (!data || data.token_hash !== await sha(String(b.token ?? ""))) throw new Error("Inscription introuvable, veuillez recommencer.");
  return data;
}

async function start(b: any) {
  const f = {
    first_name: clean(b.first_name), last_name: clean(b.last_name), birth_city: clean(b.birth_city), birth_country: clean(b.birth_country),
    email: String(b.email ?? "").toLowerCase().replace(/\s/g, ""), phone: String(b.phone ?? ""), birthdate: String(b.birthdate ?? ""),
  };
  if (f.first_name.length < 2 || f.last_name.length < 2) return json({ error: "Nom et prénom obligatoires." }, 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.birthdate)) return json({ error: "Date de naissance obligatoire." }, 400);
  const lim = new Date(); lim.setFullYear(lim.getFullYear() - 18);
  if (new Date(f.birthdate) > lim) return json({ error: "Vous devez avoir 18 ans ou plus pour vous inscrire." }, 400);
  if (f.birth_city.length < 2 || f.birth_country.length < 2) return json({ error: "Ville et pays de naissance obligatoires." }, 400);
  if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(f.email)) return json({ error: "Adresse email invalide." }, 400);
  if (!/^\+33[67]\d{8}$/.test(f.phone)) return json({ error: "Numéro de mobile français obligatoire (06 ou 07)." }, 400);
  const photo = String(b.photo ?? "");
  if (!photo.startsWith("data:image/jpeg;base64,") || photo.length > 1_500_000) return json({ error: "Ajoutez votre photo de profil." }, 400);

  const { data: taken } = await db.rpc("email_taken", { p_email: f.email });
  if (taken) return json({ error: "Cette adresse email a déjà un compte. Utilisez « J'ai déjà un compte »." }, 409);
  const { data: ph } = await db.from("profiles_private").select("id").eq("phone", f.phone).maybeSingle();
  if (ph) return json({ error: "Ce numéro est déjà utilisé par un autre compte. Un seul compte par personne." }, 409);
  // On compte AVANT tout ménage, sinon la limite s'efface elle-même.
  // Deux requêtes séparées : aucune valeur venant du visiteur n'est collée dans un filtre.
  const depuis = new Date(Date.now() - 864e5).toISOString();
  const essais = await Promise.all([
    db.from("signups").select("id", { count: "exact", head: true }).eq("email", f.email).gte("created_at", depuis),
    db.from("signups").select("id", { count: "exact", head: true }).eq("phone", f.phone).gte("created_at", depuis),
  ]);
  if (Math.max(essais[0].count ?? 0, essais[1].count ?? 0) >= 5) {
    return json({ error: "Trop de tentatives aujourd'hui. Réessayez demain." }, 429);
  }
  // Ménage : on ne retire que les inscriptions inachevées de plus de 24 h,
  // pour que les tentatives récentes restent comptées.
  for (const [col, val] of [["email", f.email], ["phone", f.phone]] as [string, string][]) {
    await db.from("signups").delete().neq("status", "done").lt("created_at", depuis).eq(col, val);
  }

  const id = crypto.randomUUID(), token = crypto.randomUUID() + crypto.randomUUID();
  const bytes = Uint8Array.from(atob(photo.split(",")[1]), (c) => c.charCodeAt(0));
  const path = `signup/${id}.jpg`;
  const up = await db.storage.from("avatars").upload(path, bytes, { contentType: "image/jpeg" });
  if (up.error) return json({ error: "L'envoi de la photo a échoué, veuillez réessayer." }, 500);
  const avatar_url = db.storage.from("avatars").getPublicUrl(path).data.publicUrl;
  const { error } = await db.from("signups").insert({ id, token_hash: await sha(token), ...f, avatar_url });
  if (error) return json({ error: "Enregistrement impossible, veuillez réessayer." }, 500);
  return json({ id, token, url: await newSession(id) });
}

// Au retour de Stripe : identité vérifiée ? (le compte n'est pas encore créé)
async function finish(b: any) {
  const s = await load(b);
  if (s.status === "done") return json({ status: "done", email: s.email });
  if (s.status === "duplicate") return json({ status: "duplicate" });
  if (s.status === "identity_ok") return json({ status: "verified" });
  const v0: any = await stripe.identity.verificationSessions.retrieve(s.identity_session_id);
  // pas encore commencée ou abandonnée en route : on propose d'ouvrir / refaire la vérification
  if (v0.status === "requires_input" && !v0.last_error) return json({ status: "not_started" });
  if (v0.status === "requires_input" || v0.status === "canceled") return json({ status: "failed" });
  if (v0.status !== "verified") return json({ status: "processing" });
  let v: any = v0;
  try { v = await stripe.identity.verificationSessions.retrieve(s.identity_session_id, { expand: ["verified_outputs", "verified_outputs.dob"] }); } catch (e) { console.error("expand", e); }

  // Une seule identité = un seul compte (contrôle actif en production ; en test Stripe donne la même fausse identité à tous)
  let hash: string | null = null;
  const o = v.verified_outputs ?? {};
  if (v.livemode && o.last_name && o.first_name && o.dob) {
    hash = await sha(`${norm(o.last_name)}|${norm(o.first_name)}|${o.dob.year}-${o.dob.month}-${o.dob.day}`);
    const { data: other } = await db.from("profiles_private").select("id").eq("identity_hash", hash).maybeSingle();
    // Un compte fermé après un carton ne peut pas revenir sous une autre adresse
    const { data: ferme } = await db.from("closed_identities").select("identity_hash").eq("identity_hash", hash).maybeSingle();
    if (other || ferme) { await db.from("signups").update({ status: "duplicate" }).eq("id", s.id); return json({ status: "duplicate" }); }
  }
  await db.from("signups").update({
    status: "identity_ok", identity_hash: hash,
    ...(v.livemode && o.first_name ? { first_name: o.first_name } : {}),
    ...(v.livemode && o.last_name ? { last_name: o.last_name } : {}),
  }).eq("id", s.id);
  return json({ status: "verified" });
}

// Adresse postale + justificatif de domicile -> création du compte (l'appli envoie ensuite l'email de connexion)
async function complete(b: any) {
  const s = await load(b);
  if (s.status === "done") return json({ status: "done", email: s.email });
  if (s.status !== "identity_ok") return json({ error: "Vérifiez d'abord votre identité." }, 409);
  const addr = clean(b.postal_address, 200);
  if (addr.length < 8) return json({ error: "Adresse postale complète obligatoire." }, 400);
  const m = /^data:(image\/jpeg|image\/png|application\/pdf);base64,(.+)$/.exec(String(b.doc ?? ""));
  if (!m) return json({ error: "Ajoutez votre justificatif de domicile (photo ou PDF)." }, 400);
  if (m[2].length > 11_000_000) return json({ error: "Fichier trop lourd (8 Mo max)." }, 400);

  const { data: created, error } = await db.auth.admin.createUser({ email: s.email, email_confirm: false });
  if (error || !created.user) return json({ error: "Cette adresse email a déjà un compte. Utilisez « J'ai déjà un compte »." }, 409);
  const uid = created.user.id;
  const path = `${uid}/${Date.now()}-justificatif.${m[1] === "application/pdf" ? "pdf" : m[1] === "image/png" ? "png" : "jpg"}`;
  const up = await db.storage.from("address-docs").upload(path, Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0)), { contentType: m[1] });
  if (up.error) { await db.auth.admin.deleteUser(uid); return json({ error: "L'envoi du justificatif a échoué, veuillez réessayer." }, 500); }
  await db.from("profiles").update({ first_name: s.first_name, last_initial: s.last_name.trim()[0].toUpperCase(), avatar_url: s.avatar_url, id_verified: true }).eq("id", uid);
  const { error: e2 } = await db.from("profiles_private").update({
    last_name: s.last_name, phone: s.phone, birthdate: s.birthdate, birth_city: s.birth_city, birth_country: s.birth_country,
    identity_session_id: s.identity_session_id, identity_status: "verified", identity_hash: s.identity_hash,
    postal_address: addr, address_doc_path: path, address_status: "pending",
  }).eq("id", uid);
  if (e2) { await db.auth.admin.deleteUser(uid); return json({ error: "Ce numéro ou cette identité est déjà utilisé par un autre compte." }, 409); }
  await db.from("signups").update({ status: "done", user_id: uid }).eq("id", s.id);
  return json({ status: "done", email: s.email });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const b = await req.json();
    if (b.action === "start") return await start(b);
    if (b.action === "finish") return await finish(b);
    if (b.action === "complete") return await complete(b);
    if (b.action === "retry") {
      const s = await load(b);
      if (s.status !== "identity") return json({ error: "Inscription déjà terminée." }, 409);
      return json({ url: await newSession(s.id) });
    }
    return json({ error: "Action inconnue." }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: e instanceof Error && /Inscription/.test(e.message) ? e.message : "Erreur serveur, veuillez réessayer." }, 500);
  }
});
