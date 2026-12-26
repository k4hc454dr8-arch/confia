// Un robot joue des missions au hasard : clics dans n'importe quel ordre et en même temps, pannes de Stripe, temps qui passe.
// À la fin, chaque centime doit être à sa place. En cas d'échec, relancer avec la graine affichée : GRAINE=123 tests/lancer.sh
import { assertEquals as egal } from "jsr:@std/assert@1.0.10";
import * as B from "./banc/banc.ts";
const { sql, S } = B;
const graine = Number(Deno.env.get("GRAINE") ?? Math.floor(Math.random() * 1e6)); let g = graine;
const hasard = () => { g = (g * 1103515245 + 12345) % 2147483648; return g / 2147483648; };
const un = <T>(l: T[]) => l[Math.floor(hasard() * l.length)];

Deno.test({ name: `Missions jouées au hasard (graine ${graine})`, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  await B.remise();
  const a = await B.membre({ admin: true }), N = Number(Deno.env.get("MISSIONS") ?? 60), l: any[] = [];
  for (let i = 0; i < N; i++) {
    const d = await B.membre(), w = await B.membre(), v = await B.membre(), debut = un([30, 2, .8, .8, .8]), cat = un(["menage", "courses"]);
    const m = await B.mission(d, { cat, debut, fin: debut + 2 }), o = await B.postuler(m, w); await B.postuler(m, v); const j = await B.accepter(o, d);
    l.push({ d, w, v, m, j, cat, s: await B.session(j, d), h: debut });
  }
  const act = (x: any, u: string, action: string, y = {}) => B.appel("job-action", { job_id: x.j, action, ...y }, u);
  const aRenvoyer: any[] = []; // quand Confia répond « erreur », Stripe renvoie son message pendant 3 jours
  const gestes: Record<string, (x: any) => Promise<unknown>> = {
    payer: async (x) => { const p: any = await B.payer(x.s); if (p && p.statut !== 200) aRenvoyer.push(p.session); }, annulerD: (x) => act(x, x.d, "cancel"), annulerI: (x) => act(x, x.w, "cancel"), absent: (x) => act(x, x.d, "absent"),
    avant: (x) => { B.fichiers.add(`proofs/${x.j}/a.jpg`); return act(x, x.w, "proof", { kind: "before", path: `${x.j}/a.jpg`, lat: 45.76, lng: 4.85 }); }, commencer: (x) => act(x, x.w, "start", un([{ lat: 45.76, lng: 4.85 }, { lat: 48, lng: 2 }, {}])),
    apres: (x) => { B.fichiers.add(`proofs/${x.j}/b.jpg`); return act(x, x.w, "proof", { kind: "after", path: `${x.j}/b.jpg`, lat: 45.76, lng: 4.85 }); }, terminer: async (x) => act(x, x.w, "submit", un([{}, { code: "0000" }, { code: (await sql`select code from job_secrets where job_id = ${x.j}`)[0].code }, { code: (await sql`select code from job_secrets where job_id = ${x.j}`)[0].code }])),
    code: async (x) => act(x, x.w, "code", { code: un([(await sql`select code from job_secrets where job_id = ${x.j}`)[0].code, "0000"]) }),
    valider: (x) => act(x, x.d, "confirm"), signaler: (x) => act(x, x.d, "report", { reason: "problème au hasard" }), travaille: (x) => act(x, x.w, "worker_report", { reason: "j'ai travaillé" }),
    trancher: async (x) => { const [z] = await sql`select id from disputes where job_id = ${x.j} order by id desc limit 1`; if (z) await B.appel("admin-decide", { dispute_id: z.id, decision: un(["pay_worker", "refund", "split"]) }, a); },
    version: (x) => B.rpc(un([x.w, x.d]), "litige_version", { p_job: x.j, p_texte: "Ma version au hasard.", p_photos: [] }),
    quinzaine: async (x) => { await sql`update disputes set limite_at = limite_at - interval '7 days', veille_at = veille_at - interval '7 days' where job_id = ${x.j} and status = 'open'`; await sql`select veille()`; },
    robot: () => B.appel("release-due", {}), temps: async (x) => { x.h -= un([.5, 1, 1, 2, 80]); await B.creneau(x.m, x.h, x.h + 2); await sql`update jobs set review_deadline = review_deadline - interval '7 hours', absence_signalee_at = absence_signalee_at - interval '3 hours', decision_at = decision_at - interval '10 minutes' where id = ${x.j}`; },
    exclure: async (x) => { if (hasard() < .15) await B.rpc(a, "compte_exclure", { p_user: un([x.w, x.d]), p_motif: "exclu au hasard" }); }, justificatif: async (x) => { if (hasard() < .15) await B.rpc(a, "review_address", { p_user: x.w, p_ok: false }); },
    adresse: (x) => B.rpc(x.d, "corriger_adresse", { p_mission: x.m, p_address: "3 rue Neuve", p_lat: 45.761, p_lng: 4.851 }),
  };
  // les gestes d'une vraie mission reviennent plus souvent que les annulations
  const poids: Record<string, number> = { annulerD: .3, annulerI: .3, absent: .5, robot: .6, temps: .7, exclure: .5, justificatif: .3, signaler: .5, travaille: .5, avant: 3, commencer: 3, apres: 3, terminer: 3, code: 2, valider: 1.5, trancher: .8, version: .6, quinzaine: 3 };
  const noms = Object.keys(gestes).flatMap((n) => Array(Math.round((poids[n] ?? 1) * 10)).fill(n)), fait = new Map<number, string[]>();
  for (let tour = 0; tour < N * 16; tour++) {
    const x = un(l), n = tour < N ? "payer" : un(noms), y = un(noms), ensemble = hasard() < .3; S.panne = hasard() < .08 ? un([/transfers/, /refunds/]) : null; S.lenteur = ensemble ? 3 : 0;
    fait.set(x.j, [...(fait.get(x.j) ?? []), ensemble ? `${n}+${y}` : n]); await Promise.all([gestes[n](x), ...(ensemble ? [gestes[y](x)] : [])]);
  }
  // Tout le monde s'arrête, Stripe remarche, le temps passe, l'équipe tranche ce qui reste
  S.panne = null; S.lenteur = 0;
  for (const s of aRenvoyer) egal(await B.webhook("checkout.session.completed", s), 200);
  for (const x of l) await B.creneau(x.m, -200, -198);
  await sql`update jobs set review_deadline = now() - interval '1 day' where review_deadline is not null`; await sql`update jobs set ended_at = now() - interval '3 days' where ended_at is not null`; await sql`update jobs set decision_at = now() - interval '1 hour' where decision is not null`;
  for (let i = 0; i < 3; i++) { await B.appel("release-due", {}); for (const z of await sql`select id from disputes where status = 'open'`) await B.appel("admin-decide", { dispute_id: z.id, decision: un(["pay_worker", "refund", "split"]) }, a); }
  await sql`select fermer_perimees()`;
  const bilan: Record<string, number> = {};
  for (const x of l) {
    const j = await B.job(x.j), pi = [...S.paiements.values()].filter((p) => p.metadata.job_id === String(x.j)), rendu = S.remboursements.filter((r) => pi.some((p) => p.id === r.payment_intent)).reduce((s, r) => s + r.amount, 0), verse = S.virements.filter((v) => v.groupe === `job_${x.j}`).reduce((s, v) => s + v.amount, 0);
    const paye = pi.reduce((s, p) => s + p.amount, 0), frais = j.cancel_fee_cents ?? 0, quoi = `mission ${x.j} (${j.status}, ${j.cancel_reason}) : ${fait.get(x.j)?.join(" > ")}`;
    const attendu = !paye ? [0, 0] : ({ released: [0, 4250], refunded: [5000, 0], split: [2500, 2125], cancelled: j.paid_at && frais ? [3500, 750] : [5000, 0] } as Record<string, number[]>)[j.status];
    egal([rendu, verse], attendu, quoi); bilan[j.status] = (bilan[j.status] ?? 0) + 1;
    egal((await sql`select 1 from disputes where job_id = ${x.j} and status = 'open'`).length, 0, "litige oublié, " + quoi);
    const [{ status }] = await sql`select status from missions where id = ${x.m}`; egal(["closed", "cancelled"].includes(status), true, `mission restée ${status}, ` + quoi);
    egal((await sql`select 1 from offers where mission_id = ${x.m} and status = 'pending'`).length, 0, "candidat oublié, " + quoi);
  }
  egal((await sql`select genre, ref from alertes where fermee_at is null and genre in ('decision_inachevee', 'versement_rate', 'remboursement_rate', 'absence_ratee', 'reouverture_ratee')`).length, 0, "alerte jamais refermée");
  console.log("bilan", JSON.stringify(bilan));
} });
