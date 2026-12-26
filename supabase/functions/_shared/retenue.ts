// Argent déjà versé dans le porte-monnaie de l'intervenant, mais contesté par le demandeur auprès de sa banque.
// On retient seulement la somme reçue pour cette mission, moins ce que Confia a déjà repris dans Stripe.
// Contestation perdue : toujours retenue, le temps de la reprendre.
// Elle se libère 75 jours après le versement (règle des 90 jours de Stripe), mais JAMAIS moins de 14 jours après avoir prévenu l'administrateur.
const JOUR = 86400;
export async function retenue(db: any, lire: (chemin: string) => Promise<any>, uid: string) {
  const { data, error } = await db.from("jobs").select("id, transfer_id, closed_at, banque, banque_at, banque_prevenu_at").eq("worker", uid).not("banque", "is", null).like("transfer_id", "tr%");
  if (error) throw error;
  const s = (d: string | null) => d ? Math.floor(Date.parse(d) / 1000) : 0, now = Math.floor(Date.now() / 1000);
  let total = 0; const liberees: { verse: number; libre: number }[] = [], retenues: { job: number; somme: number; perdue: boolean; prevenu: number; libre: number }[] = [];
  for (const j of data ?? []) {
    const verse = s(j.closed_at), prevenu = s(j.banque_prevenu_at), prevue = Math.max(verse + 75 * JOUR, (prevenu || now) + 14 * JOUR);
    const libre = j.banque === "gagnee" ? s(j.banque_at) : prevenu ? prevue : Infinity;
    if (libre <= now) { liberees.push({ verse, libre }); continue; }
    const t = await lire(`transfers/${j.transfer_id}`), somme = Math.max(0, t.amount - (t.amount_reversed ?? 0));
    if (!somme) continue;
    total += somme; retenues.push({ job: j.id, somme, perdue: j.banque === "perdue", prevenu, libre: prevue });
  }
  return { total, liberees, retenues };
}
