// Argent déjà versé dans le porte-monnaie de l'intervenant, mais contesté par le demandeur auprès de sa banque.
// On retient seulement la somme reçue pour cette mission, moins ce que Confia a déjà repris dans Stripe.
// Contestation perdue : toujours retenue, le temps de la reprendre.
// La limite de 90 jours de Stripe passe avant tout. L'administrateur est prévenu dès le 45e jour ; la somme se libère au 75e.
// Si la banque répond tard, il garde 14 jours pour agir quand c'est possible, mais jamais au-delà du 85e jour (5 jours de marge en cas de panne).
const JOUR = 86400;
export const ALERTE = 45 * JOUR, LIBRE = 75 * JOUR, LIMITE = 85 * JOUR;
export async function retenue(db: any, lire: (chemin: string) => Promise<any>, uid: string) {
  const { data, error } = await db.from("jobs").select("id, transfer_id, closed_at, banque, banque_at, banque_prevenu_at").eq("worker", uid).not("banque", "is", null).like("transfer_id", "tr%");
  if (error) throw error;
  const s = (d: string | null) => d ? Math.floor(Date.parse(d) / 1000) : 0, now = Math.floor(Date.now() / 1000);
  let total = 0; const liberees: { verse: number; libre: number }[] = [], retenues: { job: number; verse: number; somme: number; perdue: boolean; prevenu: number; libre: number }[] = [];
  for (const j of data ?? []) {
    const verse = s(j.closed_at), prevenu = s(j.banque_prevenu_at), prevue = Math.min(verse + LIMITE, Math.max(verse + LIBRE, (prevenu || now) + 14 * JOUR));
    const libre = j.banque === "gagnee" ? s(j.banque_at) : prevenu ? prevue : verse + LIMITE;
    if (libre <= now) { liberees.push({ verse, libre }); continue; }
    const t = await lire(`transfers/${j.transfer_id}`), somme = Math.max(0, t.amount - (t.amount_reversed ?? 0));
    if (!somme) continue;
    total += somme; retenues.push({ job: j.id, verse, somme, perdue: j.banque === "perdue", prevenu, libre: prevue });
  }
  return { total, liberees, retenues };
}
