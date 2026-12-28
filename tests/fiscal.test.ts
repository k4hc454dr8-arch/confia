// Déclaration annuelle aux impôts (DAC7) : les montants, les trimestres, les comptes fermés, et qui peut lire.
import { assert, assertEquals as egal } from "jsr:@std/assert@1.0.10";
import * as B from "./banc/banc.ts";
const { sql } = B;
const t = (nom: string, fn: () => Promise<void>) => Deno.test({ name: nom, fn: async () => { await B.remise(); await fn(); }, sanitizeOps: false, sanitizeResources: false });
/** Une mission de 50,01 € déjà réglée, le jour voulu. */
async function reglee(statut: string, le: string, x: Record<string, unknown> = {}) {
  const p = await B.payee(); await sql`alter table jobs disable trigger user`;
  await sql`update jobs set ${sql({ status: statut, price_cents: 5001, fee_cents: 750, closed_at: le, transfer_id: "tr_" + p.j, refund_id: "re_" + p.j, ...x })} where id = ${p.j}`;
  await sql`alter table jobs enable trigger user`; return (await B.job(p.j)).worker as string;
}
const recap = async (a: number, qui?: string) => await B.rpc(qui ?? await B.membre({ admin: true }), "recap_fiscal", { p_annee: a });

t("F1. Payée, partagée, annulée tard : les mêmes montants que ceux envoyés par Stripe ; remboursée ou jamais versée : rien", async () => {
  const cas: [string, Record<string, unknown>, number, number][] = [["released", {}, 4251, 750], ["split", {}, 2125, 375], ["cancelled", { cancel_fee_cents: 1500 }, 750, 750]];
  for (const [s, x, net, frais] of cas) { const w = await reglee(s, "2031-05-10T10:00:00Z", x); const l = (await recap(2031)).d.find((y: any) => y.id === w); egal([l.net, l.frais, l.nombre], [net, frais, 1]); }
  for (const [s, x] of [["refunded", { transfer_id: null }], ["cancelled", { cancel_fee_cents: 0, transfer_id: null }], ["cancelled", { cancel_fee_cents: 1500, transfer_id: "aucun-compte" }]] as const) {
    const w = await reglee(s, "2031-05-10T10:00:00Z", x); egal((await recap(2031)).d.find((y: any) => y.id === w), undefined); }
});
t("F2. L'année et le trimestre sont ceux de Paris : le 31 décembre à 23 h 30 UTC, c'est déjà l'année suivante", async () => {
  const w = await reglee("released", "2032-12-31T23:30:00Z"); egal((await recap(2032)).d.find((y: any) => y.id === w), undefined);
  const l = (await recap(2033)).d.find((y: any) => y.id === w); egal(l.trimestres.map((x: any) => [x.n, x.net]), [[1, 4251], [0, 0], [0, 0], [0, 0]]);
});
t("F3. Compte fermé : les gains restent déclarables avec l'identité, effacée partout ailleurs ; sans gain, rien n'est gardé", async () => {
  const w = await reglee("released", new Date().toISOString()), sans = await B.membre();
  await sql`update profiles set first_name = 'Zoé' where id = ${w}`; await sql`update profiles_private set last_name = 'Dupont', birthdate = '1980-02-03', birth_city = 'Lyon', birth_country = 'France', postal_address = '1 rue X' where id = ${w}`;
  await sql`select close_account_do(${w})`; await sql`select close_account_do(${sans})`;
  egal((await sql`select last_name, birthdate from profiles_private where id = ${w}`)[0], { last_name: "", birthdate: null });
  const l = (await recap(new Date().getFullYear())).d.find((y: any) => y.id === w); egal([l.nom, l.prenom, l.naissance, l.ville, l.adresse, l.ferme, l.net], ["Dupont", "Zoé", "1980-02-03", "Lyon", "1 rue X", true, 4251]);
  egal((await sql`select 1 from fiscal_fermes where user_id = ${sans}`).length, 0);
});
t("F4. Seul l'administrateur voit tout ; chacun ne voit que ses gains ; la table n'est lisible par personne", async () => {
  const w = await reglee("released", "2034-03-01T10:00:00Z"), autre = await B.membre();
  for (const q of [w, null]) egal((await B.rpc(q, "recap_fiscal", { p_annee: 2034 })).ok, false);
  for (const q of [w, autre, null]) egal((await B.rpc(q, "gains_annee", { p_annee: 2034 })).ok, false);
  egal((await B.rpc(w, "mes_gains", { p_annee: 2034 })).d, { nombre: 1, net: 4251, frais: 750, trimestres: [4251, 0, 0, 0] });
  egal((await B.rpc(autre, "mes_gains", { p_annee: 2034 })).d.net, 0); egal((await B.rpc(null, "mes_gains", { p_annee: 2034 })).ok, false);
  for (const q of [w, null]) { const r = await B.api(q, "GET", "fiscal_fermes?select=*"); assert(!r.ok); }
});
