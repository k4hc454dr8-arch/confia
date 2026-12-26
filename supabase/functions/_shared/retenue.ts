// Argent déjà versé dans le porte-monnaie de l'intervenant, mais contesté par le demandeur auprès de sa banque.
// On retient seulement la somme reçue pour cette mission, moins ce que Confia a déjà repris dans Stripe.
// Contestation perdue : toujours retenue, le temps de la reprendre. Au bout de 75 jours elle se libère (règle des 90 jours de Stripe).
const JOUR = 86400;
export async function retenue(db: any, lire: (chemin: string) => Promise<any>, uid: string) {
  const { data, error } = await db.from("jobs").select("transfer_id, closed_at, banque, banque_at").eq("worker", uid).not("banque", "is", null).like("transfer_id", "tr%")
    .gt("closed_at", new Date(Date.now() - 120 * JOUR * 1000).toISOString());
  if (error) throw error;
  const s = (d: string | null) => d ? Math.floor(Date.parse(d) / 1000) : 0, now = Math.floor(Date.now() / 1000);
  let total = 0; const liberees: { verse: number; libre: number }[] = [];
  for (const j of data ?? []) {
    const verse = s(j.closed_at), libre = j.banque === "gagnee" ? s(j.banque_at) : verse + 75 * JOUR;
    if (libre <= now) { liberees.push({ verse, libre }); continue; }
    const t = await lire(`transfers/${j.transfer_id}`);
    total += Math.max(0, t.amount - (t.amount_reversed ?? 0));
  }
  return { total, liberees };
}
