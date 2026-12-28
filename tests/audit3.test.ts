// Un test par erreur du troisième audit (28/12/2026). Un test rouge = l'erreur est revenue.
import { assert, assertEquals as egal, assertMatch } from "jsr:@std/assert@1.0.10";
import * as B from "./banc/banc.ts";
const { sql, S } = B;
const t = (nom: string, fn: () => Promise<void>) => Deno.test({ name: nom, fn: async () => { await B.remise(); await fn(); }, sanitizeOps: false, sanitizeResources: false });
const inscrire = (u: string | null, x: Record<string, string> = {}) => sql`insert into signups(token_hash, email, phone, first_name, last_name, birthdate, birth_city, birth_country, avatar_url, status, user_id)
  values ('x', ${x.email ?? crypto.randomUUID() + "@y.fr"}, ${x.phone ?? "+33611111111"}, 'Zoé', 'Dupont', '1980-01-01', 'Lyon', 'France', 'x', ${x.status ?? "done"}, ${u}) returning id`;
const reste = async (i: string) => (await sql`select 1 from signups where id = ${i}`).length;
const depot = async (bucket: string, nom: string, jours = 2) => { B.fichiers.add(`${bucket}/${nom}`); await sql`insert into storage.objects(bucket_id, name, created_at) values (${bucket}, ${nom}, now() - make_interval(days => ${jours}))`; };
/** Mesure l'attente sans vraiment attendre : les délais du serveur passent de 25 s à 0,3 s. */
const presse = async <T>(f: () => Promise<T>) => { const v = AbortSignal.timeout; AbortSignal.timeout = (() => v.call(AbortSignal, 300)) as typeof v;
  let h = 0; try { return await Promise.race([f(), new Promise<never>((_, n) => { h = setTimeout(() => n(new Error("bloqué sans fin")), 6000); })]); } finally { AbortSignal.timeout = v; clearTimeout(h); } };

t("A1. Fermer son compte efface aussi l'inscription, même une ancienne au même email ou téléphone ; pas celle des autres", async () => {
  const u = await B.membre(), v = await B.membre(), [{ email }] = await sql`select email from auth.users where id = ${u}`, [{ phone }] = await sql`select phone from profiles_private where id = ${u}`;
  const [a] = await inscrire(u), [b] = await inscrire(null, { email: email.toUpperCase(), status: "identity" }), [c] = await inscrire(null, { phone, status: "identity" }), [d] = await inscrire(v);
  await sql`select close_account_do(${u})`; egal([await reste(a.id), await reste(b.id), await reste(c.id), await reste(d.id)], [0, 0, 0, 1]);
});
t("A2. Ménage : justificatif remplacé et fichiers d'un compte fermé effacés ; justificatif actuel, envoi récent et photos des autres gardés", async () => {
  const u = await B.membre(), f = await B.membre(); await sql`update profiles_private set address_doc_path = ${u + "/neuf.jpg"} where id = ${u}`;
  await depot("address-docs", u + "/vieux.jpg"); await depot("address-docs", u + "/neuf.jpg"); await depot("address-docs", u + "/encours.jpg", 0); await depot("avatars", u + "/1.jpg");
  await sql`select close_account_do(${f})`; await depot("address-docs", f + "/a.jpg"); await depot("avatars", f + "/1.jpg");
  const r = await B.appel("menage", {}); egal(r.status, 200); egal(r.d.ok, true);
  egal(["address-docs/" + u + "/vieux.jpg", "address-docs/" + u + "/neuf.jpg", "address-docs/" + u + "/encours.jpg", "avatars/" + u + "/1.jpg", "address-docs/" + f + "/a.jpg", "avatars/" + f + "/1.jpg"].map((x) => B.fichiers.has(x)), [false, true, true, true, false, false]);
  await sql`delete from storage.objects where name like ${u + "%"} or name like ${f + "%"}`;
});
t("A3. La liste des fichiers à effacer n'est ouverte à aucun membre", async () => { const u = await B.membre(); egal((await B.rpc(u, "fichiers_a_effacer")).ok, false); egal((await B.rpc(null, "fichiers_a_effacer")).ok, false); });
t("A4. L'initiale et les noms : ni code, ni texte géant ; un vrai nom passe", async () => {
  const u = await B.membre({ verifie: false }), maj = (x: unknown) => B.api(u, "PATCH", `profiles?id=eq.${u}&select=id`, x).then((r) => r.ok);
  egal(await maj({ last_initial: "<img src=x onerror=alert(1)>" }), false); egal(await maj({ last_initial: "<b" }), false); egal(await maj({ first_name: "a".repeat(5000) }), false);
  egal(await maj({ first_name: "Zoé-Lou 🌸", last_initial: "É" }), true);
  const prive = (x: unknown) => B.api(u, "PATCH", `profiles_private?id=eq.${u}&select=id`, x).then((r) => r.ok);
  egal(await prive({ postal_address: "a".repeat(100000) }), false); egal(await prive({ last_name: "a".repeat(5000) }), false); egal(await prive({ postal_address: "12 rue de l'Été, 69003 Lyon" }), true);
});
t("A5. Signalements : 10 par jour, même tous en même temps ; le lendemain ça repart", async () => {
  const u = await B.membre(), cibles = await Promise.all(Array.from({ length: 25 }, () => B.membre())), refs: string[] = [];
  for (const c of cibles) { const [m] = await sql`insert into chat_messages(author, body) values (${c}, 'Bonjour à tous') returning id`; refs.push(String(m.id)); }
  const dire = (ref: string) => B.rpc(u, "member_report", { p_kind: "chat", p_ref: ref, p_reason: "Insulte" });
  const r = await Promise.all(refs.map(dire)); egal(r.filter((x) => x.ok).length, 10); assertMatch(r.find((x) => !x.ok)!.d.message, /10 signalements/);
  egal((await dire(refs[r.findIndex((x) => x.ok)])).ok, true); // déjà signalé : sans erreur
  await sql`update reports set created_at = now() - interval '25 hours' where reporter = ${u}`; egal((await dire(refs[r.findIndex((x) => !x.ok)])).ok, true);
});
t("A6. Signalement abîmé : refus en français, jamais d'erreur technique", async () => {
  const u = await B.membre(); for (const [k, ref, p] of [["chat", "abc", "Insulte"], ["chat", "9".repeat(40), "Insulte"], ["xx", "1", "Insulte"], ["chat", "1", ""], ["chat", null, null]]) { const r = await B.rpc(u, "member_report", { p_kind: k, p_ref: ref, p_reason: p }); egal([r.ok, r.d.code], [false, "P0001"]); }
});
t("A7. Mon Confia : une urgence prévient tout de suite, trente de suite ne font qu'un email, aucun message perdu", async () => {
  const u = await B.membre(), dit = (b: string) => B.rpc(u, "team_send", { p_body: b }), mails = async () => Number((await sql`select count(*) from team_msgs where member = ${u} and mail and kind = 'membre'`)[0].count);
  egal((await dit("Bonjour, une question")).ok, true); egal(await mails(), 1); egal((await dit("Je veux mourir")).ok, true); egal(await mails(), 2); // l'urgence passe même juste après un message ordinaire
  await Promise.all(Array.from({ length: 25 }, () => dit("Je veux mourir"))); egal(await mails(), 2);
  egal((await sql`select urgent, waiting from team_threads where member = ${u}`)[0], { urgent: true, waiting: true }); egal(Number((await sql`select count(*) from team_msgs where member = ${u} and kind = 'membre'`)[0].count), 27);
  egal((await sql`select 1 from team_msgs where member = ${u} and kind = 'auto' and body like '%3114%'`).length, 1);
  await sql`update team_msgs set created_at = now() - interval '11 minutes' where member = ${u}`; await dit("Je veux mourir"); egal(await mails(), 3);
  // l'équipe a répondu : une nouvelle urgence prévient aussitôt
  await sql`update team_threads set waiting = false, urgent = false where member = ${u}`; await dit("Je veux mourir"); egal(await mails(), 4);
});
const sansCompte = async () => { const u = await B.membre(); await sql`update profiles_private set stripe_account_id = null, payouts_enabled = false where id = ${u}`; return u; };
const compte = async (u: string) => (await sql`select stripe_account_id a from profiles_private where id = ${u}`)[0].a;
t("A8. Compte de versement : dix touches en même temps, un seul compte chez Stripe", async () => {
  const u = await sansCompte(); S.lenteur = 20; const r = await Promise.all(Array.from({ length: 10 }, () => B.appel("connect-onboard", {}, u))); S.lenteur = 0;
  assert(r.every((x) => x.status === 200)); egal(new Set(S.comptes).size, 1); egal(await compte(u), S.comptes[0]);
});
t("A9. Stripe muet : chaque écran répond au lieu d'attendre sans fin, et rien n'est créé en double", async () => {
  const u = await sansCompte(); S.muet = /POST .*core\/accounts$/; const r = await presse(() => B.appel("connect-onboard", {}, u)); egal(r.status, 504); assertMatch(r.d.error, /Stripe n'a pas répondu/); egal(await compte(u), null);
  S.muet = null; egal((await B.appel("connect-onboard", {}, u)).status, 200); egal(S.comptes.length, 1);
  const w = await B.membre(), a = await compte(w); S.soldes.set(a, 5000); S.muet = /POST payouts/;
  const p = await presse(() => B.appel("wallet", { action: "payout" }, w)); egal(p.status, 504); assertMatch(p.d.error, /peut-être parti/);
  S.muet = /GET balance/; egal((await presse(() => B.appel("wallet", {}, w))).status, 500); await sql`update profiles_private set stripe_account_id = null where id <> ${w}`; egal((await presse(() => B.appel("payout-due", {}))).status, 200); egal((await B.alertes("virement_rate")).length, 1); S.soldes.delete(a);
});
t("A10. Remboursement refusé par la banque : l'administrateur est prévenu une fois, avec la mission ; un remboursement réussi ne dit rien", async () => {
  const { j, pi } = await B.payee(), r = { id: "re_rate", object: "refund", status: "failed", amount: 5000, payment_intent: pi.id };
  egal(await B.webhook("charge.refund.updated", { ...r, status: "succeeded" }), 200); egal((await B.alertes("remboursement_echoue")).length, 0);
  egal(await B.webhook("refund.failed", r), 200); egal(await B.webhook("charge.refund.updated", r), 200); const a = await B.alertes("remboursement_echoue"); egal(a.length, 1); assertMatch(a[0].message, new RegExp(`50,00 € de la mission ${j} `));
  egal(await B.webhook("refund.failed", { ...r, id: "re_inconnu", payment_intent: null }), 200); egal((await B.alertes("remboursement_echoue")).length, 2);
});
