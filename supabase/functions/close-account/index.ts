// Fermeture de compte, demandée par le membre lui-même depuis son profil.
// Efface les données personnelles, supprime les fichiers, puis rend la connexion impossible.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

// D'une adresse publique .../avatars/dossier/fichier.jpg on ne garde que dossier/fichier.jpg
const chemin = (url: string | null, bucket: string) => {
  const m = (url ?? "").split(`/${bucket}/`);
  return m.length > 1 ? decodeURIComponent(m[1].split("?")[0]) : null;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const { data: u, error: e1 } = await db.auth.getUser(token);
    if (e1 || !u.user) return json({ error: "Veuillez vous connecter." }, 401);
    const uid = u.user.id;

    const body = await req.json().catch(() => ({} as any));
    if (String(body.confirm ?? "").trim().toUpperCase() !== "FERMER") {
      return json({ error: "Confirmation manquante." }, 400);
    }

    // 1. Effacement en base. La fonction refuse s'il reste une mission ou de l'argent en cours.
    const { data: fichiers, error: e2 } = await db.rpc("close_account_do", { uid });
    if (e2) {
      const m = String(e2.message ?? "");
      if (m.includes("en cours")) return json({ error: "Il reste une demande, une candidature ou une mission en cours. Terminez-la d'abord." }, 409);
      if (m.includes("déjà fermé")) return json({ error: "Ce compte est déjà fermé." }, 409);
      if (m.includes("administrateur")) return json({ error: "Un compte administrateur ne peut pas être fermé ici." }, 409);
      console.error("close_account_do", m.slice(0, 300));
      return json({ error: "Erreur serveur, veuillez réessayer." }, 500);
    }

    // 2. Fichiers : photo de profil et justificatif de domicile
    const av = chemin((fichiers as any)?.avatar ?? null, "avatars");
    if (av) await db.storage.from("avatars").remove([av]).catch(() => {});
    const jd = (fichiers as any)?.justificatif ?? null;
    if (jd) await db.storage.from("address-docs").remove([String(jd)]).catch(() => {});

    // 3. L'adresse e-mail et le téléphone quittent le compte de connexion, qui est bloqué.
    const { error: e3 } = await db.auth.admin.updateUserById(uid, {
      email: `ferme+${uid}@comptes-fermes.invalid`,
      phone: undefined,
      user_metadata: {},
      ban_duration: "876000h",
    });
    if (e3) console.error("ban", String(e3.message ?? "").slice(0, 300));

    return json({ ok: true });
  } catch (e) {
    console.error("close-account", String(e).slice(0, 300));
    return json({ error: "Erreur serveur, veuillez réessayer." }, 500);
  }
});
