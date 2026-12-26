// Un test par erreur du deuxième audit (26/12/2026) : mauvaise foi, sécurité des personnes, abus.
// Un test rouge = l'erreur est revenue. Lancer : tests/lancer.sh
import { assert, assertEquals as egal, assertMatch } from "jsr:@std/assert@1.0.10";
import * as B from "./banc/banc.ts";
const { sql, S } = B;
const t = (nom: string, fn: () => Promise<void>) => Deno.test({ name: nom, fn: async () => { await B.remise(); await fn(); }, sanitizeOps: false, sanitizeResources: false });
const act = (j: number, u: string, action: string, x = {}) => B.appel("job-action", { job_id: j, action, ...x }, u);
const rend = () => S.remboursements.map((r) => r.amount), verse = () => S.virements.map((v) => v.amount);
const litige = async (j: number) => (await sql`select * from disputes where job_id = ${j} order by id desc limit 1`)[0] as any;
const offre = async (o: number) => (await sql`select status from offers where id = ${o}`)[0].status;
const statutMission = async (m: number) => (await sql`select status from missions where id = ${m}`)[0].status;
const adresse = async (u: string | null, m: number) => (await B.api(u, "GET", `mission_private?mission_id=eq.${m}`)).d;
const demande = (d: string, x = {}) => B.api(d, "POST", "missions?select=id,status,photos,created_at", { requester: d, category: "menage", title: "Ménage maison", description: "Deux heures de ménage", price_cents: 5000, city: "Lyon", slot_start: B.dans(48), slot_end: B.dans(50), ...x });

// ───────── Sécurité des personnes ─────────
t("01. L'administrateur peut exclure quelqu'un ; personne d'autre ne le peut, et il faut une raison", async () => {
  const u = await B.membre(), v = await B.membre(), a = await B.membre({ admin: true }), a2 = await B.membre({ admin: true });
  egal((await B.rpc(v, "compte_exclure", { p_user: u, p_motif: "vengeance" })).ok, false); egal((await B.rpc(a, "compte_exclure", { p_user: u, p_motif: "" })).ok, false);
  egal((await B.rpc(a, "compte_exclure", { p_user: a2, p_motif: "essai interdit" })).ok, false);
  egal((await B.rpc(a, "compte_exclure", { p_user: u, p_motif: "Vol chez un demandeur" })).ok, true);
  egal((await B.cartons(u)).excluded, true); egal((await B.rpc(u, "is_verified")).d, false);
  egal((await sql`select 1 from net.appels where body->>'type' = 'exclusion' and body->>'id' = ${u}`).length, 1);
  egal((await B.rpc(a, "carton_retirer", { p_user: u })).ok, true); egal((await B.rpc(u, "is_verified")).d, true);
});
t("02a. Intervenant exclu : missions à venir annulées et remboursées, adresse invisible, demande remise en ligne", async () => {
  const { w, m, j } = await B.payee(), a = await B.membre({ admin: true }); egal((await adresse(w, m)).length, 1);
  await B.rpc(a, "compte_exclure", { p_user: w, p_motif: "Vol chez un demandeur" });
  egal((await B.job(j)).cancel_reason, "intervenant_exclu"); egal((await adresse(w, m)).length, 0); egal(await statutMission(m), "open");
  await B.appel("release-due", {}); await B.appel("release-due", {}); egal(rend(), [5000]);
});
t("02b. Même chose quand l'exclusion vient d'un deuxième carton", async () => {
  const { w, j } = await B.payee({ debut: 5 }), d2 = await B.membre(), m2 = await B.mission(d2, { debut: 200 }), j2 = await B.accepter(await B.postuler(m2, w), d2); await B.payer(await B.session(j2, d2));
  await sql`update profiles set yellow_cards = 1, last_card_at = now() where id = ${w}`; await act(j, w, "cancel");
  egal((await B.job(j2)).status, "cancelled"); await B.appel("release-due", {}); egal(rend(), [5000, 5000]);
});
t("02c. Exclu pendant une mission commencée ou à valider : l'argent se bloque, l'équipe décide", async () => {
  const { w, j } = await B.payee({ debut: -1, fin: 1 }), a = await B.membre({ admin: true }); await sql`update jobs set status = 'in_review', review_deadline = now() - interval '1 minute' where id = ${j}`;
  await B.rpc(a, "compte_exclure", { p_user: w, p_motif: "Agression signalée" }); await B.appel("release-due", {});
  egal((await B.job(j)).status, "disputed"); egal(verse(), []);
});
t("02d. Demandeur exclu : l'intervenant n'y va plus, tout est remboursé", async () => {
  const { d, w, m, j } = await B.payee(), a = await B.membre({ admin: true });
  await B.rpc(a, "compte_exclure", { p_user: d, p_motif: "Comportement dangereux" });
  egal((await B.job(j)).cancel_reason, "demandeur_exclu"); egal(await statutMission(m), "cancelled"); egal((await adresse(w, m)).length, 0); egal((await B.cartons(w)).yellow_cards, 0);
});
t("03. L'adresse n'est visible que le temps de la mission", async () => {
  const { d, w, m, j } = await B.payee();
  for (const [s, n] of [["paid", 1], ["in_review", 1], ["disputed", 0], ["released", 0], ["refunded", 0], ["split", 0], ["cancelled", 0]] as [string, number][]) {
    await sql`update jobs set status = ${s}, refund_id = 'x' where id = ${j}`; egal((await adresse(w, m)).length, n, s); egal((await adresse(d, m)).length, 1);
  }
  egal((await adresse(null, m)).length ?? 0, 0);
});
t("03b. Nom et téléphone d'un proche : effacés de l'écran de l'intervenant après la mission", async () => {
  const d = await B.membre(), w = await B.membre();
  const [p] = await sql`insert into proches(owner, first_name, last_name, relation, address, city) values (${d}, 'Jeanne', 'D', 'parent', '1 rue de la Paix', 'Lyon') returning id`;
  const m = await B.mission(d, { proche: p.id }), j = await B.accepter(await B.postuler(m, w), d); await B.payer(await B.session(j, d));
  egal((await B.rpc(w, "proche_of_job", { p_job: j })).d.length, 1); await sql`update jobs set status = 'released' where id = ${j}`; egal((await B.rpc(w, "proche_of_job", { p_job: j })).d.length, 0);
});
t("04a. Sans compte : pas de liste des membres, seulement les demandeurs d'annonces visibles", async () => {
  const u = await B.membre(), d = await B.membre(); await B.mission(d);
  const ids = (await B.api(null, "GET", "profiles?select=id")).d.map((x: any) => x.id); assert(!ids.includes(u)); assert(ids.includes(d));
});
t("04b. Cartons, exclusions et rôle : visibles par soi-même seulement", async () => {
  const u = await B.membre(), v = await B.membre();
  for (const c of ["yellow_cards", "excluded", "banned_until", "is_admin", "last_card_at", "closed_at"]) for (const q of [null, v]) egal((await B.api(q, "GET", `profiles?select=${c}&id=eq.${u}`)).ok, false, c);
  const moi = (await B.rpc(u, "mon_profil")).d; egal(moi.length, 1); egal(moi[0].id, u); assert("excluded" in moi[0]);
});
t("04c. Maison vide : annonce invisible sans compte et pour un compte non contrôlé, visible par un intervenant contrôlé", async () => {
  const d = await B.membre(), m = await B.mission(d, { cat: "absence" }), voit = async (u: string | null) => (await B.api(u, "GET", `missions?id=eq.${m}`)).d.length;
  egal(await voit(null), 0); egal(await voit(await B.membre({ adresse: "pending" })), 0); const w = await B.membre(); egal(await voit(w), 1); egal(await voit(d), 1); await B.postuler(m, w);
});
t("04d. Missions attribuées ou terminées : visibles par les deux personnes et l'administrateur, pas par les autres", async () => {
  const { d, w, m } = await B.payee(), voit = async (u: string | null) => (await B.api(u, "GET", `missions?id=eq.${m}`)).d.length;
  egal(await voit(null), 0); egal(await voit(await B.membre()), 0); egal(await voit(d), 1); egal(await voit(w), 1); egal(await voit(await B.membre({ admin: true })), 1);
});
t("04e. Un membre ne peut pas fouiller le compte d'un autre", async () => {
  const u = await B.membre({ admin: true }), v = await B.membre(); await B.mission(u);
  egal((await B.rpc(v, "close_blockers", { uid: u })).d, null); egal((await B.rpc(v, "is_admin", { uid: u })).d, false); egal((await B.rpc(u, "is_admin")).d, true);
});

// ───────── Argent ─────────
const photos = async (o: { duree: number; loin?: boolean }) => {
  const { d, w, j } = await B.payee({ debut: -1.5, fin: 0.5 }), p = o.loin ? { lat: 48.85, lng: 2.35 } : { lat: 45.76, lng: 4.85 };
  for (const k of ["before", "after"]) { B.fichiers.add(`proofs/${j}/${k}.jpg`);
    if (k === "after") { egal((await act(j, w, "start", p)).status, 200); await sql`update jobs set started_at = now() - ${o.duree + " minutes"}::interval where id = ${j}`; }
    egal((await act(j, w, "proof", { kind: k, path: `${j}/${k}.jpg`, ...p })).status, 200); }
  egal((await act(j, w, "submit", { code: (await sql`select code from job_secrets where job_id = ${j}`)[0].code })).status, 200); await sql`update jobs set review_deadline = now() - interval '1 minute' where id = ${j}`; await B.appel("release-due", {});
  return { d, w, j };
};
t("05a. Mission de 2 h « faite » en quelques minutes : pas de paiement automatique, le demandeur est averti", async () => {
  const { d, j } = await photos({ duree: 2 }); egal((await B.job(j)).status, "in_review"); assertMatch((await B.job(j)).position_flag, /2 min pour un créneau de 2 h/); egal(verse(), []);
  egal((await act(j, d, "confirm")).status, 200); egal(verse(), [4250]); // le demandeur content peut toujours payer
});
t("05b. Vraie mission d'une heure : paiement automatique, comme avant", async () => { const { j } = await photos({ duree: 60 }); egal((await B.job(j)).status, "released"); });
t("06a. L'intervenant n'est pas là à l'heure : annuler n'est plus possible, donc 0 € perdu", async () => {
  const { d, j } = await B.payee({ debut: -1, fin: 1 }); egal((await act(j, d, "cancel")).status, 409); egal((await B.job(j)).status, "paid"); egal(rend().length + verse().length, 0);
});
t("06b. « Il n'est pas venu » : l'intervenant a 2 h pour répondre, puis remboursement total et carton", async () => {
  const { d, w, j } = await B.payee({ debut: -0.1, fin: 8 }); egal((await act(j, d, "absent")).status, 409); await B.creneau((await B.job(j)).mission_id, -1, 8);
  egal((await act(j, w, "absent")).status, 409); egal((await act(j, d, "absent")).status, 200);
  egal((await sql`select 1 from net.appels where body->>'type' = 'absence_alerte' and (body->>'id')::int = ${j}`).length, 1);
  await B.appel("release-due", {}); egal((await B.job(j)).status, "paid");
  await sql`update jobs set absence_signalee_at = now() - interval '121 minutes' where id = ${j}`; await B.appel("release-due", {}); egal((await B.job(j)).status, "paid"); // il travaille peut-être sans regarder son téléphone
  await B.creneau((await B.job(j)).mission_id, -3, -0.1); await B.appel("release-due", {});
  egal((await B.job(j)).cancel_reason, "no_show"); egal(rend(), [5000]); egal(verse(), []); egal((await B.cartons(w)).yellow_cards, 1);
});
t("06c. Absence signalée à tort : l'intervenant présent bloque le remboursement", async () => {
  const { d, w, j } = await B.payee({ debut: -1, fin: 1 }); await act(j, d, "absent"); egal((await act(j, w, "worker_report", { reason: "Je suis devant la porte" })).status, 200);
  await sql`update jobs set absence_signalee_at = now() - interval '3 hours' where id = ${j}`; await B.appel("release-due", {}); egal((await B.job(j)).status, "disputed"); egal((await B.cartons(w)).yellow_cards, 0);
});
t("06d. Absence signalée alors qu'il a commencé : refusé", async () => { const { d, w, j } = await B.payee({ cat: "courses", debut: -1, fin: 1 }); await act(j, w, "start"); egal((await act(j, d, "absent")).status, 409); });
t("07. Intervenant déjà sur place (photo envoyée) : le demandeur ne peut plus annuler et récupérer son argent", async () => {
  const { d, j } = await B.payee({ debut: 0.5 }); await sql`update jobs set before_path = 'x', before_at = now() where id = ${j}`; egal((await act(j, d, "cancel")).status, 409); egal(rend(), []);
  egal((await act(j, d, "report", { reason: "Un vrai problème" })).status, 200);
});
t("08. Commencée puis jamais terminée : après 72 h sans réponse, l'équipe tranche, et sait d'où « Commencer » a été touché", async () => {
  const { w, m, j } = await B.payee({ cat: "courses", debut: 0.5, fin: 2 }); egal((await act(j, w, "start", { lat: 48.85, lng: 2.35 })).status, 200);
  await B.creneau(m, -60, -58); await B.appel("release-due", {}); egal((await B.job(j)).status, "paid"); await B.creneau(m, -80, -78); await B.appel("release-due", {});
  egal((await B.job(j)).status, "disputed"); assertMatch((await litige(j)).reason, /39\d,\d km/); egal(rend().length + verse().length, 0);
});
t("09a. Partage 50/50 interrompu par une panne : impossible de payer aussi le prix entier", async () => {
  const { j } = await B.payee(), a = await B.membre({ admin: true }); await sql`select ouvrir_litige(${j}, 'test', null)`; const x = await litige(j);
  S.panne = /transfers/; assert((await B.appel("admin-decide", { dispute_id: x.id, decision: "split" }, a)).status >= 500); S.panne = null;
  for (const k of ["pay_worker", "refund"]) egal((await B.appel("admin-decide", { dispute_id: x.id, decision: k }, a)).status, 409);
  egal((await B.appel("admin-decide", { dispute_id: x.id, decision: "split" }, a)).status, 200); egal(rend(), [2500]); egal(verse(), [2125]); egal((await litige(j)).status, "split");
});
t("09b. Une décision interrompue se termine toute seule, sans double paiement", async () => {
  const { j } = await B.payee(), a = await B.membre({ admin: true }); await sql`select ouvrir_litige(${j}, 'test', null)`; const x = await litige(j);
  S.panne = /transfers/; await B.appel("admin-decide", { dispute_id: x.id, decision: "split" }, a); S.panne = null; await sql`update jobs set decision_at = now() - interval '6 minutes' where id = ${j}`;
  await B.appel("release-due", {}); await B.appel("release-due", {}); egal((await B.job(j)).status, "split"); egal(rend(), [2500]); egal(verse(), [2125]); egal((await litige(j)).status, "split");
});
t("09c. Versement refusé par Stripe : l'administrateur peut encore rembourser à la place", async () => {
  const { j } = await B.payee(), a = await B.membre({ admin: true }); await sql`select ouvrir_litige(${j}, 'test', null)`; const x = await litige(j);
  S.panne = /transfers/; await B.appel("admin-decide", { dispute_id: x.id, decision: "pay_worker" }, a); S.panne = null;
  egal((await B.appel("admin-decide", { dispute_id: x.id, decision: "refund" }, a)).status, 200); egal(rend(), [5000]); egal(verse(), []);
});
t("09d. Demandeur qui valide pendant que l'administrateur rembourse : un seul des deux passe", async () => {
  for (const k of ["refund", "split"]) {
    await B.remise(); const { d, j } = await B.payee(), a = await B.membre({ admin: true }); await sql`update jobs set status = 'in_review', review_deadline = now() + interval '5 hours' where id = ${j}`;
    const [x] = await sql`insert into disputes(job_id, reason) values (${j}, 'test') returning id`; S.lenteur = 80;
    await Promise.all([act(j, d, "confirm"), B.appel("admin-decide", { dispute_id: x.id, decision: k }, a)]); S.lenteur = 0;
    assert(rend().reduce((s, n) => s + n, 0) + verse().reduce((s, n) => s + n, 0) <= 5000, `sorti : ${rend()} + ${verse()}`);
  }
});
t("10a. Téléphone, email ou lien refusés dans une demande, une candidature, un avis et une présentation", async () => {
  const d = await B.membre(), w = await B.membre(), m = await B.mission(d);
  for (const x of ["Appelez 06 12 34 56 78", "0612345678", "+33 6 12 34 56 78", "06.12.34.56.78", "06/12/34/56/78", "moi@gmail.com", "voir www.site", "https://x.y", "monsite.fr"]) {
    egal((await demande(d, { description: "Bonjour, " + x })).ok, false, x); egal((await B.api(w, "POST", "offers", { mission_id: m, worker: w, price_cents: 5000, message: x })).ok, false, x);
    egal((await B.api(w, "PATCH", `profiles?id=eq.${w}&select=id`, { quiz: { "0": { c: [], t: x } } })).ok, false, x);
  }
  const { d: d2, j } = await B.payee(); await sql`update jobs set status = 'released' where id = ${j}`; egal((await B.rpc(d2, "leave_review", { p_job: j, p_stars: 5, p_comment: "Son 06 12 34 56 78" })).ok, false);
});
t("10b. Les textes normaux passent toujours", async () => {
  for (const x of ["45 m², 3 pièces, 2e étage. Produits sur place : oui", "Le 01/01/2026 à 10h30, puis le 02/01/2026 à 14h", "Table de 120 x 80 cm, 10 cartons, 69003 Lyon", "Haie de 10 m de long, 1,80 m de haut.Taille-haie à apporter", "Budget 50 à 60 euros, code porte donné sur place", "Référence 4006381333931 de la pièce"])
    egal((await sql`select contient_contact(${x}) c`)[0].c, false, x);
});
t("11. Paiement contesté à la banque : plus de nouvelle demande, ni d'acceptation ; l'administrateur ou la banque peuvent rouvrir", async () => {
  const { d, j, pi } = await B.payee(), a = await B.membre({ admin: true }), w = await B.membre(), m2 = await B.mission(d, { debut: 300 }), o = await B.postuler(m2, w); await sql`update jobs set status = 'released' where id = ${j}`;
  await B.webhook("charge.dispute.created", { id: "dq", payment_intent: pi.id, amount: 5000 }); egal((await demande(d)).ok, false); egal((await B.rpc(d, "accept_offer", { p_offer: o })).ok, false);
  await B.webhook("charge.dispute.closed", { id: "dq", payment_intent: pi.id, status: "lost" }); egal((await demande(d)).ok, false);
  egal((await B.rpc(d, "paiement_debloquer", { p_user: d })).ok, false); egal((await B.rpc(a, "paiement_debloquer", { p_user: d })).ok, true); egal((await demande(d)).ok, true);
  await B.webhook("charge.dispute.created", { id: "dr", payment_intent: pi.id, amount: 5000 }); await B.webhook("charge.dispute.closed", { id: "dr", payment_intent: pi.id, status: "won" }); egal((await demande(d)).ok, true);
});
t("20. Valider et signaler au même instant : jamais un litige sur une mission déjà payée", async () => {
  const { d, j } = await B.payee(); await sql`update jobs set status = 'in_review', review_deadline = now() + interval '5 hours' where id = ${j}`;
  S.lenteur = 120; const p = act(j, d, "confirm"); await new Promise((r) => setTimeout(r, 60)); egal((await act(j, d, "report", { reason: "travail mal fait" })).status, 409); await p; S.lenteur = 0;
  egal((await B.job(j)).status, "released"); egal(await litige(j), undefined);
});
t("20b. Litige déjà ouvert : le demandeur ne peut plus valider par-dessus, et un vieux litige resté ouvert se referme", async () => {
  const { d, j } = await B.payee({ debut: -3, fin: -1 }), a = await B.membre({ admin: true }); await act(j, d, "report", { reason: "travail mal fait" }); egal((await act(j, d, "confirm")).status, 409); egal(verse(), []);
  await sql`update jobs set status = 'released' where id = ${j}`; egal((await B.appel("admin-decide", { dispute_id: (await litige(j)).id, decision: "refund" }, a)).status, 409); egal((await litige(j)).status, "pay_worker"); egal(rend(), []);
});
t("22. Signaler des jours avant pour éviter les 30 % : refusé", async () => {
  const { d, w, j } = await B.payee({ debut: 10 }); egal((await act(j, d, "report", { reason: "je change d'avis" })).status, 409); egal((await act(j, w, "worker_report", { reason: "je change d'avis" })).status, 409); egal((await B.job(j)).status, "paid");
});
t("23. Compte Stripe désactivé après coup : l'intervenant ne peut plus postuler", async () => {
  const w = await B.membre(), c = "acct_" + w.slice(0, 8); egal((await B.rpc(w, "can_work")).d, true); S.restreints.add(c); await B.appel("payout-due", {}); egal((await B.rpc(w, "can_work")).d, false);
  S.restreints.delete(c); await B.appel("payout-due", {}); egal((await B.rpc(w, "can_work")).d, true);
});

// ───────── Candidatures et demandes ─────────
t("12a. Candidat dont le justificatif est refusé, ou suspendu 48 h : on ne peut plus l'accepter", async () => {
  const d = await B.membre(), w = await B.membre(), v = await B.membre(), a = await B.membre({ admin: true }), m = await B.mission(d), o = await B.postuler(m, w), o2 = await B.postuler(m, v);
  await B.rpc(a, "review_address", { p_user: w, p_ok: false }); egal(await offre(o), "withdrawn"); egal((await B.rpc(d, "accept_offer", { p_offer: o })).ok, false);
  await sql`select carton_jaune(${v}, 48, 2)`; egal((await B.rpc(d, "accept_offer", { p_offer: o2 })).ok, false);
});
t("12b. Justificatif refusé après paiement : mission annulée et remboursée, sans carton", async () => {
  const { w, j } = await B.payee(), a = await B.membre({ admin: true }); await B.rpc(a, "review_address", { p_user: w, p_ok: false }); await B.appel("release-due", {});
  egal((await B.job(j)).cancel_reason, "justificatif_refuse"); egal(rend(), [5000]); egal((await B.cartons(w)).yellow_cards, 0);
});
t("13. Retirer et repostuler en boucle : 3 fois, pas plus", async () => {
  const d = await B.membre(), w = await B.membre(), m = await B.mission(d); let n = 0;
  for (let i = 0; i < 8; i++) { const r = await B.api(w, "POST", "offers", { mission_id: m, worker: w, price_cents: 5000 }); if (r.ok) { n++; await B.api(w, "PATCH", `offers?id=eq.${r.d[0].id}`, { status: "withdrawn" }); } } egal(n, 3);
});
t("14. Un carton puis fermeture : retour possible quand le carton a expiré ; un exclu ne revient jamais", async () => {
  const ferme = async (h: string, set: any) => { const u = await B.membre(); await sql`update profiles set ${sql(set)} where id = ${u}`; await sql`update profiles_private set identity_hash = ${h} where id = ${u}`; await sql`select close_account_do(${u})`; };
  const bloque = async (h: string) => (await sql`select identite_bloquee(${h}) b`)[0].b, n = "h" + S.n + Date.now();
  await ferme(n + "a", { yellow_cards: 1, last_card_at: B.dans(-24 * 400) }); egal(await bloque(n + "a"), false);
  await ferme(n + "b", { yellow_cards: 1, last_card_at: B.dans(-24 * 30) }); egal(await bloque(n + "b"), true); await sql`update closed_identities set carton_jusqu = now() - interval '1 day' where identity_hash = ${n + "b"}`; egal(await bloque(n + "b"), false);
  await ferme(n + "c", { excluded: true }); egal(await bloque(n + "c"), true);
});
t("15a. Accepter sans jamais payer : au bout de deux fois la demande se ferme, au bout de trois c'est bloqué", async () => {
  const d = await B.membre(); let n = 0;
  for (let k = 0; k < 3; k++) { const w = await B.membre(), m = await B.mission(d, { debut: 72 + k * 10 }), o = await B.postuler(m, w);
    for (let i = 0; i < 4; i++) { if (!(await B.rpc(d, "accept_offer", { p_offer: o })).ok) break; n++; await sql`update jobs set created_at = now() - interval '25 hours' where status = 'awaiting_payment'`; await B.appel("release-due", {}); } if (!k) egal([n, await statutMission(m)], [2, "cancelled"]); }
  egal(n, 3);
});
t("15b. L'intervenant retrouve ses autres candidatures quand la mission n'est jamais payée", async () => {
  const d = await B.membre(), d2 = await B.membre(), w = await B.membre(), o = await B.postuler(await B.mission(d), w), o2 = await B.postuler(await B.mission(d2), w);
  const j = await B.accepter(o, d); egal(await offre(o2), "withdrawn"); await sql`update jobs set created_at = now() - interval '25 hours' where id = ${j}`; await B.appel("release-due", {}); egal(await offre(o2), "pending"); await B.accepter(o2, d2); egal(await offre(o), "withdrawn");
});
t("15c. Quelqu'un qui a postulé deux fois à la même mission ne bloque pas la remise en ligne", async () => {
  const d = await B.membre(), w = await B.membre(), v = await B.membre(), m = await B.mission(d), o = await B.postuler(m, w), o1 = await B.postuler(m, v), j = await B.accepter(o, d);
  await sql`update offers set status = 'refused', auto_refused = true where id = ${o1}`; await sql`insert into offers(mission_id, worker, price_cents, status, auto_refused) values (${m}, ${v}, 5000, 'refused', true)`;
  await sql`update jobs set created_at = now() - interval '25 hours' where id = ${j}`; egal((await B.appel("release-due", {})).status, 200); egal(await statutMission(m), "open"); egal((await sql`select 1 from offers where mission_id = ${m} and worker = ${v} and status = 'pending'`).length, 1);
});
t("16a. Sans adresse, on ne peut pas accepter (donc pas payer)", async () => {
  const d = await B.membre(), w = await B.membre(), m = await B.mission(d), o = await B.postuler(m, w); await sql`delete from mission_private where mission_id = ${m}`; egal((await B.rpc(d, "accept_offer", { p_offer: o })).ok, false);
  egal((await B.rpc(d, "corriger_adresse", { p_mission: m, p_address: "2 rue Neuve", p_lat: 45.76, p_lng: 4.85 })).ok, true); await B.accepter(o, d);
});
t("16b. Adresse fausse : le demandeur la corrige, l'intervenant est prévenu ; jamais à plus de 10 km une fois payé, ni après le début", async () => {
  const { d, w, m, j } = await B.payee(), c = (u: string, lat: number | null, lng: number | null) => B.rpc(u, "corriger_adresse", { p_mission: m, p_address: "2 rue Neuve", p_lat: lat, p_lng: lng });
  egal((await c(w, 45.76, 4.86)).ok, false); egal((await c(d, 48.85, 2.35)).ok, false); egal((await c(d, null, null)).ok, false); egal((await c(d, 45.77, 4.86)).ok, true);
  egal((await adresse(w, m))[0].address, "2 rue Neuve"); egal((await sql`select 1 from net.appels where body->>'type' = 'adresse_corrigee' and (body->>'id')::int = ${j}`).length, 1);
  await sql`update jobs set started_at = now() where id = ${j}`; egal((await c(d, 45.77, 4.86)).ok, false);
});
t("17. Intervenant absent ou mission remboursée : on peut le noter", async () => {
  for (const [s, r, ok] of [["refunded", null, true], ["cancelled", "no_show", true], ["cancelled", null, false], ["paid", null, false]] as [string, string | null, boolean][]) {
    const { d, j } = await B.payee(); await sql`update jobs set status = ${s}, cancel_reason = ${r}, refund_id = 'x' where id = ${j}`; egal((await B.rpc(d, "leave_review", { p_job: j, p_stars: 1, p_comment: "Jamais venu" })).ok, ok, `${s} ${r}`);
  }
  const { w, j } = await B.payee(); await sql`update jobs set status = 'cancelled', cancel_reason = 'no_show', refund_id = 'x' where id = ${j}`; egal((await B.rpc(w, "leave_review", { p_job: j, p_stars: 1, p_comment: "vengeance" })).ok, false);
});
t("18. 200 demandes d'un coup : 10 par jour, et la date de publication n'est pas falsifiable", async () => {
  const d = await B.membre(); let n = 0; for (let i = 0; i < 30; i++) n += (await demande(d, { created_at: B.dans(40) })).ok ? 1 : 0; egal(n, 10); egal((await sql`select 1 from missions where requester = ${d} and created_at > now()`).length, 0);
});
t("19. Annuler, ou laisser passer l'heure : les candidats sont libérés et peuvent fermer leur compte", async () => {
  const d = await B.membre(), w = await B.membre(), m = await B.mission(d), m2 = await B.mission(d, { debut: 100 }), o = await B.postuler(m, w), o2 = await B.postuler(m2, w);
  await B.api(d, "PATCH", `missions?id=eq.${m}`, { status: "cancelled" }); egal(await offre(o), "refused"); await B.creneau(m2, -3, -1); egal((await B.rpc(w, "close_blockers")).d.candidatures, 0); await sql`select fermer_perimees()`; egal([await statutMission(m2), await offre(o2)], ["closed", "refused"]);
});
t("21. Une annonce ne peut pas afficher une image d'un autre site", async () => {
  const d = await B.membre(), r = await demande(d, { photos: ["https://pirate.example/p.png"] }); egal(r.d[0].photos, []); await B.api(d, "PATCH", `missions?id=eq.${r.d[0].id}`, { photos: ["https://pirate.example/p.png"] }); egal((await sql`select photos from missions where id = ${r.d[0].id}`)[0].photos, []);
});
t("24. Inscriptions en masse depuis une même connexion : bloquées ; relances d'identité limitées", async () => {
  const s = (i: number, ip: string) => B.appel("signup", { action: "start", first_name: "Léa", last_name: "Martin", birth_city: "Lyon", birth_country: "France", birthdate: "1990-01-01", email: `r${S.n}-${i}@x.fr`, phone: "+336" + (20000000 + S.n * 50 + i), photo: "data:image/jpeg;base64,AAAA" }, undefined, "POST", { "x-forwarded-for": ip + ", 10.0.0.1" });
  let ok = 0, r: any; for (let i = 0; i < 35; i++) { const x = await s(i, "1.2.3.4"); if (x.status === 200) { ok++; r = x.d; } } egal(ok, 30); egal((await s(99, "5.6.7.8")).status, 200);
  const refaire = async () => { const [x] = await sql`select identity_session_id i from signups where id = ${r.id}`; S.identites.get(x.i).last_error = { code: "document_unverified_other" }; return (await B.appel("signup", { action: "retry", id: r.id, token: r.token }, undefined, "POST", { "x-forwarded-for": "9.9.9.9" })).status; };
  let n = 0; for (let i = 0; i < 9; i++) n += await refaire() === 200 ? 1 : 0; egal(n, 2); // 3 par jour en tout, inscription comprise
});
t("25. L'administrateur peut donner un carton après un litige, avec une raison ; un membre non", async () => {
  const w = await B.membre(), v = await B.membre(), a = await B.membre({ admin: true }); egal((await B.rpc(v, "carton_donner", { p_user: w, p_motif: "pas content" })).ok, false);
  egal((await B.rpc(a, "carton_donner", { p_user: w, p_motif: "Absent, preuves à l'appui" })).d, false); egal((await B.cartons(w)).yellow_cards, 1); egal((await B.rpc(a, "carton_donner", { p_user: w, p_motif: "Absent une deuxième fois" })).d, true); egal((await B.cartons(w)).excluded, true);
});
t("26. Suivi en direct : reconstruit par le projet, réservé à l'intervenant, effacé à la fin", async () => {
  const { d, w, j } = await B.payee({ debut: 0.1, fin: 2 }), n = async () => (await B.api(d, "GET", `job_locations?job_id=eq.${j}`)).d.length;
  egal((await B.rpc(d, "push_location", { p_job: j, p_lat: 45, p_lng: 4 })).ok, false); egal((await B.rpc(w, "push_location", { p_job: j, p_lat: 45, p_lng: 4 })).d, true); egal(await n(), 1); await sql`update jobs set status = 'in_review' where id = ${j}`; egal(await n(), 0);
});
t("27. Durées annoncées dans la page Confidentialité : vraiment appliquées", async () => {
  const u = await B.membre(), v = await B.membre(); for (const [x, q] of [[u, 13], [v, 2]] as [string, number][]) { B.fichiers.add(`address-docs/${x}/j.pdf`); await sql`update profiles_private set address_doc_path = ${x + "/j.pdf"}, address_checked_at = now() - ${q + " months"}::interval where id = ${x}`; }
  egal((await B.appel("menage", {})).status, 200); egal([B.fichiers.has(`address-docs/${u}/j.pdf`), B.fichiers.has(`address-docs/${v}/j.pdf`)], [false, true]);
});
t("28. Compte fermé : les adresses de ses missions sont effacées", async () => {
  const { d, m, j } = await B.payee(); await sql`update jobs set status = 'released' where id = ${j}`; await sql`update missions set status = 'closed' where id = ${m}`; await sql`select close_account_do(${d})`; egal((await sql`select 1 from mission_private where mission_id = ${m}`).length, 0);
});
t("29. Dépôt de fichiers : limité, et fermé là où l'appli n'écrit jamais", async () => {
  const u = await B.membre(), depot = (b: string, i: number) => sql.begin(async (x) => { await x`select set_config('request.jwt.claims', ${JSON.stringify({ sub: u, role: "authenticated" })}, true)`; await x`set local role authenticated`; await x`insert into storage.objects(bucket_id, name) values (${b}, ${`${u}/${i}.jpg`})`; }).then(() => 1, () => 0);
  let n = 0; for (let i = 0; i < 14; i++) n += await depot("avatars", i); egal(n, 10); egal(await depot("mission-photos", 1), 0);
});

// ───────── Deuxième vague : attaques sur les corrections elles-mêmes ─────────
t("30. Deux passages automatiques en même temps : un seul versement, aucune fausse alerte", async () => {
  const { w, j } = await B.payee(); await sql`update jobs set status = 'in_review', review_deadline = now() - interval '1 minute' where id = ${j}`; S.lenteur = 60;
  await Promise.all([B.appel("release-due", {}), B.appel("release-due", {}), B.appel("release-due", {})]); S.lenteur = 0; egal(verse(), [4250]); egal((await B.job(j)).status, "released"); egal((await B.alertes("versement_rate")).length, 0);
  egal((await sql`select missions_done from profiles where id = ${w}`)[0].missions_done, 1);
});
t("31. La même photo envoyée avant et après : refusée", async () => {
  const { w, j } = await B.payee({ debut: -1, fin: 1 }); B.fichiers.add(`proofs/${j}/a.jpg`); await act(j, w, "proof", { kind: "before", path: `${j}/a.jpg` }); await act(j, w, "start"); egal((await act(j, w, "proof", { kind: "after", path: `${j}/a.jpg` })).status, 409);
});
t("32. 40 demandes envoyées exactement en même temps : 10 passent", async () => {
  const d = await B.membre(); const r = await Promise.all([...Array(40)].map(() => demande(d))); egal(r.filter((x) => x.ok).length, 10);
});
t("33. Annuler et commencer au même instant : jamais une mission commencée et remboursée", async () => {
  for (let i = 0; i < 6; i++) { await B.remise(); const { d, w, j } = await B.payee({ cat: "courses", debut: 0.5, fin: 2 }); const [a, b] = await Promise.all([act(j, d, "cancel"), act(j, w, "start")]);
    const x = await B.job(j); egal([a.status, b.status].filter((s) => s === 200).length, 1); assert(!(x.started_at && rend().length)); }
});
t("34. Paiement qui arrive juste après l'exclusion de l'intervenant : remboursé", async () => {
  const d = await B.membre(), w = await B.membre(), a = await B.membre({ admin: true }), m = await B.mission(d), j = await B.accepter(await B.postuler(m, w), d), s = await B.session(j, d);
  await B.rpc(a, "compte_exclure", { p_user: w, p_motif: "Comportement dangereux" }); await B.payer(s); await B.appel("release-due", {}); egal(rend(), [5000]); egal((await adresse(w, m)).length, 0);
});
t("35. Une remise en ligne impossible n'empêche pas de traiter les autres missions", async () => {
  const d = await B.membre(), w = await B.membre(), v = await B.membre(), j = await B.accepter(await B.postuler(await B.mission(d), w), d), j2 = await B.accepter(await B.postuler(await B.mission(d, { debut: 90 }), v), d);
  await sql`update jobs set created_at = now() - interval '25 hours' where id in (${j}, ${j2})`; B.rls.panne = /rpc\/remettre_en_ligne/; egal((await B.appel("release-due", {})).status, 200); B.rls.panne = null; egal((await B.alertes("reouverture_ratee")).length, 2);
});
t("36. Un membre ne peut appeler aucune des fonctions réservées au serveur", async () => {
  const u = await B.membre(), { j, m } = await B.payee();
  for (const [f, b] of [["decider", { p_job: j, p_decision: "release", p_etats: ["paid"] }], ["cloturer", { p_job: j, p_status: "released", p_refund: null, p_transfer: null }], ["ouvrir_litige", { p_job: j, p_reason: "x", p_by: null }], ["decision_annulee", { p_job: j, p_decision: "release" }],
    ["retirer_des_missions", { p_user: u, p_motif_intervenant: "x", p_motif_demandeur: "x" }], ["identite_bloquee", { p_hash: "x" }], ["fermer_perimees", {}], ["close_account_do", { uid: u }], ["remettre_en_ligne", { p_mission: m, p_garder: true }]] as [string, unknown][])
    for (const q of [u, null]) egal((await B.rpc(q, f, b)).ok, false, f);
  for (const x of ["decisions_admin", "photos_a_controler", "taches", "signups", "closed_identities"]) egal((await B.api(u, "GET", x)).ok, false, x);
  for (const [tb, ch] of [["jobs", { status: "released" }], ["profiles", { excluded: false }], ["profiles_private", { paiement_bloque: false }], ["mission_private", { address: "ailleurs" }], ["disputes", { status: "refund" }]] as [string, unknown][]) { const r = await B.api(u, "PATCH", `${tb}?${tb === "mission_private" ? `mission_id=eq.${m}` : `id=eq.${tb.startsWith("prof") ? u : j}`}&select=*`, ch); assert(!r.ok || !r.d.length, tb); }
});

// ───────── Troisième passe : identité ─────────
const piece = (u: string, i: string, nom: string) => S.identites.set(i, { id: i, status: "verified", livemode: true, metadata: { user_id: u }, verified_outputs: { first_name: "Zoé", last_name: nom + S.n, dob: { day: 1, month: 1, year: 1985 } } });
const ident = async (u: string) => (await sql`select first_name, last_name, identity_hash from profiles join profiles_private using (id) where id = ${u}`)[0];
t("37a. Un compte vérifié ou exclu ne peut pas prendre l'identité d'un ami", async () => {
  for (const exclu of [false, true]) {
    const u = await B.membre(); await sql`update profiles_private set identity_hash = ${"origine" + u} where id = ${u}`; await sql`update profiles set excluded = ${exclu} where id = ${u}`; const avant = { ...(await ident(u)) };
    egal((await B.appel("identity-start", {}, u)).status, exclu ? 403 : 409); egal((await B.appel("identity-start", { check: true }, u)).status, exclu ? 403 : 200);
    // une vieille page de contrôle restée ouverte chez Stripe, terminée plus tard par l'ami
    piece(u, "vs_ami" + S.n, "Complice"); await B.webhook("identity.verification_session.verified", { id: "vs_ami" + (S.n - 1) }); await B.webhook("identity.verification_session.verified", { id: [...S.identites.keys()].pop() }); egal({ ...(await ident(u)) }, avant);
  }
});
t("37b. La première vérification marche toujours, et la fermeture libère ou bloque comme avant", async () => {
  const u = await B.membre({ verifie: false }); egal((await B.appel("identity-start", {}, u)).status, 200); const [{ identity_session_id: i }] = await sql`select identity_session_id from profiles_private where id = ${u}`;
  piece(u, i, "Vraie"); egal((await B.appel("identity-start", { check: true }, u)).d.status, "verified"); const h = (await ident(u)).identity_hash; egal(typeof h, "string"); await sql`update profiles set excluded = true where id = ${u}`;
  await sql`select close_account_do(${u})`; egal((await sql`select identite_bloquee(${h}) b`)[0].b, true); egal((await ident(u)).identity_hash, null);
});
