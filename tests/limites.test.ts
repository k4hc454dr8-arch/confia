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
t("L6. Plafond du jour : alerte à la moitié, blocage au bout, et ouvrir des pages gratuites ne bloque personne", async () => {
  await reglage("identite_par_jour", 10);
  for (let i = 0; i < 12; i++) egal(await ouvrir(await B.membre({ verifie: false })), 200); egal((await B.alertes("identite_jour")).length, 0);
  const l = []; for (let i = 0; i < 5; i++) { const u = await B.membre({ verifie: false }); l.push(u); await ouvrir(u); await rate(u); }
  egal(await ouvrir(await B.membre({ verifie: false })), 200); egal((await B.alertes("identite_jour")).length, 1);
  for (const u of l) { await ouvrir(u); await rate(u); } const r = await B.appel("identity-start", {}, await B.membre({ verifie: false })); egal(r.status, 429); assertMatch(r.d.error, /en pause/); await reglage("identite_par_jour", 100);
});
t("L7. Inscription : changer d'email ne remet pas le compteur à zéro si le téléphone est le même", async () => {
  const tel = "+3367" + String(1000000 + Math.floor(Math.random() * 8e6)), s = (i: number) => B.appel("signup", { action: "start", first_name: "Léa", last_name: "Martin", birth_city: "Lyon", birth_country: "France", birthdate: "1990-01-01", email: `l7${tel.slice(4)}-${i}@x.fr`, phone: tel, photo: "data:image/jpeg;base64,AAAA" }, undefined, "POST", { "x-forwarded-for": "7.7.7." + i });
  egal([(await s(1)).status, (await s(2)).status, (await s(3)).status], [200, 200, 200]); const r = await s(4); egal(r.status, 429); assertMatch(r.d.error, /24 h/);
  const txt = JSON.stringify(await sql`select * from identite_essais`); assert(!txt.includes(tel) && !txt.includes("@") && !txt.includes("7.7.7"), "donnée personnelle dans le compteur");
});
t("L8. Un membre ne peut ni lire ni vider les compteurs, ni changer les réglages", async () => {
  const u = await B.membre(); for (const x of ["identite_essais", "app_config"]) { egal((await B.api(u, "GET", x)).ok, false); egal((await B.api(u, "DELETE", x + "?id=not.is.null")).ok, false); }
  for (const [f, b] of [["identite_essai", { p_cles: ["a"], p_connexion: null }], ["identite_envoi", { p_session: "a", p_message: "b" }], ["identite_compte", { p_cles: ["a"] }], ["reglage", { p_cle: "cron_secret", p_defaut: 1, p_min: 0, p_max: 9 }], ["sauvegarde_ok", {}]] as [string, unknown][]) egal((await B.rpc(u, f, b)).ok, false, f);
});
t("L9. Stripe envoie deux fois le même message : compté une fois ; identité validée : acceptée comme avant", async () => {
  const u = await B.membre({ verifie: false }); await ouvrir(u); const i = await page(u); const [{ a }] = await sql`select identite_envoi(${i}, 'evt_x') a`; await sql`select identite_envoi(${i}, 'evt_x')`; egal(a, false); egal((await sql`select envois from identite_essais`)[0].envois, ["evt_x"]);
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
t("V4. Sans compte bancaire valide : pas de virement, un message par semaine", async () => {
  const { w, c } = await riche([[15]]); S.restreints.add(c); egal(await passe(c), []); egal((await sql`select payout_warned_at from profiles_private where id = ${w}`)[0].payout_warned_at !== null, true); S.restreints.delete(c);
});
