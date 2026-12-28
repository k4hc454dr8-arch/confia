// Notifications sur le téléphone, et email (Resend) pour les personnes qui ne les ont pas activées. Appelée par la base de données à chaque événement important.
import { suivi } from "../_shared/suivi.ts";
import { VERSION } from "./version.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { fetchLimite } from "../_shared/delai.ts";
import { encrypt, newVapid, vapidHeader } from "./push.ts";
const SITE_URL = Deno.env.get("SITE_URL") ?? "https://confia-service.fr";
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false }, global: { fetch: fetchLimite } });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

const FROM = Deno.env.get("RESEND_FROM") ?? "Confia <notifications@confia-service.fr>";
const quand = (d: string) => new Date(d).toLocaleString("fr-FR", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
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

async function pseudo(uid: string) {
  const { data } = await admin.from("community_profiles").select("pseudo").eq("user_id", uid).maybeSingle();
  return data?.pseudo || "Un membre";
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Notification sur tous les téléphones de la personne. Renvoie le nombre d'envois réussis.
async function push(uid: string, title: string, body: string, hash: string, tag = "") {
  const { data: subs } = await admin.from("push_subs").select("endpoint, p256dh, auth").eq("user_id", uid);
  if (!subs?.length) return 0;
  const { data: k } = await admin.from("app_config").select("key, value").in("key", ["vapid_public", "vapid_private"]);
  const pub = k?.find((x) => x.key === "vapid_public")?.value, priv = k?.find((x) => x.key === "vapid_private")?.value;
  if (!pub || !priv) return 0;
  let ok = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      const r = await fetch(s.endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
        headers: { Authorization: await vapidHeader(s.endpoint, pub, priv), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: "high" },
        body: await encrypt(JSON.stringify({ t: title.slice(0, 110), b: body.slice(0, 220), u: hash, g: tag }), s.p256dh, s.auth),
      });
      if (r.ok) ok++; else console.error("push", r.status, (await r.text()).slice(0, 200));
      if (r.status === 404 || r.status === 410) await admin.from("push_subs").delete().eq("endpoint", s.endpoint);
      else await admin.from("push_subs").update({ last_status: r.status, last_at: new Date().toISOString() }).eq("endpoint", s.endpoint);
    } catch (e) { console.error("push", String(e).slice(0, 200)); }
  }));
  return ok;
}

// Prévient une personne : notification sur le téléphone, sinon email (sauf « discret » : notification seulement)
async function send(uid: string, subject: string, lines: string[], button = "Ouvrir Confia", hash = "suivi", o: { quiet?: boolean; tag?: string; fort?: boolean } = {}) {
  const plain = (lines[0] ?? "").replace(/<[^>]+>/g, "").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  if ((await push(uid, subject, plain, hash, o.tag) || o.quiet) && !o.fort) return; // « fort » : la notification ET l'email
  const to = await emailOf(uid);
  if (!to) return;
  const name = await firstName(uid);
  const html = `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#0b0b0b">
    <div style="background:#b8f5d0;padding:18px 20px;border-radius:14px 14px 0 0;font-size:22px;font-weight:bold">✓ Confia</div>
    <div style="padding:20px;border:1px solid #e4e4e4;border-top:0;border-radius:0 0 14px 14px">
      <p>Bonjour ${esc(name)},</p>${lines.map((l) => `<p>${l}</p>`).join("")}
      <p><a href="${SITE_URL}/#${hash}" style="display:inline-block;background:#0b0b0b;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:bold">${button}</a></p>
      <p style="color:#5c5c5c;font-size:13px">L'équipe Confia</p></div></div>`;
  const r = await fetchLimite("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to, subject, html }),
  });
  if (!r.ok) console.error("resend", r.status, await r.text());
}

// La règle des litiges, la même partout
const jourLitige = (d: any) => new Date(d.limite_at).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Paris" });
const REGLE_LITIGE = (jour: string) => `L'équipe Confia peut décider à tout moment. Sans décision le ${jour}, les preuves tranchent : preuves complètes et aucun problème signalé, l'intervenant est payé ; aucune preuve et aucune réponse de l'intervenant, le demandeur est remboursé. Si les preuves sont douteuses ou se contredisent, c'est l'équipe qui décide ; sans décision 85 jours après le paiement, le demandeur est remboursé.`;
async function admins() {
  const { data } = await admin.from("profiles").select("id").eq("is_admin", true);
  return (data ?? []).map((a) => a.id as string);
}

Deno.serve(suivi(VERSION, async (req) => {
  const { data: cfg } = await admin.from("app_config").select("value").eq("key", "cron_secret").single();
  if (!cfg?.value || req.headers.get("x-cron-secret") !== cfg.value) return new Response("non", { status: 401 });
  const ev = await req.json();

  try {
    // Première installation : la clé privée est créée ici et ne sort jamais du serveur
    if (ev.type === "push_init") {
      const { data: has } = await admin.from("app_config").select("key").eq("key", "vapid_private").maybeSingle();
      if (!has) { const v = await newVapid(); await admin.from("app_config").insert([{ key: "vapid_private", value: v.priv }, { key: "vapid_public", value: v.pub }]); }
      return json({ ok: true, created: !has });
    }
    if (ev.type === "push_test") await push(ev.id, "Les notifications marchent ✓", "Vous serez prévenu ici à chaque étape.", "accueil", "essai");

    // Messages privés entre amis : rien si la personne est déjà en train de lire. Le texte du message n'est jamais affiché.
    if (ev.type === "dm") {
      await wait(6000);
      const { data: m } = await admin.from("dms").select("sender, receiver, read_at").eq("id", ev.id).maybeSingle();
      if (m && !m.read_at) {
        const { data: c } = await admin.from("community_profiles").select("handle").eq("user_id", m.sender).single();
        const { data: b } = await admin.from("blocks").select("blocker").eq("blocker", m.receiver).eq("blocked", m.sender).maybeSingle();
        const h = String(c?.handle).replace(/-/g, "");
        if (!b) await send(m.receiver, `Message de ${await pseudo(m.sender)}`, ["Touchez pour lire et répondre."], "Lire", `ami-${h}`, { quiet: true, tag: `dm-${h}` });
      }
    }
    if (ev.type === "friend_ask" || ev.type === "friend_ok") {
      const from = ev.type === "friend_ask" ? ev.by : ev.to, to = ev.type === "friend_ask" ? ev.to : ev.by;
      await send(to, ev.type === "friend_ask" ? `${await pseudo(from)} veut vous ajouter en ami` : `${await pseudo(from)} a accepté votre demande`,
        [ev.type === "friend_ask" ? "Touchez pour accepter ou refuser." : "Vous pouvez maintenant vous écrire."], "Voir", "communaute-amis", { quiet: true });
    }
    if (ev.type === "payout_auto") {
      await send(ev.id, "Votre argent a été viré sur votre compte", [
        `L'argent laissé dans votre porte-monnaie part tout seul vers votre banque au bout d'un moment. <b>${(Number(ev.amount) / 100).toFixed(2).replace(".", ",")} €</b> viennent d'être virés sur votre compte bancaire.`,
        "Vous n'avez rien à faire. Le virement arrive en général sous 1 à 3 jours ouvrés.",
      ], "Voir mon porte-monnaie", "argent");
    }
    if (ev.type === "payout_warn") {
      await send(ev.id, ev.bank ? "Pensez à virer l'argent de votre porte-monnaie" : "Ajoutez votre compte bancaire pour être payé", [
        ev.bank
          ? `Il reste de l'argent dans votre porte-monnaie depuis un moment. Virez-le quand vous voulez : sans action de votre part, il sera viré automatiquement sur votre compte bancaire dans ${esc(ev.jours)} jours environ.`
          : `Vous avez de l'argent qui vous attend, mais aucun compte bancaire n'est enregistré. <b>Ajoutez-le pour pouvoir le recevoir</b> : sans compte bancaire, cet argent ne peut pas vous être versé.`,
      ], ev.bank ? "Voir mon porte-monnaie" : "Ajouter mon compte bancaire", ev.bank ? "argent" : "versements");
    }
    // Quelque chose a échoué côté serveur : l'administrateur est prévenu tout de suite
    if (ev.type === "alerte") {
      const { data: al } = await admin.from("alertes").select("message, genre").eq("id", ev.id).single();
      const fort = ["litige_urgent", "liberation_proche", "liberation_14_jours", "liberation_3_jours", "limite_stripe", "remboursement_echoue"].includes(al?.genre);
      if (al) for (const a of await admins()) await send(a, fort ? "🔴 URGENT : votre décision est attendue" : "Alerte Confia", [esc(al.message)], "Ouvrir la modération", "admin", { fort });
    }
    // Créneau terminé sans « Commencer »
    if (ev.type === "absence_alerte") {
      const { data: j } = await admin.from("jobs").select("worker, status, started_at, absence_signalee_at, missions(title)").eq("id", ev.id).single();
      if (j?.status === "paid" && !j.started_at) await send(j.worker, j.absence_signalee_at ? "Le demandeur dit que vous n'êtes pas venu" : "Avez-vous fait cette mission ?", [
        `${j.absence_signalee_at ? "Le demandeur vous attend et ne vous voit pas. " : ""}Vous n'avez pas touché « Commencer » pour « ${esc((j as any).missions.title)} ». Si vous avez travaillé, dites-le dans les 2 heures : sinon le demandeur sera remboursé.`,
      ], "J'ai travaillé", `travail-${ev.id}`);
    }
    if (ev.type === "carton" || ev.type === "exclusion") {
      const ex = ev.type === "exclusion";
      await send(ev.id, ex ? "Votre compte Confia est exclu" : "Vous recevez un carton jaune", [
        ex ? "L'équipe Confia a <b>exclu votre compte</b>. Vos missions à venir sont annulées et vos demandes retirées." : "L'équipe Confia vous donne un <b>carton jaune</b> : pas de candidature pendant 48 h. Au 2e en 12 mois, le compte est exclu.",
        `Raison : « ${esc(ev.motif)} »`, "Vous n'êtes pas d'accord ? Écrivez-nous à contact@service-confia.com : une personne relira la décision.",
      ], "Voir mon profil", "profil");
    }
    if (ev.type === "adresse_corrigee") {
      const { data: j } = await admin.from("jobs").select("worker, status, missions(title)").eq("id", ev.id).single();
      if (j?.status === "paid") await send(j.worker, "L'adresse de la mission a changé", [`Le demandeur a corrigé l'adresse de « ${esc((j as any).missions.title)} ». Regardez-la avant de partir.`], "Voir l'adresse", `travail-${ev.id}`);
    }
    if (ev.type === "job_started") {
      const { data: j } = await admin.from("jobs").select("requester, worker, missions(title)").eq("id", ev.id).single();
      if (j) await send(j.requester, "La mission a commencé", [`${esc(await firstName(j.worker))} vient de commencer « ${esc((j as any).missions.title)} ».`], "Suivre la mission", "suivi", { quiet: true });
    }
    if (ev.type === "offer_refused") {
      const { data: o } = await admin.from("offers").select("worker, status, missions(title, status)").eq("id", ev.id).single();
      const fin = ["cancelled", "closed"].includes((o as any)?.missions?.status);
      if (o?.status === "refused") await send(o.worker, fin ? "Demande retirée" : "Candidature non retenue", [`${fin ? `La demande « ${esc((o as any).missions.title)} » n'est plus en ligne.` : `Le demandeur a fait un autre choix pour « ${esc((o as any).missions.title)} ».`} D'autres missions vous attendent.`], "Voir les missions", "missions", { quiet: true });
    }
    if (ev.type === "address") {
      const { data: p } = await admin.from("profiles_private").select("address_status").eq("id", ev.id).single();
      if (p?.address_status === "ok") await send(ev.id, "Votre domicile est vérifié ✓", ["Votre justificatif de domicile est accepté."], "Voir mon profil", "profil");
      if (p?.address_status === "rejected") await send(ev.id, "Votre justificatif est refusé", ["Envoyez un nouveau justificatif de domicile pour continuer à utiliser Confia."], "Envoyer un document", "inscription");
    }

    // Un demandeur souhaite reprendre la même personne : elle est prévenue tout de suite
    if (ev.type === "wanted") {
      const { data: m } = await admin.from("missions")
        .select("title, requester, price_cents, slot_start, wanted_worker, city").eq("id", ev.id).single();
      if (m?.wanted_worker) {
        const r = await firstName(m.requester);
        const net = m.price_cents - Math.round(m.price_cents * 0.15);
        await send(m.wanted_worker, `${r} vous redemande`, [
          `<b>${esc(r)}</b> souhaite que ce soit <b>vous</b> qui reveniez pour « ${esc(m.title)} », le ${quand(m.slot_start)}.`,
          `Vous recevriez <b>${eur(net)}</b>.`,
          "Cette demande vous est réservée pendant 24 heures : personne d'autre ne la voit.",
          "Vous êtes libre : acceptez, refusez, ou proposez votre propre tarif.",
        ], "Voir la demande", `mission-${ev.id}`);
      }
    }

    // La personne redemandée a décliné : le demandeur est prévenu et la demande s'ouvre
    if (ev.type === "wanted_refuse") {
      const { data: m } = await admin.from("missions")
        .select("title, requester, wanted_worker").eq("id", ev.id).single();
      if (m) {
        const w = await firstName(m.wanted_worker);
        await send(m.requester, `${w} n'est pas disponible`, [
          `${esc(w)} ne peut pas reprendre « ${esc(m.title)} ».`,
          ev.raison ? `Son message : « ${esc(String(ev.raison))} »` : "",
          "Votre demande vient d'être ouverte à tous les intervenants.",
        ].filter(Boolean), "Voir ma demande", `mission-${ev.id}`);
      }
    }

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
      const { data: m } = await admin.from("team_msgs").select("member, mail").eq("id", ev.id).single();
      await wait(6000);
      const { data: rd } = await admin.from("team_msgs").select("read_at").eq("id", ev.id).maybeSingle();
      if (m && rd && !rd.read_at) {
        const { data: th } = await admin.from("team_threads").select("urgent").eq("member", m.member).single();
        const { data: hs } = await admin.from("team_helpers").select("user_id");
        const team = [...new Set([...await admins(), ...(hs ?? []).map((x) => x.user_id as string)])].filter((u) => u !== m.member);
        for (const u of team) await send(u, th?.urgent ? "URGENT : un membre va mal, répondez vite" : "Un membre a écrit à l'équipe Confia", [
          th?.urgent ? "<b>Un message reçu dans Mon Confia semble grave.</b> Les numéros d'urgence lui ont été affichés. Lisez-le dès que possible." : "Une personne attend votre réponse dans Mon Confia.",
        ], "Lire et répondre", "equipe", { quiet: !m.mail, tag: `equipe-${String(m.member).slice(0, 8)}` });
      }
    }
    if (ev.type === "team_reply") {
      const { data: m } = await admin.from("team_msgs").select("member, mail").eq("id", ev.id).single();
      await wait(6000);
      const { data: rd } = await admin.from("team_msgs").select("read_at").eq("id", ev.id).maybeSingle();
      if (m && rd && !rd.read_at) await send(m.member, "L'équipe Confia vous a répondu", ["Une personne de l'équipe a répondu à votre message. Sa réponse vous attend dans Mon Confia."], "Lire la réponse", "mon", { quiet: !m.mail, tag: "mon" });
    }

    if (ev.type === "dispute") {
      const { data: d } = await admin.from("disputes").select("*, jobs(requester, worker, missions(title))").eq("id", ev.id).single();
      if (d) {
        const t = esc(d.jobs.missions.title);
        for (const u of [d.jobs.requester, d.jobs.worker]) {
          await send(u, `Un problème a été signalé sur « ${d.jobs.missions.title} »`, [
            `Un litige est ouvert sur la mission « ${t} ». <b>L'argent reste bloqué. Donnez votre version et vos photos avant le ${jourLitige(d)}.</b>`,
            REGLE_LITIGE(jourLitige(d)),
          ], "Donner ma version", `litige-${d.job_id}`);
        }
        for (const a of await admins()) await send(a, `Litige à trancher : « ${d.jobs.missions.title} »`, [`Motif : ${esc(d.reason)}`], "Ouvrir la modération", "admin");
      }
    }

    // Litige : nouvelle version d'une des deux personnes, rappel à mi-délai, dernier jour
    if (ev.type === "litige_version") {
      const { data: v } = await admin.from("dispute_versions").select("auteur, dispute_id, disputes(job_id, limite_at, jobs(requester, worker, missions(title)))").eq("id", ev.id).single();
      const d: any = v?.disputes;
      if (d) {
        await send(v!.auteur === d.jobs.worker ? d.jobs.requester : d.jobs.worker, `Litige : l'autre personne a donné sa version`, [`Une version a été ajoutée pour « ${esc(d.jobs.missions.title)} ». Vous pouvez la lire et donner la vôtre avant le ${jourLitige(d)}.`], "Lire et répondre", `litige-${d.job_id}`);
        for (const a of await admins()) await send(a, "Litige : nouvelle version reçue", [`« ${esc(d.jobs.missions.title)} »`], "Ouvrir la modération", "admin", { quiet: true });
      }
    }
    if (ev.type === "litige_rappel" || ev.type === "litige_veille") {
      const { data: d } = await admin.from("disputes").select("*, dispute_versions(auteur), jobs(requester, worker, price_cents, banque, missions(title))").eq("id", ev.id).single();
      if (d?.status === "open") {
        const t = esc(d.jobs.missions.title), veille = ev.type === "litige_veille";
        for (const u of [d.jobs.requester, d.jobs.worker]) {
          const dit = d.opened_by === u || d.dispute_versions.some((v: any) => v.auteur === u);
          if (!veille && dit) continue;
          await send(u, veille ? "Litige : dernier jour pour donner votre version" : "Litige : nous attendons votre version", [
            `Litige sur « ${t} » : ${dit ? "vous pouvez encore compléter votre version" : "<b>vous n'avez pas encore donné votre version</b>"}, avant le ${jourLitige(d)}.`, REGLE_LITIGE(jourLitige(d)),
          ], "Donner ma version", `litige-${d.job_id}`, { fort: veille });
        }
        if (veille && d.jobs.banque !== "ouverte") {
          const { data: v } = await admin.rpc("litige_avis", { p_dispute: d.id });
          for (const a of await admins()) await send(a, `Litige : dernier jour pour décider (${eur(d.jobs.price_cents)})`, [
            `« ${t} » : sans réponse de votre part demain, ${v?.issue === "release" ? "<b>l'intervenant sera payé</b>" : v?.issue === "refund" ? "<b>le demandeur sera remboursé</b>" : "<b>rien ne se passera demain : c'est à vous de décider</b>, et sans réponse 85 jours après le paiement, le demandeur sera remboursé"} (${esc(v?.raison)}).`,
          ], "Ouvrir la modération", "admin", { fort: true });
        }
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
            "Le demandeur doit maintenant payer dans l'appli. <b>Ne vous déplacez pas avant le paiement</b> : vous serez prévenu dès qu'il sera fait.",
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
          const { data: lit } = await admin.from("disputes").select("id").eq("job_id", ev.id).eq("status", "pay_worker").maybeSingle();
          if (lit) await send(j.requester, `Décision sur le litige : « ${j.missions.title} »`, ["Après examen des preuves, <b>l'intervenant a été payé</b>. Pas d'accord ? Écrivez à l'équipe dans Mon Confia."], "Écrire à l'équipe", "mon");
          else await send(j.requester, "Mission validée ✓", [`« ${t} » est terminée et payée. Pensez à noter l'intervenant.`], "Noter", "suivi", { quiet: true });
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
          } else if (j.cancel_reason === "no_show_sans_carton") {
            await send(j.requester, `Mission non faite : vous êtes remboursé`, [`La mission « ${t} » a été confirmée trop tard pour que l'intervenant vienne. Vous êtes <b>remboursé en totalité</b>.`], "Publier une demande", "publier");
            await send(j.worker, `Mission annulée : « ${j.missions.title} »`, ["Elle a été payée trop près du début. Vous n'avez <b>aucun carton</b>."]);
          } else if (j.cancel_reason === "paiement_tardif") {
            await send(j.requester, `Paiement remboursé : « ${j.missions.title} »`, ["Votre paiement est arrivé après le début du créneau. Il est <b>remboursé en totalité</b>. Vous pouvez republier votre demande."], "Publier une demande", "publier");
          } else if (j.cancel_reason === "non_paye") {
            const { data: m } = await admin.from("missions").select("status").eq("id", j.mission_id).single();
            await send(j.worker, `Mission non confirmée : « ${j.missions.title} »`, ["Le demandeur n'a pas payé à temps. Vous êtes libre sur ce créneau. <b>Ne vous déplacez pas.</b>"], "Voir les missions", "missions");
            await send(j.requester, `Réservation expirée : « ${j.missions.title} »`, [m?.status === "open" ? "Vous n'avez pas payé à temps : votre demande est de nouveau en ligne, avec ses candidats." : "Vous n'avez pas payé à temps : votre demande est fermée."]);
          } else if (["intervenant_exclu", "justificatif_refuse", "demandeur_exclu"].includes(j.cancel_reason)) {
            const paye = j.paid_at ? " Vous êtes <b>remboursé en totalité</b>." : "";
            if (j.cancel_reason === "demandeur_exclu") await send(j.worker, `Mission annulée : « ${j.missions.title} »`, ["L'équipe Confia a annulé cette mission. <b>Ne vous déplacez pas.</b> Vous n'avez aucun carton."], "Voir les missions", "missions");
            else await send(j.requester, `Mission annulée : « ${j.missions.title} »`, [`L'intervenant prévu n'est plus disponible sur Confia. <b>Ne lui ouvrez pas.</b>${paye} Votre demande est remise en ligne.`]);
            if (j.cancel_reason === "justificatif_refuse") await send(j.worker, `Mission annulée : « ${j.missions.title} »`, ["Votre justificatif de domicile a été refusé : cette mission est annulée, sans carton. Renvoyez un justificatif pour recommencer."], "Envoyer un document", "inscription");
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
}));
