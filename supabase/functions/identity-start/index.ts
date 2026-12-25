// Démarre la vérification d'identité : pièce d'identité photographiée en direct + selfie comparé.
// Stripe Identity fait la vérification ; on ne stocke jamais la pièce ni le selfie chez nous.
import { suivi } from "../_shared/suivi.ts";
import { VERSION } from "./version.ts";
import { admin, applyIdentity, currentUser, handler, json, SITE_URL, stripe } from "../_shared/common.ts";

Deno.serve(suivi(VERSION, handler(async (req) => {
  const user = await currentUser(req);
  const body = await req.json().catch(() => ({}));
  // Au retour de Stripe : on demande directement le résultat (sans attendre le webhook)
  if (body.check) {
    const { data: p } = await admin.from("profiles_private").select("identity_session_id").eq("id", user.id).single();
    if (!p?.identity_session_id) return json({ status: "none" });
    return json({ status: await applyIdentity(p.identity_session_id) });
  }
  const session = await stripe.identity.verificationSessions.create({
    type: "document",
    metadata: { user_id: user.id },
    options: {
      document: {
        allowed_types: ["id_card", "passport", "driving_license"],
        require_live_capture: true,
        require_matching_selfie: true,
      },
    },
    return_url: `${SITE_URL}/#identite-retour`,
  });
  await admin.from("profiles_private")
    .update({ identity_session_id: session.id, identity_status: "processing" }).eq("id", user.id);
  return json({ url: session.url });
})));
