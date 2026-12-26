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
t("V6b. Contestation perdue : retenue le temps de la reprendre ; reprise dans Stripe : le reste est libre ; 75 jours au plus", async () => {
  const x = await conteste(); await x.banque("created", "needs_response"); await x.banque("closed", "lost"); egal(await x.retirer(), 2000); egal(await passe(x.c), [2000]);
  x.tr.amount_reversed = 4250; S.soldes.set(x.c, 2000); egal(await x.retirer(), 2000);
  const y = await conteste([76, 30]); await y.banque("created", "needs_response"); egal(await y.retirer(), 6250);
});
t("V6c. Compte fermé : la somme contestée reste, le reste part, l'administrateur est prévenu. Stripe muet : rien ne part", async () => {
  const x = await conteste(); await x.banque("created", "needs_response"); await sql`update profiles set closed_at = now() where id = ${x.w}`;
  S.panne = /GET transfers/; egal(await passe(x.c), []); S.panne = null; egal(await passe(x.c), [2000]); egal((await B.alertes("compte_ferme_bloque")).filter((a: any) => a.ref === x.w).length, 1);
});
t("S1. Documents de la copie : seulement avec le bon ticket, pendant 2 h, et en lecture", async () => {
  B.fichiers.add("proofs/9/a.jpg"); const lire = (ticket: string, b: unknown = { dossier: "proofs", nom: "9/a.jpg" }, m = "POST") => B.appel("copie-fichier", b, undefined, m, { "x-ticket": ticket });
  egal((await lire("")).status, 401); egal((await lire("a".repeat(64))).status, 401); const [{ t: k }] = await sql`select copie_ouvrir() t`;
  const r = await lire(k); egal([r.status, r.d], [200, "contenu de proofs/9/a.jpg"]); egal((await lire(k, { dossier: "proofs", nom: "rien.jpg" })).status, 404); egal((await lire(k, {})).status, 400); egal((await lire(k, {}, "DELETE")).status, 401);
  await sql`update copie_ticket set expire_at = now() - interval '1 second'`; egal((await lire(k)).status, 401); assert(!JSON.stringify(await sql`select * from copie_ticket`).includes(k)); assert(B.fichiers.has("proofs/9/a.jpg"));
});
t("V4. Sans compte bancaire valide : pas de virement, un message par semaine", async () => {
  const { w, c } = await riche([[15]]); S.restreints.add(c); egal(await passe(c), []); egal((await sql`select payout_warned_at from profiles_private where id = ${w}`)[0].payout_warned_at !== null, true); S.restreints.delete(c);
});
