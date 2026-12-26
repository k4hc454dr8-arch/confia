// Limite des contrôles d'identité, code de fin des missions à photos, durée de garde de l'argent (26/12/2026).
import { assert, assertEquals as egal, assertMatch } from "jsr:@std/assert@1.0.10";
import * as B from "./banc/banc.ts";
const { sql, S } = B;
const t = (nom: string, fn: () => Promise<void>) => Deno.test({ name: nom, fn: async () => { await B.remise(); await sql`delete from identite_essais`; await fn(); }, sanitizeOps: false, sanitizeResources: false });
const act = (j: number, u: string, action: string, x = {}) => B.appel("job-action", { job_id: j, action, ...x }, u);
const verse = () => S.virements.map((v) => v.amount), rend = () => S.remboursements.map((v) => v.amount);

// ───────── Contrôles d'identité ─────────
const ouvrir = async (u: string) => (await B.appel("identity-start", {}, u)).status;
const page = async (u: string) => (await sql`select identity_session_id i from profiles_private where id = ${u}`)[0].i as string;
const rate = async (u: string) => { const i = await page(u), v = S.identites.get(i); v.last_error = { code: "document_unverified_other" }; v.metadata = { user_id: u }; await B.webhook("identity.verification_session.requires_input", v); return v; };
const reglage = (cle: string, v: number) => sql`update app_config set value = ${String(v)} where key = ${cle}`;
t("L1. Un compte : 3 contrôles par 24 h, puis refus ; le lendemain ça repart ; les autres ne sont pas gênés", async () => {
  const u = await B.membre({ verifie: false }), v = await B.membre({ verifie: false });
  for (let i = 0; i < 3; i++) { egal(await ouvrir(u), 200); await rate(u); } egal(await ouvrir(u), 429); egal(await ouvrir(v), 200);
  await sql`update identite_essais set cree_at = now() - interval '25 hours'`; egal(await ouvrir(u), 200);
});
t("L2. Page ouverte puis fermée sans rien envoyer : on rouvre la même, cela ne compte pas", async () => {
  const u = await B.membre({ verifie: false }); egal(await ouvrir(u), 200); const p = await page(u); for (let i = 0; i < 8; i++) egal(await ouvrir(u), 200); egal(await page(u), p); egal((await sql`select 1 from identite_essais`).length, 1);
});
t("L3. Vingt clics en même temps : jamais plus de 3 pages", async () => {
  const u = await B.membre({ verifie: false }), n = S.identites.size; S.lenteur = 20; const r = await Promise.all(Array.from({ length: 20 }, () => ouvrir(u))); S.lenteur = 0;
  egal(r.filter((x) => x === 200).length, 3); egal(S.identites.size - n, 3);
});
t("L4. Plusieurs pièces envoyées sur la même page : comptées aussi, puis la page est fermée", async () => {
  const u = await B.membre({ verifie: false }); await ouvrir(u); let v = await rate(u); egal(v.status, "requires_input"); await rate(u); v = await rate(u); egal(v.status, "canceled"); egal(await ouvrir(u), 429);
});
t("L5. Stripe en panne : l'essai est rendu", async () => {
  const u = await B.membre({ verifie: false }); S.panne = /POST identity/; for (let i = 0; i < 5; i++) egal(await ouvrir(u), 500); S.panne = null; egal(await ouvrir(u), 200);
});
const essai = async (cle: string, ip: string | null) => (await sql`select identite_essai(${[cle]}, ${ip}) r`)[0].r as any;
const rates = async (n: number, prefixe: string) => { for (let i = 0; i < n; i++) await sql`insert into identite_essais(cles, connexion, envois, echecs) values (${[prefixe + i]}, ${prefixe + i}, ${["e"]}, 1)`; };
t("L6a. Des faux comptes ratent 100 contrôles : les vraies personnes s'inscrivent encore, les membres ne sont pas touchés", async () => {
  await rates(49, "a"); await essai("x0", "ip0"); egal((await B.alertes("identite_jour")).length, 0); await rates(51, "b");
  assert((await essai("vraie", "maison")).id); egal((await B.alertes("identite_jour")).length, 1); egal((await essai("vraie", "maison")).refus, "compte");
  assert((await essai("conjoint", "maison")).id); egal((await essai("troisieme", "maison")).refus, "connexion"); // mode protégé : 2 par connexion
  const m = await B.membre({ verifie: false }); egal(await ouvrir(m), 200); await rate(m); egal(await ouvrir(m), 200);
});
t("L6b. 300 ratés : inscriptions arrêtées et administrateur prévenu, les membres passent toujours ; reprise toute seule", async () => {
  await rates(300, "c"); egal((await essai("vraie", "maison")).refus, "jour"); egal((await B.alertes("identite_arret")).length, 1); egal(await ouvrir(await B.membre({ verifie: false })), 200);
  await sql`update identite_essais set cree_at = now() - interval '25 hours'`; assert((await essai("vraie", "maison")).id);
});
t("L6c. Une connexion qui rate 6 contrôles est arrêtée, elle seule ; les contrôles réussis n'usent rien", async () => {
  for (let i = 0; i < 6; i++) { const r = await essai("f" + i, "robot"); await sql`update identite_essais set session_id = ${"s" + i} where id = ${r.id}`; await sql`select identite_envoi(${"s" + i}, ${"m" + i}, true)`; }
  egal((await essai("f9", "robot")).refus, "connexion"); assert((await essai("autre", "maison")).id);
  for (let i = 0; i < 120; i++) await sql`insert into identite_essais(cles, connexion, envois, echecs) values (${["ok" + i]}, ${"ok" + i}, ${["e"]}, 0)`; for (const k of ["p1", "p2", "p3"]) assert((await essai(k, "famille")).id);
});
t("L6d. Une même box en IPv6 compte pour une seule connexion", async () => {
  const s = async (ip: string) => { const n = String(1000000 + Math.floor(Math.random() * 8e6)); await B.appel("signup", { action: "start", first_name: "Léa", last_name: "Martin", birth_city: "Lyon", birth_country: "France", birthdate: "1990-01-01", email: `v6${n}@x.fr`, phone: "+3368" + n, photo: "data:image/jpeg;base64,AAAA" }, undefined, "POST", { "x-forwarded-for": ip }); };
  await s("2a01:e0a:12:3450:aaaa:1:2:3"); await s("2a01:0e0a:0012:3450::9"); await s("2a01:e0a:12:9999::9"); const [r] = await sql`select count(distinct connexion)::int n, count(*)::int t from identite_essais`; egal([r.n, r.t], [2, 3]);
});
t("L7. Inscription : changer d'email ne remet pas le compteur à zéro si le téléphone est le même", async () => {
  const tel = "+3367" + String(1000000 + Math.floor(Math.random() * 8e6)), s = (i: number) => B.appel("signup", { action: "start", first_name: "Léa", last_name: "Martin", birth_city: "Lyon", birth_country: "France", birthdate: "1990-01-01", email: `l7${tel.slice(4)}-${i}@x.fr`, phone: tel, photo: "data:image/jpeg;base64,AAAA" }, undefined, "POST", { "x-forwarded-for": "7.7.7." + i });
  egal([(await s(1)).status, (await s(2)).status, (await s(3)).status], [200, 200, 200]); const r = await s(4); egal(r.status, 429); assertMatch(r.d.error, /24 h/);
  const txt = JSON.stringify(await sql`select * from identite_essais`); assert(!txt.includes(tel) && !txt.includes("@") && !txt.includes("7.7.7"), "donnée personnelle dans le compteur");
});
t("L8. Un membre ne peut ni lire ni vider les compteurs, ni changer les réglages", async () => {
  const u = await B.membre(); for (const x of ["identite_essais", "app_config"]) { egal((await B.api(u, "GET", x)).ok, false); egal((await B.api(u, "DELETE", x + "?id=not.is.null")).ok, false); }
  for (const [f, b] of [["identite_essai", { p_cles: ["a"], p_connexion: null }], ["identite_envoi", { p_session: "a", p_message: "b", p_rate: true }], ["identite_compte", { p_cles: ["a"] }], ["reglage", { p_cle: "cron_secret", p_defaut: 1, p_min: 0, p_max: 9 }], ["sauvegarde_ok", {}], ["mission_payee_recente", { p_user: u }], ["copie_ouvrir", {}], ["copie_comptes", { p_table: "users" }], ["copie_ticket_ok", { p_ticket: "a" }], ["relance_litiges", {}]] as [string, unknown][]) egal((await B.rpc(u, f, b)).ok, false, f);
});
t("L9. Stripe envoie deux fois le même message : compté une fois ; identité validée : acceptée comme avant", async () => {
  const u = await B.membre({ verifie: false }); await ouvrir(u); const i = await page(u); const [{ a }] = await sql`select identite_envoi(${i}, 'evt_x', false) a`; await sql`select identite_envoi(${i}, 'evt_x', false)`; egal(a, false); egal((await sql`select envois from identite_essais`)[0].envois, ["evt_x"]);
  Object.assign(S.identites.get(i), { status: "verified", metadata: { user_id: u } }); egal(await B.webhook("identity.verification_session.verified", S.identites.get(i)), 200); egal((await sql`select id_verified from profiles where id = ${u}`)[0].id_verified, true);
});

// ───────── Code de fin des missions à photos ─────────
const loin = { lat: 48.85, lng: 2.35 }, ici = { lat: 45.76, lng: 4.85 };
const pretes = async (duree = 60, p: Record<string, number> = ici) => {
  const { d, w, j, m } = await B.payee({ debut: -1.5, fin: 0.5 });
  for (const k of ["before", "after"]) { B.fichiers.add(`proofs/${j}/${k}.jpg`); if (k === "after") { egal((await act(j, w, "start", p)).status, 200); await sql`update jobs set started_at = now() - ${duree + " minutes"}::interval where id = ${j}`; } egal((await act(j, w, "proof", { kind: k, path: `${j}/${k}.jpg`, ...p })).status, 200); }
  return { d, w, j, m, code: (await sql`select code from job_secrets where job_id = ${j}`)[0].code as string };
};
const plusTard = async (j: number, h: number) => { await sql`update jobs set review_deadline = review_deadline - ${h + " hours"}::interval, ended_at = ended_at - ${h + " hours"}::interval where id = ${j}`; await B.appel("release-due", {}); return (await B.job(j)).status; };
t("C1. Bon code : 6 h pour signaler, puis paiement automatique, même si la position manque", async () => {
  for (const p of [ici, loin, {}]) { const { w, j, code } = await pretes(60, p); const r = await act(j, w, "submit", { code }); egal([r.status, r.d.flagged], [200, false]); egal((await B.job(j)).code_fin, "bon"); egal(await plusTard(j, 5), "in_review"); egal(await plusTard(j, 2), "released"); }
  egal(verse(), [4250, 4250, 4250]);
});
t("C2. Le demandeur refuse le code et ne répond plus : rien n'est payé tout seul, l'équipe tranche après 48 h", async () => {
  const { w, j } = await pretes(); egal((await act(j, w, "submit")).d.flagged, true); assertMatch((await B.job(j)).position_flag, /^Pas de code de fin$/);
  egal(await plusTard(j, 47), "in_review"); egal(await plusTard(j, 2), "disputed"); egal([verse(), rend()], [[], []]);
  const a = await B.membre({ admin: true }), [z] = await sql`select * from disputes where job_id = ${j}`; assertMatch(z.reason, /Pas de code de fin.*48 h/); egal((await B.appel("admin-decide", { dispute_id: z.id, decision: "pay_worker" }, a)).status, 200); egal(verse(), [4250]);
});
t("C3. Pas de code, mais le demandeur valide : payé tout de suite. Il signale : bloqué", async () => {
  const x = await pretes(); await act(x.j, x.w, "submit"); egal((await act(x.j, x.d, "confirm")).status, 200); egal(verse(), [4250]);
  const y = await pretes(); await act(y.j, y.w, "submit"); egal((await act(y.j, y.d, "report", { reason: "Travail pas fini" })).status, 200); egal((await B.job(y.j)).status, "disputed"); egal(verse(), [4250]);
});
t("C4. Code deviné : 5 essais, même en même temps, puis plus de paiement automatique", async () => {
  const { w, j, code } = await pretes(), faux = code === "1111" ? "2222" : "1111"; const r = await Promise.all(Array.from({ length: 12 }, () => act(j, w, "submit", { code: faux })));
  egal(r.filter((x) => x.d.result === "wrong").length, 4); egal((await sql`select 1 from code_attempts where job_id = ${j}`).length, 5); egal((await B.job(j)).code_fin, "faux"); egal((await act(j, w, "submit", { code })).status, 409); egal(await plusTard(j, 7), "in_review"); egal(verse(), []);
});
t("C5. Code obtenu en arrivant, mission « finie » en 2 min : pas de paiement automatique", async () => {
  const { w, j, code } = await pretes(2); egal((await act(j, w, "submit", { code })).d.flagged, true); egal(await plusTard(j, 7), "in_review"); egal(verse(), []);
});
t("C6. L'intervenant ne peut pas lire le code ; un essai raté ne termine pas la mission", async () => {
  const { d, w, j, code } = await pretes(); egal((await B.api(w, "GET", `job_secrets?job_id=eq.${j}`)).d, []); egal((await B.api(d, "GET", `job_secrets?job_id=eq.${j}`)).d[0].code, code);
  egal((await act(j, w, "submit", { code: code === "1111" ? "2222" : "1111" })).d.left, 4); egal((await B.job(j)).status, "paid"); egal((await act(j, w, "submit", { code })).d.flagged, false);
});

// ───────── Litige sans réponse de l'équipe ─────────
t("C7. L'administrateur est prévenu à l'ouverture du litige, puis une fois par jour ; rien n'est payé tant qu'il ne tranche pas", async () => {
  const { w, j } = await pretes(), a = await B.membre({ admin: true }); await act(j, w, "submit"); await plusTard(j, 49); const [z] = await sql`select id from disputes where job_id = ${j}`;
  egal((await sql`select 1 from net.appels where body->>'type' = 'dispute' and body->>'id' = ${String(z.id)}`).length, 1);
  await sql`update alertes set fermee_at = now()`; await sql`update disputes set status = 'refund' where job_id <> ${j} and status = 'open'`; await sql`delete from alertes where genre = 'litige_attente'`;
  await sql`select veille()`; egal((await B.alertes("litige_attente")).length, 0); // moins de 24 h
  await sql`update disputes set created_at = now() - interval '3 days' where id = ${z.id}`; await sql`select veille()`; await sql`select veille()`;
  const l = await B.alertes("litige_attente"); egal(l.length, 1); assertMatch(l[0].message, /^1 litige.*3 jour.*50,00 €/);
  await sql`update alertes set fermee_at = now()`; await sql`select veille()`; egal((await B.alertes("litige_attente")).length, 0); // lu : pas de deuxième rappel le même jour
  await sql`update alertes set ref = '2020-01-01', fermee_at = null where genre = 'litige_attente'`; await sql`select veille()`; const m = await B.alertes("litige_attente"); egal(m.length, 1); assert(m[0].ref !== "2020-01-01");
  await sql`update disputes set created_at = now() - interval '60 days' where id = ${z.id}`; await B.appel("release-due", {}); egal((await B.job(j)).status, "disputed"); egal([verse(), rend()], [[], []]);
  egal((await B.appel("admin-decide", { dispute_id: z.id, decision: "refund" }, a)).status, 200); await sql`select veille()`; egal((await B.alertes("litige_attente")).length, 0);
});

// ───────── La règle des 14 jours ─────────
const avis = async (z: number) => (await sql`select litige_avis(${z}) a`)[0].a as any;
const litige = async (o: { duree?: number; ou?: Record<string, number>; plainte?: boolean } = {}) => { // photos envoyées, sans code
  const x = await pretes(o.duree, o.ou); await act(x.j, x.w, "submit"); if (o.plainte) await act(x.j, x.d, "report", { reason: "Travail pas fait" }); else { await sql`update jobs set started_at = started_at - interval '49 hours' where id = ${x.j}`; await plusTard(x.j, 49); }
  const [d] = await sql`select * from disputes where job_id = ${x.j}`; return { ...x, z: Number(d.id), dl: d };
};
const commence = async () => { const { d, w, j, m } = await B.payee({ debut: -1.5, fin: 0.5, cat: "cours" }); return { d, w, j, m }; };
const jours = async (z: number, n: number) => { await sql`update disputes set limite_at = now() + ${14 - n + " days"}::interval where id = ${z}`; await sql`select veille()`; await B.appel("release-due", {}); }; // on est au jour n
const fin = async (z: number) => { await jours(z, 13.5); await sql`update disputes set veille_at = veille_at - interval '21 hours' where id = ${z}`; await jours(z, 14.01); };
const pings = async (type: string, z: number) => (await sql`select 1 from net.appels where body->>'type' = ${type} and body->>'id' = ${String(z)}`).length;
const version = (u: string, j: number, texte = "Voici ce qui s'est passé.", photos: string[] = []) => B.rpc(u, "litige_version", { p_job: j, p_texte: texte, p_photos: photos });
t("D1. Preuves complètes, demandeur silencieux : rappels, puis l'intervenant est payé au 14e jour, pas avant", async () => {
  const x = await litige(); egal((await avis(x.z)).issue, "release"); assert(Math.abs(Date.parse(x.dl.limite_at) - Date.now() - 14 * 864e5) < 6e5);
  await jours(x.z, 6); egal(await pings("litige_rappel", x.z), 0); await jours(x.z, 7.5); egal([await pings("litige_rappel", x.z), await pings("litige_veille", x.z)], [1, 0]); await jours(x.z, 13.5); egal(await pings("litige_veille", x.z), 1); egal(verse(), []);
  await jours(x.z, 14.01); egal(verse(), []); // prévenus il y a moins de 20 h : on attend
  await fin(x.z); egal((await B.job(x.j)).status, "released"); egal([verse(), rend()], [[4250], []]); const [d] = await sql`select * from disputes where id = ${x.z}`; egal([d.auto, d.status, d.decided_by], [true, "pay_worker", null]); assertMatch(d.note, /automatique/); egal((await B.alertes("litige_auto")).length, 1);
  await B.appel("release-due", {}); egal(verse(), [4250]);
});
t("D2. Aucune preuve, demandeur mécontent, intervenant muet : remboursé au 14e jour", async () => {
  const x = await commence(); egal((await act(x.j, x.w, "start", loin)).status, 200); egal((await act(x.j, x.d, "report", { reason: "Il est reparti" })).status, 200); const [d] = await sql`select id from disputes where job_id = ${x.j}`;
  egal((await avis(d.id)).issue, "refund"); await fin(Number(d.id)); egal((await B.job(x.j)).status, "refunded"); egal([verse(), rend()], [[], [5000]]);
});
t("D3. Preuves contre parole : rien d'automatique, alerte forte chaque jour, puis matin et soir", async () => {
  const x = await litige({ plainte: true }); egal((await avis(x.z)).issue, "vous"); assertMatch((await avis(x.z)).raison, /dit le contraire/); await sql`delete from alertes where genre = 'litige_urgent'`;
  await jours(x.z, 3); egal((await B.alertes("litige_urgent")).length, 0); await jours(x.z, 8); const [a] = await B.alertes("litige_urgent"); assertMatch(a.message, /^URGENT.*à vous de décider/);
  await sql`delete from alertes where genre = 'litige_urgent'`; await fin(x.z); await sql`delete from alertes where genre = 'litige_urgent'`; await jours(x.z, 60); egal((await B.job(x.j)).status, "disputed"); egal([verse(), rend()], [[], []]); egal((await B.alertes("litige_urgent")).length, 1); assertMatch((await B.alertes("litige_urgent"))[0].message, /délai est dépassé/);
  const a2 = await B.membre({ admin: true }); egal((await B.appel("admin-decide", { dispute_id: x.z, decision: "split" }, a2)).status, 200); await sql`select veille()`; egal((await B.alertes("litige_urgent")).length, 0);
});
t("D4. Au moindre doute, c'est l'administrateur", async () => {
  egal((await avis((await litige({ ou: loin })).z)).issue, "vous"); egal((await avis((await litige({ ou: {} as any })).z)).issue, "vous"); egal((await avis((await litige({ duree: 3 })).z)).issue, "vous");
  const x = await litige(); await sql`update jobs set after_path = null where id = ${x.j}`; assertMatch((await avis(x.z)).raison, /manque une photo/); await sql`update jobs set after_path = 'x' where id = ${x.j}`; egal((await avis(x.z)).issue, "release");
  await sql`delete from mission_private where mission_id = ${x.m}`; egal((await avis(x.z)).issue, "vous");
  const y = await litige(); await sql`insert into code_attempts(job_id, code_entered, ok, in_slot) select ${y.j}, '0000', false, true from generate_series(1,3)`; egal((await avis(y.z)).issue, "vous");
  const b = await litige(); await sql`update jobs set banque = 'ouverte' where id = ${b.j}`; await fin(b.z); egal((await B.job(b.j)).status, "disputed"); egal(verse(), []);
  const c = await commence(); await act(c.j, c.w, "start", ici); egal((await act(c.j, c.w, "worker_report", { reason: "Il refuse le code" })).status, 200); const [d] = await sql`select id from disputes where job_id = ${c.j}`; egal((await avis(d.id)).issue, "vous");
});
t("D5. Chacun donne sa version et ses photos ; un étranger ne voit rien et n'écrit rien", async () => {
  const x = await litige(), z = await B.membre(), p = `${x.j}/litige-${x.d}-1.jpg`; await sql`insert into storage.objects(bucket_id, name) values ('proofs', ${p}), ('proofs', ${`${x.j}/litige-${x.w}-1.jpg`})`;
  egal((await version(x.d, x.j, "La cuisine n'est pas faite.", [p])).ok, true); egal((await avis(x.z)).issue, "vous"); egal((await version(x.w, x.j)).ok, true);
  for (const u of [x.d, x.w]) egal((await B.api(u, "GET", `dispute_versions?dispute_id=eq.${x.z}`)).d.length, 2); egal((await B.api(z, "GET", `dispute_versions?dispute_id=eq.${x.z}`)).d.length, 0);
  egal((await version(z, x.j)).ok, false); egal((await version(x.w, x.j, "Voici une photo volée.", [p])).ok, false); egal((await version(x.w, x.j, "Photo jamais envoyée.", [`${x.j}/litige-${x.w}-9.jpg`])).ok, false); egal((await version(x.w, x.j, "non")).ok, false);
  egal((await B.api(x.d, "POST", "dispute_versions", { dispute_id: x.z, auteur: x.w, texte: "Faux message de l'autre" })).ok, false); egal((await B.api(x.d, "DELETE", `dispute_versions?dispute_id=eq.${x.z}`)).ok, false); egal((await B.api(x.d, "PATCH", `disputes?id=eq.${x.z}`, { limite_at: "2020-01-01" })).ok, false);
  for (const f of ["litige_avis", "litige_auto"]) egal((await B.rpc(x.w, f, { p_dispute: x.z })).ok, false); egal((await B.rpc(x.w, "litiges_avis", {})).ok, false);
  for (let i = 0; i < 6; i++) await version(x.w, x.j); egal((await sql`select 1 from dispute_versions where auteur = ${x.w}`).length, 5); const [v] = await sql`select id from dispute_versions where auteur = ${x.d}`; egal(await pings("litige_version", Number(v.id)), 1);
  const a = await B.membre({ admin: true }); await B.appel("admin-decide", { dispute_id: x.z, decision: "refund" }, a); egal((await version(x.d, x.j)).ok, false);
});
t("D6. Une version envoyée au dernier moment bloque la décision automatique ; envois simultanés : une seule issue", async () => {
  const x = await litige(); await jours(x.z, 13.5); await sql`update disputes set veille_at = veille_at - interval '21 hours' where id = ${x.z}`; await version(x.d, x.j, "Rien n'a été nettoyé."); await jours(x.z, 14.01); egal((await B.job(x.j)).status, "disputed"); egal(verse(), []);
  const y = await litige(); await jours(y.z, 13.5); await sql`update disputes set veille_at = veille_at - interval '21 hours', limite_at = now() - interval '1 minute' where id = ${y.z}`; S.lenteur = 60;
  const a = await B.membre({ admin: true }); const [, , r] = await Promise.all([B.appel("release-due", {}), B.appel("release-due", {}), B.appel("admin-decide", { dispute_id: y.z, decision: "refund" }, a)]); S.lenteur = 0; egal(verse().length + rend().length, 1, String(r.status));
});
t("D7. Panne de Stripe au 14e jour : la même décision se termine plus tard, une seule fois", async () => {
  const x = await litige(); await jours(x.z, 13.5); await sql`update disputes set veille_at = veille_at - interval '21 hours' where id = ${x.z}`; S.panne = /POST transfers/; await jours(x.z, 14.01); egal(verse(), []); S.panne = null;
  await sql`update jobs set decision_at = now() - interval '10 minutes' where id = ${x.j}`; await B.appel("release-due", {}); await B.appel("release-due", {}); egal(verse(), [4250]); egal((await B.job(x.j)).status, "released");
});

// ───────── L'argent oublié dans le porte-monnaie ─────────
const jour = (n: number) => Math.floor(Date.now() / 1000) - n * 86400;
const riche = async (ages: [number, number?][], solde = 4000) => { const w = await B.membre(), c = "acct_" + w.slice(0, 8); S.soldes.set(c, solde); S.mouvements.set(c, ages.map(([a, d], i) => ({ id: "x" + i, type: "payment", amount: 4000, created: jour(a), available_on: jour(d ?? a) }))); return { w, c }; };
const passe = async (c: string) => { S.autoPayouts.length = 0; await B.appel("payout-due", {}); return S.autoPayouts.filter((p) => p.compte === c).map((p) => p.amount); };
t("V1. Argent oublié : rien à 13 jours, viré à 14 ; la durée se règle, sans jamais dépasser 75 jours", async () => {
  const a = await riche([[13]]), b = await riche([[14.1]]); egal([await passe(a.c)], [[]]); S.idem.clear(); egal(await passe(b.c), [4000]);
  await reglage("virement_auto_jours", 30); S.idem.clear(); egal(await passe(b.c), []); await reglage("virement_auto_jours", 9999); const v = await riche([[76]]); egal(await passe(v.c), [4000]); await reglage("virement_auto_jours", 14);
});
t("V2. Argent pas encore disponible au dernier virement : il n'est plus oublié", async () => {
  const { c } = await riche([[30, 23]]); S.payouts.set(c, [{ id: "p", status: "paid", created: jour(26) }]); egal(await passe(c), [4000]);
});
t("V3. Compte fermé : viré dès que l'argent est disponible. Déjà viré : pas une deuxième fois", async () => {
  const { w, c } = await riche([[1]]); egal(await passe(c), []); await sql`update profiles set closed_at = now() where id = ${w}`; egal(await passe(c), [4000]);
  S.payouts.set(c, [{ id: "p", status: "pending", created: Math.floor(Date.now() / 1000) }]); egal(await passe(c), []);
});
t("V5. Compte fermé avec une mission payée récemment : l'argent attend 14 jours", async () => {
  const { w, j } = await B.payee({ debut: -1, fin: 1 }), c = "acct_" + w.slice(0, 8); await sql`update jobs set status = 'released', transfer_id = 'tr', closed_at = now() - interval '13 days' where id = ${j}`; await sql`update profiles set closed_at = now() where id = ${w}`;
  S.soldes.set(c, 4000); S.mouvements.set(c, [{ id: "x", type: "payment", amount: 4000, created: jour(13), available_on: jour(12) }]); egal(await passe(c), []); await sql`update jobs set closed_at = now() - interval '14 days 1 hour' where id = ${j}`; egal(await passe(c), [4000]);
});
// Deux missions payées ; la première est contestée à la banque
const conteste = async (ages = [40, 30]) => {
  const x = await B.payee({ debut: -1, fin: 1 }), c = "acct_" + x.w.slice(0, 8), pi = "pi_" + crypto.randomUUID(); // les numéros du faux Stripe repartent de zéro à chaque fichier de tests
  await sql`update jobs set payment_intent_id = ${pi} where id = ${x.j}`;
  const tr = { id: "tr_c" + x.j, object: "transfer", amount: 4250, amount_reversed: 0, destination: c }; S.virements.push(tr);
  await sql`update jobs set status = 'released', transfer_id = ${tr.id}, closed_at = ${new Date(Date.now() - ages[0] * 864e5)} where id = ${x.j}`;
  S.soldes.set(c, 6250); S.mouvements.set(c, [{ id: "b", type: "payment", amount: 2000, created: jour(ages[1]), available_on: jour(ages[1]) }, { id: "a", type: "payment", amount: 4250, created: jour(ages[0]), available_on: jour(ages[0]) }]);
  const banque = (etat: "created" | "closed", status: string) => B.webhook("charge.dispute." + etat, { id: "dp" + x.j, object: "dispute", payment_intent: pi, amount: 5000, status });
  const retirer = async () => { S.autoPayouts.length = 0; S.idem.clear(); const r = await B.appel("wallet", { action: "payout", method: "standard" }, x.w); return r.status === 200 ? S.autoPayouts[0].amount : r.status; };
  return { ...x, c, tr, banque, retirer };
};
t("V6. Paiement contesté : seule la somme contestée est retenue, le reste se vire ; gagnée : tout se libère", async () => {
  const x = await conteste(); await x.banque("created", "needs_response"); const v = (await B.appel("wallet", {}, x.w)).d; egal([v.total, v.retenu, v.available], [6250, 4250, 2000]);
  egal(await x.retirer(), 2000); S.soldes.set(x.c, 4250); S.payouts.set(x.c, [{ id: "p", status: "paid", created: jour(0) - 60 }]); egal(await x.retirer(), 409); egal(await passe(x.c), []);
  await x.banque("closed", "won"); egal(await passe(x.c), [4250]); egal(await x.retirer(), 4250); // la somme libérée n'est pas oubliée par le virement automatique
});
t("V6b. Contestation perdue : retenue le temps de la reprendre ; reprise dans Stripe : le reste est libre ", async () => {
  const x = await conteste(); await x.banque("created", "needs_response"); await x.banque("closed", "lost"); egal(await x.retirer(), 2000); egal(await passe(x.c), [2000]);
  x.tr.amount_reversed = 4250; S.soldes.set(x.c, 2000); egal(await x.retirer(), 2000);
});
t("V6d. Contestation : prévenu un mois avant, puis à 14 et 3 jours ; la limite de Stripe n'est jamais dépassée", async () => {
  const x = await conteste([44, 5]), al = async (g: string) => (await B.alertes(g)).filter((a: any) => a.ref === String(x.j)); await x.banque("created", "needs_response"); await passe(x.c); egal((await al("liberation_proche")).length, 0);
  const age = (n: number) => sql`update jobs set closed_at = now() - ${n + " days"}::interval where id = ${x.j}`, dit = (n: number) => sql`update jobs set banque_prevenu_at = now() - ${n + " days"}::interval where id = ${x.j}`;
  await age(45.1); await passe(x.c); const [a] = await al("liberation_proche"); assertMatch(a.message, /^URGENT.*42,50 €/); await age(62); await dit(17); await passe(x.c); egal([(await al("liberation_14_jours")).length, (await al("liberation_3_jours")).length], [1, 0]);
  await age(73); await dit(28); await passe(x.c); egal((await al("liberation_3_jours")).length, 1); egal(await x.retirer(), 2000); await age(75.1); egal(await x.retirer(), 6250);
  // perdue tard (70e jour) : on prévient de nouveau, 14 jours pour agir, donc 84e jour
  await age(70); await x.banque("closed", "lost"); egal((await B.job(x.j)).banque_prevenu_at, null); await passe(x.c); const [b] = await al("liberation_proche"); assert(b.id !== a.id); assertMatch(b.message, /PERDUE/); await age(83); await dit(13); egal(await x.retirer(), 2000); await age(84.1); await dit(14.1); egal(await x.retirer(), 6250);
  // perdue très tard, ou tâche en panne et personne prévenu : libre au 85e jour quoi qu'il arrive
  await age(84); await dit(1); egal(await x.retirer(), 2000); await age(85.1); egal(await x.retirer(), 6250); await sql`update jobs set banque_prevenu_at = null where id = ${x.j}`; egal(await x.retirer(), 6250); await age(84.9); egal(await x.retirer(), 2000);
});
t("D8. Litige sur un paiement vieux de 60 jours : alerte forte « limite Stripe » chaque jour, même pendant la réponse de la banque", async () => {
  const x = await litige({ plainte: true }), al = async () => (await B.alertes("limite_stripe")).filter((a: any) => a.ref.startsWith(x.j + "-")); await sql`update jobs set paid_at = now() - interval '59 days' where id = ${x.j}`; await sql`select veille()`; egal((await al()).length, 0);
  await sql`update jobs set paid_at = now() - interval '61 days', banque = 'ouverte' where id = ${x.j}`; await sql`select veille()`; await sql`select veille()`; const l = await al(); egal(l.length, 1); assertMatch(l[0].message, /payé il y a 61 jours.*banque/);
  await sql`update disputes set status = 'refund' where id = ${x.z}`; await sql`select veille()`; egal((await al()).length, 0);
});
t("V6c. Compte fermé : la somme contestée reste, le reste part, l'administrateur est prévenu. Stripe muet : rien ne part", async () => {
  const x = await conteste(); await x.banque("created", "needs_response"); await sql`update profiles set closed_at = now() where id = ${x.w}`;
  S.panne = /GET transfers/; egal(await passe(x.c), []); S.panne = null; egal(await passe(x.c), [2000]); egal((await B.alertes("compte_ferme_bloque")).filter((a: any) => a.ref === x.w).length, 1);
});
t("D9. Litige douteux sans réponse : rien au 84e jour après le paiement, remboursé au 85e, une seule fois", async () => {
  const x = await litige({ plainte: true }), paye = (n: number) => sql`update disputes d set fin_at = now() + ${85 - n + " days"}::interval, limite_at = now() - interval '40 days' where id = ${x.z}`;
  assert(Math.abs(Date.parse(x.dl.fin_at) - Date.parse((await B.job(x.j)).paid_at) - 85 * 864e5) < 1000);
  await paye(84); await sql`select veille()`; assertMatch((await B.alertes("litige_urgent"))[0].message, /sans réponse, le demandeur sera remboursé le/); await B.appel("release-due", {}); egal((await B.job(x.j)).status, "disputed"); egal(rend(), []);
  await paye(85.01); await B.appel("release-due", {}); await B.appel("release-due", {}); egal((await B.job(x.j)).status, "refunded"); egal([rend(), verse()], [[5000], []]); const [d] = await sql`select * from disputes where id = ${x.z}`; egal(d.auto, true); assertMatch(d.note, /85 jours/);
});
t("D10. Au 85e jour : preuves claires, l'intervenant est payé ; banque pas encore décidée, rien ne bouge ; mission payée un an avant, 3 jours pour s'expliquer", async () => {
  const x = await litige(); await sql`update disputes set fin_at = now() - interval '1 minute', limite_at = now() - interval '1 minute' where id = ${x.z}`; await B.appel("release-due", {}); egal((await B.job(x.j)).status, "released"); egal([rend(), verse()], [[], [4250]]);
  const b = await litige({ plainte: true }); await sql`update jobs set banque = 'ouverte' where id = ${b.j}`; await sql`update disputes set fin_at = now() - interval '1 minute', limite_at = now() - interval '1 minute' where id = ${b.z}`; await B.appel("release-due", {}); egal((await B.job(b.j)).status, "disputed"); egal(rend(), []);
  const { w, j } = await pretes(); await act(j, w, "submit"); await sql`update jobs set paid_at = now() - interval '300 days' where id = ${j}`; const { requester: d } = await B.job(j); await act(j, d, "report", { reason: "Travail pas fait" }); await B.appel("release-due", {}); egal((await B.job(j)).status, "disputed");
  const [z] = await sql`select * from disputes where job_id = ${j}`; assert(Math.abs(Date.parse(z.fin_at) - Date.now() - 3 * 864e5) < 6e4 && +z.limite_at === +z.fin_at);
});
// Chaque essai vient d'une connexion différente, sauf quand on teste la limite
let cx = 0; const guichet = (ticket: string | null, b: unknown = { dossier: "proofs", nom: "9/a.jpg" }, o: { m?: string; ip?: string; qui?: string; plus?: Record<string, string> } = {}) =>
  B.appel("copie-fichier", b, o.qui, o.m ?? "POST", { ...(ticket === null ? {} : { "x-ticket": ticket }), "x-forwarded-for": o.ip ?? `10.0.0.${++cx}`, ...o.plus });
const ticket = async () => (await sql`select copie_ouvrir() t`)[0].t as string;
t("S1. Documents de la copie : sans ticket, faux, expiré, remplacé ou annulé = refusé ; bon ticket = lecture seule", async () => {
  B.fichiers.add("proofs/9/a.jpg"); const avant = B.fichiers.size, vieux = await ticket(), k = await ticket(); assertMatch(k, /^[0-9a-f]{64}$/); assert(vieux !== k);
  for (const x of [null, "", "a".repeat(64), k.slice(1), k + "0", k.toUpperCase(), "' or true --", vieux]) egal((await guichet(x)).status, 401, String(x).length + " caractères");
  const r = await guichet(k); egal([r.status, r.d], [200, "contenu de proofs/9/a.jpg"]); egal((await guichet(k, { dossier: "proofs", nom: "rien.jpg" })).status, 404); for (const b of [{}, { dossier: "proofs" }, { dossier: 1, nom: 2 }]) egal((await guichet(k, b)).status, 400);
  for (const m of ["GET", "DELETE", "PUT", "OPTIONS"]) egal((await guichet(k, {}, { m })).status, 401); egal(B.fichiers.size, avant);
  const [l] = await sql`select extract(epoch from expire_at - now()) s, empreinte from copie_ticket`; assert(l.s <= 7200 && l.empreinte !== k);
  await sql`update copie_ticket set expire_at = now() - interval '1 second'`; egal((await guichet(k)).status, 401); const z = await ticket(); egal((await guichet(z)).status, 200); await sql`select sauvegarde_ok()`; egal((await guichet(z)).status, 401); egal((await sql`select 1 from copie_ticket`).length, 0);
});
t("S2. Un membre, un administrateur et un visiteur ne peuvent ni créer, ni lire, ni vérifier un ticket, ni s'en servir", async () => {
  const k = await ticket(); for (const u of [await B.membre(), await B.membre({ admin: true }), null]) {
    for (const [f, b] of [["copie_ouvrir", {}], ["copie_ticket_ok", { p_ticket: k }], ["copie_comptes", { p_table: "users" }], ["sauvegarde_ok", {}]] as [string, unknown][]) egal((await B.rpc(u, f, b)).ok, false, f);
    egal((await B.api(u, "GET", "copie_ticket")).ok, false); egal((await B.api(u, "POST", "copie_ticket", { empreinte: "a", expire_at: "2099-01-01" })).ok, false);
    if (u) egal((await guichet(k, undefined, { qui: u })).status, 401); else egal((await guichet(k, undefined, { plus: { apikey: "cle-publique" } })).status, 401);
  } egal((await guichet(k)).status, 200);
});
t("S3. Pas d'essais sans limite : 5 refus et la connexion n'est plus écoutée, même avec le bon ticket ; les autres passent", async () => {
  const k = await ticket(), s = []; for (let i = 0; i < 8; i++) s.push((await guichet("b".repeat(64), undefined, { ip: "66.6.6.6" })).status); egal(s, [401, 401, 401, 401, 401, 429, 429, 429]); egal((await guichet(k, undefined, { ip: "66.6.6.6" })).status, 429); egal((await guichet(k, undefined, { ip: "77.7.7.7" })).status, 200);
});
t("S4. Le ticket n'est écrit dans aucun journal", async () => {
  const lignes: string[] = [], o = { log: console.log, error: console.error, warn: console.warn, info: console.info }; for (const n of Object.keys(o)) (console as any)[n] = (...a: unknown[]) => lignes.push(a.map(String).join(" "));
  const k = await ticket(), codes: number[] = []; try { codes.push((await guichet(k)).status, (await guichet(k, { dossier: "proofs", nom: "rien" })).status, (await guichet(k, {})).status, (await guichet("c".repeat(64))).status); B.rls.panne = /copie_ticket_ok/; codes.push((await guichet(k)).status); } finally { B.rls.panne = null; Object.assign(console, o); }
  egal(codes, [200, 404, 400, 401, 500]); egal(lignes.filter((l) => l.includes(k)), []); egal((await sql`select 1 from net.appels where body::text like ${"%" + k + "%"}`).length, 0);
});
t("V4. Sans compte bancaire valide : pas de virement, un message par semaine", async () => {
  const { w, c } = await riche([[15]]); S.restreints.add(c); egal(await passe(c), []); egal((await sql`select payout_warned_at from profiles_private where id = ${w}`)[0].payout_warned_at !== null, true); S.restreints.delete(c);
});
