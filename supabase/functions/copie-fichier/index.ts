// Donne UN document à la copie de secours de la nuit. Lecture seule : cette fonction ne sait ni écrire, ni effacer, ni lister.
// Il faut un ticket de 64 caractères tirés au hasard, créé par le compte « sauvegarde » de la base et par lui seul.
// Il vaut 2 heures au plus et il est annulé dès que les documents sont copiés. La base n'en garde que l'empreinte ; rien n'est écrit dans les journaux.
import { suivi } from "../_shared/suivi.ts";
import { VERSION } from "./version.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const non = (status: number) => new Response("non", { status, headers: { "Cache-Control": "no-store" } });

// Essais répétés : 5 refus en 10 minutes depuis une connexion, et elle n'est plus écoutée pendant 10 minutes. Chaque refus est aussi ralenti.
const MAX = 5, PAUSE = 10 * 60_000, rates = new Map<string, { n: number; fin: number }>();
async function refuser(qui: string) {
  const t = Date.now(), r = rates.get(qui);
  if (rates.size > 5000) for (const [k, v] of rates) if (v.fin < t) rates.delete(k);
  rates.set(qui, r && r.fin > t ? { n: r.n + 1, fin: t + PAUSE } : { n: 1, fin: t + PAUSE });
  await new Promise((ok) => setTimeout(ok, 400));
  return non(401);
}

Deno.serve(suivi(VERSION, async (req) => {
  const qui = (req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
  const r = rates.get(qui);
  if (r && r.n >= MAX && r.fin > Date.now()) return non(429);
  const ticket = req.headers.get("x-ticket") ?? "";
  // L'appli n'a rien à faire ici : une demande faite au nom d'un membre ou d'un visiteur est refusée, même avec un ticket
  if (req.method !== "POST" || req.headers.has("authorization") || req.headers.has("apikey") || !/^[0-9a-f]{64}$/.test(ticket)) return await refuser(qui);
  const { data: ok, error } = await db.rpc("copie_ticket_ok", { p_ticket: ticket });
  if (error) return non(500);
  if (ok !== true) return await refuser(qui);
  const b = await req.json().catch(() => ({} as any));
  if (typeof b.dossier !== "string" || typeof b.nom !== "string" || !b.dossier || !b.nom) return non(400);
  const { data, error: e } = await db.storage.from(b.dossier).download(b.nom);
  if (e || !data) return non(/not.?found/i.test(String(e?.message)) || [400, 404].includes((e as any)?.originalError?.status) ? 404 : 500);
  return new Response(data, { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" } });
}));
