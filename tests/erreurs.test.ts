// Un test par erreur de l'audit du 25/12/2026. Lancer : tests/lancer.sh
// Le numéro est celui de l'audit. Un test rouge = l'erreur est revenue.
import { assert, assertEquals as egal, assertMatch } from "jsr:@std/assert@1.0.10";
import * as B from "./banc/banc.ts";
const { sql, S } = B;
const t = (nom: string, fn: () => Promise<void>) => Deno.test({ name: nom, fn: async () => { await B.remise(); await fn(); }, sanitizeOps: false, sanitizeResources: false });

// ───────── Argent et exclusions ─────────
t("01a. On ne peut plus accepter une candidature une fois le créneau commencé", async () => {
  const d = await B.membre(), w = await B.membre(), m = await B.mission(d), o = await B.postuler(m, w);
  await B.creneau(m, -3, -1);
  egal((await B.rpc(d, "accept_offer", { p_offer: o })).ok, false);
});
t("01b. On ne peut plus payer une fois le créneau commencé", async () => {
  const d = await B.membre(), w = await B.membre(), m = await B.mission(d), j = await B.accepter(await B.postuler(m, w), d);
  await B.creneau(m, -3, -1);
  egal((await B.appel("pay", { job_id: j }, d)).status, 409);
});
t("01c. Page Stripe ouverte avant, payée après le début : remboursé, aucun carton", async () => {
  const d = await B.membre(), w = await B.membre(), m = await B.mission(d), j = await B.accepter(await B.postuler(m, w), d);
  const s = await B.session(j, d); await B.creneau(m, -5, -3);
  await B.payer(s); await B.appel("release-due", {});
  egal((await B.job(j)).status, "cancelled"); egal(S.remboursements.map((r) => r.amount), [5000]);
  egal((await B.cartons(w)).yellow_cards, 0);
});
t("01d. Payé à la dernière minute puis intervenant absent : remboursé, mais aucun carton", async () => {
  const { w, j } = await B.payee({ debut: -5, fin: -3, payeAvant: 0.1 });
  await B.appel("release-due", {});
  egal((await B.job(j)).status, "cancelled"); egal(S.remboursements.length, 1); egal((await B.cartons(w)).yellow_cards, 0);
});
t("01e. La vraie absence, elle, donne toujours un carton et un remboursement", async () => {
  const { w, j } = await B.payee({ debut: -5, fin: -3 });
  await B.appel("release-due", {});
  egal((await B.job(j)).cancel_reason, "no_show"); egal(S.remboursements.map((r) => r.amount), [5000]); egal((await B.cartons(w)).yellow_cards, 1);
});
t("02a. Mission annulée pendant que le demandeur est sur la page Stripe : la page ne marche plus", async () => {
  const d = await B.membre(), w = await B.membre(), m = await B.mission(d), j = await B.accepter(await B.postuler(m, w), d), s = await B.session(j, d);
  egal((await B.appel("job-action", { job_id: j, action: "cancel" }, w)).status, 200);
  egal(await B.payer(s), false);
});
t("02b. Si le paiement passe quand même, il est remboursé et l'administrateur est prévenu", async () => {
  const d = await B.membre(), w = await B.membre(), m = await B.mission(d), j = await B.accepter(await B.postuler(m, w), d), s = await B.session(j, d);
  await sql`update jobs set status = 'cancelled' where id = ${j}`;
  await B.payer(s);
  egal(S.remboursements.map((r) => r.amount), [5000]); egal((await B.alertes("paiement_orphelin")).length, 1);
});
t("02c. Si la base ne répond pas, Stripe est prié de réessayer (pas de paiement perdu)", async () => {
  const d = await B.membre(), w = await B.membre(), m = await B.mission(d), j = await B.accepter(await B.postuler(m, w), d), s = await B.session(j, d);
  B.rls.panne = /jobs/; const r = await B.payer(s) as any; B.rls.panne = null;
  assert(r.statut >= 500, "le serveur a répondu « ok » alors que rien n'est enregistré");
  egal(await B.webhook("checkout.session.completed", r.session), 200); egal((await B.job(j)).status, "paid"); egal(S.remboursements.length, 0);
});
t("03a. Toucher « Payer » deux fois ouvre la même page, pas une deuxième", async () => {
  const d = await B.membre(), w = await B.membre(), m = await B.mission(d), j = await B.accepter(await B.postuler(m, w), d);
  const a = await B.session(j, d), b = await B.session(j, d); egal(a, b);
});
t("03b. Deux touches exactement en même temps : une seule page reste payable", async () => {
  const d = await B.membre(), w = await B.membre(), m = await B.mission(d), j = await B.accepter(await B.postuler(m, w), d);
  S.lenteur = 60; await Promise.all([B.session(j, d), B.session(j, d), B.session(j, d)]); S.lenteur = 0;
  egal([...S.sessions.values()].filter((s) => s.metadata.job_id === String(j) && s.status === "open").length, 1);
});
t("03c. Un deuxième paiement pour la même mission est remboursé, le premier reste", async () => {
  const { j, pi } = await B.payee(); const s = { id: "cs_x", payment_status: "paid", payment_intent: "pi_double", metadata: { job_id: String(j) } };
  S.paiements.set("pi_double", { id: "pi_double", latest_charge: "ch_x", amount: 5000, rendu: 0 });
  egal(await B.webhook("checkout.session.completed", s), 200);
  egal(S.remboursements.map((r) => r.payment_intent), ["pi_double"]); egal((await B.job(j)).payment_intent_id, pi.id);
});
t("03d. Stripe répète le même message : le bon paiement n'est pas remboursé", async () => {
  const { j, pi } = await B.payee();
  await B.webhook("checkout.session.completed", { id: "cs", payment_status: "paid", payment_intent: pi.id, metadata: { job_id: String(j) } });
  egal(S.remboursements.length, 0); egal((await B.job(j)).status, "paid");
});
t("04a. Oubli de « Commencer » : l'intervenant est prévenu dès la fin du créneau", async () => {
  const { j } = await B.payee({ debut: -3, fin: -0.2 });
  await B.appel("release-due", {});
  egal((await B.job(j)).status, "paid");
  egal((await sql`select 1 from net.appels where body->>'type' = 'absence_alerte' and (body->>'id')::int = ${j}`).length, 1);
});
t("04b. Photo « avant » envoyée mais « Commencer » oublié : litige, ni remboursement ni carton", async () => {
  const { w, j } = await B.payee({ debut: -5, fin: -3 }); await sql`update jobs set before_path = 'x', before_at = now() where id = ${j}`;
  await B.appel("release-due", {});
  egal((await B.job(j)).status, "disputed"); egal(S.remboursements.length, 0); egal((await B.cartons(w)).yellow_cards, 0);
});
t("04c. Téléphone localisé chez le demandeur : litige, ni remboursement ni carton", async () => {
  const { w, j } = await B.payee({ debut: -5, fin: -3 }); await sql`insert into job_locations(job_id, lat, lng) values (${j}, 45.7601, 4.8501)`;
  await B.appel("release-due", {});
  egal((await B.job(j)).status, "disputed"); egal((await B.cartons(w)).yellow_cards, 0);
});
t("04d. Bon code saisi sans avoir touché « Commencer » : la mission est validée", async () => {
  const { w, j } = await B.payee({ cat: "courses", debut: -1, fin: 1 }); const [{ code }] = await sql`select code from job_secrets where job_id = ${j}`;
  egal((await B.appel("job-action", { job_id: j, action: "code", code }, w)).d.result, "ok"); assert((await B.job(j)).started_at);
});
t("04e. « J'ai travaillé » : l'intervenant bloque le remboursement automatique", async () => {
  const { w, j } = await B.payee({ debut: -3, fin: -1 });
  egal((await B.appel("job-action", { job_id: j, action: "worker_report", reason: "J'ai travaillé, j'ai oublié le bouton" }, w)).status, 200);
  await B.creneau((await B.job(j)).mission_id, -6, -4); await B.appel("release-due", {});
  egal((await B.job(j)).status, "disputed"); egal(S.remboursements.length, 0);
});
t("05a. Contestation bancaire avant versement : argent bloqué, administrateur prévenu", async () => {
  const { j, pi } = await B.payee(); await sql`update jobs set status = 'in_review', review_deadline = now() - interval '1 hour' where id = ${j}`;
  egal(await B.webhook("charge.dispute.created", { id: "dp", payment_intent: pi.id, amount: 5000, status: "needs_response" }), 200);
  await B.appel("release-due", {});
  egal((await B.job(j)).status, "disputed"); egal(S.virements.length, 0); egal((await B.alertes("contestation_bancaire")).length, 1);
});
t("05b. Contestation après versement : l'administrateur est prévenu", async () => {
  const { j, pi } = await B.payee(); await sql`update jobs set status = 'released' where id = ${j}`;
  await B.webhook("charge.dispute.created", { id: "dp", payment_intent: pi.id, amount: 5000, status: "needs_response" });
  egal((await B.job(j)).status, "released"); egal((await B.alertes("contestation_bancaire")).length, 1);
});
t("05c. Tant que la banque n'a pas tranché, personne ne peut payer ni rembourser ; perdue = pas de double remboursement", async () => {
  const { j, pi } = await B.payee(), a = await B.membre({ admin: true });
  await B.webhook("charge.dispute.created", { id: "dp", payment_intent: pi.id, amount: 5000, status: "needs_response" });
  const [{ id }] = await sql`select id from disputes where job_id = ${j}`;
  egal((await B.appel("admin-decide", { dispute_id: id, decision: "pay_worker" }, a)).status, 409);
  await B.webhook("charge.dispute.closed", { id: "dp", payment_intent: pi.id, status: "lost" });
  egal((await B.job(j)).status, "refunded"); egal(S.remboursements.length + S.virements.length, 0);
});
t("05d. Contestation gagnée : l'administrateur peut de nouveau décider", async () => {
  const { j, pi } = await B.payee(), a = await B.membre({ admin: true });
  await B.webhook("charge.dispute.created", { id: "dp", payment_intent: pi.id, status: "needs_response" });
  await B.webhook("charge.dispute.closed", { id: "dp", payment_intent: pi.id, status: "won" });
  const [{ id }] = await sql`select id from disputes where job_id = ${j}`;
  egal((await B.appel("admin-decide", { dispute_id: id, decision: "pay_worker" }, a)).status, 200); egal((await B.job(j)).status, "released");
});

// ───────── Confiance ─────────
for (const [quoi, table, champ] of [["prénom", "profiles", { first_name: "Faux" }], ["initiale", "profiles", { last_initial: "Z" }], ["nom", "profiles_private", { last_name: "Faux" }],
  ["téléphone", "profiles_private", { phone: "+33611111111" }], ["date de naissance", "profiles_private", { birthdate: "2000-01-01" }]] as [string, string, Record<string, string>][])
  t(`06a. Un compte vérifié ne peut plus changer : ${quoi}`, async () => {
    const u = await B.membre(); await B.api(u, "PATCH", `${table}?id=eq.${u}&select=id`, champ);
    const [r] = await sql`select ${sql(Object.keys(champ)[0])}::text v from ${sql(table)} where id = ${u}`; assert(r.v !== Object.values(champ)[0]);
  });
t("06b. Une nouvelle photo attend l'accord de l'administrateur", async () => {
  const u = await B.membre(), a = await B.membre({ admin: true }), n = `${B.URL_SB}/storage/v1/object/public/avatars/${u}/2.jpg`;
  await B.api(u, "PATCH", `profiles?id=eq.${u}&select=id,first_name`, { avatar_url: n });
  const photo = async () => (await sql`select avatar_url from profiles where id = ${u}`)[0].avatar_url;
  assertMatch(await photo(), /1\.jpg$/);
  egal((await B.rpc(u, "photo_decider", { p_user: u, p_ok: true })).ok, false); assertMatch(await photo(), /1\.jpg$/);
  egal((await B.rpc(a, "photo_decider", { p_user: u, p_ok: true })).ok, true); egal(await photo(), n);
});
t("06c. Une photo venant d'un autre site ou d'un autre membre est refusée", async () => {
  const u = await B.membre({ verifie: false }), v = await B.membre();
  for (const x of ["https://pirate.example/x.jpg", `${B.URL_SB}/storage/v1/object/public/avatars/${v}/1.jpg`]) {
    await B.api(u, "PATCH", `profiles?id=eq.${u}&select=id,first_name`, { avatar_url: x }); assert((await sql`select avatar_url from profiles where id = ${u}`)[0].avatar_url !== x);
  }
});
t("06d. Avant vérification, on peut encore corriger son nom ; après, l'administrateur le peut", async () => {
  const u = await B.membre({ verifie: false }), v = await B.membre(), a = await B.membre({ admin: true });
  egal((await B.api(u, "PATCH", `profiles?id=eq.${u}&select=id,first_name`, { first_name: "Zoé" })).d[0].first_name, "Zoé");
  egal((await B.rpc(v, "admin_corriger", { p_user: v, p_first: "Faux", p_last: "Nom", p_phone: "+33622222222" })).ok, false);
  egal((await B.rpc(a, "admin_corriger", { p_user: v, p_first: "Vrai", p_last: "Nom", p_phone: "+33622222222" })).ok, true);
  egal((await sql`select first_name, phone from profiles join profiles_private using (id) where id = ${v}`)[0], { first_name: "Vrai", phone: "+33622222222" } as any);
});
const inscrire = async (v: Record<string, unknown>, livemode = true) => {
  const [{ encode: h }] = await sql`select encode(sha256('jeton'), 'hex')`, i = "vs" + ++S.n;
  S.identites.set(i, { id: i, status: "verified", livemode, metadata: {}, ...v });
  const [r] = await sql`insert into signups(token_hash, email, phone, first_name, last_name, birthdate, birth_city, birth_country, avatar_url, identity_session_id)
    values (${h}, ${i + "@x.fr"}, '+33600000000', 'Léa', 'Martin', '1990-01-01', 'Lyon', 'France', 'x', ${i}) returning id`;
  return { id: r.id, rep: (await B.appel("signup", { action: "finish", id: r.id, token: "jeton" })).d.status };
};
const ne = (a: number) => ({ day: 1, month: 1, year: new Date().getFullYear() - a });
t("07a. Mineur d'après sa pièce d'identité : refusé, même s'il a tapé un autre âge", async () => {
  const { id, rep } = await inscrire({ verified_outputs: { first_name: "Léa", last_name: "Martin", dob: ne(16) } });
  egal(rep, "minor");
  const doc = "data:image/png;base64,AAAA"; egal((await B.appel("signup", { action: "complete", id, token: "jeton", postal_address: "1 rue de la Paix", doc })).status, 409);
});
t("07b. La date de naissance gardée est celle de la pièce, pas celle tapée", async () => {
  const { id, rep } = await inscrire({ verified_outputs: { first_name: "Léa", last_name: "Martin" + "a".repeat(S.n % 9), dob: ne(30) } });
  egal(rep, "verified"); egal((await sql`select birthdate::text b from signups where id = ${id}`)[0].b, `${ne(30).year}-01-01`);
});
t("08a. Justificatif pas encore contrôlé : on ne peut pas travailler", async () => {
  const d = await B.membre(), w = await B.membre({ adresse: "pending" }), m = await B.mission(d);
  egal((await B.api(w, "POST", "offers", { mission_id: m, worker: w, price_cents: 5000 })).ok, false);
});
t("08b. Justificatif refusé puis renvoyé : le compte reste bloqué jusqu'à l'accord", async () => {
  const u = await B.membre({ adresse: "pending" }), a = await B.membre({ admin: true });
  await B.rpc(a, "review_address", { p_user: u, p_ok: false });
  await sql`insert into storage.objects(bucket_id, name) values ('address-docs', ${u + "/nouveau.pdf"})`;
  egal((await B.rpc(u, "submit_address", { p_path: `${u}/nouveau.pdf` })).ok, true);
  egal((await B.rpc(u, "is_verified")).d, false);
  await B.rpc(a, "review_address", { p_user: u, p_ok: true }); egal((await B.rpc(u, "is_verified")).d, true);
});
t("08c. Annoncer un justificatif qui n'a pas été envoyé est refusé", async () => {
  const u = await B.membre({ adresse: "none" }); egal((await B.rpc(u, "submit_address", { p_path: `${u}/rien.pdf` })).ok, false);
});
t("08d. Changer d'adresse après l'accord redemande un contrôle", async () => {
  const u = await B.membre(); await B.api(u, "PATCH", `profiles_private?id=eq.${u}`, { postal_address: "99 avenue Ailleurs, Nice" });
  egal((await B.rpc(u, "can_work")).d, false);
});
t("09. Consignes d'un proche : lisibles par un intervenant contrôlé, jamais par un simple compte", async () => {
  const d = await B.membre();
  const [p] = await sql`insert into proches(owner, first_name, last_name, relation, address, city, notes) values (${d}, 'Jeanne', 'D', 'parent', '1 rue de la Paix', 'Lyon', 'Entend mal') returning id`;
  const m = await B.mission(d, { proche: p.id }), voit = async (u: string) => (await B.rpc(u, "proche_apercu", { p_mission: m })).d.length;
  egal(await voit(await B.membre({ verifie: false })), 0); egal(await voit(await B.membre({ adresse: "pending" })), 0);
  const w = await B.membre(); egal(await voit(w), 1); egal(await voit(d), 1);
  await sql`update missions set status = 'closed' where id = ${m}`; egal(await voit(w), 0);
});
t("10. Pièce illisible par notre clé Stripe : l'inscription s'arrête et l'administrateur est prévenu", async () => {
  const { id, rep } = await inscrire({ cleSansDroit: true }); egal(rep, "incomplete");
  egal((await sql`select status from signups where id = ${id}`)[0].status, "identity"); egal((await B.alertes("identite_illisible")).length, 1);
});

// ───────── Ce qui énervait les gens ─────────
t("11a. L'intervenant annule : les autres candidats sont de nouveau en attente", async () => {
  const d = await B.membre(), w = await B.membre(), v = await B.membre(), m = await B.mission(d), o = await B.postuler(m, w), o2 = await B.postuler(m, v), j = await B.accepter(o, d);
  await B.appel("job-action", { job_id: j, action: "cancel" }, w);
  egal((await sql`select status from offers where id = ${o2}`)[0].status, "pending"); await B.accepter(o2, d);
});
t("11b. Demandeur qui n'a jamais payé : tous les candidats sont de nouveau en attente", async () => {
  const d = await B.membre(), w = await B.membre(), v = await B.membre(), m = await B.mission(d), o = await B.postuler(m, w), o2 = await B.postuler(m, v), j = await B.accepter(o, d);
  await sql`update jobs set created_at = now() - interval '25 hours' where id = ${j}`; await B.appel("release-due", {});
  egal((await sql`select status from offers where id in (${o}, ${o2})`).map((x: any) => x.status), ["pending", "pending"]);
});
t("11c. Candidature retirée : on peut postuler à nouveau. Refusée par le demandeur : non", async () => {
  const d = await B.membre(), w = await B.membre(), m = await B.mission(d), o = await B.postuler(m, w);
  egal((await B.api(w, "PATCH", `offers?id=eq.${o}`, { status: "withdrawn" })).ok, true);
  const o2 = await B.postuler(m, w); egal((await B.api(w, "POST", "offers", { mission_id: m, worker: w, price_cents: 5000 })).ok, false);
  await B.api(d, "PATCH", `offers?id=eq.${o2}`, { status: "refused" });
  egal((await B.api(w, "POST", "offers", { mission_id: m, worker: w, price_cents: 5000 })).ok, false);
});
t("11d. Personne ne peut trafiquer le prix d'une candidature en la refusant", async () => {
  const d = await B.membre(), w = await B.membre(), m = await B.mission(d), o = await B.postuler(m, w);
  await B.api(d, "PATCH", `offers?id=eq.${o}`, { status: "refused", price_cents: 500, auto_refused: true });
  egal((await sql`select price_cents from offers where id = ${o}`)[0].price_cents, 5000);
});
t("12a. Bon code saisi un peu après le créneau : validé, pas de litige", async () => {
  const { w, j } = await B.payee({ cat: "courses", debut: -3, fin: -0.5 }); await sql`update jobs set started_at = now() where id = ${j}`;
  const [{ code }] = await sql`select code from job_secrets where job_id = ${j}`;
  egal((await B.appel("job-action", { job_id: j, action: "code", code }, w)).d.result, "ok"); egal((await B.job(j)).status, "in_review");
});
t("12b. Bien plus tard (plus de 2 h), c'est toujours un litige", async () => {
  const { w, j } = await B.payee({ cat: "courses", debut: -6, fin: -3 }); await sql`update jobs set started_at = now() where id = ${j}`;
  const [{ code }] = await sql`select code from job_secrets where job_id = ${j}`;
  egal((await B.appel("job-action", { job_id: j, action: "code", code }, w)).d.result, "out_of_slot"); egal((await B.job(j)).status, "disputed");
});
t("12c. Essayer 30 codes d'un coup : 5 essais comptés, pas un de plus", async () => {
  const { w, j } = await B.payee({ cat: "courses", debut: -1, fin: 1 }); await sql`update jobs set started_at = now() where id = ${j}`;
  await sql`update job_secrets set code = '9999' where job_id = ${j}`;
  await Promise.all([...Array(30).keys()].map((i) => B.appel("job-action", { job_id: j, action: "code", code: String(1000 + i) }, w)));
  egal(Number((await sql`select count(*) n from code_attempts where job_id = ${j}`)[0].n), 5); egal((await B.job(j)).status, "disputed");
});
t("13a. Annuler tard une mission que personne n'a payée : aucun carton", async () => {
  const d = await B.membre(), w = await B.membre(), m = await B.mission(d, { debut: 5 }), j = await B.accepter(await B.postuler(m, w), d);
  egal((await B.appel("job-action", { job_id: j, action: "cancel" }, w)).d.yellow_card, false); egal((await B.cartons(w)).yellow_cards, 0);
});
t("13b. Annuler tard une mission payée depuis longtemps : carton, comme avant", async () => {
  const { w, j } = await B.payee({ debut: 5 }); egal((await B.appel("job-action", { job_id: j, action: "cancel" }, w)).d.yellow_card, true); egal((await B.cartons(w)).yellow_cards, 1);
});
t("14a. Un carton de plus d'un an ne compte plus", async () => {
  const { w, j } = await B.payee({ debut: 5 }); await sql`update profiles set yellow_cards = 1, last_card_at = now() - interval '13 months' where id = ${w}`;
  await B.appel("job-action", { job_id: j, action: "cancel" }, w); egal((await B.cartons(w)).yellow_cards, 1); egal((await B.cartons(w)).excluded, false);
});
t("14b. Deux cartons la même année : exclu, comme avant ; l'administrateur peut en retirer un", async () => {
  const { w, j } = await B.payee({ debut: 5 }), a = await B.membre({ admin: true }); await sql`update profiles set yellow_cards = 1, last_card_at = now() - interval '1 month' where id = ${w}`;
  egal((await B.appel("job-action", { job_id: j, action: "cancel" }, w)).d.red_card, true); egal((await B.cartons(w)).excluded, true);
  egal((await B.rpc(w, "carton_retirer", { p_user: w })).ok, false);
  egal((await B.rpc(a, "carton_retirer", { p_user: w })).ok, true); egal({ ...(await B.cartons(w)) }, { yellow_cards: 1, excluded: false, banned_until: null });
});

// ───────── Ce qui échouait en silence ─────────
t("15a. Un versement raté prévient l'administrateur, une seule fois", async () => {
  const { j } = await B.payee(); await sql`update jobs set status = 'in_review', review_deadline = now() - interval '1 hour' where id = ${j}`;
  S.panne = /transfers/; await B.appel("release-due", {}); await B.appel("release-due", {});
  egal((await B.alertes("versement_rate")).length, 1); S.panne = null; await B.appel("release-due", {}); egal((await B.job(j)).status, "released"); egal((await B.alertes("versement_rate")).length, 0);
});
t("15b. Un remboursement raté est signalé puis retenté tout seul", async () => {
  const { w, j } = await B.payee(); S.panne = /refunds/; await B.appel("job-action", { job_id: j, action: "cancel" }, w);
  egal((await B.job(j)).status, "cancelled"); egal((await B.alertes("remboursement_rate")).length, 1);
  S.panne = null; await B.appel("release-due", {}); await B.appel("release-due", {}); egal(S.remboursements.map((r) => r.amount), [5000]); egal((await B.alertes("remboursement_rate")).length, 0);
});
t("15c. Une tâche automatique qui ne finit plus déclenche une alerte", async () => {
  await sql`update taches set derniere_reussite = now() - interval '3 days' where nom = 'menage'`; await sql`select veille()`;
  egal((await B.alertes("tache_muette")).map((a: any) => a.ref), ["menage"]);
  await B.appel("menage", {}); await sql`select veille()`; egal((await B.alertes("tache_muette")).length, 0);
});
t("15d. Les alertes sont invisibles pour les membres et visibles pour l'administrateur", async () => {
  await sql`select alerter('test', '1', 'Bonjour')`; const u = await B.membre(), a = await B.membre({ admin: true });
  egal((await B.api(u, "GET", "alertes")).ok, false); egal((await B.rpc(u, "alertes_liste")).ok, false); egal((await B.rpc(a, "alertes_liste")).d.length, 1);
  egal((await B.rpc(u, "alerter", { p_genre: "x", p_ref: "x", p_message: "x" })).ok, false); egal((await B.rpc(u, "carton_jaune", { p_user: a })).ok, false); egal((await B.rpc(u, "remettre_en_ligne", { p_mission: 1, p_garder: true })).ok, false);
});
t("15e. Un virement bancaire raté ne remet pas à zéro le compteur des 90 jours", async () => {
  const w = await B.membre(), c = "acct_" + w.slice(0, 8), j = (n: number) => Math.floor(Date.now() / 1000) - n * 86400;
  S.soldes.set(c, 4000); S.mouvements.set(c, [{ id: "x", type: "payment", amount: 4000, created: j(80) }]); S.payouts.set(c, [{ id: "p", status: "failed", created: j(5) }]);
  await B.appel("payout-due", {}); egal(S.autoPayouts.map((p) => p.amount), [4000]); S.soldes.delete(c);
});
t("16. Demandeur qui annule tard : 30 % retenus, la moitié pour l'intervenant (règle inchangée)", async () => {
  const { d, j } = await B.payee({ debut: 5 }); await B.appel("job-action", { job_id: j, action: "cancel" }, d);
  egal(S.remboursements.map((r) => r.amount), [3500]); egal(S.virements.map((r) => r.amount), [750]);
});
t("17. Parcours normal : le demandeur valide, l'intervenant reçoit 85 % (règle inchangée)", async () => {
  const { d, w, j } = await B.payee({ debut: -1, fin: 1 }); const act = (a: string, x = {}) => B.appel("job-action", { job_id: j, action: a, lat: 45.76, lng: 4.85, ...x }, w);
  for (const k of ["before", "after"]) { B.fichiers.add(`proofs/${j}/${k}.jpg`); if (k === "after") egal((await act("start")).status, 200); egal((await act("proof", { kind: k, path: `${j}/${k}.jpg` })).status, 200); }
  egal((await act("submit")).status, 200); egal((await B.appel("job-action", { job_id: j, action: "confirm" }, d)).status, 200); egal(S.virements.map((v) => v.amount), [4250]);
});
