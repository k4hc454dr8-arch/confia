// Emails automatiques (Resend). Appelée par la base de données à chaque événement important.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
const SITE_URL = Deno.env.get("SITE_URL") ?? "https://confia-service.fr";
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

const FROM = Deno.env.get("RESEND_FROM") ?? "Confia <notifications@confia-service.fr>";
const eur = (c: number) => (c / 100).toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

async function emailOf(uid: string) {
  const { data } = await admin.auth.admin.getUserById(uid);
  return data.user?.email ?? null;
}
async function firstName(uid: string) {
  const { data } = await admin.from("profiles").select("first_name").eq("id", uid).single();
  return data?.first_name || "";
}

// Envoi d'un email simple avec un bouton vers l'appli
async function send(uid: string, subject: string, lines: string[], button = "Ouvrir Confia", hash = "suivi") {
  const to = await emailOf(uid);
  if (!to) return;
  const name = await firstName(uid);
  const html = `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#0b0b0b">
    <div style="background:#b8f5d0;padding:18px 20px;border-radius:14px 14px 0 0;font-size:22px;font-weight:bold">✓ Confia</div>
    <div style="padding:20px;border:1px solid #e4e4e4;border-top:0;border-radius:0 0 14px 14px">
      <p>Bonjour ${esc(name)},</p>${lines.map((l) => `<p>${l}</p>`).join("")}
      <p><a href="${SITE_URL}/#${hash}" style="display:inline-block;background:#0b0b0b;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:bold">${button}</a></p>
      <p style="color:#5c5c5c;font-size:13px">L'équipe Confia</p></div></div>`;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to, subject, html }),
  });
  if (!r.ok) console.error("resend", r.status, await r.text());
}

async function admins() {
  const { data } = await admin.from("profiles").select("id").eq("is_admin", true);
  return (data ?? []).map((a) => a.id as string);
}

Deno.serve(async (req) => {
  const { data: cfg } = await admin.from("app_config").select("value").eq("key", "cron_secret").single();
  if (!cfg?.value || req.headers.get("x-cron-secret") !== cfg.value) return new Response("non", { status: 401 });
  const ev = await req.json();

  try {
    if (ev.type === "offer") {
      const { data: o } = await admin.from("offers").select("*, missions(title, requester, price_cents)").eq("id", ev.id).single();
      if (o?.status === "pending") {
        const w = await firstName(o.worker);
        await send(o.missions.requester, `Nouvelle candidature pour « ${o.missions.title} »`, [
          `<b>${esc(w)}</b> propose ses services pour votre demande « ${esc(o.missions.title)} », pour <b>${eur(o.price_cents)}</b>${o.price_cents !== o.missions.price_cents ? ` (vous aviez proposé ${eur(o.missions.price_cents)})` : ""}.`,
          o.message ? `Son message : « ${esc(o.message)} »` : "",
          "Consultez son profil et acceptez-le si sa candidature vous convient.",
        ].filter(Boolean), "Voir la candidature");
      }
    }

    // Relance envoyée par l'intervenant : sa candidature attend toujours une réponse
    if (ev.type === "offer_nudge") {
      const { data: o } = await admin.from("offers").select("worker, status, missions(title, requester, status)").eq("id", ev.id).single();
      const m = (o as any)?.missions;
      if (o?.status === "pending" && m?.status === "open") await send(m.requester, `${await firstName(o.worker)} attend votre réponse pour « ${m.title} »`, [
        `<b>${esc(await firstName(o.worker))}</b> a postulé à votre demande « ${esc(m.title)} » et attend votre réponse.`,
        "Consultez son profil, puis acceptez ou refusez sa candidature.",
      ], "Répondre");
    }

    // Rappel : le délai de validation se termine dans moins de 2 h
    if (ev.type === "review_reminder") {
      const { data: j } = await admin.from("jobs").select("requester, status, position_flag, review_deadline, missions(title)").eq("id", ev.id).single();
      if (j?.status === "in_review") {
        const title = (j as any).missions.title;
        const until = new Date(j.review_deadline).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
        await send(j.requester, `Rappel : validez la mission « ${title} »`, [
          `La mission « ${esc(title)} » est terminée et attend votre réponse.`,
          j.position_flag ? `<b>Attention : ${esc(j.position_flag)}.</b> Regardez bien les photos. Votre argent reste bloqué tant que vous n'avez pas répondu.`
            : `<b>Sans réponse avant ${until}, l'intervenant sera payé automatiquement.</b> Si quelque chose ne va pas, signalez-le avant.`,
        ], "Répondre maintenant");
      }
    }

    // Signalement dans la communauté : la modération est prévenue
    if (ev.type === "report") {
      const { data: r } = await admin.from("reports").select("reason").eq("id", ev.id).single();
      if (r) for (const a of await admins()) await send(a, "Signalement dans la communauté", [`Motif : ${esc(r.reason)}`, "Ouvrez la modération pour voir le message et décider."], "Ouvrir la modération", "admin");
    }

    // Mon Confia : l'email ne contient jamais le message, qui est privé
    if (ev.type === "team_new") {
      const { data: m } = await admin.from("team_msgs").select("member").eq("id", ev.id).single();
      if (m) {
        const { data: th } = await admin.from("team_threads").select("urgent").eq("member", m.member).single();
        const { data: hs } = await admin.from("team_helpers").select("user_id");
        const team = [...new Set([...await admins(), ...(hs ?? []).map((x) => x.user_id as string)])].filter((u) => u !== m.member);
        for (const u of team) await send(u, th?.urgent ? "URGENT : un membre va mal, répondez vite" : "Un membre a écrit à l'équipe Confia", [
          th?.urgent ? "<b>Un message reçu dans Mon Confia semble grave.</b> Les numéros d'urgence lui ont été affichés. Lisez-le dès que possible." : "Une personne attend votre réponse dans Mon Confia.",
        ], "Lire et répondre", "equipe");
      }
    }
    if (ev.type === "team_reply") {
      const { data: m } = await admin.from("team_msgs").select("member").eq("id", ev.id).single();
      if (m) await send(m.member, "L'équipe Confia vous a répondu", ["Une personne de l'équipe a répondu à votre message. Sa réponse vous attend dans Mon Confia."], "Lire la réponse", "mon");
    }

    if (ev.type === "dispute") {
      const { data: d } = await admin.from("disputes").select("*, jobs(requester, worker, missions(title))").eq("id", ev.id).single();
      if (d) {
        const t = esc(d.jobs.missions.title);
        for (const u of [d.jobs.requester, d.jobs.worker]) {
          await send(u, `Un problème a été signalé sur « ${d.jobs.missions.title} »`, [
            `Un litige est ouvert sur la mission « ${t} ». <b>L'argent reste bloqué</b> le temps que l'équipe Confia examine les preuves (photos, code, horaires, GPS).`,
            "Vous serez prévenu dès qu'une décision sera prise.",
          ]);
        }
        for (const a of await admins()) await send(a, `Litige à trancher : « ${d.jobs.missions.title} »`, [`Motif : ${esc(d.reason)}`], "Ouvrir la modération", "admin");
      }
    }

    if (ev.type === "job") {
      const { data: j } = await admin.from("jobs").select("*, missions(title, slot_start)").eq("id", ev.id).single();
      if (!j) return json({ ok: true });
      const t = esc(j.missions.title), net = eur(j.price_cents - j.fee_cents);
      const when = new Date(j.missions.slot_start).toLocaleString("fr-FR", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
      switch (j.status) {
        case "awaiting_payment":
          await send(j.worker, `Votre candidature est acceptée : « ${j.missions.title} »`, [
            `Bonne nouvelle : votre candidature pour « ${t} » a été acceptée.`,
            "Le demandeur doit maintenant payer dans l'appli. <b>Ne vous déplacez pas avant le paiement</b> : vous recevrez un email dès qu'il sera fait.",
          ]);
          break;
        case "paid":
          await send(j.worker, `Mission confirmée : « ${j.missions.title} »`, [
            `Le paiement est reçu et bloqué en sécurité. La mission « ${t} » est confirmée pour le <b>${when}</b>.`,
            "Le jour J, ouvrez l'appli et touchez <b>« Commencer la mission »</b> en arrivant sur place.",
            `Vous recevrez <b>${net}</b> une fois la mission validée.`,
          ], "Voir la mission");
          await send(j.requester, `Paiement reçu : « ${j.missions.title} »`, [
            `Votre paiement de <b>${eur(j.price_cents)}</b> est bien reçu. Il reste bloqué et ne sera versé qu'après validation de la mission.`,
            `Rendez-vous le <b>${when}</b>.`,
          ]);
          break;
        case "in_review":
          await send(j.requester, `Mission terminée : merci de valider « ${j.missions.title} »`, [
            `L'intervenant a terminé la mission « ${t} ».`,
            j.position_flag ? `<b>Attention : ${esc(j.position_flag)}.</b> Regardez bien les photos, puis touchez <b>Valider</b> ou <b>Signaler</b>. Votre argent reste bloqué tant que vous n'avez pas répondu.`
              : "Vérifiez et touchez <b>Valider</b>, ou <b>Signaler</b> en cas de problème. <b>Sans réponse sous 6 h, le paiement part automatiquement.</b>",
          ], "Valider la mission");
          break;
        case "released":
          await send(j.worker, `Vous avez été payé : ${net}`, [
            `La mission « ${t} » est validée. <b>${net}</b> ont été ajoutés à votre porte-monnaie Confia.`,
            "Ouvrez votre porte-monnaie pour les envoyer sur votre compte bancaire. Pensez aussi à noter le demandeur dans l'appli.",
          ], "Ouvrir mon porte-monnaie", "argent");
          break;
        case "refunded": case "split":
          for (const u of [j.requester, j.worker]) await send(u, `Décision sur le litige : « ${j.missions.title} »`, [
            j.status === "refunded" ? "Après examen des preuves, le demandeur a été <b>remboursé</b>." : "Après examen des preuves, le montant a été <b>partagé 50/50</b>.",
          ]);
          break;
        case "cancelled": {
          const byWorker = j.cancelled_by === j.worker;
          if (j.cancel_reason === "no_show") {
            await send(j.requester, `Intervenant absent : vous êtes remboursé`, [`L'intervenant n'a pas commencé la mission « ${t} ». Vous êtes <b>remboursé en totalité</b>. Vous pouvez republier votre demande.`], "Publier une demande", "publier");
            await send(j.worker, `Absence sur « ${j.missions.title} » : carton jaune`, ["Vous n'avez pas commencé la mission prévue. Vous recevez un <b>carton jaune</b>. Au 2e, votre compte est exclu définitivement."]);
          } else if (j.cancelled_by) {
            await send(byWorker ? j.requester : j.worker, `Mission annulée : « ${j.missions.title} »`, [
              byWorker ? "L'intervenant a annulé la mission. Vous êtes <b>remboursé</b>, et votre demande est remise en ligne pour trouver quelqu'un d'autre."
                : `Le demandeur a annulé la mission.${j.cancel_fee_cents ? ` Comme l'annulation est tardive, vous recevez un dédommagement de <b>${eur(Math.round(j.price_cents * 0.15))}</b>.` : ""}`,
            ]);
          }
          break;
        }
        case "reminder":
          break;
      }
    }

    // Relance du demandeur : la mission est passée et il n'a pas répondu
    if (ev.type === "reminder") {
      const { data: j } = await admin.from("jobs").select("requester, missions(title)").eq("id", ev.id).single();
      if (j) await send(j.requester, `Rappel : la mission « ${(j as any).missions.title} » a-t-elle eu lieu ?`, [
        `Le créneau de la mission « ${esc((j as any).missions.title)} » est terminé, mais nous n'avons pas encore votre réponse.`,
        "<b>Votre argent reste bloqué</b> tant que vous n'avez pas répondu : touchez <b>Oui, payer</b> si tout s'est bien passé, ou <b>Non, signaler</b> sinon.",
      ], "Répondre maintenant");
    }
  } catch (e) { console.error(e); }
  return json({ ok: true });
});
