// Donne UN document à la copie de secours de la nuit. Lecture seule : cette fonction ne sait ni écrire, ni effacer, ni lister.
// Il faut un ticket créé par le compte « sauvegarde » de la base, valable 2 heures.
import { suivi } from "../_shared/suivi.ts";
import { VERSION } from "./version.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const non = (status: number) => new Response("non", { status });

Deno.serve(suivi(VERSION, async (req) => {
  const ticket = req.headers.get("x-ticket") ?? "";
  if (req.method !== "POST" || !/^[0-9a-f]{64}$/.test(ticket)) return non(401);
  const { data: ok, error } = await db.rpc("copie_ticket_ok", { p_ticket: ticket });
  if (error) return non(500);
  if (!ok) return non(401);
  const b = await req.json().catch(() => ({} as any));
  if (typeof b.dossier !== "string" || typeof b.nom !== "string" || !b.dossier || !b.nom) return non(400);
  const { data, error: e } = await db.storage.from(b.dossier).download(b.nom);
  if (e || !data) return non(/not.?found/i.test(String(e?.message)) || [400, 404].includes((e as any)?.originalError?.status) ? 404 : 500);
  return new Response(data, { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" } });
}));
