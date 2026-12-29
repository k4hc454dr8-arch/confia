// Confia — application web (fonctionne sur iPhone et Android, installable sur l'écran d'accueil)
{
const cfg = window.CONFIA || {};
let viaLink = /access_token/.test(location.hash); // arrivée par le lien reçu par email
// Un serveur qui ne répond pas ne bloque jamais l'écran. Plus long pour les photos et les documents.
const fetchLimite = (u, o = {}) => fetch(u, { ...o, signal: o.signal ?? AbortSignal.timeout?.(/\/(storage|functions)\//.test(String(u?.url ?? u)) ? 90000 : 25000) });
const sb = supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { global: { fetch: fetchLimite } });

// ───────── Outils ─────────
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const eur = c => (c / 100).toLocaleString('fr-FR', {style:'currency', currency:'EUR'}).replace(',00', '');
const COM = 15; // commission en %, payée sur le prix du demandeur
// Ce que reçoit l'intervenant (prix moins commission) ; même arrondi que le serveur
const net = c => c - Math.round(c * COM / 100);
// L'inverse : prix à demander au demandeur pour que l'intervenant reçoive exactement n
const gross = n => { let g = Math.round(n * 100 / (100 - COM)); while (net(g) < n) g++; while (net(g) > n) g--; return g; };
// Types de missions, regroupés. photo = validation par photos avant/après, sinon par code.
// [nom, sous-catégories, dessin de l'icône]. Une clé ajoutée ici doit aussi l'être dans la base (missions_category_check, photo_category).
const GROUPS = [
  ['Maison', [['menage','Ménage'], ['grand_menage','Grand ménage / fin de chantier'], ['vitres','Vitres'], ['repassage','Repassage / linge'], ['repas','Préparation de repas'], ['courses','Courses'], ['rangement','Rangement et tri'], ['absence','Plantes et courrier pendant une absence']], 'maison'],
  ['Travaux', [['bricolage','Petit bricolage'], ['peinture','Peinture'], ['montage','Montage de meubles'], ['pose','Étagères, rideaux, cadres'], ['reparation','Petites réparations']], 'travaux'],
  ['Jardin et extérieur', [['jardin','Jardinage'], ['tonte','Tonte'], ['haies','Taille de haies'], ['feuilles','Ramassage de feuilles'], ['terrasse','Nettoyage de terrasse'], ['lavage_auto','Lavage de voiture']], 'jardin'],
  ['Déménagement et transport', [['demenagement','Aide au déménagement'], ['porter','Porter un meuble lourd'], ['livraison','Livraison d\'un objet'], ['dechetterie','Aller à la déchetterie']], 'camion'],
  ['Accompagnement', [['compagnie','Tenir compagnie'], ['rdv','Aller à un rendez-vous'], ['sortie','Balade / sortie'], ['lecture','Lecture et jeux'], ['visite','Visite régulière']], 'coeur'],
  ['Animaux', [['chien','Promenade de chien'], ['garde_animaux','Garde à domicile'], ['nourrir','Visite pour nourrir']], 'patte'],
  ['Numérique', [['info','Téléphone et tablette'], ['ordinateur','Ordinateur'], ['internet','Box internet et télé'], ['demarches','Démarches en ligne']], 'tel'],
  ['Cours et papiers', [['cours','Soutien scolaire'], ['administratif','Papiers et dossiers']], 'livre'],
  ['Autre besoin', [['autre','Autre besoin']], 'points'],
];
const ico = n => `<img class="i3" src="i3/${n}.webp" alt="" width="64" height="64">`; // objets en 3D
const CATS = Object.fromEntries(GROUPS.flatMap(g => g[1]));
Object.assign(CATS, { travaux: 'Travaux', animaux: 'Animaux' }); // anciennes clés
const OLD = { Travaux: ['travaux'], Animaux: ['animaux'] };
const PHOTO_CATS = ['menage','repassage','grand_menage','vitres','rangement','absence','travaux','bricolage','peinture','montage','pose','reparation','jardin','tonte','haies','feuilles','terrasse','lavage_auto','demenagement','porter','dechetterie','garde_animaux','nourrir'];
const byPhoto = c => PHOTO_CATS.includes(c);
const ini = p => ([...(p?.first_name || '?')][0] + (p?.last_initial || '').slice(0, 3)).toUpperCase();
// Fiche d'une personne (photo, avis, réponses au questionnaire) : visible par ceux qui vont travailler avec elle
const FICHES = [];
const pts = n => `⭐ ${(n || 0).toLocaleString('fr-FR')} pts`;
const starTxt = p => (p?.rating_count ? `★ ${String(p.rating).replace('.', ',')} (${p.rating_count} avis)` : 'Nouveau · pas encore noté') + (p?.score ? ` · ${pts(p.score)}` : '');
// Après un litige : ce que chacun reçoit vraiment
const CARTE = 'sur la carte utilisée pour payer, en général sous 5 à 10 jours';
const verdict = (j, worker) => {
  if (j.status !== 'refunded' && j.status !== 'split') return '';
  const half = Math.floor(j.price_cents / 2), own = half - Math.round(half * .15);
  return `<div class="ask"><b>Décision de l'équipe Confia</b><br>${j.status === 'refunded' ? (worker ? 'Le demandeur a été remboursé. Vous ne recevez rien pour cette mission.' : `Vous êtes remboursé de <b>${eur(j.price_cents)}</b> ${CARTE}.`)
    : worker ? `Montant partagé en deux : <b>${eur(own)}</b> ajoutés à votre porte-monnaie.` : `Montant partagé en deux : <b>${eur(half)}</b> vous sont remboursés ${CARTE}.`}</div>`;
};
const rateBtn = (j, p) => !(['released','split','refunded'].includes(j.status) || (j.cancel_reason === 'no_show' && j.requester === S.session?.user.id)) ? '' : S.myReviews?.[j.id] ? `<p class="tiny">Vous avez noté ${nm(p)} : ${'★'.repeat(S.myReviews[j.id])}</p>` : `<button class="btn alt" data-a="review" data-x="${j.id}" data-k="${nm(p)}">Noter ${nm(p)}</button>`;
const ficheLink = p => { FICHES.push(p); return `<button class="tiny" style="all:unset;color:var(--mint-d,#0a7);font-size:13px;cursor:pointer;display:block;margin-top:2px" data-a="fiche" data-x="${FICHES.length - 1}">Voir sa fiche ›</button>`; };
const av = (p, cls = 'av') => p?.avatar_url ? `<img class="${cls}" src="${esc(p.avatar_url)}" alt="" loading="lazy">` : `<span class="${cls}">${esc(ini(p))}</span>`;
const nm = p => `${esc(p?.first_name || 'Utilisateur')} ${esc(p?.last_initial || '')}.`;
const dt = d => new Date(d).toLocaleString('fr-FR', {weekday:'short', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit'});
const hm = d => new Date(d).toLocaleTimeString('fr-FR', {hour:'2-digit', minute:'2-digit'});
const slot = m => `${dt(m.slot_start)} – ${hm(m.slot_end)}`;
// Pourquoi une mission a été annulée, vu de chaque côté
const POURQUOI = {
  demandeur: { intervenant_exclu: "L'intervenant n'est plus sur Confia. Ne lui ouvrez pas.", justificatif_refuse: "Le justificatif de l'intervenant n'est plus valable.", demandeur_exclu: "Annulée par l'équipe Confia.", non_paye: "Annulée : vous n'avez pas payé à temps." },
  intervenant: { intervenant_exclu: "Annulée par l'équipe Confia.", justificatif_refuse: "Annulée : votre justificatif de domicile a été refusé. Aucun carton.", demandeur_exclu: "Annulée par l'équipe Confia. Ne vous déplacez pas. Aucun carton.", non_paye: "Le demandeur n'a pas payé à temps. Ne vous déplacez pas." },
};
// Absence signalée : 2 h pour répondre, et jamais avant la fin du créneau
const finAbsence = j => Math.max(Date.parse(j.absence_signalee_at) + 2 * 3600000, Date.parse(j.missions.slot_end));
// Ce que le demandeur peut faire tant que l'intervenant n'a pas commencé
const avantDebut = j => {
  if (!['awaiting_payment','paid'].includes(j.status) || j.started_at || over(j)) return '';
  const debut = Date.parse(j.missions.slot_start), now = Date.now(), paye = j.status === 'paid';
  if (paye && j.before_path) return `<p class="tiny">${nm(j.worker_p)} est sur place : la première photo est envoyée.</p>`;
  if (paye && j.absence_signalee_at) return `<div class="ask"><b>Absence signalée à ${hm(j.absence_signalee_at)}</b><p class="tiny">${nm(j.worker_p)} est prévenu. Sans réponse de sa part, vous êtes remboursé en totalité vers ${hm(finAbsence(j))}.</p></div>`;
  if (paye && now >= debut) return now < debut + 15 * 60000 ? `<p class="tiny">${nm(j.worker_p)} n'a pas encore signalé son arrivée. Si personne ne vient, un bouton apparaîtra ici à ${hm(debut + 15 * 60000)}.</p>`
    : `<button class="btn red" data-a="absent" data-x="${j.id}">L'intervenant n'est pas venu</button><p class="tiny">Vous serez remboursé en totalité.</p>`;
  return `<button class="btn alt" data-a="cancelJob" data-x="${j.id}" data-k="requester" data-late="${paye && debut - now < 24 * 3600000 ? 1 : ''}">Annuler la mission</button><button class="btn alt" data-a="adresse" data-x="${j.mission_id}" data-k="${esc(j.missions.city)}">Corriger l'adresse</button>`;
};
const peutSignaler = j => !!(j.started_at || j.before_path) || Date.now() >= Date.parse(j.missions.slot_start);
const over = j => Date.now() > Date.parse(j.missions.slot_end);
const codeOuvert = j => Date.now() <= Date.parse(j.missions.slot_end) + 2 * 3600000; // le code reste valable 2 h après le créneau
const left = d => { const ms = Date.parse(d) - Date.now(); if (ms <= 0) return 'délai dépassé'; const h = Math.floor(ms/3600000), mn = Math.floor(ms%3600000/60000); return `${h} h ${String(mn).padStart(2,'0')}`; };
let tt; const toast = (m, ms = 3500) => { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), ms); };
const val = id => ($('#' + id)?.value || '').trim();
// Message écrit pour les membres (P0001), sinon une phrase claire : jamais de texte technique en anglais
const msgErr = (e, repli = 'Connexion difficile, veuillez réessayer.') => e?.code === 'P0001' ? e.message : repli;
const err = (id, m) => { const e = $('#' + id); if (e) e.textContent = m; };

// Appel d'une fonction serveur, avec le message d'erreur lisible
async function fn(name, body = {}) {
  let { data, error } = await sb.functions.invoke(name, { body });
  // connexion refusée par le serveur : on la renouvelle, sinon on redemande le mot de passe
  if (S.session && error?.context?.status === 401) {
    const { data: r } = await sb.auth.refreshSession();
    if (r?.session) ({ data, error } = await sb.functions.invoke(name, { body }));
    if (error?.context?.status === 401) {
      await sb.auth.signOut({ scope: 'local' }).catch(() => {});
      await loadMe(); location.hash = '#connexion';
      throw new Error('Votre connexion a expiré. Reconnectez-vous, puis recommencez.');
    }
  }
  if (error) {
    let msg = 'Erreur, veuillez réessayer.';
    try { msg = (await error.context.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  return data;
}
const pos = () => new Promise(r => {
  if (!navigator.geolocation) return r({});
  navigator.geolocation.getCurrentPosition(p => r({lat: p.coords.latitude, lng: p.coords.longitude}), () => r({}), {timeout: 8000, enableHighAccuracy: true});
});

// ───────── Questionnaire facultatif ─────────
const QUIZ = [
  ['Quelles missions voulez-vous faire ?', ['Ménage','Repassage','Repas','Courses','Bricolage','Peinture','Montage de meubles','Déménagement','Jardinage','Compagnie','Sorties / balades','Accompagnement aux rendez-vous',"Garde d'animaux",'Informatique','Papiers / démarches','Cours / soutien scolaire']],
  ['Votre expérience dans ces domaines ?', ["Moins d'un an",'1 à 3 ans','Plus de 5 ans',"C'était mon métier",'Formation pro','Pour ma famille et mes proches']],
  ['Des travaux que vous avez déjà faits ?', ["Peinture d'un appartement",'Pose de parquet','Montage de meubles',"Entretien d'un jardin",'Aide à un déménagement','Petite plomberie']],
  ['Comment êtes-vous avec les gens ?', ['Patient','Ponctuel','Discret','Souriant',"À l'écoute","J'explique bien"]],
  ["L'habitude des personnes âgées ou fragiles ?", ['Oui, en famille','Oui, aide à domicile','Bénévolat','Pas encore']],
  ['Votre matériel ?', ['Perceuse','Escabeau','Outils de jardin','Véhicule','Permis B','Aucun']],
  ['Vos disponibilités ?', ['Semaine en journée','Soirs','Week-ends','Vacances scolaires','Dépannages urgents']],
  ['Une phrase pour vous présenter', ['Bricoleur depuis toujours',"J'aime rendre service",'Sérieux et soigneux','Retraité actif','Étudiant motivé']],
];
// Questions pour les demandeurs (clés r0, r1…) ; celles du dessus sont pour les intervenants (clés 0, 1…)
const QUIZ_R = [
  ['Quels services recherchez-vous ?', ['Ménage','Repassage','Repas','Courses','Bricolage','Peinture','Montage de meubles','Déménagement','Jardinage','Compagnie','Sorties / balades','Accompagnement aux rendez-vous',"Garde d'animaux",'Informatique','Papiers / démarches','Cours / soutien scolaire']],
  ['À quelle fréquence ?', ['Une seule fois','Chaque semaine','Chaque mois','Selon les besoins']],
  ['Votre logement ?', ['Appartement','Maison','Avec jardin','Étage sans ascenseur','Stationnement facile','Stationnement difficile']],
  ['Des animaux chez vous ?', ['Chien','Chat','Autre animal','Aucun']],
  ['Ce qui compte le plus pour vous ?', ['Ponctualité','Discrétion','Travail soigné','Bon contact','Rapidité','Patience']],
  ['Une phrase pour vous présenter', ['Famille avec enfants','Personne âgée','Actif pressé','Personne à mobilité réduite','Propriétaire']],
];
const ROLES = { r: 'Je cherche de l\'aide (demandeur)', w: 'Je propose mes services (intervenant)', rw: 'Les deux' };
// Liste des questions selon le rôle choisi
const qList = q => { const role = (q || {}).role || 'w';
  const W = QUIZ.map(([t, ch], i) => ({ key: String(i), t, ch })), R = QUIZ_R.map(([t, ch], i) => ({ key: 'r' + i, t, ch }));
  return role === 'r' ? R : role === 'rw' ? [...R, ...W] : W; };
const answered = (q, key) => { const a = (q || {})[key]; return !!(a && ((a.c || []).length || (a.t || '').trim())); };
const nAns = q => qList(q).filter(x => answered(q, x.key)).length;
const nTot = q => qList(q).length;
// Profil : identité vérifiée 50 % + adresse et justificatif 20 % (= 70 % à la fin de l'inscription) + questionnaire 30 %
const pct = p => (p?.id_verified ? 50 : 0) + (p?.address_ok || p?._addrPending ? 20 : 0) + Math.round(nAns(p?.quiz) * 30 / nTot(p?.quiz));

// ───────── Présentation rédigée à partir du questionnaire (fiche publique) ─────────
// Chaque réponse cochée devient un morceau de phrase, sans accord masculin/féminin ; les réponses libres sont reprises telles quelles.
const bioList = a => a.length < 2 ? (a[0] || '') : a.slice(0, -1).join(', ') + ' et ' + a[a.length - 1];
const low = s => s.charAt(0).toLowerCase() + s.slice(1);
const BIO_JOBS = { 'Ménage': 'le ménage', 'Repassage': 'le repassage', 'Repas': 'la préparation des repas', 'Courses': 'les courses', 'Bricolage': 'le bricolage', 'Peinture': 'la peinture', 'Montage de meubles': 'le montage de meubles', 'Déménagement': 'les déménagements', 'Jardinage': 'le jardinage', 'Compagnie': 'la compagnie', 'Sorties / balades': 'les sorties et balades', 'Accompagnement aux rendez-vous': "l'accompagnement aux rendez-vous", "Garde d'animaux": "la garde d'animaux", 'Informatique': "l'informatique", 'Papiers / démarches': 'les papiers et démarches', 'Cours / soutien scolaire': 'le soutien scolaire' };
// clé de question → [début de phrase, { réponse : morceau }]
const BIO_W = [
  ['7', '', { 'Bricoleur depuis toujours': 'je bricole depuis toujours', "J'aime rendre service": "j'aime rendre service", 'Sérieux et soigneux': 'je travaille avec sérieux et soin', 'Retraité actif': "je profite d'une retraite active", 'Étudiant motivé': 'je fais des études et je ne manque pas de motivation' }],
  ['0', 'je peux vous aider pour ', BIO_JOBS],
  ['1', '', { "Moins d'un an": "j'ai moins d'un an d'expérience", '1 à 3 ans': "j'ai 1 à 3 ans d'expérience", 'Plus de 5 ans': "j'ai plus de 5 ans d'expérience", "C'était mon métier": "c'était mon métier", 'Formation pro': "j'ai suivi une formation professionnelle", 'Pour ma famille et mes proches': "j'aide régulièrement ma famille et mes proches" }],
  ['2', "j'ai déjà réalisé ", { "Peinture d'un appartement": "la peinture d'un appartement", 'Pose de parquet': 'la pose de parquet', 'Montage de meubles': 'le montage de meubles', "Entretien d'un jardin": "l'entretien d'un jardin", 'Aide à un déménagement': 'un déménagement', 'Petite plomberie': 'de la petite plomberie' }],
  ['3', 'mes points forts : ', { 'Patient': 'la patience', 'Ponctuel': 'la ponctualité', 'Discret': 'la discrétion', 'Souriant': 'le sourire', "À l'écoute": "l'écoute", "J'explique bien": 'des explications claires' }],
  ['4', '', { 'Oui, en famille': "j'ai accompagné des personnes âgées ou fragiles en famille", 'Oui, aide à domicile': "j'ai accompagné des personnes âgées ou fragiles comme aide à domicile", 'Bénévolat': "j'ai accompagné des personnes âgées ou fragiles en tant que bénévole", 'Pas encore': "je n'ai pas encore accompagné de personnes âgées ou fragiles" }],
  ['5', "j'ai ", { 'Perceuse': 'une perceuse', 'Escabeau': 'un escabeau', 'Outils de jardin': 'des outils de jardin', 'Véhicule': 'un véhicule', 'Permis B': 'le permis B', 'Aucun': "je n'ai pas de matériel" }],
  ['6', 'mes disponibilités : ', { 'Semaine en journée': 'la semaine en journée', 'Soirs': 'le soir', 'Week-ends': 'le week-end', 'Vacances scolaires': 'les vacances scolaires', 'Dépannages urgents': 'les dépannages urgents' }],
];
const BIO_R = [
  ['r5', '', { 'Famille avec enfants': 'nous sommes une famille avec enfants', 'Personne âgée': "je suis une personne âgée", 'Actif pressé': "j'ai un emploi du temps chargé", 'Personne à mobilité réduite': 'je suis une personne à mobilité réduite', 'Propriétaire': 'je suis propriétaire' }],
  ['r0', "je cherche de l'aide pour ", BIO_JOBS],
  ['r1', "j'en ai besoin ", { 'Une seule fois': 'une seule fois', 'Chaque semaine': 'chaque semaine', 'Chaque mois': 'chaque mois', 'Selon les besoins': 'selon les moments' }],
  ['r2', 'mon logement : ', { 'Appartement': 'un appartement', 'Maison': 'une maison', 'Avec jardin': 'un jardin', 'Étage sans ascenseur': 'un étage sans ascenseur', 'Stationnement facile': 'un stationnement facile', 'Stationnement difficile': 'un stationnement difficile' }],
  ['r3', 'chez moi, il y a ', { 'Chien': 'un chien', 'Chat': 'un chat', 'Autre animal': 'un autre animal', 'Aucun': "je n'ai pas d'animaux" }],
  ['r4', 'ce qui compte le plus pour moi : ', { 'Ponctualité': 'la ponctualité', 'Discrétion': 'la discrétion', 'Travail soigné': 'le travail soigné', 'Bon contact': 'le bon contact', 'Rapidité': 'la rapidité', 'Patience': 'la patience' }],
];
const phrase = s => { s = s.trim(); return s ? s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?…]$/.test(s) ? '' : '.') : ''; };
const bioText = (quiz, plan) => plan.map(([key, start, map]) => {
  const a = (quiz || {})[key] || {}, free = phrase(a.t || '');
  let c = a.c || [];
  if (c.length > 1) c = c.filter(x => x !== 'Aucun' && x !== 'Pas encore');
  // « Aucun » est déjà une phrase complète
  const s = !c.length ? '' : c[0] === 'Aucun' ? map['Aucun'] : key === '4' && c.length > 1
    ? "j'ai accompagné des personnes âgées ou fragiles " + bioList(c.map(x => (map[x] || low(x)).replace("j'ai accompagné des personnes âgées ou fragiles ", '')))
    : start + bioList(c.map(x => map[x] || low(x)));
  return [phrase(s), free].filter(Boolean).join(' ');
}).filter(Boolean).join(' ');
const bio = quiz => [bioText(quiz, BIO_W), bioText(quiz, BIO_R)].filter(Boolean).map(t => `<p style="margin:8px 0 0;line-height:1.6;overflow-wrap:anywhere">${esc(t)}</p>`).join('');

// ───────── État ─────────
const S = { session: null, me: null, priv: null, filter: 'all', sheet: null };
const isVerified = () => !!(S.session && S.priv?.phone && S.priv?.birthdate && S.priv?.postal_address && (S.priv?.address_status === 'ok' || (S.priv?.address_status === 'pending' && !S.priv?.address_refused)) && !S.me?.excluded && S.me?.id_verified);
const canWork = () => isVerified() && S.priv?.payouts_enabled && S.priv?.location_consent_at;

async function loadMe() {
  S.session = (await sb.auth.getSession()).data.session;
  if (!S.session) { S.me = S.priv = null; return; }
  const uid = S.session.user.id;
  const [a, b, c] = await Promise.all([
    sb.rpc('mon_profil').single(),
    sb.from('profiles_private').select('*').eq('id', uid).single(),
    sb.from('community_profiles').select('*').eq('user_id', uid).maybeSingle(),
  ]);
  S.me = a.data; S.priv = b.data; S.com = c.data;
  if (S.me) S.me._addrPending = S.priv?.address_status === 'pending';
  claimRef();
}

// Invitations : le code du lien est gardé sur le téléphone jusqu'à ce que le compte soit vérifié
const REF = 'confia_ref';
try { const q = new URLSearchParams(location.search), r = q.get('ref'); if (r) { localStorage.setItem(REF, r.slice(0, 20)); history.replaceState(null, '', location.pathname + location.hash); } } catch {}
async function claimRef() {
  let r; try { r = localStorage.getItem(REF); } catch {}
  if (!r || !isVerified()) return;
  const { data } = await sb.rpc('claim_invite', { p_code: r });
  if (data && data !== 'attente') try { localStorage.removeItem(REF); } catch {}
}
async function loadInvite() { if (!S.invite) S.invite = (await sb.rpc('my_invite')).data; return S.invite; }

// ───────── Écrans ─────────
const V = {};

// Accord de partage de position (obligatoire pour proposer ses services)
const consentBox = () => `<div class="lock"><h3>📍 Partage de position en direct</h3>
  <p class="mut">Pour rassurer les demandeurs, votre position est partagée avec eux <b>de 10 minutes avant le début jusqu'à la fin de chaque mission</b>, et uniquement à ce moment-là. Sans cet accord, vous ne pouvez pas proposer vos services.</p>
  <button class="btn" data-a="consentLoc">J'accepte le partage de position</button></div>`;

// Tout ce qui attend la personne, ou vient de changer, affiché dès l'accueil. `agir` : elle a quelque chose à faire (compté dans la pastille de « Suivi »).
async function aFaire() {
  if (!S.session) { S.todo = 0; S.sig = ''; return []; }
  const uid = S.session.user.id, now = Date.now(), P = 'first_name,last_initial';
  const [js, ms] = await Promise.all([
    sb.from('jobs').select(`id, status, worker, started_at, missions(title, slot_start, slot_end), worker_p:profiles!jobs_worker_fkey(${P}), req_p:profiles!jobs_requester_fkey(${P})`)
      .or(`worker.eq.${uid},requester.eq.${uid}`).in('status', ['awaiting_payment', 'paid', 'in_review', 'disputed']).order('id', { ascending: false }),
    sb.from('missions').select(`id, title, offers(id, status, w:profiles!offers_worker_fkey(${P}))`).eq('requester', uid).eq('status', 'open').order('id', { ascending: false }),
  ]);
  if (js.error || ms.error) throw js.error || ms.error;
  const l = [], add = (agir, h, t, d) => l.push({ agir, h, t, d });
  for (const m of ms.data) {
    const o = m.offers.filter(x => x.status === 'pending');
    if (o.length) add(1, 'suivi', o.length > 1 ? `${o.length} candidatures à lire` : `${nm(o[0].w)} veut faire votre mission`, `« ${esc(m.title)} » : acceptez ou refusez. →`);
  }
  for (const j of js.data) {
    const t = `« ${esc(j.missions.title)} »`, moi = j.worker === uid, debut = Date.parse(j.missions.slot_start), fin = Date.parse(j.missions.slot_end);
    if (j.status === 'disputed') add(1, `litige-${j.id}`, 'Un litige est ouvert', `${t} : donnez votre version. →`);
    else if (moi) {
      if (j.status === 'awaiting_payment' && debut > now) add(0, 'suivi', 'Votre candidature est acceptée', `${t} : attendez le paiement avant de vous déplacer. →`);
      if (j.status === 'paid') add(0, `travail-${j.id}`, j.started_at ? 'Mission en cours' : 'Mission confirmée', `${t}, ${slot(j.missions)}. →`);
    } else if (j.status === 'awaiting_payment' && debut > now) add(1, 'suivi', `Payez pour confirmer ${nm(j.worker_p)}`, `${t} : la mission est acceptée, il reste à payer. →`);
    else if (j.status === 'in_review' || (j.status === 'paid' && now > fin)) add(1, 'suivi', 'Une mission attend votre réponse', `${t} : validez, ou signalez un problème. →`);
    else if (j.status === 'paid') add(0, `encours-${j.id}`, j.started_at ? 'Mission en cours' : `Mission confirmée avec ${nm(j.worker_p)}`, `${t}, ${slot(j.missions)}. →`);
  }
  l.sort((a, b) => b.agir - a.agir);
  S.todo = l.filter(x => x.agir).length; S.sig = JSON.stringify(l); pastille();
  return l;
}
const pastille = () => { const a = document.querySelector('#nav a[href="#suivi"]'); if (!a) return; a.querySelector('.pastille')?.remove(); if (S.todo) a.insertAdjacentHTML('beforeend', `<span class="pastille" aria-label="${S.todo} à faire">${S.todo}</span>`); };
// Quelque chose a changé (candidature, paiement…) pendant que l'appli est ouverte : l'accueil et le suivi se mettent à jour tout seuls
async function guetter() {
  if (!S.session || document.hidden) return;
  const avant = S.sig; try { await aFaire(); } catch { return; }
  if (avant !== undefined && avant !== S.sig && ['accueil', 'suivi'].includes(route().name) && !$('#sheet').innerHTML) render();
}
setInterval(guetter, 30000);
document.addEventListener('visibilitychange', guetter);

const need = (what = 'agir') => `<div class="lock"><h3>${S.session ? 'Terminez votre vérification' : 'Inscription obligatoire'}</h3>
  <p class="mut">Vous pouvez tout regarder en visiteur. Pour ${what}, votre identité doit être vérifiée : email, mobile, pièce d'identité avec selfie, justificatif de domicile.</p>
  <a class="btn" href="#inscription">${S.session ? 'Continuer ma vérification' : 'Créer mon compte vérifié'}</a>${S.session ? '' : '<a class="btn alt" href="#connexion">Se connecter</a>'}</div>`;


const missionList = list => `<div class="chips">${[['all','Toutes'], ...GROUPS.map(g => [g[0], g[0]])].map(([k, l]) => `<button class="chip ${S.filter === k ? 'on' : ''}" data-a="filter" data-x="${k}">${l}</button>`).join('')}</div>
  ${(list || []).map(m => { const pourMoi = m.wanted_worker === S.session?.user.id && Date.parse(m.wanted_until) > Date.now();
    return `<a class="m" href="#mission-${m.id}">${av(m.req)}<span class="t">
    <span class="mt">${pourMoi ? '🤝 ' : ''}${esc(m.title)}</span>
    <span class="tiny">${pourMoi ? '<b class="resa-t">Réservée pour vous</b> · ' : ''}${esc(m.city)} · ${slotCourt(m)}${pourMoi ? '' : ' · ' + starTxt(m.req)}</span></span><span class="p">${eur(m.requester === S.session?.user.id ? m.price_cents : net(m.price_cents))}</span></a>`; }).join('')
    || '<p class="mut" style="padding:20px 0">Aucune mission pour le moment. Publiez la première !</p>'}`;

// Accueil d'une personne connectée : de grosses icônes, une action par case
V.accueil = async () => {
  if (!S.session) return V.missions();
  const [liste, notif, news, tm] = await Promise.all([aFaire(), notifCoupee(), S.com?.joined ? sb.rpc('community_badge').then(r => r.data || 0) : 0, loadTeam()]);
  S.cNews = news; // la bulle affiche ce compteur
  loadInvite().catch(() => {}); // prêt avant l'appui sur « Partager »
  const tiles = [
    ['publier', 'Demander de l\'aide', 'Ménage, courses, travaux…', 'plus'],
    ['missions', 'Trouver une mission', 'Gagner de l\'argent', 'loupe'],
    ['suivi', 'Mes missions', 'En cours et terminées', 'liste'],
    ['argent', 'Mon porte-monnaie', 'Mon argent, mes virements', 'monnaie'],
    ['profil', 'Mon profil', `Complété à ${pct(S.me)} %`, 'profil'],
    ['aide', 'Comment ça marche', 'Prix, règles, annulation', 'aide'],
  ];
  return `<h2>Bonjour${S.me?.first_name ? ' ' + esc(S.me.first_name) : ''}</h2>
  ${liste.slice(0, 4).map(x => `<a class="alert" href="#${x.h}"><b>${x.t}</b><span>${x.d}</span></a>`).join('')}
  ${liste.length > 4 ? `<a class="alert" href="#suivi"><b>Et ${liste.length - 4} de plus</b><span>Voir toutes mes missions. →</span></a>` : ''}
  ${notif ? '<a class="alert" href="#notifs"><b>🔔 Notifications coupées sur ce téléphone</b><span>Activez-les pour être prévenu tout de suite. →</span></a>' : ''}
  ${!isVerified() ? `<a class="alert" href="#inscription"><b>Terminez votre inscription</b><span>Pour publier une demande ou postuler. →</span></a>` : ''}
  ${tm.team && tm.waiting ? `<a class="alert" href="#equipe"><b>✨ ${tm.waiting} personne${tm.waiting > 1 ? 's attendent' : ' attend'} votre réponse</b><span>Mon Confia, messages reçus. →</span></a>` : ''}
  <div class="tiles">${tiles.map(([h, t, d, p]) => `<a class="tile t-${h}" href="#${h}">${ico(p)}<b>${t}</b><span>${d}</span></a>`).join('')}</div>
  ${tm.mine ? '<a class="alert" href="#mon"><b>✨ L\'équipe Confia vous a répondu</b><span>Lire la réponse. →</span></a>' : ''}
`;
};

V.missions = async () => {
  let q = sb.from('missions').select('*, req:profiles!missions_requester_fkey(id,first_name,last_initial,avatar_url,id_verified,address_ok,rating,rating_count,score,missions_done,quiz)')
    .eq('status', 'open').gt('slot_start', new Date().toISOString()).order('slot_start').limit(100);
  const grp = GROUPS.find(g => g[0] === S.filter); if (grp) q = q.in('category', [...grp[1].map(c => c[0]), ...(OLD[grp[0]] || [])]);
  const { data: list, error } = await q;
  if (error) throw error; // ne pas dire « aucune mission » quand c'est une panne
  // même jour : les demandeurs qui ont le plus de points d'abord
  const jour = m => new Date(m.slot_start).toLocaleDateString('sv');
  (list || []).sort((a, b) => jour(a).localeCompare(jour(b)) || (b.req?.score || 0) - (a.req?.score || 0));
  return S.session ? `<h2>Missions disponibles</h2>${missionList(list)}` : `${`<div class="visit"><span><b>Mode visiteur</b> · Inscrivez-vous pour accéder à toutes les fonctionnalités et réserver le meilleur prestataire près de chez vous.</span><a href="#inscription">S'inscrire</a></div>`}
  <section class="hero"><h1>L'aide du quotidien, par des personnes vérifiées près de chez vous.</h1>
  <p>Ménage, courses, petits travaux, compagnie… Décrivez votre besoin en 2 minutes. Vous ne payez qu'une fois le travail validé.</p>
  <div class="cta"><a class="btn" href="#publier">Publier un besoin</a><button class="btn alt" data-a="toList">Voir les missions</button></div>
  <div class="trust"><div><b>Profils vérifiés</b>Pièce d'identité, selfie et domicile contrôlés</div><div><b>Vous payez après</b>L'argent reste bloqué jusqu'à votre accord</div><div><b>Jamais seul</b>Un souci ? On tranche avec photos, code et GPS</div></div>
  <p class="pro">Vous avez du temps libre ? Rendez service près de chez vous, <b>contre rémunération</b>. <a href="#inscription">Devenir intervenant →</a></p><p class="pro">💬 <a href="#communaute">Voir le chat de la communauté →</a></p></section>
  <span id="missions-liste"></span>
  ${missionList(list)}`;
};

// Candidature sans réponse : message d'attente, relance (2 h après l'envoi, puis une par jour) et retrait
const nudgeAt = o => o.nudged_at ? Date.parse(o.nudged_at) + 24 * 3600000 : Date.parse(o.created_at) + 2 * 3600000;
const waitBox = o => { const at = nudgeAt(o), can = Date.now() >= at, on = 'nudged_at' in o; // sans cette colonne, la relance n'est pas encore installée sur le serveur
  return `<span class="badge">✓ Candidature envoyée</span>
  ${o.missions ? `<h3 style="margin-top:8px">${esc(o.missions.title)}</h3><p class="tiny">${slot(o.missions)}</p>` : ''}
  <p style="margin:8px 0 0"><b>Attendez la réponse du demandeur.</b><br>Vous n'avez rien à faire. Si vous êtes accepté, vous recevrez un email.</p>
  <p class="tiny">Vous recevez : <b>${eur(net(o.price_cents))}</b>${o.nudged_at ? ` · relancé le ${dt(o.nudged_at)}` : ''}</p>
  <div class="${on ? 'row2' : ''}" style="margin-top:10px">${on ? `<button class="btn" data-a="nudge" data-x="${o.id}" ${can ? '' : 'disabled'}>Relancer</button>` : ''}<button class="btn alt" data-a="withdraw" data-x="${o.id}">Retirer</button></div>
  ${can || !on ? '' : `<p class="tiny" style="margin:8px 0 0">Relance possible ${new Date(at).toDateString() === new Date().toDateString() ? 'à ' + hm(at) : 'le ' + dt(at)}.</p>`}`; };

V.mission = async id => {
  const { data: m } = await sb.from('missions').select('*, req:profiles!missions_requester_fkey(id,first_name,last_initial,avatar_url,id_verified,address_ok,rating,rating_count,score,missions_done,quiz)').eq('id', id).single();
  if (!m) return `<a class="back" href="#missions">← Missions</a><p>Mission introuvable.</p>`;
  const mine = S.session?.user.id === m.requester;
  let action = '';
  const postuler = `<button class="btn big-go" data-a="apply" data-x="${m.id}" data-k="${m.price_cents}">Postuler</button>
         <button class="btn alt" data-a="counter" data-x="${m.id}" data-k="${m.price_cents}">Proposer un autre prix</button>`;
  const pr = m.proche_id && S.session ? (await rpc('proche_apercu', { p_mission: m.id }).catch(() => null))?.[0] : null;
  const resa = m.wanted_worker && m.wanted_until && Date.parse(m.wanted_until) > Date.now();
  const pourMoi = resa && m.wanted_worker === S.session?.user.id;
  if (mine) action = `<a class="btn alt" href="#suivi">Voir les candidatures</a>`;
  else if (m.status !== 'open') action = `<p class="card">Cette mission est déjà attribuée.</p>`;
  else if (S.me?.excluded) action = `<div class="lock"><h3>🟥 Compte exclu</h3><p class="mut">Votre compte est exclu de Confia. Vous n'êtes pas d'accord ? Écrivez à contact@service-confia.com.</p></div>`;
  else if (S.me?.banned_until && Date.parse(S.me.banned_until) > Date.now()) action = `<div class="lock"><h3>🟨 Carton jaune</h3><p class="mut">Vous pourrez proposer vos services à nouveau le ${dt(S.me.banned_until)}.</p></div>`;
  else if (!S.session || !isVerified()) action = postuler;
  else {
    const [{ data: o }, { data: busy }] = await Promise.all([
      sb.from('offers').select('*').eq('mission_id', id).eq('worker', S.session.user.id).order('id', { ascending: false }).limit(1).maybeSingle(),
      sb.from('jobs').select('missions(title, slot_start, slot_end)').eq('worker', S.session.user.id).in('status', ['awaiting_payment', 'paid'])]);
    const libre = !o || o.status === 'withdrawn' || (o.status === 'refused' && o.auto_refused); // on peut se représenter
    const gap = 20 * 60000, clash = (busy || []).map(b => b.missions).find(b => Date.parse(b.slot_start) < Date.parse(m.slot_end) + gap && Date.parse(b.slot_end) > Date.parse(m.slot_start) - gap);
    action = libre && clash ? `<div class="lock"><h3>Créneau déjà pris</h3><p class="mut">Vous avez déjà la mission « ${esc(clash.title)} » (${slot(clash)}). Une seule mission à la fois, avec au moins 20 minutes libres entre deux missions.</p></div>`
      : o?.status === 'pending' ? `<div class="card">${waitBox(o)}</div>`
      : !libre ? `<div class="card"><b>${{accepted:'Candidature acceptée',refused:'Candidature refusée',withdrawn:'Candidature retirée'}[o.status]}</b><p class="tiny">Vous recevez : ${eur(net(o.price_cents))}</p><a class="btn" href="#suivi">Voir le suivi</a></div>`
      : pourMoi ? `<button class="btn big-go" data-a="apply" data-x="${m.id}" data-k="${m.price_cents}">Oui, j'y retourne</button>
         <button class="btn alt" data-a="counter" data-x="${m.id}" data-k="${m.price_cents}">Proposer un autre tarif</button>
         <button class="btn alt" data-a="refuseWanted" data-x="${m.id}">Je ne peux pas cette fois</button>`
      : postuler;
  }
  if (m.status === 'open' && S.com?.joined) action += `<button class="btn alt" data-a="shareMission" data-x="${m.id}" data-k="${mine ? 1 : ''}">💬 Partager à la communauté</button>`;
  return `<a class="back" href="#missions">← Missions</a>
  ${m.photos?.length ? `<div class="ill"><img src="${esc(m.photos[0])}" alt="Photo de la mission"></div>` : ''}
  <p class="tiny" style="margin:12px 0 0">${CATS[m.category]}</p><h2>${esc(m.title)}</h2>
  ${pr && !mine ? `<div class="card resa"><b>🏡 Chez un proche du demandeur</b>
    <p>Vous interviendrez chez <b>${esc(pr.first_name)}</b>, ${esc(RELDE[pr.relation] || 'le proche')} de ${esc(pr.demandeur)}. C'est ${esc(pr.demandeur)} qui organise, paie et valide, à distance.</p>
    ${pr.notes ? `<p class="tiny"><b>Consignes :</b> « ${esc(pr.notes)} »</p>` : ''}
    <p class="tiny">Nom complet et téléphone vous seront donnés avec l'adresse, une fois la mission payée.</p></div>` : ''}
  ${pr && mine ? `<div class="card resa"><b>🏡 Demande pour ${esc(pr.first_name)}</b><p class="tiny">${esc(RELDE[pr.relation] || 'Le proche')} · l'intervenant verra vos consignes.</p></div>` : ''}
  ${pourMoi ? `<div class="card resa"><b>🤝 ${esc(m.req?.first_name || 'Le demandeur')} vous redemande</b>
    <p>Cette personne souhaite que ce soit <b>vous</b> qui reveniez. La demande vous est réservée : personne d'autre ne la voit ${jusqua(m.wanted_until)}.</p>
    <p class="tiny">Vous êtes libre. Vous pouvez accepter, proposer votre propre tarif, ou dire que vous n'êtes pas disponible — sans aucune conséquence sur votre compte.</p></div>`
    : mine && resa ? `<div class="card resa"><b>🤝 Réservée à ${esc(S.wantedName || 'la personne choisie')}</b>
    <p>Elle est prévenue et a la demande pour elle seule ${jusqua(m.wanted_until)}. Si elle refuse ou ne répond pas, votre demande s'ouvre automatiquement à tous.</p></div>`
    : mine && m.wanted_answer === 'refuse' ? `<div class="card"><b>La personne redemandée n'était pas disponible</b><p class="tiny">Votre demande est ouverte à tous les intervenants.</p></div>` : ''}
  <div class="card who">${av(m.req)}<div style="flex:1"><b>${nm(m.req)}</b>
    <span class="tiny">${starTxt(m.req)} · ${m.req?.missions_done || 0} missions</span>${ficheLink(m.req)}</div>
    <span class="badge">Vérifié ${pct(m.req)} %</span></div>
  <p style="white-space:pre-line">${esc(m.description)}</p>
  ${m.photos?.slice(1).map(u => `<div class="ill" style="margin-top:10px"><img src="${esc(u)}" alt=""></div>`).join('') || ''}
  <div class="info"><div><span>Lieu</span><b>${esc(m.city)}<br><span class="tiny">adresse exacte après paiement</span></b></div>
    <div><span>Créneau</span><b>${slot(m)}</b></div>
    <div><span>Validation</span><b>${byPhoto(m.category) ? 'Photos avant / après' : 'Code à saisir à la fin'}</b></div></div>
  <div class="prix"><span>${mine ? 'Vous payez' : 'Vous recevez'}</span><b>${eur(mine ? m.price_cents : net(m.price_cents))}</b></div>
  ${action}`;
};

// Inscription : SMS → nom → identité (Stripe Identity) → justificatif de domicile
// Inscription en cours (avant la création du compte), gardée sur ce téléphone
const REG_KEY = 'confia_inscription';
const regGet = () => { try { return JSON.parse(localStorage.getItem(REG_KEY) || 'null'); } catch { return null; } };
const regSet = v => { try { v ? localStorage.setItem(REG_KEY, JSON.stringify(v)) : localStorage.removeItem(REG_KEY); } catch {} };
const maxBirth = () => new Date(Date.now() - 18 * 365.25 * 864e5).toISOString().slice(0, 10);
const emailOk = m => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(m);
const steps3 = st => `<div class="steps">${[1,2,3,4].map(i => `<i class="${i <= st ? 'on' : ''}"></i>`).join('')}</div><p class="tiny">Étape ${st} sur 4 · obligatoire</p>`;
const mailCodeBox = em => `<div class="card"><b>Email envoyé à ${esc(em)}</b><p class="tiny">Ouvrez-le sur ce téléphone et touchez le lien : vous arrivez sur Confia, connecté. Pensez à regarder dans les spams.</p></div>
    <label for="otp">Ou, si l'email contient un code à 6 chiffres</label><input id="otp" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="Code (facultatif)">
    <div id="e2" class="err"></div><button class="btn mint" data-a="checkMailCode">Valider le code</button>`;

// Connexion par mot de passe (de vrais formulaires : le téléphone peut proposer d'enregistrer les identifiants)
const eye = id => `<button type="button" class="eye" data-a="showPw" data-x="${id}">Voir</button>`;
V.connexion = async () => {
  if (S.session) return `<h2>Vous êtes connecté ✓</h2><a class="btn" href="#missions">Voir les missions</a><a class="btn alt" href="#profil">Mon profil</a>`;
  const bad = /error_description/.test(location.hash);
  return `<h2>Se connecter</h2>
  ${bad ? '<div class="ask"><b>Ce lien a expiré ou a déjà servi.</b><br>Connectez-vous avec votre mot de passe, ou demandez un nouveau lien.</div>' : ''}
  <form data-form="login"><label for="em">Adresse email</label><input id="em" name="email" type="email" inputmode="email" autocomplete="username" value="${esc(S.email || '')}">
  <label for="pw">Mot de passe</label><div class="pw"><input id="pw" name="password" type="password" autocomplete="current-password">${eye('pw')}</div>
  <div id="e1" class="err"></div><button class="btn big-go" type="submit">Se connecter</button></form>
  <div class="card"><b>Mot de passe oublié, ou pas encore créé ?</b><p class="tiny">Écrivez votre email ci-dessus, puis touchez ce bouton. Vous recevrez un lien pour vous connecter et choisir un mot de passe.</p>
  <button class="btn alt" data-a="loginMail">${S.mailSent ? "Renvoyer l'email" : 'Recevoir un lien par email'}</button></div>
  ${S.mailSent ? mailCodeBox(S.email) : ''}
  <p style="text-align:center;margin-top:20px">Pas encore de compte ? <a href="#inscription"><b>S'inscrire</b></a></p>`;
};
// Créneau en version courte pour la liste des missions
const slotCourt = m => { const a = new Date(m.slot_start);
  return a.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric' })
    + ' à ' + a.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }).replace(':', ' h '); };
// La bulle Confia Communauté : présente partout, sauf là où on y est déjà
function bulle(vue) {
  let b = document.getElementById('combulle');
  // Jamais au-dessus d'une barre d'écriture : elle recouvrirait le bouton d'envoi
  const cache = !S.session || ['communaute', 'ami', 'mon', 'equipe', 'inscription', 'connexion'].includes(vue);
  if (cache) { b?.remove(); return; }
  if (!b) {
    b = document.createElement('a');
    b.id = 'combulle'; b.href = '#communaute';
    b.setAttribute('aria-label', 'Ouvrir Confia Communauté');
    document.body.appendChild(b);
  }
  b.innerHTML = `${ico('bulles')}${S.cNews ? `<i class="nb">${S.cNews}</i>` : ''}`;
}
// Changement de page : un voile blanc qui s'efface, et la page qui monte.
// Le voile est ce qu'on voit vraiment ; sans lui, la transition passe inaperçue.
function eclair(main) {
  let v = document.getElementById('voile');
  if (!v) { v = document.createElement('div'); v.id = 'voile'; v.setAttribute('aria-hidden', 'true'); document.body.appendChild(v); }
  v.getAnimations().forEach(a => a.cancel());
  v.animate([{ opacity: .85 }, { opacity: .7, offset: .3 }, { opacity: 0 }],
    { duration: 320, easing: 'ease-out' });
  main.animate?.([
    { opacity: .2, transform: 'translateY(16px)' },
    { opacity: 1, transform: 'none' },
  ], { duration: 320, easing: 'cubic-bezier(.33,0,.2,1)' });
}
// Écran d'ouverture : le compteur avance seul, et l'écran ne part
// qu'une fois l'appli prête ET les 3 secondes passées. Un filet de
// sécurité le retire quoi qu'il arrive, pour ne jamais rester bloqué.
const SPLASH_MS = 3000;
(function splash() {
  const el = document.getElementById('splash');
  if (!el) return;
  const fill = document.getElementById('sfill'), pct = document.getElementById('spct');
  const debut = performance.now();
  let prete = false, fini = false;
  const partir = () => { if (fini) return; fini = true; fill.style.width = '100%'; pct.textContent = '100 %';
    setTimeout(() => { el.classList.add('parti'); setTimeout(() => el.remove(), 500); }, 160); };
  (function avance() {
    if (fini) return;
    const t = Math.min(1, (performance.now() - debut) / SPLASH_MS);
    const n = Math.min(prete ? 100 : 97, Math.round(t * 100));
    fill.style.width = n + '%'; pct.textContent = n + ' %';
    if (t >= 1 && prete) return partir();
    requestAnimationFrame(avance);
  })();
  window.appPrete = () => { prete = true; if (performance.now() - debut >= SPLASH_MS) partir(); };
  setTimeout(partir, 9000); // filet de sécurité : jamais bloqué
})();
const jusqua = t => { const h = Math.round((Date.parse(t) - Date.now()) / 3600000);
  return h <= 0 ? '' : h < 2 ? "pendant encore moins d'une heure" : `pendant encore ${h} heures`; };
const REL = { parent: 'mon père / ma mère', grand_parent: 'mon grand-parent', enfant: 'mon enfant',
  conjoint: 'mon conjoint', frere_soeur: 'mon frère / ma sœur', ami: 'un ami', voisin: 'un voisin', autre: 'un proche' };
const RELDE = { parent: 'la mère ou le père', grand_parent: 'le grand-parent', enfant: "l'enfant",
  conjoint: 'le conjoint', frere_soeur: 'le frère ou la sœur', ami: "l'ami", voisin: 'le voisin', autre: 'le proche' };
const hasPw = () => !!S.session?.user?.user_metadata?.has_password;

// Les mots de passe les plus utilisés au monde, et ceux qu'on devine en regardant la personne.
// Contrôle de courtoisie côté téléphone : la vraie barrière est celle du serveur.
const COURANTS = ['motdepasse','password','azertyuiop','qwertyuiop','123456789','1234567890','0123456789','azerty123','motdepasse1','password1','iloveyou','princesse','soleil','bonjour','jetaime','doudou','chouchou','football','marseille','liverpool','admin123','000000','111111','123123','abcdefgh','abc12345','qwerty123','loulou','nounours','chocolat'];
function faiblesse(pw, email, me, priv) {
  const p = (pw || '').trim();
  if (p.length < 10) return '10 caractères minimum : c\'est ce qui protège le mieux.';
  const bas = p.toLowerCase();
  if (COURANTS.some(m => bas === m || bas === m + '!' || bas === m + '1')) return 'Ce mot de passe est l\'un des plus utilisés au monde. Choisissez-en un autre.';
  if (/^(.)\1+$/.test(p)) return 'Un seul caractère répété ne protège rien.';
  if (/^(012345|123456|234567|345678|456789|987654|abcdef|azerty|qwerty)/i.test(p)) return 'Des touches qui se suivent sur le clavier, c\'est le premier essai d\'un voleur.';
  const perso = [email ? email.split('@')[0] : '', me?.first_name, priv?.last_name, priv?.birth_city, 'confia']
    .map(x => (x || '').toLowerCase()).filter(x => x.length >= 4);
  if (perso.some(x => bas.includes(x))) return 'Évitez votre prénom, votre nom, votre email ou votre ville : ce sont les premiers essais.';
  if (priv?.birthdate) { const an = String(priv.birthdate).slice(0, 4); if (an.length === 4 && p.includes(an)) return 'Évitez votre année de naissance : elle est facile à trouver.'; }
  if (new Set(bas).size < 5) return 'Trop peu de caractères différents. Variez un peu.';
  return '';
}
V.motdepasse = async () => {
  if (!S.session) return V.connexion();
  return `<h2>${hasPw() ? 'Changer mon mot de passe' : 'Créez votre mot de passe'}</h2><p>Vous pourrez ensuite vous connecter directement avec votre email et ce mot de passe.</p>
  <form data-form="setPw"><input name="email" type="email" autocomplete="username" value="${esc(S.session.user.email)}" readonly aria-label="Votre email">
  <label for="np">Nouveau mot de passe (10 caractères minimum)</label><div class="pw"><input id="np" name="password" type="password" autocomplete="new-password" minlength="8">${eye('np')}</div>
  <div id="e1" class="err"></div><button class="btn big-go" type="submit">Enregistrer</button></form>
  <p class="tiny">Quand votre téléphone vous propose d'enregistrer le mot de passe, acceptez : vous n'aurez plus à le taper.</p>
  <a class="btn alt" href="#accueil">${hasPw() ? 'Garder mon mot de passe actuel' : 'Plus tard'}</a>`;
};
// Après une connexion par lien : on propose le mot de passe, ou on finit l'inscription
const afterLink = () => { if (!viaLink || !S.session) return false; viaLink = false; location.hash = isVerified() ? '#motdepasse' : '#inscription'; return true; };

V.inscription = async () => {
  // ── Visiteur : formulaire -> identité -> email ──
  if (!S.session) {
    const R = regGet();
    if (R?.state === 'address') return `${steps3(3)}<h2>Votre adresse</h2><p class="mut">Identité vérifiée ✓ Indiquez votre adresse et ajoutez un justificatif de domicile de moins de 3 mois (facture d'énergie, d'internet ou avis d'imposition), au même nom que la pièce. Seule l'équipe Confia peut le voir.</p>
      <label for="pa0">Adresse postale</label><textarea id="pa0" autocomplete="street-address" placeholder="12 rue de la Paix, 69003 Lyon" style="min-height:70px">${esc(S.regAddr || '')}</textarea>
      <label for="dom">Justificatif de domicile (photo ou PDF)</label><input id="dom" type="file" accept="image/*,application/pdf">
      <div id="e4" class="err"></div><button class="btn" data-a="regComplete">Valider et recevoir l'email de connexion</button>`;
    if (R?.state === 'mail') return `${steps3(4)}<h2>Dernière étape : votre email</h2><p class="mut">Tout est prêt ✓ Il reste à confirmer votre adresse email pour ouvrir votre compte.</p>
      ${mailCodeBox(R.email)}<div id="e1" class="err"></div><button class="btn alt" data-a="resendReg">Renvoyer l'email</button>`;
    if (R?.state === 'identity') {
      const s = S.regStatus;
      return `${steps3(2)}<h2>Pièce d'identité + selfie</h2>
      ${s === 'checking' ? `<div class="card"><b>Vérification en cours…</b><p class="tiny">En général moins de 2 minutes.</p></div>` : ''}
      ${s === 'processing' ? `<div class="card"><b>Stripe vérifie encore vos documents.</b><p class="tiny">Patientez un peu puis touchez Actualiser.</p><button class="btn alt" data-a="regCheck">Actualiser</button></div>` : ''}
      ${s === 'failed' ? `<div class="card"><b>La vérification n'a pas marché.</b><p class="tiny">Photo floue, reflet ou visage différent. Réessayez dans un endroit bien éclairé.</p></div>` : ''}
      ${s === 'duplicate' ? `<div class="card"><b>Cette pièce d'identité est déjà utilisée par un autre compte.</b><p class="tiny">Un seul compte par personne. Si c'est une erreur, contactez Confia.</p></div>` : ''}
      ${s === 'minor' ? '<div class="card"><b>Confia est réservé aux personnes majeures.</b><p class="tiny">D\'après votre pièce d\'identité, vous avez moins de 18 ans.</p></div>' : ''}
      ${s === 'incomplete' ? '<div class="card"><b>Votre pièce est vérifiée, mais nous ne pouvons pas finir votre inscription.</b><p class="tiny">Le problème vient de Confia, pas de vous. L\'équipe est prévenue : réessayez un peu plus tard.</p><button class="btn alt" data-a="regCheck">Réessayer</button></div>' : ''}
      ${['duplicate', 'minor', 'incomplete'].includes(s) ? '' : `<button class="btn" data-a="regRetry">${s === 'failed' ? 'Réessayer' : "Ouvrir la vérification d'identité"}</button>`}
      <button class="btn alt" data-a="regRestart">Recommencer l'inscription</button>`;
    }
    const r = S.reg || {};
    return `${steps3(1)}<h2>Créer votre compte</h2><p class="mut">Le nom doit être le même que sur votre pièce d'identité. Les autres verront seulement votre photo, votre prénom et l'initiale de votre nom.</p>
    <label for="ln">Nom</label><input id="ln" autocomplete="family-name" value="${esc(r.last_name || '')}">
    <label for="fn">Prénom</label><input id="fn" autocomplete="given-name" value="${esc(r.first_name || '')}">
    <label for="bd">Date de naissance</label><input id="bd" type="date" autocomplete="bday" value="${esc(r.birthdate || '')}" max="${maxBirth()}">
    <p class="tiny">Vous devez avoir 18 ans ou plus.</p>
    <label for="bc">Ville de naissance</label><input id="bc" value="${esc(r.birth_city || '')}">
    <label for="bp">Pays de naissance</label><input id="bp" autocomplete="country-name" value="${esc(r.birth_country || 'France')}">
    <label for="em">Adresse email</label><input id="em" type="email" inputmode="email" autocomplete="email" placeholder="prenom@exemple.fr" value="${esc(r.email || '')}">
    <label for="tel">Numéro de mobile</label><input id="tel" type="tel" inputmode="tel" autocomplete="tel" placeholder="06 12 34 56 78" value="${esc(r.tel || '')}">
    <label>Photo de profil</label>
    <div class="photo-pick">${r.photo ? `<img id="regimg" class="av-xl" src="${r.photo}" alt="Votre photo">` : '<span id="regimg" class="av-xl">👤</span>'}
    <div><p class="tiny" style="margin:0">Mettez-vous en valeur : une photo nette de votre visage, depuis vos fichiers ou prise maintenant.</p>
    <label class="btn alt" for="regf" style="margin:8px 0 0">${r.photo ? 'Changer la photo' : 'Ajouter une photo'}</label><input id="regf" type="file" accept="image/*" hidden data-regphoto="1"></div></div>
    <label class="accept"><input type="checkbox" id="ok3" ${r.ok ? 'checked' : ''}><span>J'ai lu et j'accepte les <a href="#cgu">conditions d'utilisation</a> et la <a href="#confidentialite">politique de confidentialité</a>.</span></label>
    <div id="e3" class="err"></div><button class="btn" data-a="regStart">Valider et vérifier mon identité</button>
    <p class="tiny">Ensuite : pièce d'identité + selfie (Stripe Identity), votre adresse avec un justificatif, puis l'email de connexion.</p>
    <a class="btn alt" href="#connexion">J'ai déjà un compte</a>`;
  }

  // ── Connecté : compte d'avant la nouvelle inscription, à compléter ──
  if (!(S.me?.first_name && S.priv?.last_name && S.priv?.phone && S.priv?.birthdate && S.me?.avatar_url)) {
    return `<h2>Votre profil</h2><p class="mut">Le nom doit être le même que sur votre pièce d'identité.</p>
    <label for="ln">Nom</label><input id="ln" autocomplete="family-name" value="${esc(S.priv?.last_name)}">
    <label for="fn">Prénom</label><input id="fn" autocomplete="given-name" value="${esc(S.me?.first_name)}">
    <label for="tel">Numéro de mobile</label><input id="tel" type="tel" inputmode="tel" autocomplete="tel" placeholder="06 12 34 56 78" value="${esc(S.priv?.phone || '')}">
    <label for="bd">Date de naissance</label><input id="bd" type="date" autocomplete="bday" value="${esc(S.priv?.birthdate || '')}" max="${maxBirth()}">
    <label>Photo de profil</label>
    <div class="photo-pick">${S.me?.avatar_url ? `<img class="av-xl" src="${esc(S.me.avatar_url)}" alt="Votre photo">` : '<span class="av-xl">👤</span>'}
    <div><label class="btn alt" for="avf" style="margin:0">${S.me?.avatar_url ? 'Changer la photo' : 'Ajouter une photo'}</label><input id="avf" type="file" accept="image/*" hidden data-avatar="1"></div></div>
    <div id="e3" class="err"></div><button class="btn" data-a="saveName">Continuer</button>`;
  }
  if (!S.me?.id_verified) {
    const s = S.priv?.identity_status;
    return `<h2>Pièce d'identité + selfie</h2>
    <p class="mut">Vous photographiez votre pièce en direct, puis vous faites un selfie. Confia ne garde ni la photo de la pièce ni le selfie.</p>
    ${s === 'processing' ? `<div class="card"><b>Vérification en cours…</b><p class="tiny">En général moins de 2 minutes.</p><button class="btn alt" data-a="refresh">Actualiser</button></div>` : ''}
    ${s === 'duplicate' ? `<div class="card"><b>Cette pièce d'identité est déjà utilisée par un autre compte.</b><p class="tiny">Un seul compte par personne.</p></div>` : ''}
    ${s === 'failed' ? `<div class="card"><b>La vérification n'a pas marché.</b><p class="tiny">Réessayez dans un endroit bien éclairé.</p></div>` : ''}
    ${s === 'duplicate' ? '' : `<button class="btn" data-a="identity">${s === 'processing' ? 'Recommencer' : s === 'failed' ? 'Réessayer' : 'Vérifier mon identité'}</button>`}`;
  }

  // ── Compte actif : les 50 % restants ──
  const ad = S.priv?.address_status, p = pct(S.me);
  if (p >= 100) return `<h2>Profil complet ✓</h2><p class="mut">Votre profil est complété à 100 % : vous avez le maximum de visibilité. Les autres utilisateurs voient sur votre fiche votre identité vérifiée, vos avis et vos réponses.</p>
    <div class="card"><span class="mut">Profil complété</span><div class="big">100 %</div><div class="bar" style="margin-top:10px"><i style="width:100%"></i></div></div>
    <a class="btn" href="#missions">Voir les missions</a><a class="btn alt" href="#publier">Publier une demande</a><a class="btn alt" href="#versements">Recevoir mon argent</a><a class="btn alt" href="#questionnaire">Modifier mon questionnaire</a>`;
  return `<h2>Compte vérifié ✓</h2><p class="mut">Votre compte est actif : vous pouvez dès maintenant publier des demandes et postuler. Les 30 % restants (le questionnaire) améliorent votre visibilité : ceux qui acceptent vos demandes ou vos services voient vos réponses sur votre fiche et savent à qui ils ont affaire.</p>
    <div class="card"><span class="mut">Profil complété</span><div class="big">${p} %</div><div class="bar" style="margin-top:10px"><i style="width:${p}%"></i></div></div>
    <div class="card"><b>Adresse et justificatif de domicile${ad === 'ok' || ad === 'pending' ? '' : ' · +20 %'}</b>
    <label for="pa0">Adresse postale</label><textarea id="pa0" autocomplete="street-address" placeholder="12 rue de la Paix, 69003 Lyon" style="min-height:70px">${esc(S.priv?.postal_address || '')}</textarea>
    ${ad === 'ok' ? '<p class="tiny">Justificatif de domicile validé ✓</p>' : ad === 'pending' ? '<p class="tiny">Justificatif de domicile envoyé, en contrôle.</p>' : `
    ${ad === 'rejected' ? '<p class="tiny"><b>Votre justificatif a été refusé.</b> Envoyez un document récent, lisible et à votre nom.</p>' : ''}
    <label for="dom">Justificatif de domicile (facture ou avis d'imposition de moins de 3 mois)</label><input id="dom" type="file" accept="image/*,application/pdf">`}
    <div id="e4" class="err"></div><button class="btn mint" data-a="sendAddress">Enregistrer</button></div>
    <a class="btn" href="#questionnaire">Questionnaire · +30 % de visibilité</a>
    <a class="btn alt" href="#versements">Ajouter mon compte bancaire (pour être payé)</a>
    <a class="btn alt" href="#missions">Voir les missions</a>`;
};

// Recevoir son argent : une seule chose par écran, puis retour à la mission choisie
const WANT = 'confia_mission';
const wantGet = () => { try { return localStorage.getItem(WANT); } catch { return null; } };
const wantSet = v => { try { v ? localStorage.setItem(WANT, v) : localStorage.removeItem(WANT); } catch {} };
const steps2 = (n, t) => `<div class="steps" style="grid-template-columns:1fr 1fr">${[1, 2].map(i => `<i class="${i <= n ? 'on' : ''}"></i>`).join('')}</div><p class="tiny">Étape ${n} sur 2 · ${t}</p>`;
let payTimer;
// Stripe met parfois quelques secondes à confirmer : on revérifie tout seul
function watchPayouts(todo, n = 0) {
  clearTimeout(payTimer);
  if (n >= 20) return;
  payTimer = setTimeout(async () => {
    if (route().name !== 'versements') return;
    let r = {}; try { r = await fn('connect-onboard', { check: true }); } catch {}
    if (route().name !== 'versements') return;
    if (r.payouts_enabled || (r.todo ?? todo) !== todo) return render();
    watchPayouts(todo, n + 1);
  }, 4000);
}
V.versements = async () => {
  if (!isVerified()) return need('être payé');
  let todo = true;
  const started = !!S.priv?.stripe_account_id;
  if (started && !S.priv?.payouts_enabled) {
    try { const r = await fn('connect-onboard', { check: true }); if (r.payouts_enabled) S.priv.payouts_enabled = true; todo = r.todo !== false; } catch {}
    if (!S.priv.payouts_enabled) watchPayouts(todo);
  }
  const back = `<a class="back" href="#profil">← Profil</a>`;
  if (!S.priv?.payouts_enabled) {
    if (started && !todo) return `${back}${steps2(1, 'votre compte bancaire')}<h2>Vérification en cours…</h2>
      <div class="card"><div class="live" style="margin-top:0"><span class="dot"></span> Patientez, ne fermez pas cette page</div><p class="tiny">Vos informations sont bien envoyées. La page se met à jour toute seule, en général en moins d'une minute.</p></div>`;
    return `${back}${steps2(1, 'votre compte bancaire')}<h2>${started ? 'Il manque des informations' : 'Où envoyer votre argent ?'}</h2>
      <p>${started ? "Votre inscription chez Stripe n'est pas finie. Touchez le bouton pour reprendre là où vous vous êtes arrêté." : 'Indiquez votre compte bancaire pour être payé après chaque mission. <b>À faire une seule fois.</b>'}</p>
      <div class="card"><b>Préparez :</b><p style="margin:6px 0 0">• votre IBAN (sur votre RIB ou l'appli de votre banque)<br>• votre téléphone, pour recevoir un code par SMS</p></div>
      <button class="btn big-go" data-a="connect">${started ? 'Reprendre' : 'Continuer'}</button>
      <p class="tiny">Une page sécurisée de Stripe, notre prestataire de paiement, va s'ouvrir. Vous reviendrez ensuite ici. Confia ne voit jamais votre IBAN.</p>`;
  }
  if (!S.priv?.location_consent_at) return `${back}${steps2(2, 'votre position')}<h2>Dernière étape</h2><p>✓ Votre compte bancaire est enregistré.</p>${consentBox()}`;
  const w = wantGet();
  return `${back}<h2>Tout est prêt ✓</h2><p>Vous pouvez postuler aux missions et recevoir votre argent.</p>
  <a class="btn big-go" href="#${w ? 'mission-' + esc(w) : 'missions'}">${w ? 'Revenir à la mission' : 'Voir les missions'}</a>
  <div class="card"><b>✓ Compte bancaire enregistré</b><button class="btn alt" data-a="connect">Modifier</button></div>
  <div class="card"><b>✓ Partage de position accepté</b><p class="tiny">Actif seulement de 10 min avant le début jusqu'à la fin de chaque mission.</p><button class="btn alt" data-a="revokeLoc">Retirer mon accord</button></div>
  <p class="tiny" style="margin-top:14px">Si vous faites des missions régulièrement, vous devez avoir un statut (micro-entrepreneur par exemple) et déclarer ces revenus. <a href="#aide">Prix, commission et règles</a></p>`;
};

// Comment ça marche : prix, commission et règles, en clair
V.argent = async () => {
  if (!isVerified()) return need('voir votre porte-monnaie');
  const back = `<a class="back" href="#profil">← Profil</a><h2>Mon porte-monnaie</h2>`;
  if (!S.priv?.payouts_enabled) return `${back}<div class="lock"><span>Votre argent</span><div class="big">${eur(0)}</div></div><p>L'argent des missions que vous faites arrivera ici. Pour postuler et être payé, ajoutez d'abord votre compte bancaire.</p><a class="btn big-go" href="#versements">Continuer</a><p class="tiny" style="margin-top:16px"><b>Vous attendez un remboursement ?</b> Il ne passe pas par ici : il revient ${CARTE}.</p>`;
  const w = await fn('wallet'), total = w.total ?? w.available + w.pending;
  const day = t => new Date(t * 1000).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
  const PST = { paid: '✓ Envoyé', pending: 'En cours', in_transit: 'En route', failed: 'Échoué, argent rendu', canceled: 'Annulé' };
  return `${back}
  <div class="lock"><span>Votre argent</span><div class="big">${eur(total)}</div></div>
  ${w.retenu ? `<div class="card"><b>${eur(w.retenu)} retenus</b><p class="tiny">Un demandeur conteste ce paiement auprès de sa banque. Cette somme attend la réponse de la banque, puis la décision de Confia. Le reste de votre argent est libre.</p></div>` : ''}
  ${w.instant >= 40 ? `<button class="btn big-go" data-a="payout" data-x="instant" data-k="${w.instant}-${w.instant_fee || 0}">⚡ Virer ${eur(w.instant)} tout de suite</button><p class="tiny">Sur votre compte bancaire, en général en moins de 30 minutes.${w.instant_fee ? ` <b>Frais : ${eur(w.instant_fee)}</b>, déjà retirés de ce montant.` : ''}</p>` : ''}
  ${w.available >= 100 ? `<button class="btn alt" data-a="payout" data-x="standard" data-k="${w.available}">Virement classique : ${eur(w.available)}</button><p class="tiny"><b>Gratuit.</b> Arrive en quelques jours ouvrés.</p>` : ''}
  ${!total ? '<p class="mut">Rien pour le moment. L\'argent de vos missions validées arrivera ici.</p>'
    : total <= (w.retenu || 0) ? '' : w.instant < 40 && w.available < 100 ? `<div class="card"><b>Paiement en cours de traitement</b><p class="tiny">${w.next ? `Vous pourrez virer cet argent à partir du ${day(w.next)}.` : 'Vous pourrez bientôt virer cet argent.'} C'est le temps que le paiement par carte du demandeur soit encaissé.</p></div>`
    : w.available < 100 && w.instant_fee ? `<p class="tiny">Virement classique gratuit${w.next ? ` à partir du ${day(w.next)}` : ' bientôt disponible'}.</p>`
    : w.instant < 40 ? '<p class="tiny">Le virement instantané n\'est pas disponible avec votre banque ou pour cette somme.</p>' : ''}
  ${w.payouts.length ? `<h3 class="sec">Mes virements</h3><div class="info">${w.payouts.map(p => `<div><span>${day(p.created)}${p.method === 'instant' ? ' ⚡' : ''}<br><span class="tiny">${PST[p.status] || esc(p.status)}</span></span><b>${eur(p.amount)}</b></div>`).join('')}</div>` : ''}
  <p class="tiny" style="margin-top:16px">Votre argent est gardé en sécurité par Stripe, notre prestataire de paiement. Si vous oubliez de le virer, il part tout seul sur votre compte bancaire au bout de ${w.auto_jours || 75} jours. <a href="#versements">Changer de compte bancaire</a>.</p>
  <a class="btn alt" href="#gains">Mes revenus par année</a>
  <p class="tiny">Les sommes que vous recevez sont un revenu : c'est à vous de le déclarer, auprès de <a href="https://www.impots.gouv.fr" target="_blank" rel="noopener">impots.gouv.fr</a> et de <a href="https://www.urssaf.fr" target="_blank" rel="noopener">urssaf.fr</a>.</p>`;
};

// Année par année : ce que Confia déclare aux impôts, et ce que l'intervenant doit déclarer
const TRIM = ['janvier à mars', 'avril à juin', 'juillet à septembre', 'octobre à décembre'];
const annees = () => { const a = new Date().getFullYear(); S.an ??= a; return `<div class="chips">${[a, a - 1, a - 2].filter(x => x >= 2026).map(x => `<button class="chip ${S.an === x ? 'on' : ''}" data-a="annee" data-x="${x}">${x}</button>`).join('')}</div>`; };
V.gains = async () => {
  if (!S.session) return need('voir vos revenus');
  const ch = annees(), g = await rpc('mes_gains', { p_annee: S.an });
  return `<a class="back" href="#argent">← Mon porte-monnaie</a><h2>Mes revenus</h2>${ch}
  <div class="lock"><span>Reçu en ${S.an}</span><div class="big">${eur(g.net)}</div></div>
  <div class="card"><div class="info" style="margin-top:0">${TRIM.map((t, i) => `<div><span>De ${t}</span><b>${eur(g.trimestres[i])}</b></div>`).join('')}<div><span>Missions payées</span><b>${g.nombre}</b></div><div><span>Commission déjà retirée</span><b>${eur(g.frais)}</b></div></div></div>
  <p class="tiny">Confia transmet chaque année ces montants à l'administration fiscale, comme la loi l'y oblige. C'est à vous de déclarer vos revenus.</p>`;
};
// Déclaration annuelle (DAC7), pour l'administrateur
V.impots = async () => {
  if (!S.me?.is_admin) return '<p style="padding:20px 0">Accès réservé.</p>';
  const ch = annees(), l = S.recap = await rpc('recap_fiscal', { p_annee: S.an });
  return `<a class="back" href="#caisse">← Caisse</a><h2>Déclaration aux impôts</h2>${ch}
  <div class="card"><p style="margin:0">À déposer sur <a href="https://www.impots.gouv.fr/economie-collaborative-et-plateformes-numeriques" target="_blank" rel="noopener">impots.gouv.fr</a> <b>avant le 31 janvier ${S.an + 1}</b>.</p><p class="tiny">${l.length} intervenant${l.length > 1 ? 's' : ''} payé${l.length > 1 ? 's' : ''} · ${eur(l.reduce((s, x) => s + x.net, 0))} versés. L'IBAN de chacun est chez Stripe, sous le compte indiqué dans le fichier.</p></div>
  ${l.length ? '<button class="btn" data-a="recapCsv">Télécharger le fichier</button>' : ''}
  ${l.map(x => `<div class="card"><b>${esc(x.prenom)} ${esc(x.nom)}</b>${x.ferme ? ' <span class="badge o">Compte fermé</span>' : ''}<p class="tiny">${x.nombre} mission${x.nombre > 1 ? 's' : ''} · <b>${eur(x.net)}</b> · commission ${eur(x.frais)}</p>
    ${x.contestees ? '<p class="tiny">⚠️ Une contestation bancaire perdue : vérifiez dans Stripe si l\'argent a été repris.</p>' : ''}
    ${[['naissance', 'date de naissance'], ['ville', 'ville de naissance'], ['pays', 'pays de naissance'], ['adresse', 'adresse']].some(([k]) => !x[k]) ? `<p class="err">Il manque : ${[['naissance', 'date de naissance'], ['ville', 'ville de naissance'], ['pays', 'pays de naissance'], ['adresse', 'adresse']].filter(([k]) => !x[k]).map(k => k[1]).join(', ')}</p>` : ''}</div>`).join('') || '<p class="mut">Aucun intervenant payé cette année-là.</p>'}`;
};

// ───────── Score ─────────
const KINDS = { mission: 'Mission terminée', note: 'Note reçue', invitation: 'Ami inscrit grâce à vous', carton: 'Carton jaune' };
V.score = async () => {
  if (!S.session) return need('voir vos points');
  const [{ data: ev }, inv] = await Promise.all([sb.from('score_events').select('kind, points, created_at').order('created_at', { ascending: false }).limit(20), loadInvite().catch(() => null)]);
  return `<a class="back" href="#accueil">← Accueil</a><h2>Mes points</h2>
  <div class="lock"><div class="big" style="font-size:44px">⭐ ${(S.me?.score || 0).toLocaleString('fr-FR')}</div></div>
  <button class="btn big-go" data-a="share">Partager Confia</button><p class="tiny">Vous gagnez 50 000 points quand un ami s'inscrit avec votre lien et vérifie son identité.${inv?.count ? ` <b>Déjà ${inv.count} ami${inv.count > 1 ? 's' : ''} !</b>` : ''}</p>
  <h3 class="sec">Comment gagner des points</h3>${SCORE_RULES}
  ${ev?.length ? `<h3 class="sec">Mes derniers points</h3><div class="info">${ev.map(e => `<div><span>${KINDS[e.kind] || 'Points'}<br><span class="tiny">${dt(e.created_at)}</span></span><b>${e.points > 0 ? '+' : e.points < 0 ? '−' : ''}${Math.abs(e.points).toLocaleString('fr-FR')}</b></div>`).join('')}</div>` : ''}`;
};
const SCORE_RULES = `<div class="info"><div><span>Mission terminée (demandeur et intervenant)</span><b>+100 000</b></div><div><span>Note 5 étoiles</span><b>+100 000</b></div><div><span>Note 4 étoiles</span><b>+50 000</b></div><div><span>Ami inscrit et vérifié (10 par mois maximum)</span><b>+50 000</b></div><div><span>Note 1 ou 2 étoiles</span><b>−100 000</b></div><div><span>Carton jaune</span><b>−300 000</b></div></div>`;

// ───────── Pseudo et avatar de la communauté ─────────
const LIKES = ['🥾 Rando', '🎲 Jeux', '🍳 Cuisine', '🎵 Musique', '⚽ Sport', '🎬 Cinéma', '📚 Lecture', '🌱 Jardin', '🐶 Animaux', '🎨 Création', '🎮 Jeux vidéo', '✈️ Voyages'];
const AV_ORDER = ['avataaars', 'adventurer', 'bigSmile', 'personas', 'lorelei', 'notionists'];
const AV_PARTS = { skinColor: 'Peau', head: 'Visage', top: 'Cheveux', hair: 'Cheveux', hairColor: 'Couleur des cheveux', eyes: 'Yeux', eyebrows: 'Sourcils', brows: 'Sourcils', nose: 'Nez', mouth: 'Bouche', lips: 'Bouche', beard: 'Barbe', facialHair: 'Barbe', glasses: 'Lunettes', accessories: 'Accessoire', earrings: 'Boucles d\'oreilles', clothing: 'Habits', body: 'Habits', clothesColor: 'Couleur des habits', clothingColor: 'Couleur des habits', gesture: 'Geste' };
const AV_BG = ['ffd9b8', 'c9e7ff', 'ffd3e6', 'd8f5c9', 'ece8ff', 'fff1b8', 'b8f5d0', 'ffffff'];
const AV_SKIP = ['vomit', 'xDizzy', 'cry'];
const loadAv = () => window.CONFIA_AV ? Promise.resolve() : (loadAv.p ||= new Promise((ok, ko) => { const t = document.createElement('script'); t.src = 'avatars.js?v=1'; t.onload = ok; t.onerror = () => { loadAv.p = null; ko(new Error('Avatars indisponibles, réessayez.')); }; document.head.append(t); }));
// Choix possibles pour une partie ; '' = sans (lunettes, barbe…)
const avChoices = (style, k) => { if (k === 'backgroundColor') return AV_BG; const pr = CONFIA_AV.styles[style].schema.properties, d = pr[k]; if (!d) return [];
  const l = (d.items?.enum || d.default || []).filter(v => !AV_SKIP.includes(v)); return pr[k + 'Probability'] ? ['', ...l] : l; };
const avKeys = style => ['backgroundColor', ...Object.keys(AV_PARTS)].filter(k => avChoices(style, k).length > 1);
const pick = l => l[Math.floor(Math.random() * l.length)];
const AV_GRUMPY = /sad|frown|angry|concern|grimace|disbelief|scream|unimpress|confus|pacifier/i; // possibles, mais jamais au hasard
const avRandom = style => ({ style, opts: Object.fromEntries(avKeys(style).map(k => { const l = avChoices(style, k); return [k, l[0] === '' && !['top', 'hair'].includes(k) && Math.random() < .85 ? '' : pick(l.filter(v => v && !AV_GRUMPY.test(v)))]; })) });
const avSvg = a => { const o = { seed: 'confia' }, pr = CONFIA_AV.styles[a.style].schema.properties;
  for (const [k, v] of Object.entries(a.opts)) { if (v) o[k] = [v]; if (pr[k + 'Probability']) o[k + 'Probability'] = v ? 100 : 0; }
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(CONFIA_AV.createAvatar(CONFIA_AV.styles[a.style], o).toString()); };
function drawAv() {
  $('#avimg').src = avSvg(S.av);
  document.querySelectorAll('#avst button').forEach(b => b.classList.toggle('on', b.dataset.x === S.av.style));
  $('#avparts').innerHTML = avKeys(S.av.style).map(k => `<div class="avp"><button type="button" data-a="avNext" data-x="${k}" data-k="-1" aria-label="Précédent">‹</button><span>${k === 'backgroundColor' ? 'Fond' : AV_PARTS[k]}</span><button type="button" data-a="avNext" data-x="${k}" data-k="1" aria-label="Suivant">›</button></div>`).join('');
}
V.pseudo = async () => {
  if (!isVerified()) return need('choisir votre pseudo');
  await loadAv();
  const c = S.com || {};
  S.av = c.avatar && CONFIA_AV.styles[c.avatar.style] ? structuredClone(c.avatar) : S.av || avRandom('avataaars');
  S.likes = new Set(c.interests || []);
  setTimeout(() => $('#avimg') && drawAv(), 0);
  return `<a class="back" href="#accueil">← Accueil</a><h2>${S.com ? 'Mon profil de communauté' : 'Votre pseudo'}</h2>
  <p>Dans la communauté, on voit votre pseudo, <b>jamais votre vrai nom ni votre adresse</b>.</p>
  <label for="ps">Pseudo</label><input id="ps" data-pseudo="1" maxlength="20" autocapitalize="off" autocomplete="off" autocorrect="off" placeholder="Ex. Soleil38" value="${esc(c.pseudo || '')}"><p class="tiny" id="psok" style="margin:6px 0 0">3 à 20 lettres ou chiffres, sans espace. Évitez votre nom.</p>
  <label>Mon avatar</label><div class="avbox"><img id="avimg" alt="Mon avatar"><button type="button" class="btn alt" data-a="avDice">🎲 Au hasard</button></div>
  <div class="avst" id="avst">${AV_ORDER.map(k => `<button type="button" data-a="avStyle" data-x="${k}" aria-label="Changer de style"><img alt="" src="${avSvg(avRandom(k))}"></button>`).join('')}</div>
  <div id="avparts" class="avparts"></div>
  <label for="cy">Ma ville</label><input id="cy" maxlength="60" placeholder="Ex. Vienne" value="${esc(c.city || '')}">
  <label>Mes centres d'intérêt</label><div class="chips" style="flex-wrap:wrap;padding-top:4px">${LIKES.map(l => `<button type="button" class="chip ${S.likes.has(l) ? 'on' : ''}" data-a="like" data-x="${l}">${l}</button>`).join('')}</div>
  <label class="okc"><input type="checkbox" id="cj" ${c.joined ? 'checked' : ''}><span><b>Rejoindre la communauté</b><br>Facultatif. Les membres voient mon pseudo, mon avatar, mon niveau, ma ville et mes centres d'intérêt. Le chat public est aussi visible par les visiteurs.</span></label>
  <div id="ec" class="err"></div><button class="btn big-go" data-a="saveCom">Enregistrer</button>${S.com ? '' : '<a class="btn alt" href="#accueil">Plus tard</a>'}`;
};

// ───────── Notifications sur le téléphone ─────────
// Pages de Stripe : dans l'appli iPhone / Android, elles s'ouvrent dans une fenêtre sécurisée qui revient toute seule
const aller = url => { if (window.NATIF) NATIF.ouvrir(url); else location.href = url; };
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const isApp = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const pushSub = async () => (await (await navigator.serviceWorker.getRegistration())?.pushManager?.getSubscription()) || null;
async function pushState() {
  if (window.NATIF) return 'impossible'; // appli des magasins : notifications Apple / Google, à brancher avec leurs comptes
  if (isIOS && !isApp()) return 'installer';
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) return 'impossible';
  if (Notification.permission === 'denied') return 'refuse';
  return Notification.permission === 'granted' && await pushSub().catch(() => null) ? 'oui' : 'non';
}
// Rappel sur l'accueil, sauf si la personne les a coupées elle-même
const notifCoupee = async () => { try { return !localStorage.getItem('sansNotif') && ['non', 'refuse', 'installer'].includes(await pushState()); } catch { return false; } };
const pushKeep = async sub => { const k = sub.toJSON(); await rpc('push_save', { p_endpoint: k.endpoint, p_p256dh: k.keys.p256dh, p_auth: k.keys.auth }); };
// À chaque ouverture : ce téléphone reste relié au bon compte
async function pushSync() { try { if (S.session && await pushState() === 'oui') { navigator.serviceWorker.register('sw.js'); await pushKeep(await pushSub()); } else await pushAsk(); } catch (e) { console.warn(e); } }
async function pushOn() {
  await navigator.serviceWorker.register('sw.js'); const reg = await navigator.serviceWorker.ready;
  S.pkey ||= await rpc('push_key'); if (!S.pkey) throw new Error('Connexion difficile, veuillez réessayer.');
  await pushKeep(await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: S.pkey }));
  try { localStorage.removeItem('sansNotif'); } catch {}
}
// La demande d'autorisation du téléphone s'affiche d'elle-même. Apple et Firefox exigent un premier appui sur l'écran, n'importe où.
let asked = false;
async function pushAsk() {
  let off; try { off = localStorage.getItem('sansNotif'); } catch {}
  if (asked || off || await pushState() !== 'non') return;
  asked = true; S.pkey = await rpc('push_key');
  if (Notification.permission === 'granted') return pushOn();
  const ask = () => { Notification.requestPermission().then(p => p === 'granted' && pushOn()).catch(e => console.warn(e)); };
  if (!isIOS && window.chrome) ask(); else addEventListener('click', ask, { once: true, capture: true });
}
navigator.serviceWorker?.addEventListener('message', e => { if (e.data?.maj) guetter(); if (typeof e.data?.go === 'string' && /^#[\w-]+$/.test(e.data.go)) { if (location.hash === e.data.go) render(); else location.hash = e.data.go; } });
V.notifs = async () => {
  if (!S.session) return need('recevoir des notifications');
  const st = await pushState();
  if (st === 'non') S.pkey = await rpc('push_key');
  const box = {
    installer: `<p>Sur iPhone, il faut d'abord ajouter Confia à votre écran d'accueil. C'est une règle d'Apple.</p>
      <ol class="pas"><li>Touchez le bouton <b>Partager</b> de votre navigateur (le carré avec une flèche ↑, parfois caché derrière <b>•••</b>).</li><li>Descendez et touchez <b>Sur l'écran d'accueil</b>, puis <b>Ajouter</b>.</li><li>Fermez cette page et ouvrez Confia avec sa <b>nouvelle icône</b>.</li><li>Connectez-vous, touchez l'écran, puis <b>Autoriser</b> quand l'iPhone le demande.</li></ol>
      <p class="tiny">La connexion se fait avec votre email et votre mot de passe. ${hasPw() ? '' : '<a href="#motdepasse">Créez d\'abord votre mot de passe</a>, sinon vous ne pourrez pas vous connecter dans l\'icône.'}</p>`,
    impossible: `<p>Ce navigateur ne sait pas recevoir de notifications. ${isIOS ? 'Mettez votre iPhone à jour (iOS 16.4 ou plus récent).' : 'Essayez avec Chrome, à jour.'} En attendant, vous êtes prévenu par email.</p>`,
    refuse: `<p>Les notifications sont bloquées sur ce téléphone.</p><p>${isIOS ? 'Ouvrez <b>Réglages → Notifications → Confia</b>, puis activez <b>Autoriser les notifications</b>.' : 'Touchez le cadenas à côté de l\'adresse du site, puis <b>Autorisations → Notifications → Autoriser</b>.'}</p>`,
    non: `<p>Soyez prévenu tout de suite sur ce téléphone, au lieu de recevoir des emails.</p><button class="btn big-go" data-a="notifOn">🔔 Activer les notifications</button><p class="tiny">Votre téléphone va vous demander l'autorisation : touchez <b>Autoriser</b>.</p>`,
    oui: `<p><b style="color:#1f8a55">✓ Activées sur ce téléphone.</b></p><button class="btn" data-a="notifTest">Envoyer un essai</button><button class="btn alt" data-a="notifOff">Désactiver sur ce téléphone</button>`,
  }[st];
  return `<a class="back" href="#accueil">← Accueil</a><h2>Notifications</h2><div class="card">${box}</div>
  <div class="card"><h3>Vous serez prévenu pour</h3><p>Une candidature reçue, acceptée ou non retenue · un paiement · une mission commencée, terminée, validée ou annulée · un problème signalé · un message d'un ami ou de l'équipe Confia · une demande d'ami · la vérification de votre compte.</p></div>`;
};

// ───────── Communauté : chat public, amis, messages privés ─────────
const rpc = async (n, a) => { const { data, error } = await sb.rpc(n, a); if (error) throw new Error(error.code === 'P0001' ? error.message : 'Connexion difficile, veuillez réessayer.'); return data; };
const avCache = new Map();
const avOf = a => { const k = JSON.stringify(a || null); if (!avCache.has(k)) { let u; try { u = avSvg(CONFIA_AV.styles[a?.style] ? { style: a.style, opts: a.opts || {} } : { style: 'personas', opts: {} }); } catch { u = 'icon.svg'; } avCache.set(k, u); } return avCache.get(k); };
const avImg = (a, c = '') => `<img class="cav ${c}" src="${avOf(a)}" alt="">`;
const cTabs = on => `<div class="ctabs">${[['', 'Chat'], ['trouver', 'Trouver'], ['amis', 'Mes amis']].map(([k, l]) => `<a class="${k === on ? 'on' : ''}" href="#communaute${k ? '-' + k : ''}">${l}${k === 'amis' && S.cNews ? ` <i>${S.cNews}</i>` : ''}</a>`).join('')}<a href="#pseudo">Mon profil</a></div>`;
const misCard = m => m ? `<a class="mis" href="#mission-${m.id}"><b>${esc(m.title)}</b><span>${esc(m.city)} · ${m.open ? eur(net(m.price)) : 'déjà prise ou passée'}</span></a>` : '';
const cJoin = () => S.session ? `<a class="btn" style="background:#6b4eff;color:#fff" href="#pseudo">Rejoindre pour écrire</a>` : `<a class="btn" style="background:#6b4eff;color:#fff" href="#inscription">S'inscrire pour écrire</a>`;
const chatRow = m => m.bot ? `<div class="cm bot"><img class="cav rb" src="i3/robot.webp" alt=""><div class="cb"><b>ConfiaBot · robot</b>${esc(m.body)}</div></div>`
  : m.mine ? `<div class="cm me"><div class="cb">${esc(m.body)}${misCard(m.mission)}<time>${hm(m.at)}${m.seen ? ' · vu' : ''}</time></div></div>`
  : `<div class="cm">${m.who ? avImg(m.who.a) : ''}<div class="cb">${m.who ? `<b>${esc(m.who.p)} <span>Niv. ${m.who.lvl}</span></b>` : ''}${esc(m.body)}${misCard(m.mission)}<time>${hm(m.at)}</time></div>${S.session ? `<button class="dots" data-a="msgMenu" data-x="${m.id}" aria-label="Options">⋯</button>` : ''}</div>`;
let chatTimer;
// Le chat se recharge toutes les 4 secondes tant que la page est affichée
async function chatLoop(kind, h, first) {
  clearTimeout(chatTimer);
  const here = () => { const r = route(); return kind === 'mon' ? r.name === 'mon' : kind === 'eq' ? r.name === 'equipe' && r.id === h : kind === 'dm' ? r.name === 'ami' && r.id === h : r.name === 'communaute' && !r.id; };
  if (!here()) return;
  if (first || !document.hidden) try {
    const d = kind === 'mon' ? await rpc('team_read') : kind === 'eq' ? await rpc('team_thread', { p_h: h }) : kind === 'dm' ? await rpc('dm_read', { p_h: h }) : await rpc('chat_read'), list = d.list || d, el = $('#chat');
    if (!here() || !el) return;
    S.msgs = list; const html = kind === 'mon' ? list.map(m => teamRow(m, true)).join('') + (list.length && list.filter(m => m.kind !== 'auto').at(-1)?.kind === 'membre' ? '<p class="tiny" style="text-align:center;margin:14px 0">✓ Bien reçu. Une personne de l\'équipe vous répondra ici. Vous serez prévenu.</p>' : '')
      : kind === 'eq' ? list.map(m => teamRow(m, false)).join('')
      : list.map(chatRow).join('') || '<p class="mut" style="text-align:center;padding:30px 0">Dites bonjour 👋</p>';
    if (html !== el._h) { const low = first || innerHeight + scrollY > document.documentElement.scrollHeight - 160; el._h = html; el.innerHTML = html; if (low) scrollTo(0, document.documentElement.scrollHeight); }
  } catch (e) { if (first) { $('#chat').innerHTML = `<p class="err">${esc(e.message)}</p>`; return; } }
  chatTimer = setTimeout(() => chatLoop(kind, h), 4000);
}
// Mon Confia : ce sont des personnes qui répondent, pas une IA
const TOPICS = [['💼 Travail', 'J\'ai une question sur mon travail : '], ['💶 Argent', 'J\'ai une question d\'argent : '], ['❤️ Amour', 'J\'ai besoin d\'un conseil en amour : '], ['🫂 Besoin de parler', 'J\'ai besoin de parler. '], ['📄 Un papier', 'J\'ai un papier à remplir ou à comprendre : '], ['🏠 Aide à la maison', 'J\'ai besoin d\'aide à la maison : '], ['✨ Autre chose', '']];
const teamRow = (m, own) => {
  if (m.kind === 'auto') return `<div class="cm sos"><div class="cb"><b>Message automatique</b>${esc(m.body)}<span class="tels">${['3114', '3919', '17', '15', '112'].filter(n => m.body.includes('le ' + n)).map(n => `<a href="tel:${n}">📞 ${n}</a>`).join('')}</span></div></div>`;
  const right = own === (m.kind === 'membre');
  return right ? `<div class="cm me"><div class="cb">${esc(m.body)}<time>${dt(m.at)}${m.seen ? ' · lu' : ''}${m.by ? ' · ' + esc(m.by) : ''}</time></div></div>`
    : `<div class="cm">${own ? '<img class="cav rb" src="i3/magie.webp" alt="">' : avImg(S.eq?.a)}<div class="cb"><b>${own ? 'L\'équipe Confia' : esc(S.eq?.p)}</b>${esc(m.body)}<time>${dt(m.at)}</time></div></div>`;
};
const tBar = (kind, h = '') => `<form class="cbar white" data-form="cSend" data-kind="${kind}" data-h="${h}"><textarea id="cmsg" rows="2" maxlength="3000" placeholder="${kind === 'mon' ? 'Écrivez ce que vous voulez…' : 'Votre réponse…'}" aria-label="Message"></textarea><button type="submit" aria-label="Envoyer">➤</button></form>`;
const loadTeam = async () => { if (S.session) S.team = (await sb.rpc('team_badge')).data || S.team; return S.team || {}; };
V.mon = async () => {
  if (!S.session) return `<div class="chead"><a href="#communaute" aria-label="Retour">←</a><b>✨ Mon Confia</b></div><div class="lock"><h3>Parlez à l'équipe Confia</h3><p>Une vraie personne vous répond, en privé. Inscrivez-vous pour écrire.</p><a class="btn" href="#inscription">S'inscrire</a><a class="btn alt" href="#connexion">Se connecter</a></div>`;
  S.topic = null; setTimeout(() => chatLoop('mon', '', true), 0);
  return `<div class="chead"><a href="#communaute" aria-label="Retour">←</a><b>✨ Mon Confia</b></div>
  <div class="card"><b>Une vraie personne vous répond, pas un robot.</b><p style="margin:6px 0 0">Travail, argent, amour, moral, tout ce que vous voulez. Seule l'équipe Confia lit vos messages, avec votre pseudo.</p>
  <p class="tiny" style="margin:8px 0 0">L'équipe n'est ni médecin, ni psychologue, ni conseiller financier, et ne répond pas toujours tout de suite. <b>Si vous allez très mal :</b> <a href="tel:3114">3114</a>, gratuit, jour et nuit. <b>Urgence :</b> <a href="tel:15">15</a> ou <a href="tel:112">112</a>.</p></div>
  <div class="chips" style="flex-wrap:wrap">${TOPICS.map(([l], i) => `<button type="button" class="chip" data-a="topic" data-x="${i}">${l}</button>`).join('')}</div>
  <div id="chat" class="long" aria-live="polite"><p class="mut">Chargement…</p></div>${tBar('mon')}`;
};
V.equipe = async h => {
  const t = await loadTeam();
  if (!t.team) return '<p style="padding:20px 0">Accès réservé à l\'équipe Confia.</p>';
  await loadAv();
  if (h) {
    S.eq = await rpc('team_thread', { p_h: h }); setTimeout(() => chatLoop('eq', h, true), 0);
    return `<div class="chead"><a href="#equipe" aria-label="Retour">←</a>${avImg(S.eq.a, 's')}<b>${esc(S.eq.p)}</b></div>
    <p class="tiny" style="text-align:center;margin:10px 0 0">${S.eq.topic ? esc(S.eq.topic) + ' · ' : ''}Vos réponses sont signées « L'équipe Confia ». Ce qui est écrit ici reste privé.</p>
    ${S.eq.urgent ? '<p class="card" style="border:2px solid #ff4d6d"><b>Ce message semble grave.</b> Répondez vite, avec douceur. Rappelez le 3114, ou le 15 en cas de danger. Vous n\'avez pas à gérer cela seul.</p>' : ''}
    <div id="chat" class="long"><p class="mut">Chargement…</p></div>${S.eq.waiting ? `<button class="btn alt" data-a="teamDone" data-x="${h}">Pas besoin de répondre</button>` : ''}${tBar('eq', h)}`;
  }
  const list = await rpc('team_inbox'), w = list.filter(m => m.waiting), ok = list.filter(m => !m.waiting);
  const row = m => `<a class="frow" href="#equipe-${m.h}">${avImg(m.a)}<div><b>${esc(m.p)}</b><span>${m.topic ? esc(m.topic) + ' · ' : ''}${dt(m.at)}</span><span class="last">${esc(m.last || '')}</span></div>${m.urgent ? '<span class="nb">Urgent</span>' : m.waiting ? '<span class="nb">1</span>' : ''}</a>`;
  return `<div class="chead"><a href="#accueil" aria-label="Retour">←</a><b>Messages reçus</b></div>
  <h3 class="sec">À répondre (${w.length})</h3>${w.map(row).join('') || '<p class="mut">Tout le monde a sa réponse 🎉</p>'}
  ${ok.length ? `<h3 class="sec">Déjà répondu</h3>${ok.map(row).join('')}` : ''}
  ${S.me?.is_admin ? '<a class="btn alt" href="#aidants">Gérer les aidants</a>' : ''}`;
};
V.aidants = async () => {
  if (!S.me?.is_admin) return '<p>Accès réservé.</p>';
  await loadAv(); const list = await rpc('helpers_list');
  return `<a class="back" href="#equipe">← Messages reçus</a><h2>Mes aidants</h2><p>Un aidant peut <b>lire tous les messages privés</b> de Mon Confia et y répondre. Ajoutez seulement une personne de confiance.</p>
  <form data-form="helperAsk"><label for="hp">Son pseudo</label><input id="hp" maxlength="20" autocapitalize="off" autocomplete="off" autocorrect="off" placeholder="Ex. Soleil38"><button class="btn" type="submit">Ajouter</button></form>
  <h3 class="sec">Aidants (${list.length})</h3>${list.map(m => `<div class="frow">${avImg(m.a)}<div><b>${esc(m.p)}</b></div><button class="sm line" data-a="helperOff" data-x="${esc(m.p)}">Retirer</button></div>`).join('') || '<p class="mut">Personne pour l\'instant : vous répondez seul.</p>'}`;
};
const cBar = (kind, h = '') => `<form class="cbar" data-form="cSend" data-kind="${kind}" data-h="${h}">${kind === 'chat' ? '<button type="button" class="bt" data-a="askBot" aria-label="Demander à ConfiaBot"><img src="i3/robot.webp" alt=""></button>' : ''}<input id="cmsg" maxlength="${kind === 'dm' ? 1000 : 500}" autocomplete="off" enterkeyhint="send" placeholder="Écrire un message…" aria-label="Message"><button type="submit" aria-label="Envoyer">➤</button></form>`;
const mRow = (m, right) => `<div class="frow">${avImg(m.a)}<div><b>${esc(m.p)}</b><span>${[m.city, `Niveau ${m.lvl}`].filter(Boolean).map(esc).join(' · ')}</span>${m.likes?.length ? `<span>${m.likes.slice(0, 4).map(esc).join('  ')}</span>` : ''}</div>${right}</div>`;
V.communaute = async tab => {
  await loadAv();
  const inn = !!S.com?.joined && isVerified();
  S.cNews = inn ? (await sb.rpc('community_badge')).data || 0 : 0;
  const tm = await loadTeam();
  const head = `<div class="chead"><a href="#accueil" aria-label="Fermer et revenir à Confia">←</a><b>Confia Communauté</b><a class="magic" href="#mon">✨ Mon Confia${tm.mine ? ` <i>${tm.mine}</i>` : ''}</a></div>`;
  if (!inn && tab) return `${head}${cTabs(tab)}<div class="lock"><h3>Réservé aux membres</h3><p>Choisissez votre pseudo et votre avatar pour vous faire des amis.</p>${cJoin()}</div>`;
  if (tab === 'trouver') {
    S.fCity ??= S.com.city || '';
    const list = await rpc('members_find', { p_city: S.fCity, p_like: S.fLike || '' });
    return `${head}${cTabs(tab)}<form data-form="cFind" class="cfind"><input id="fc" value="${esc(S.fCity)}" placeholder="Ville" aria-label="Ville" enterkeyhint="search"><button class="sm" type="submit">Chercher</button></form>
    <div class="chips">${['', ...LIKES].map(l => `<button class="chip ${(S.fLike || '') === l ? 'on' : ''}" data-a="cLike" data-x="${l}">${l || 'Tous'}</button>`).join('')}</div>
    ${list.map(m => mRow(m, m.link === 'ami' ? `<a class="sm mint" href="#ami-${m.h}">Écrire</a>` : m.link === 'envoyee' ? '<span class="tiny">Demandé ✓</span>' : `<button class="sm vio" data-a="fAsk" data-x="${m.h}">${m.link === 'recue' ? 'Accepter' : 'Ajouter'}</button>`)).join('') || `<p class="mut" style="padding:20px 0">Personne pour l'instant${S.fCity ? ' dans cette ville. Effacez la ville pour voir tout le monde.' : '. Partagez Confia pour agrandir la communauté !'}</p><button class="btn alt" data-a="share">Inviter des amis</button>`}`;
  }
  if (tab === 'amis') {
    const [all, bl] = await Promise.all([rpc('friends_list'), rpc('my_blocks')]);
    const rec = all.filter(m => m.link === 'recue'), fr = all.filter(m => m.link === 'ami'), env = all.filter(m => m.link === 'envoyee');
    return `${head}${cTabs(tab)}${rec.length ? `<h3 class="sec">Demandes reçues</h3>${rec.map(m => `${mRow(m, '')}<div class="row2"><button class="btn" data-a="fAns" data-x="${m.h}" data-k="1">Accepter</button><button class="btn alt" data-a="fAns" data-x="${m.h}">Refuser</button></div>`).join('')}` : ''}
    <h3 class="sec">Mes amis</h3>${fr.map(m => `<a class="frow" href="#ami-${m.h}">${avImg(m.a)}<div><b>${esc(m.p)}</b><span class="last">${esc(m.last || 'Dites-lui bonjour')}</span></div>${m.unread ? `<span class="nb">${m.unread}</span>` : ''}</a>`).join('') || '<p class="mut">Pas encore d\'amis. <a href="#communaute-trouver">Trouver des amis</a></p>'}
    ${env.length ? `<h3 class="sec">Demandes envoyées</h3>${env.map(m => mRow(m, '<span class="tiny">En attente</span>')).join('')}` : ''}
    ${bl.length ? `<h3 class="sec">Bloqués</h3>${bl.map(m => mRow(m, `<button class="sm line" data-a="cUnblock" data-x="${m.h}">Débloquer</button>`)).join('')}` : ''}`;
  }
  setTimeout(() => chatLoop('chat', '', true), 0);
  return `${head}${cTabs('')}<p class="tiny" style="text-align:center;margin:8px 0">Chat public, visible par tous. Un message envoyé ne peut plus être supprimé. Ne donnez pas vos coordonnées.<br>ConfiaBot 🤖 est une IA (Claude, d'Anthropic) : il lit les messages du chat, y répond et peut se tromper.</p><div id="chat" aria-live="polite"><p class="mut">Chargement…</p></div>${inn ? cBar('chat') : `<div class="cbar">${cJoin()}</div>`}`;
};
V.ami = async h => {
  if (!S.com?.joined) return V.communaute();
  await loadAv();
  const { who } = await rpc('dm_read', { p_h: h });
  S.dm = who; setTimeout(() => chatLoop('dm', h, true), 0);
  return `<div class="chead"><a href="#communaute-amis" aria-label="Retour">←</a>${avImg(who.a, 's')}<b>${esc(who.p)}</b><button data-a="friendMenu" data-x="${h}" aria-label="Options">⋯</button></div><div id="chat" style="padding-top:8px"><p class="mut">Chargement…</p></div>${cBar('dm', h)}`;
};

V.aide = async () => `<a class="back" href="#${S.session ? 'profil' : 'missions'}">← Retour</a><h2>Comment ça marche</h2>
  <div class="card"><h3>Prix et commission</h3><p>Le demandeur fixe le prix de la mission. Confia prélève une commission de <b>${COM} %</b> sur ce prix, et l'intervenant reçoit le reste.</p>
  <p class="tiny">Exemple : le demandeur paie ${eur(8000)}, Confia garde ${eur(8000 - net(8000))}, l'intervenant reçoit ${eur(net(8000))}. Les prix affichés à l'intervenant sont toujours ceux qu'il reçoit, commission déjà retirée.</p></div>
  <div class="card"><h3>Paiement</h3><p>Le demandeur paie quand il accepte un intervenant. L'argent reste bloqué, puis il arrive dans le porte-monnaie de l'intervenant une fois la mission validée. L'intervenant le vire quand il veut sur son compte bancaire : virement classique gratuit, ou virement instantané avec 1 % de frais, affichés avant de valider.</p></div>
  <div class="card"><h3>Validation</h3><p>À la fin, le demandeur donne un code à l'intervenant. Selon la mission, l'intervenant envoie aussi des photos avant / après. Le demandeur a ensuite 6 h pour valider ou signaler un problème. Sans réponse, l'intervenant est payé, sauf s'il n'a pas eu le code ou si la mission a duré à peine quelques minutes : dans ce cas, le demandeur doit répondre, ou Confia décide.</p></div>
  <div class="card"><h3>En cas de litige</h3><p>${REGLE_LITIGE}</p></div>
  <div class="card"><h3>Points et classement</h3><p>À date égale, les demandes des personnes qui ont le plus de points s'affichent en premier. Le demandeur voit aussi en premier les candidats qui ont le plus de points. La note en étoiles reste toujours affichée.</p>${SCORE_RULES}</div>
  <div class="card"><h3>Annulation</h3><p><b>Demandeur :</b> moins de 24 h avant le début, 30 % du prix sont retenus, dont la moitié pour l'intervenant. Si personne n'est venu, touchez « L'intervenant n'est pas venu » 15 minutes après l'heure : vous êtes remboursé en totalité.</p><p><b>Intervenant :</b> moins de 24 h avant le début, ou en cas d'absence, un carton jaune et 48 h sans pouvoir postuler. Au 2e carton jaune en 12 mois, le compte est exclu. Pas de carton si la mission a été payée moins de 2 h avant le début.</p></div>
  <p class="tiny" style="margin-top:16px"><a href="#cgu">Conditions d'utilisation</a> · <a href="#confidentialite">Confidentialité</a> · <a href="#mentions">Mentions légales</a></p>
  <p class="tiny">Avatars : Pablo Stanley, Zoish, Lisa Wischofsky, Draftbit et Ashley Seo (CC BY 4.0 pour ces trois derniers), avec DiceBear.</p>`;

// ───────── Pages légales ─────────
const ED = 'Elodie Veron';
const SIRET = '<span class="todo">entreprise en cours de création, numéro à venir</span>';
const ADR = '<span class="todo">adresse à publier à la création de l\'entreprise</span>';
const MAIL = '<a href="mailto:contact@service-confia.com">contact@service-confia.com</a>';
const TEST = '<div class="card" style="border:2px solid #d9a93a"><b>Application en test</b><p style="margin:6px 0 0">Confia n\'est pas ouverte au public. Seuls des comptes de test l\'utilisent, et aucun paiement réel n\'y est effectué. Les informations d\'immatriculation seront publiées à la création de l\'entreprise.</p></div>';
const legalNav = cur => `<p class="tiny lnav">${[['cgu', 'Conditions'], ['confidentialite', 'Confidentialité'], ['mentions', 'Mentions légales']].map(([h, t]) => h === cur ? `<b>${t}</b>` : `<a href="#${h}">${t}</a>`).join(' · ')}</p>`;
const legalHead = (t, cur) => `<a class="back" href="#${S.session ? 'profil' : 'missions'}">← Retour</a><h2>${t}</h2>${legalNav(cur)}<p class="tiny mut">Dernière mise à jour : 29 décembre 2026.</p>`;

V.mentions = async () => `${legalHead('Mentions légales', 'mentions')}

${TEST}<div class="card"><h3>Éditeur du site</h3><p>Le site confia-service.fr et l'application Confia sont édités par ${ED}, ${ADR}.<br>Numéro SIRET : ${SIRET}.<br>Directeur de la publication : ${ED}.<br>Contact : ${MAIL}.</p>
<p class="tiny">Confia n'est pas une entreprise de services à la personne : c'est une plateforme qui met en relation des particuliers.</p></div>
<div class="card"><h3>Hébergement</h3>
<p><b>Site</b> — GitHub, Inc., 88 Colin P. Kelly Jr. Street, San Francisco, CA 94107, États-Unis.</p>
<p><b>Comptes, missions et messages</b> — Supabase, Inc., 970 Toa Payoh North, Singapour, sur des serveurs situés en Irlande (Amazon Web Services, région eu-west-1).</p></div>
<div class="card"><h3>Prestataires</h3>
<p><b>Paiements</b> — Stripe Payments Europe, Limited, The One Building, 1 Grand Canal Street Lower, Dublin 2, Irlande.</p>
<p><b>Emails</b> — Resend, Inc., États-Unis.</p>
<p><b>Cartes</b> — OpenStreetMap, fournies par la Fondation OpenStreetMap.</p>
<p><b>ConfiaBot</b> — Anthropic, PBC, États-Unis.</p></div>
<div class="card"><h3>Propriété intellectuelle</h3><p>Le nom Confia, le logo, les textes et les images du site appartiennent à l'éditeur. Les avatars proviennent de DiceBear, sous licence libre, et sont crédités dans la page « Comment ça marche ». Les cartes proviennent d'OpenStreetMap, sous licence ODbL.</p>
<p>Les photos, les textes et les messages publiés par les membres restent la propriété de leurs auteurs. En les publiant, le membre autorise Confia à les afficher dans l'application.</p></div>
<div class="card"><h3>Signaler un contenu</h3><p>Pour signaler un contenu illicite, utilisez le bouton <b>Signaler</b> présent sur chaque mission et sur chaque message, ou écrivez à ${MAIL}. Chaque signalement est examiné par l'équipe Confia.</p></div>
<div class="card"><h3>Médiation</h3><p>En cas de litige avec Confia, vous pouvez recourir gratuitement à un médiateur de la consommation. <span class="todo">[à compléter : nom et site du médiateur, à choisir une fois l'entreprise déclarée]</span></p>
<p class="tiny">Plateforme européenne de règlement des litiges : ec.europa.eu/consumers/odr</p></div>`;

V.confidentialite = async () => `${legalHead('Confidentialité', 'confidentialite')}

${TEST}<div class="card"><p><b>En résumé.</b> Confia garde vos données pour faire fonctionner les missions et les paiements, rien d'autre. Vos données ne sont jamais vendues. Vous pouvez demander à tout moment ce que nous avons sur vous, et demander à tout effacer.</p></div>
<div class="card"><h3>Qui est responsable</h3><p>${ED}, ${ADR}, est responsable du traitement de vos données. Contact : ${MAIL}.</p></div>
<div class="card"><h3>Ce que nous enregistrons</h3>
<p><b>Votre compte</b> — prénom, nom, email, téléphone, date et lieu de naissance, photo de profil, adresse du domicile, mot de passe (sous forme chiffrée, illisible même par nous).</p>
<p><b>Vos missions</b> — titre, description, catégorie, adresse, créneau, prix, photos avant et après, codes de validation, notes et avis.</p>
<p><b>Votre position</b> — celle de l'intervenant, de 10 minutes avant le début jusqu'à la fin de la mission, visible en direct par le demandeur puis effacée. Seules restent celles du début, de la fin et des photos, pour prouver qu'il était bien sur place. Votre position n'est jamais suivie en dehors de ces moments.</p>
<p><b>Vos paiements</b> — montants, dates, état des virements. Votre numéro de carte bancaire et votre IBAN ne passent pas par Confia : ils sont saisis directement chez Stripe, qui est notre prestataire de paiement, et nous ne les voyons jamais.</p>
<p><b>La communauté</b> — pseudo, avatar, ville, centres d'intérêt, messages publics, messages privés, amis.</p>
<p><b>Votre identité</b> — la pièce d'identité et le selfie sont vérifiés par Stripe Identity et ne sont pas conservés par Confia. Le justificatif de domicile est enregistré le temps de la vérification.</p>
<p><b>Technique</b> — adresse IP, date et heure des connexions, type d'appareil.</p></div>
<div class="card"><h3>Pourquoi, et à quel titre</h3>
<p><b>Pour exécuter le contrat</b> — créer votre compte, publier et réaliser les missions, gérer les paiements, les annulations et les litiges, faire fonctionner la communauté.</p>
<p><b>Parce que la loi l'impose</b> — vérifier votre identité et votre domicile, conserver les factures, répondre aux demandes des autorités, déclarer les revenus des intervenants à l'administration fiscale.</p>
<p><b>Parce que c'est notre intérêt légitime</b> — assurer la sécurité du service, empêcher les fraudes et les abus, modérer les contenus, améliorer l'application.</p>
<p><b>Parce que vous l'avez accepté</b> — le partage de votre position et les notifications sur votre téléphone. Vous pouvez les refuser ou les retirer à tout moment, dans les réglages de votre téléphone.</p></div>
<div class="card"><h3>Qui peut les voir</h3>
<p><b>Les autres membres</b> — ils voient votre prénom, l'initiale de votre nom, votre photo, votre note, vos badges de vérification et vos points. Ils ne voient jamais votre email, votre téléphone, ni votre nom complet. Votre adresse exacte n'est transmise qu'à l'intervenant retenu, une fois la mission payée, et il ne la voit plus une fois la mission terminée.</p>
<p><b>L'équipe Confia</b> — l'administrateur et les aidants qu'il désigne peuvent lire les signalements et les messages envoyés à « Mon Confia ».</p>
<p><b>Nos prestataires</b> — Supabase (hébergement, Irlande), Stripe (paiements et vérification d'identité, Irlande), Resend (emails, États-Unis), Anthropic (ConfiaBot, États-Unis), GitHub (hébergement du site, États-Unis), Apple, Google et Mozilla (notifications sur le téléphone).</p>
<p><b>Les autorités</b> — l'administration fiscale, sur demande ou au titre des obligations déclaratives, et la justice ou la police sur réquisition.</p>
<p>Vos données ne sont ni vendues, ni louées, ni utilisées pour de la publicité.</p></div>
<div class="card"><h3>ConfiaBot et l'intelligence artificielle</h3><p>Les messages du chat public sont envoyés à Anthropic (Claude) pour que ConfiaBot puisse répondre. N'écrivez donc jamais d'information personnelle dans le chat public. Les messages privés entre amis et ceux de « Mon Confia » ne sont jamais envoyés à une intelligence artificielle : ce sont des personnes de l'équipe qui y répondent.</p></div>
<div class="card"><h3>En dehors de l'Europe</h3><p>Certains prestataires sont établis aux États-Unis. Les transferts sont encadrés par les clauses contractuelles types de la Commission européenne, et par le cadre de protection des données UE–États-Unis pour les entreprises qui y sont certifiées.</p></div>
<div class="card"><h3>Combien de temps</h3>
<p>Compte : tant qu'il existe, puis 3 ans après votre dernière connexion.</p>
<p>Missions, paiements et factures : 10 ans, comme l'impose la loi comptable.</p>
<p>Intervenant payé qui ferme son compte : nom, date et lieu de naissance, adresse et montants reçus sont gardés à part 10 ans, seulement pour la déclaration obligatoire aux impôts.</p>
<p>Photos de validation et positions : 3 ans, le temps de pouvoir traiter un litige.</p>
<p>Justificatif de domicile : supprimé au plus tard 1 an après la vérification.</p>
<p>Inscription abandonnée : si vous commencez une inscription sans la terminer, votre photo et les informations saisies sont effacées automatiquement sous 24 h.</p>
<p><b>Les proches que vous déclarez.</b> Si vous organisez une intervention chez quelqu'un qui n'utilise pas l'application, vous nous confiez ses nom, adresse, téléphone et vos consignes. Vous devez l'avoir informé et obtenu son accord : c'est la condition pour l'ajouter. Ces informations ne servent qu'à réaliser l'intervention. L'intervenant ne voit que le prénom et le lien de parenté avant de postuler ; le nom complet et le téléphone lui sont donnés avec l'adresse, une fois la mission payée. Vous pouvez retirer un proche à tout moment, ses coordonnées sont alors effacées. Elles le sont aussi si vous fermez votre compte. Cette personne peut nous écrire pour demander leur effacement, ou refuser qu'elles soient conservées.</p>
<p>Messages de la communauté : tant que votre compte existe.</p>
<p>Données de connexion : 1 an, comme l'impose la loi.</p>
<p>Copies de secours chiffrées : 30 jours. Une donnée effacée peut y rester pendant ce délai, sans être utilisée.</p></div>
<div class="card"><h3>Vos droits</h3><p>Vous pouvez demander à voir vos données, à les corriger, à les effacer, à les récupérer dans un fichier, à limiter leur utilisation, ou vous opposer à certains traitements. Vous pouvez aussi donner des instructions sur ce qu'il advient de vos données après votre décès.</p>
<p>Écrivez à ${MAIL}. Nous répondons sous un mois. Une pièce d'identité peut vous être demandée en cas de doute.</p>
<p>Certaines données ne peuvent pas être effacées tant que la loi nous oblige à les garder, par exemple les factures.</p>
<p><b>Fermer votre compte.</b> Vous pouvez le faire vous-même, à tout moment, en bas de la page <b>Mon profil</b>. Vos nom, téléphone, date et lieu de naissance, adresse, justificatif de domicile, photo, pseudo, messages privés et amis sont effacés immédiatement. La fermeture est refusée tant qu'une demande, une candidature ou une mission est en cours, pour protéger l'autre personne. Si vous avez été payé comme intervenant, nous gardons à part ce que la déclaration aux impôts exige. Si un carton vous a été attribué, nous conservons une empreinte chiffrée de votre identité, sans votre nom, uniquement pour empêcher la création d'un nouveau compte tant que ce carton compte (12 mois), ou sans limite en cas d'exclusion. Vous n'avez plus accès à l'application ? <a href="supprimer-mon-compte.html">Demandez la suppression ici</a>.</p>
<p>Si notre réponse ne vous convient pas, vous pouvez saisir la CNIL, 3 place de Fontenoy, 75007 Paris, ou cnil.fr.</p></div>
<div class="card"><h3>Cookies</h3><p>Confia n'utilise aucun cookie publicitaire et ne mesure pas votre audience. L'application garde seulement sur votre téléphone ce qu'il faut pour vous maintenir connecté. Ces éléments sont indispensables au fonctionnement du service et ne nécessitent pas votre consentement.</p></div>
<div class="card"><h3>Sécurité</h3><p>Les échanges sont chiffrés. Les mots de passe sont enregistrés sous une forme illisible. L'accès aux données est limité et contrôlé. En cas de fuite de données vous concernant, vous serez prévenu si elle présente un risque élevé pour vous.</p></div>`;

V.cgu = async () => `${legalHead("Conditions d'utilisation", 'cgu')}

${TEST}<div class="card"><h3>1. Ce qu'est Confia</h3><p>Confia met en relation des particuliers : d'un côté des personnes qui ont besoin d'aide, de l'autre des personnes qui proposent leurs services.</p>
<p><b>Confia n'est ni employeur, ni agence, ni entreprise de services à la personne.</b> Confia n'est pas partie au contrat conclu entre le demandeur et l'intervenant, et n'exécute aucune mission. Son rôle est d'organiser la mise en relation, de sécuriser le paiement et de trancher les litiges selon les règles ci-dessous.</p></div>
<div class="card"><h3>2. S'inscrire</h3><p>Il faut avoir 18 ans, créer un compte à son vrai nom, et fournir une pièce d'identité, un selfie et un justificatif de domicile. Les informations doivent être exactes. Un compte est personnel et ne se prête pas.</p></div>
<div class="card"><h3>3. Prix, commission et paiement</h3><p>Le demandeur fixe le prix. Confia prélève une commission de <b>${COM} %</b> sur ce prix, et l'intervenant reçoit le reste. Les prix affichés à l'intervenant sont toujours ceux qu'il recevra, commission déjà retirée.</p>
<p>Le demandeur paie au moment où il accepte un intervenant. L'argent est conservé par Stripe, notre prestataire de paiement, et n'est versé à l'intervenant qu'une fois la mission validée.</p>
<p>Le virement classique est gratuit. Le virement instantané coûte 1 % du montant, à la charge de l'intervenant, affiché avant chaque virement.</p></div>
<div class="card"><h3>4. Réaliser et valider une mission</h3><p>À la fin, le demandeur donne un code à l'intervenant, qui le saisit dans l'appli. Selon la catégorie, l'intervenant envoie aussi une photo avant et une photo après. Le demandeur a ensuite 6 heures pour valider ou signaler un problème. Sans réponse de sa part, l'intervenant est payé automatiquement. Sans code de fin, rien n'est payé automatiquement : le demandeur valide lui-même, ou l'équipe Confia décide d'après les preuves.</p>
<p>La position de l'intervenant est enregistrée au début de la mission. Si une photo est prise à plus de 500 mètres de l'adresse ou sans position, ou si la mission a duré à peine quelques minutes, il n'y a pas de paiement automatique : le demandeur doit valider lui-même. Sans réponse sous 48 heures, l'équipe Confia tranche.</p></div>
<div class="card"><h3>5. Annuler</h3><p><b>Le demandeur</b> annule gratuitement plus de 24 h avant le début. Moins de 24 h avant, 30 % du prix sont retenus : la moitié dédommage l'intervenant, l'autre moitié revient à Confia. Une fois l'heure passée, on n'annule plus : si l'intervenant n'est pas venu, le demandeur le signale et il est remboursé en totalité, sauf si l'intervenant répond dans les 2 heures. Le reste est remboursé sur la carte utilisée pour payer.</p>
<p><b>L'intervenant</b> qui annule moins de 24 h avant, ou qui ne se présente pas, reçoit un carton jaune et ne peut plus postuler pendant 48 heures. Le demandeur est intégralement remboursé. Au deuxième carton jaune en 12 mois, le compte est exclu définitivement. Aucun carton n'est donné si la mission a été payée moins de 2 heures avant le début.</p></div>
<div class="card"><h3>6. Litiges</h3><p>En cas de problème, chacun peut appuyer sur <b>Signaler</b>. L'argent reste bloqué. L'équipe Confia examine les preuves disponibles — photos, horaires, position, code — et décide : payer l'intervenant, rembourser le demandeur, ou partager le montant en deux.</p><p>${REGLE_LITIGE}</p><p>Cette décision est prise de bonne foi et ne prive personne de ses droits devant la justice.</p></div>
<div class="card"><h3>7. Impôts et cotisations</h3><p>Les sommes reçues par l'intervenant sont un revenu. <b>C'est à lui de les déclarer</b> et de payer les cotisations sociales éventuelles. Confia n'est pas son employeur et ne retient ni impôt ni cotisation à sa place.</p>
<p>Si cette activité devient régulière, l'intervenant doit en principe se déclarer, par exemple comme micro-entrepreneur. Confia transmet chaque année à l'administration fiscale le récapitulatif des sommes perçues, comme la loi l'y oblige, et vous retrouvez les mêmes montants dans votre porte-monnaie, « Mes revenus par année ».</p>
<p>Pour en savoir plus : <a href="https://www.impots.gouv.fr" target="_blank" rel="noopener">impots.gouv.fr</a> et <a href="https://www.urssaf.fr" target="_blank" rel="noopener">urssaf.fr</a>.</p></div>
<div class="card"><h3>8. Ce qui est interdit</h3><p>Publier une fausse identité, un faux avis, ou une mission mensongère. Demander à être payé en dehors de Confia pour contourner la commission. Échanger ses coordonnées dans le chat public, une demande, une candidature ou un avis. Insulter, menacer, harceler, discriminer. Publier du contenu sexuel, haineux ou illégal. Proposer ou demander un travail dangereux ou réservé à un professionnel : gaz, électricité, toiture, amiante, soins médicaux, garde d'enfant de moins de 3 ans.</p>
<p>Confia peut masquer un contenu, donner un carton, suspendre ou exclure un compte qui ne respecte pas ces règles. La personne reçoit la raison et peut demander à une personne de l'équipe de relire la décision, à ${MAIL}. Ses missions à venir sont alors annulées et remboursées. Un paiement contesté auprès de la banque bloque les nouvelles demandes jusqu'à la réponse de la banque.</p></div>
<div class="card"><h3>9. La communauté</h3><p>Le chat public est visible par tous, y compris par les visiteurs non inscrits. Un message publié ne peut plus être supprimé par son auteur. ConfiaBot est un robot : ses réponses peuvent être fausses et ne remplacent ni un médecin, ni un avocat, ni un conseiller financier.</p>
<p>« Mon Confia » est une conversation privée avec l'équipe. Ce sont des personnes, pas une intelligence artificielle, qui répondent. Elles ne sont ni médecins, ni psychologues, ni conseillers financiers.</p></div>
<div class="card"><h3>10. Responsabilité</h3><p>Confia vérifie l'identité et le domicile de ses membres, mais ne peut pas garantir la qualité d'une prestation ni le comportement d'une personne. Le demandeur et l'intervenant restent responsables l'un envers l'autre.</p>
<p>Chacun reste responsable des dommages qu'il cause. Il est fortement conseillé à l'intervenant de disposer d'une assurance responsabilité civile.</p>
<p>Confia s'efforce d'assurer un service continu, sans pouvoir le garantir en cas de panne ou de maintenance.</p></div>
<div class="card"><h3>11. Fermer son compte</h3><p>Vous pouvez fermer votre compte à tout moment, en bas de la page Mon profil ou en écrivant à ${MAIL}, après avoir terminé vos missions en cours et viré l'argent de votre porte-monnaie. L'argent qui y reste est viré sur votre compte bancaire 14 jours après votre dernière mission payée. Si un demandeur conteste un paiement auprès de sa banque, la somme contestée est retenue dans le porte-monnaie jusqu'à la réponse de la banque, puis la décision de Confia.</p></div>
<div class="card"><h3>12. Modification et droit applicable</h3><p>Ces conditions peuvent être modifiées. Les membres sont prévenus avant l'entrée en vigueur des changements. Le droit français s'applique. En cas de litige, une solution amiable est recherchée en priorité, notamment par la médiation indiquée dans les mentions légales.</p></div>`;

V.profil = async () => {
  if (!S.session) return need('voir votre profil');
  const p = pct(S.me), ad = S.priv?.address_status, tm = await loadTeam();
  return `<div class="card who" style="margin-top:16px"><label for="avp" style="margin:0;cursor:pointer">${av(S.me)}</label><input id="avp" type="file" accept="image/*" hidden data-avatar="1"><div><b>${esc(S.me?.first_name)} ${esc(S.priv?.last_name)}</b><span class="tiny">${esc(S.session.user.email)} · ${esc(telLisible(S.priv?.phone))}</span></div></div>
  <div class="card"><div class="vrow"><span class="tiny">Compte vérifié</span><b class="vpc">${p} %</b></div><div class="bar"><i style="width:${p}%"></i></div>
  <button type="button" class="foldb" data-a="fold" aria-expanded="${!!S.fold}" aria-controls="pdet"><span>${S.fold ? 'Masquer le détail' : 'Voir le détail'}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9l7 7 7-7"/></svg></button>
  <div class="fold" id="pdet" ${S.fold ? '' : 'aria-hidden="true"'}><div class="info">${[
    ['Email confirmé', '✓'],
    ['Mobile', S.priv?.phone ? '✓' : 'à ajouter'],
    ['Naissance', S.priv?.birth_city ? `${esc(S.priv.birth_city)} (${esc(S.priv.birth_country || '')})` : '—'],
    ["Pièce d'identité + selfie", S.me?.id_verified ? '✓' : 'à faire'],
    ['Justificatif de domicile', {ok:'✓', pending:'en contrôle', rejected:'refusé', none:'à faire'}[ad] || 'à faire'],
    ['Compte bancaire', S.priv?.payouts_enabled ? '✓' : 'à ajouter pour être payé'],
    ['Partage de position', S.priv?.location_consent_at ? '✓ accepté' : 'non accepté'],
    ['Questionnaire', `${nAns(S.me?.quiz)} / ${nTot(S.me?.quiz)}`],
    ['Points', (S.me?.score || 0).toLocaleString('fr-FR')],
    ['Pseudo', S.com ? esc(S.com.pseudo) : 'à choisir'],
    ['Cartons', S.me?.excluded ? '🟥 exclu définitivement' : S.me?.yellow_cards ? `🟨 × ${S.me.yellow_cards} (au 2e : exclusion)` : 'aucun'],
  ].map(([a, b]) => `<div><span>${a}</span><b>${b}</b></div>`).join('')}</div></div>
  ${!isVerified() ? '<a class="btn" href="#inscription">Terminer ma vérification</a>' : p >= 100 ? '<p class="tiny" style="margin-top:12px"><b>✓ Profil complet.</b> Vous avez le maximum de visibilité.</p>' : ''}
  ${p >= 100 ? '' : `<a class="btn mint" href="#questionnaire">${nAns(S.me?.quiz) ? 'Continuer mon questionnaire' : 'Remplir mon questionnaire'}</a>`}</div>
  <div class="pgrid">${[
    ['#argent', 'monnaie', 'Porte-monnaie'], ['#score', 'etoile', 'Mes points', '', (S.me?.score || 0).toLocaleString('fr-FR')], ['#pseudo', 'avatar', S.com ? 'Pseudo et avatar' : 'Choisir mon pseudo'], ['#notifs', 'cloche', 'Notifications'],
    ['#questionnaire', 'quiz', 'Questionnaire'], ['#motdepasse', 'cle', hasPw() ? 'Mot de passe' : 'Créer mon mot de passe', hasPw() ? '' : '!'], ['#aide', 'aide', 'Comment ça marche'],
    ...(tm.team || S.me?.is_admin ? [['#equipe', 'magie', 'Messages reçus', tm.waiting || '']] : []), ...(S.me?.is_admin ? [['#admin', 'bouclier', 'Modération'], ['#caisse', 'mallette', 'Caisse Confia']] : []),
    ['#proches', 'maison', 'Mes proches'], ['#cgu', 'livre', 'Infos légales'],
  ].map(([h, i, l, n, sub]) => `<a href="${h}">${ico(i)}<span>${l}</span>${sub ? `<small>${sub}</small>` : ''}${n ? `<i class="nb">${n}</i>` : ''}</a>`).join('')}<button data-a="logoutAsk">${ico('sortie')}<span>Se déconnecter</span></button></div>
  <p class="tiny" style="text-align:center;margin:18px 0 4px"><button type="button" class="lien" data-a="closeAsk">Fermer mon compte</button></p>`;
};

// Organiser une mission chez quelqu'un qui n'utilise pas l'application
V.proches = async () => {
  if (!isVerified()) return need('ajouter un proche');
  const { data: ps } = await sb.from('proches').select('*').order('created_at');
  S.proches = ps || [];
  return `<a class="back" href="#profil">← Profil</a><h2>Mes proches</h2>
  <p class="mut">Pour organiser une aide chez quelqu'un qui n'utilise pas l'application : un parent âgé, un voisin, un enfant. Vous publiez, vous payez, vous suivez et vous validez. La personne n'a qu'à ouvrir la porte.</p>
  ${S.proches.map(p => `<div class="card"><b>${esc(p.first_name)} ${esc(p.last_name)}</b>
    <p class="tiny">${esc(REL[p.relation] || 'un proche')} · ${esc(p.address)}, ${esc(p.city)}${p.phone ? ' · ' + esc(telLisible(p.phone)) : ''}</p>
    ${p.notes ? `<p class="tiny">Consignes : « ${esc(p.notes)} »</p>` : ''}
    <div class="row2" style="margin-top:10px"><button class="btn alt" data-a="pourProche" data-x="${p.id}">Publier chez ${esc(p.first_name)}</button>
    <button class="btn alt" data-a="delProche" data-x="${p.id}" data-k="${esc(p.first_name)}">Retirer</button></div></div>`).join('')
    || '<p class="mut" style="padding:12px 0">Vous n\'avez encore ajouté personne.</p>'}
  ${S.proches.length >= 5 ? '<p class="tiny">Vous avez atteint les 5 proches.</p>' : `<div class="card"><h3>Ajouter un proche</h3>
  <div class="row2"><div><label for="nf">Prénom</label><input id="nf" maxlength="40"></div><div><label for="nl">Nom</label><input id="nl" maxlength="40"></div></div>
  <label for="nr">Qui est-ce ?</label><select id="nr">${Object.entries(REL).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
  <label for="nv">Ville</label><input id="nv" maxlength="60" placeholder="Lyon 3e">
  <label for="na">Adresse exacte</label><input id="na" autocomplete="street-address" maxlength="200">
  <label for="np2">Son téléphone (facultatif)</label><input id="np2" type="tel" inputmode="tel" placeholder="04 78 ...">
  <p class="tiny">L'intervenant pourra l'appeler une fois la mission payée, pour prévenir de son arrivée.</p>
  <label for="nn">Consignes utiles (facultatif)</label><textarea id="nn" maxlength="500" placeholder="Ex. Elle entend mal, sonnez longtemps. Le chien aboie mais il est gentil."></textarea>
  <p class="tiny"><b>N'écrivez jamais ici un code d'entrée ni l'endroit d'une clé</b> : les intervenants voient ces consignes avant d'être choisis. Donnez-les par téléphone, une fois la mission payée.</p>
  <label class="accept"><input type="checkbox" id="nok"> <span>Cette personne est au courant et d'accord pour que j'organise des interventions chez elle.</span></label>
  <div id="enp" class="err"></div><button class="btn" data-a="addProche">Ajouter</button></div>`}`;
};

// Ce que gagne Confia : visible par l'administrateur seulement (contrôlé aussi par le serveur)
V.caisse = async () => {
  if (!S.me?.is_admin) return '<p style="padding:20px 0">Accès réservé.</p>';
  const c = await rpc('admin_caisse'), quoi = { released: 'Commission', split: 'Litige partagé', cancelled: 'Annulation tardive' };
  return `<a class="back" href="#profil">← Profil</a><h2>Caisse Confia</h2>
  <div class="lock"><span>Gagné par Confia</span><div class="big">${eur(c.total)}</div></div>
  <div class="card"><div class="info" style="margin-top:0"><div><span>Ce mois-ci</span><b>${eur(c.mois)}</b></div><div><span>Missions payées</span><b>${c.missions}</b></div><div><span>Argent bloqué des missions en cours</span><b>${eur(c.bloque)}</b></div></div></div>
  <a class="btn alt" href="#impots">Déclaration aux impôts</a>
  <p class="tiny">Montants avant les frais de Stripe. L'argent bloqué appartient aux membres, pas à Confia.</p>
  <h3 class="sec">Détail</h3>${c.lignes.length ? `<div class="card"><div class="info" style="margin-top:0">${c.lignes.map(l => `<div><span>${esc(l.title)}<br><span class="tiny">${quoi[l.status]} · ${eur(l.prix)} · ${l.le ? dt(l.le) : ''}</span></span><b>+ ${eur(l.gain)}</b></div>`).join('')}</div></div>` : '<p class="mut">Rien pour le moment.</p>'}
  <a class="btn alt" href="https://dashboard.stripe.com/balance/overview" target="_blank" rel="noopener">Voir le solde réel sur Stripe</a>`;
};

V.questionnaire = async () => {
  if (!S.session) return need('remplir votre profil');
  const q = S.me.quiz || {}, p = pct(S.me);
  const roleBox = `<div class="qq"><b>Vous êtes…</b><div class="chips">${Object.entries(ROLES).map(([k, l]) => `<button class="chip ${q.role === k ? 'on' : ''}" data-a="qrole" data-x="${k}">${l}</button>`).join('')}</div></div>`;
  return `<div class="sticky"><div style="display:flex;justify-content:space-between"><b>Questionnaire facultatif</b><b id="qp">${p} %</b></div><div class="bar" style="margin-top:8px"><i id="qb" style="width:${p}%"></i></div></div>
  <p class="mut">Facultatif, mais conseillé : vos réponses apparaissent sur votre fiche. Les personnes avec qui vous travaillez savent ainsi qui vous êtes et ce que vous attendez ou savez faire, pour que tout se passe bien. Touchez les idées pour aller plus vite, ou écrivez avec vos mots.</p>
  ${roleBox}
  ${!q.role && !nAns(q) ? '<p class="tiny">Choisissez d\'abord votre profil : les questions s\'adaptent.</p>' : qList(q).map((x, i) => { const a = q[x.key] || {}; return `<div class="qq"><b>${i + 1}. ${x.t}</b>
    <div class="chips">${x.ch.map((c, k) => `<button class="chip ${(a.c || []).includes(c) ? 'on' : ''}" data-a="qc" data-x="${x.key}" data-k="${k}">${esc(c)}</button>`).join('')}</div>
    <textarea data-q="${x.key}" placeholder="Vos mots (facultatif)" aria-label="${esc(x.t)}">${esc(a.t)}</textarea></div>`; }).join('') + '<button class="btn" data-a="saveQuiz">Enregistrer</button>'}`;
};

// Exemples affichés selon la sous-catégorie choisie : [titre, description]
const EX = {
  menage: ['Ménage d\'un appartement', 'Ex. 60 m² : cuisine, salon, une chambre. Produits et aspirateur sur place.'],
  repassage: ['Repassage de linge', 'Ex. une vingtaine de vêtements. Fer et table sur place.'],
  repas: ['Préparer des repas', 'Ex. trois repas pour deux personnes, sans sel. Ingrédients sur place.'],
  courses: ['Faire mes courses', 'Ex. supermarché du quartier, une dizaine d\'articles, 2e étage avec ascenseur.'],
  bricolage: ['Fixer deux étagères', 'Ex. deux étagères sur un mur en placo. Chevilles fournies, perceuse à apporter.'],
  peinture: ['Repeindre une chambre', 'Ex. 12 m², murs en blanc, deux couches. Peinture fournie.'],
  montage: ['Monter une armoire', 'Ex. armoire 2 portes, notice et vis fournies.'],
  demenagement: ['Aide pour porter des cartons', 'Ex. 20 cartons et un canapé, 3e étage sans ascenseur. Camion sur place.'],
  jardin: ['Tondre la pelouse', 'Ex. 200 m², tondeuse sur place, déchets à mettre en sac.'],
  compagnie: ['Tenir compagnie', 'Ex. discuter et jouer aux cartes avec ma mère.'],
  sortie: ['Balade au parc', 'Ex. une heure de marche tranquille, avec une canne.'],
  rdv: ['M\'accompagner à un rendez-vous', 'Ex. aller-retour à pied, 15 minutes de marche, attente sur place.'],
  animaux: ['Promener mon chien', 'Ex. petit chien calme, 45 minutes dans le quartier.'],
  info: ['Aide pour mon téléphone', 'Ex. installer une application et transférer mes photos.'],
  administratif: ['Remplir un dossier', 'Ex. m\'aider à remplir un formulaire et à classer mes papiers.'],
  cours: ['Cours de maths niveau collège', 'Ex. une heure sur les fractions, à domicile.'],
  grand_menage: ['Grand ménage avant un état des lieux', 'Ex. appartement vide de 45 m², cuisine et salle de bain à fond.'],
  vitres: ['Nettoyer mes vitres', 'Ex. 6 fenêtres au 1er étage, intérieur et extérieur.'],
  rangement: ['Trier et ranger le garage', 'Ex. garage de 15 m², trier, ranger, mettre en sac.'],
  absence: ['Arroser mes plantes', 'Ex. passer deux fois, arroser 10 plantes et relever le courrier.'],
  pose: ['Poser une tringle à rideaux', 'Ex. deux tringles, murs en béton. Matériel de fixation fourni.'],
  reparation: ['Réparer une porte qui frotte', 'Ex. porte de chambre à raboter ou à régler.'],
  tonte: ['Tondre la pelouse', 'Ex. 200 m², tondeuse sur place, déchets à mettre en sac.'],
  haies: ['Tailler une haie', 'Ex. 10 m de long, 1,80 m de haut. Taille-haie à apporter.'],
  feuilles: ['Ramasser les feuilles', 'Ex. jardin de 100 m², sacs fournis.'],
  terrasse: ['Nettoyer ma terrasse', 'Ex. 20 m² de dalles, nettoyeur haute pression sur place.'],
  lavage_auto: ['Laver ma voiture', 'Ex. intérieur et extérieur, eau et prise sur place.'],
  porter: ['Porter un canapé', 'Ex. du rez-de-chaussée au 2e étage, escalier large, à deux.'],
  livraison: ['Récupérer un petit meuble', 'Ex. table de nuit à récupérer à 5 km et à me déposer.'],
  dechetterie: ['Emmener des encombrants', 'Ex. un matelas et quatre cartons, déchetterie à 3 km.'],
  lecture: ['Lire et jouer', 'Ex. une heure de lecture et de jeux de société avec mon père.'],
  visite: ['Passer voir ma grand-mère', 'Ex. une visite de 30 minutes pour discuter et voir si tout va bien.'],
  chien: ['Promener mon chien', 'Ex. petit chien calme, 45 minutes dans le quartier.'],
  garde_animaux: ['Garder mon chat', 'Ex. rester l\'après-midi avec un chat calme.'],
  nourrir: ['Nourrir mon chat', 'Ex. croquettes, eau et litière. Clés remises avant.'],
  ordinateur: ['Mon ordinateur est lent', 'Ex. nettoyer, mettre à jour et sauvegarder mes photos.'],
  internet: ['Installer ma box', 'Ex. brancher la box et la télé, connecter deux téléphones.'],
  demarches: ['Aide pour une démarche en ligne', 'Ex. créer un compte et remplir un formulaire avec moi.'],
  autre: ['Votre besoin en quelques mots', 'Ce qu\'il faut faire, le matériel fourni, l\'accès…'],
};
// Questions posées selon le type d'aide choisi : les réponses composent la description
const OUI = ['Oui', 'Non'], ETG = ['Rez-de-chaussée', '1er étage', '2e étage', '3e étage ou plus'];
const Q = {
  menage: [['Surface', 'n', 'm²'], ['Nombre de pièces', 'n', ''], ['Produits et aspirateur sur place', 'c', OUI], ['Un animal à la maison', 'c', OUI]],
  grand_menage: [['Surface', 'n', 'm²'], ['Situation', 'c', ['Fin de chantier', 'Après un déménagement', 'Logement très encrassé', 'Avant une remise en location']], ['Produits et matériel sur place', 'c', OUI]],
  vitres: [['Nombre de fenêtres', 'n', ''], ['Étage', 'c', ETG], ['Matériel sur place', 'c', OUI]],
  repassage: [['Nombre de vêtements environ', 'n', ''], ['Fer et table à repasser sur place', 'c', OUI]],
  repas: [['Nombre de repas', 'n', ''], ['Pour combien de personnes', 'n', ''], ['Ingrédients sur place', 'c', OUI], ['Précisions sur les repas', 't', 'Ex. sans sel, sans porc, repas mixés']],
  courses: [['Dans quel magasin', 't', 'Ex. le supermarché du quartier'], ['Nombre d\'articles environ', 'n', ''], ['Étage', 'c', ETG], ['Ascenseur', 'c', OUI]],
  rangement: [['Quelle pièce', 't', 'Ex. le garage, une chambre'], ['Des affaires à évacuer', 'c', OUI]],
  absence: [['Nombre de jours', 'n', 'jours'], ['Ce qu\'il faut faire', 't', 'Ex. arroser les plantes, relever le courrier, ouvrir les volets']],
  bricolage: [['Ce qu\'il faut faire', 't', 'Ex. fixer deux étagères'], ['Type de mur', 'c', ['Placo', 'Béton', 'Brique', 'Pierre', 'Je ne sais pas']], ['Matériel et visserie fournis', 'c', OUI]],
  peinture: [['Surface à peindre', 'n', 'm²'], ['Nombre de couches', 'n', ''], ['Peinture et matériel fournis', 'c', OUI], ['Précisions', 't', 'Ex. murs blancs, plafond compris']],
  montage: [['Quel meuble', 't', 'Ex. une armoire 2 portes'], ['Notice et visserie présentes', 'c', OUI], ['Ancien meuble à démonter', 'c', OUI]],
  pose: [['Ce qu\'il faut poser', 't', 'Ex. trois cadres et une tringle'], ['Type de mur', 'c', ['Placo', 'Béton', 'Brique', 'Pierre', 'Je ne sais pas']], ['Matériel fourni', 'c', OUI]],
  reparation: [['Ce qu\'il faut réparer', 't', 'Ex. une poignée de porte qui ne tient plus'], ['Pièces de rechange fournies', 'c', OUI]],
  jardin: [['Surface du jardin', 'n', 'm²'], ['Ce qu\'il faut faire', 't', 'Ex. désherber et tailler deux arbustes'], ['Outils sur place', 'c', OUI]],
  tonte: [['Surface à tondre', 'n', 'm²'], ['Tondeuse sur place', 'c', OUI], ['Déchets à évacuer', 'c', OUI]],
  haies: [['Longueur de haie', 'n', 'm'], ['Hauteur', 'c', ['Moins d\'1 m', 'Entre 1 et 2 m', 'Plus de 2 m']], ['Outils sur place', 'c', OUI], ['Déchets à évacuer', 'c', OUI]],
  feuilles: [['Surface', 'n', 'm²'], ['Sacs fournis', 'c', OUI]],
  terrasse: [['Surface', 'n', 'm²'], ['Nettoyeur haute pression sur place', 'c', OUI]],
  lavage_auto: [['Ce qu\'il faut laver', 'c', ['Extérieur', 'Intérieur', 'Les deux']], ['Eau et produits sur place', 'c', OUI]],
  demenagement: [['Nombre de cartons environ', 'n', ''], ['Meubles lourds à porter', 'c', OUI], ['Étage', 'c', ETG], ['Ascenseur', 'c', OUI], ['Camion sur place', 'c', OUI]],
  porter: [['Quel meuble', 't', 'Ex. un canapé 3 places'], ['Étage', 'c', ETG], ['Ascenseur', 'c', OUI]],
  livraison: [['Quel objet', 't', 'Ex. un vélo'], ['De quel endroit à quel endroit', 't', 'Ex. de chez moi à Villeurbanne'], ['Véhicule nécessaire', 'c', OUI]],
  dechetterie: [['Ce qu\'il faut jeter', 't', 'Ex. de vieux cartons et un matelas'], ['Volume', 'c', ['Un coffre de voiture', 'Un petit utilitaire', 'Plusieurs voyages']], ['Véhicule nécessaire', 'c', OUI]],
  compagnie: [['Pour qui', 'c', ['Pour moi', 'Pour un proche']], ['Ce qui ferait plaisir', 't', 'Ex. discuter, jouer aux cartes, prendre le café']],
  rdv: [['Où aller', 't', 'Ex. au centre-ville, à 15 minutes à pied'], ['Comment s\'y rendre', 'c', ['À pied', 'En transport en commun', 'En voiture de l\'intervenant', 'En taxi']], ['Attendre sur place et revenir ensemble', 'c', OUI]],
  sortie: [['Où aller', 't', 'Ex. au parc de la Tête d\'Or'], ['Aide à la marche nécessaire', 'c', ['Non', 'Avec une canne', 'Avec un déambulateur', 'En fauteuil roulant']]],
  lecture: [['Pour qui', 'c', ['Pour moi', 'Pour un proche']], ['Ce qui est souhaité', 't', 'Ex. lire le journal, jouer aux cartes']],
  visite: [['À quelle fréquence', 'c', ['Une fois par semaine', 'Deux fois par semaine', 'Tous les jours', 'À voir ensemble']], ['Ce qui est attendu pendant la visite', 't', 'Ex. discuter, vérifier que tout va bien']],
  chien: [['Nombre de chiens', 'n', ''], ['Taille', 'c', ['Petit', 'Moyen', 'Grand']], ['Durée de la promenade', 'c', ['30 minutes', '1 heure', 'Plus d\'une heure']], ['Le chien est-il facile en laisse', 'c', OUI]],
  garde_animaux: [['Quel animal', 't', 'Ex. deux chats'], ['Nombre de jours', 'n', 'jours'], ['Chez moi ou chez l\'intervenant', 'c', ['Chez moi', 'Chez l\'intervenant']]],
  nourrir: [['Quel animal', 't', 'Ex. un chat et des poissons'], ['Visites par jour', 'n', ''], ['Nombre de jours', 'n', 'jours']],
  info: [['Quel appareil', 'c', ['iPhone', 'Téléphone Android', 'Tablette', 'Je ne sais pas']], ['Quel est le problème', 't', 'Ex. je n\'arrive plus à envoyer mes photos']],
  ordinateur: [['Quel ordinateur', 'c', ['Windows', 'Mac', 'Je ne sais pas']], ['Quel est le problème', 't', 'Ex. il est très lent depuis une semaine']],
  internet: [['Quel équipement', 'c', ['Box internet', 'Télévision', 'Les deux']], ['Quel est le problème', 't', 'Ex. le wifi ne marche plus dans la chambre']],
  demarches: [['Quelle démarche', 't', 'Ex. créer un compte sur un site, remplir un formulaire en ligne'], ['Avez-vous vos identifiants', 'c', OUI]],
  cours: [['Quelle matière', 't', 'Ex. mathématiques'], ['Quelle classe', 't', 'Ex. 4e'], ['Durée souhaitée', 'c', ['1 heure', '1 h 30', '2 heures']]],
  administratif: [['Quel type de papier', 't', 'Ex. un dossier de retraite, une déclaration'], ['Avez-vous tous les documents', 'c', OUI]],
  autre: [],
};
const qBox = c => !(Q[c] || []).length ? '' : `<div class="card"><h3 style="margin-top:0">Quelques précisions</h3><p class="tiny">Répondez à ce que vous pouvez : plus c'est précis, plus vous recevrez de candidatures. Tout est facultatif.</p>
  ${Q[c].map(([l, t, x], i) => `<label for="q${i}">${l}</label>${
    t === 'n' ? `<div class="unit"><input id="q${i}" type="number" inputmode="numeric" min="0" data-ql="${esc(l)}" data-u="${x}">${x ? `<span>${x}</span>` : ''}</div>`
    : t === 'c' ? `<select id="q${i}" data-ql="${esc(l)}"><option value="">—</option>${x.map(o => `<option>${o}</option>`).join('')}</select>`
    : `<input id="q${i}" maxlength="120" placeholder="${esc(x)}" data-ql="${esc(l)}">`}`).join('')}
  <div id="qsum" class="qsum" aria-live="polite"></div></div>`;
const qLines = () => [...document.querySelectorAll('#pq [data-ql]')].filter(e => e.value.trim())
  .map(e => `${e.dataset.ql} : ${e.value.trim()}${e.dataset.u ? ' ' + e.dataset.u : ''}`);
function qUp() {
  const l = qLines(), b = $('#qsum');
  if (b) b.innerHTML = l.length ? `<b>Ce qui sera écrit sur votre demande :</b><br>${l.map(esc).join('<br>')}` : '';
}

V.publier = async () => {
  if (S.me?.excluded) return `<div class="lock"><h3>🟥 Compte exclu</h3><p class="mut">Votre compte est exclu de Confia. Vous n'êtes pas d'accord ? Écrivez à contact@service-confia.com.</p></div>`;
  if (!isVerified()) return need('publier une demande');
  const d = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  return `<h2>Publier une demande</h2><p class="mut">Vous ne payez que lorsque vous acceptez quelqu'un. L'argent reste bloqué jusqu'à la validation.</p>
  ${S.proche ? `<div class="card resa"><b>🏡 Chez ${esc(S.proche.first_name)} ${esc(S.proche.last_name)}</b>
    <p>${esc(REL[S.proche.relation] || 'un proche')} · ${esc(S.proche.address)}, ${esc(S.proche.city)}</p>
    <p class="tiny">Vous publiez, vous payez, vous suivez et vous validez. ${esc(S.proche.first_name)} n'a qu'à ouvrir la porte. L'intervenant saura qu'il intervient chez un proche et verra vos consignes.</p>
    <button class="btn alt" data-a="annulerProche">Non, c'est pour moi</button></div>` : ''}
  ${S.wanted ? `<div class="card resa"><b>🤝 Réservée à ${esc(S.wanted.name)}</b>
    <p>Elle sera prévenue dès la publication et aura votre demande pour elle seule pendant 24 h.</p>
    <p class="tiny">Elle reste libre d'accepter, de proposer un autre tarif ou de décliner. Si elle décline ou ne répond pas, votre demande s'ouvre à tous.</p>
    <button class="btn alt" data-a="annulerWanted">Ouvrir à tout le monde tout de suite</button></div>` : ''}
  <label>1. Quel type d'aide ?</label>
  <div class="choix ic" id="pg">${GROUPS.map(([g, , d], i) => `<button data-a="pickGroup" data-x="${i}">${ico(d)}<span>${g}</span></button>`).join('')}</div>
  <p class="tiny">Non proposés sur Confia : soins, garde d'enfants, transport de personnes, travaux de gaz ou d'électricité, et toute prestation à caractère sexuel.</p>
  <div id="psub"></div><input type="hidden" id="pc">
  <div id="prest" hidden>
  <p class="card" id="pval" style="font-size:14px"></p>

  <section class="bloc"><h3 class="bt"><span class="num">3</span>Votre demande</h3>
  <div id="pq"></div>
  <label for="pd">Description de la demande</label>
  <textarea id="pd" maxlength="2000" rows="4" placeholder="Ce qu'il faut faire, le matériel fourni, comment entrer…"></textarea>
  <p class="tiny">Les photos ne sont pas demandées ici : elles seront prises par l'intervenant au moment de la mission.</p>
  </section>

  <section class="bloc"><h3 class="bt"><span class="num">4</span>Votre prix</h3>
  <div class="ask"><b>Avant de fixer votre prix</b><br>Confia prélève une commission de ${COM} % sur ce montant. L'intervenant reçoit le reste.</div>
  <label for="pp">Prix que vous payez (€)</label><input id="pp" type="number" inputmode="decimal" min="5" step="1" placeholder="60"><p class="tiny" id="pnet" style="margin:6px 0 0"></p>
  </section>

  <section class="bloc"><h3 class="bt"><span class="num">5</span>Où et quand</h3>
  <label for="pv">Ville / quartier <span class="hint">visible par tous</span></label><input id="pv" placeholder="Lyon 3e" value="${esc(S.proche?.city || '')}"${S.proche ? ' readonly' : ''}>
  <label for="pa">Adresse exacte <span class="hint">donnée seulement après paiement</span></label><input id="pa" autocomplete="street-address" value="${esc(S.proche ? S.proche.address : (S.priv?.postal_address || ''))}"${S.proche ? ' readonly' : ''}>
  ${S.proche ? `<p class="tiny">Adresse de ${esc(S.proche.first_name)}. Pour la changer, modifiez la fiche dans <a href="#proches">Mes proches</a>.</p>` : ''}
  <label for="pda">Date</label><input id="pda" type="date" value="${d}">
  <div class="row2"><div><label for="ps">Début</label><input id="ps" type="time" value="10:00"></div><div><label for="pe">Fin</label><input id="pe" type="time" value="12:00"></div></div>
  </section>

  <div id="ep" class="err"></div><button class="btn big-go" data-a="publish">Publier ma demande</button></div>`;
};

const JST = {awaiting_payment:'Acceptée — attente du paiement', paid:'Payée — à réaliser', in_review:'En attente de validation', disputed:'Litige — arbitrage en cours', released:'Terminée — paiement versé', refunded:'Remboursée au demandeur', split:'Partagée 50/50', cancelled:'Annulée'};

// Ce que risque le demandeur s'il ne répond pas : dépend du contrôle de position des photos
const reviewNote = (j, w) => j.position_flag
  ? `<div class="ask"><b>⚠️ ${esc(j.position_flag)}</b><br>Regardez bien les photos avant de répondre. Votre argent reste bloqué tant que vous n'avez pas répondu.</div>`
  : `<p class="tiny"><b>Il vous reste ${left(j.review_deadline)}</b> pour valider ou signaler. Sans réponse, ${nm(w)} est payé automatiquement.</p>`;

V.suivi = async () => {
  if (!S.session) return need('suivre vos missions');
  const uid = S.session.user.id;
  const { data: mine } = await sb.from('reviews').select('job_id, stars').eq('author', uid);
  S.myReviews = Object.fromEntries((mine || []).map(r => [r.job_id, r.stars]));
  const [offers, myJobs, myMissions] = await Promise.all([
    sb.from('offers').select('*, missions(title, slot_start, slot_end, city, status)').eq('worker', uid).in('status', ['pending','refused']).order('created_at', {ascending:false}).limit(30),
    sb.from('jobs').select('*, missions(*), worker_p:profiles!jobs_worker_fkey(id,first_name,last_initial,avatar_url,id_verified,address_ok,rating,rating_count,score,missions_done,quiz), req_p:profiles!jobs_requester_fkey(id,first_name,last_initial,avatar_url,id_verified,address_ok,rating,rating_count,score,missions_done,quiz)').or(`worker.eq.${uid},requester.eq.${uid}`).order('created_at', {ascending:false}).limit(50),
    sb.from('missions').select('*, jobs(id), offers(*, w:profiles!offers_worker_fkey(id,first_name,last_initial,avatar_url,id_verified,address_ok,rating,rating_count,score,missions_done,quiz))').eq('requester', uid).in('status', ['open', 'closed']).order('created_at', {ascending:false}).limit(60),
  ]);
  const jobs = myJobs.data || [];
  const work = jobs.filter(j => j.worker === uid), asked = jobs.filter(j => j.requester === uid);
  const codes = {};
  const needCode = asked.filter(j => j.status === 'paid').map(j => j.id);
  if (needCode.length) { const { data } = await sb.from('job_secrets').select('*').in('job_id', needCode); (data || []).forEach(s => codes[s.job_id] = s.code); }
  const pics = {};
  for (const j of asked.filter(j => j.status === 'in_review' && j.before_path))
    pics[j.id] = await Promise.all([j.before_path, j.after_path].map(async p => (await sb.storage.from('proofs').createSignedUrl(p, 900)).data?.signedUrl));

  const badge = s => `<span class="badge ${s === 'disputed' ? 'r' : ['released','paid'].includes(s) ? '' : 'o'}">${JST[s]}</span>`;
  const workCard = j => `<div class="card">${badge(j.status)}<div class="who" style="margin-top:8px">${av(j.req_p)}<h3>${esc(j.missions.title)}</h3></div>
    <p class="tiny">${nm(j.req_p)} · ${starTxt(j.req_p)} · ${slot(j.missions)}${['cancelled', 'refunded', 'split'].includes(j.status) ? '' : ` · vous recevez ${eur(j.price_cents - j.fee_cents)}`}</p>${ficheLink(j.req_p)}${verdict(j, true)}
    ${j.status === 'awaiting_payment' ? `<p class="tiny">${nm(j.req_p)} doit payer dans l'appli. Ne vous déplacez pas avant le paiement.</p>` : ''}
    ${j.status === 'paid' ? `<a class="btn" href="#travail-${j.id}">${j.started_at ? 'Reprendre la mission' : 'Ouvrir la mission'}</a>` : ''}
    ${j.status === 'cancelled' ? `<p class="tiny">${POURQUOI.intervenant[j.cancel_reason] ? POURQUOI.intervenant[j.cancel_reason] : j.cancel_reason === 'no_show' ? "Absence : vous n'avez pas commencé la mission. Carton jaune." : j.cancel_reason === 'no_show_sans_carton' ? "Mission non commencée. Elle avait été payée trop près du début : aucun carton." : j.cancelled_by === j.worker ? 'Vous avez annulé cette mission.' : j.cancel_fee_cents ? `Annulée par le demandeur moins de 24 h avant. <b>${eur(Math.round(j.price_cents * .15))} de dédommagement</b> ajoutés à votre porte-monnaie.` : 'Annulée par le demandeur.'}</p>` : ''}
    ${j.status === 'disputed' ? `<a class="btn" href="#litige-${j.id}">Donner ma version</a>` : ''}
    ${j.status === 'in_review' && j.position_flag ? `<p class="tiny"><b>${esc(j.position_flag)}.</b> Le demandeur doit valider lui-même : il n'y a pas de paiement automatique. Sans réponse sous 48 h, un litige s'ouvre : chacun a 14 jours pour donner sa version. <a href="#aide">La règle</a></p>` : j.status === 'in_review' ? `<p class="tiny">Le demandeur a jusqu'au ${dt(j.review_deadline)} pour valider ou signaler (reste ${left(j.review_deadline)}). Sans réponse, vous êtes payé automatiquement.</p>` : ''}
    ${j.status === 'released' ? `<div class="prix"><span>Ajouté à votre porte-monnaie</span><b>${eur(j.price_cents - j.fee_cents)}</b></div><p class="tiny">Cette somme est un revenu : c'est à vous de la déclarer. <a href="#cgu">En savoir plus</a></p><a class="btn" href="#argent">Ouvrir mon porte-monnaie</a>` : ''}${rateBtn(j, j.req_p)}
  </div>`;
  const askCard = j => `<div class="card">${badge(j.status)}<div class="who" style="margin-top:8px">${av(j.worker_p)}<h3>${esc(j.missions.title)}</h3></div>
    <p class="tiny">${nm(j.worker_p)} · ${starTxt(j.worker_p)} · ${slot(j.missions)} · ${eur(j.price_cents)}</p>${ficheLink(j.worker_p)}
    ${j.status === 'awaiting_payment' && Date.parse(j.missions.slot_start) <= Date.now() ? '<p class="tiny">Le créneau est déjà commencé : cette mission ne peut plus être payée. Publiez une nouvelle demande.</p>' : j.status === 'awaiting_payment' ? `<button class="btn mint" data-a="pay" data-x="${j.id}">Payer ${eur(j.price_cents)}</button><p class="tiny">${LITIGE_COURT}</p><p class="tiny">Paiement sécurisé par carte. L'argent reste bloqué jusqu'à la validation.</p>` : ''}
    ${j.status === 'paid' && j.started_at ? `<div class="live"><span class="dot"></span> ${nm(j.worker_p)} a commencé la mission à ${hm(j.started_at)}</div>` : ''}
    ${['paid','in_review'].includes(j.status) ? `<a class="btn" href="#encours-${j.id}">Ouvrir la mission</a>` : ''}
    ${j.status === 'disputed' ? `<a class="btn" href="#litige-${j.id}">Donner ma version</a>` : ''}
    ${avantDebut(j)}
    ${verdict(j, false)}
    ${j.status === 'cancelled' ? `<p class="tiny">${POURQUOI.demandeur[j.cancel_reason] ? POURQUOI.demandeur[j.cancel_reason] + (j.paid_at ? ` Vous êtes remboursé de ${eur(j.price_cents)} ${CARTE}.` : '') : j.cancel_reason === 'no_show' ? "L'intervenant ne s'est pas présenté : vous êtes remboursé en totalité, " + CARTE + '.' : j.cancel_reason === 'no_show_sans_carton' ? "Mission non faite : elle a été confirmée trop tard. Vous êtes remboursé en totalité, " + CARTE + '.' : j.cancel_reason === 'paiement_tardif' ? "Votre paiement est arrivé après le début du créneau : il est remboursé en totalité, " + CARTE + '.' : j.cancel_fee_cents ? `Annulée. ${eur(j.cancel_fee_cents)} de frais retenus. ${eur(j.price_cents - j.cancel_fee_cents)} vous sont remboursés ${CARTE}.` : !j.paid_at ? 'Annulée avant le paiement.' : j.cancelled_by === j.worker ? `Annulée par l'intervenant. Vous êtes remboursé de ${eur(j.price_cents)} ${CARTE}. Votre demande est remise en ligne.` : `Annulée. Vous êtes remboursé de ${eur(j.price_cents)} ${CARTE}.`}</p>` : ''}
    ${j.status === 'paid' && over(j) ? `<div class="ask"><b>Le créneau est terminé. La mission a-t-elle bien eu lieu ?</b><p class="tiny">${j.started_at ? `${nm(j.worker_p)} a commencé mais n'a pas encore terminé dans l'appli.` : `${nm(j.worker_p)} n'a pas signalé son arrivée. Sans réponse de votre part, vous serez remboursé automatiquement 2 h après la fin du créneau.`} Votre argent reste bloqué en attendant.</p>
      <div class="row2" style="margin-top:10px"><button class="btn" data-a="confirm" data-x="${j.id}">Oui, payer</button><button class="btn red" data-a="report" data-x="${j.id}">Non, signaler</button></div></div>` : ''}
    ${j.status === 'paid' && codeOuvert(j) ? `<p class="tiny" style="margin-top:8px">Donnez ce code à ${nm(j.worker_p)} <b>à la fin, jamais avant</b>, seulement si tout s'est bien passé. Il doit le saisir au plus tard 2 h après la fin du créneau.</p><div class="code">${esc(codes[j.id] || '····')}</div>${over(j) || !peutSignaler(j) ? '' : `<button class="btn red" data-a="report" data-x="${j.id}">Signaler un problème</button>`}` : ''}
    ${j.status === 'paid' && !over(j) && j.validation === 'photo' ? `<p class="tiny">${nm(j.worker_p)} enverra aussi des photos avant / après prises dans l'appli.</p>` : ''}
    ${j.status === 'in_review' ? `${pics[j.id] ? `<div class="pics"><figure><div class="ill"><img src="${esc(pics[j.id][0])}" alt="Avant"></div><figcaption>Avant · ${dt(j.before_at)}</figcaption></figure><figure><div class="ill"><img src="${esc(pics[j.id][1])}" alt="Après"></div><figcaption>Après · ${dt(j.after_at)}</figcaption></figure></div>` : '<p class="tiny">Code de validation saisi dans les temps.</p>'}
      ${reviewNote(j, j.worker_p)}
      <div class="row2" style="margin-top:10px"><button class="btn" data-a="confirm" data-x="${j.id}">Valider</button><button class="btn red" data-a="report" data-x="${j.id}">Signaler</button></div>` : ''}
    ${rateBtn(j, j.worker_p)}
    ${j.status === 'released' ? `<button class="btn alt" data-a="again" data-x="${j.worker}" data-k="${esc(j.worker_p?.first_name || '')}">🤝 Redemander ${nm(j.worker_p)}</button>` : ''}
  </div>`;
  const openCard = m => { if (m.status === 'closed') return `<div class="card"><span class="badge o">Expirée</span><h3 style="margin-top:8px">${esc(m.title)}</h3><p class="tiny">${slot(m)} · personne n'a été choisi avant l'heure prévue.</p><a class="btn alt" href="#publier">Publier une nouvelle demande</a></div>`;
    const os = (m.offers || []).filter(o => o.status === 'pending').sort((a, b) => (b.w?.score || 0) - (a.w?.score || 0));
    return `<div class="card"><span class="badge o">Ouverte</span><h3 style="margin-top:8px">${esc(m.title)}</h3><p class="tiny">${slot(m)} · ${eur(m.price_cents)}</p>
    ${os.length ? os.map(o => `<div class="who" style="margin-top:12px">${av(o.w)}<div style="flex:1"><b>${nm(o.w)}</b><span class="tiny">${starTxt(o.w)} · profil ${pct(o.w)} % · propose ${eur(o.price_cents)}</span>${o.message ? `<span class="tiny" style="display:block">« ${esc(o.message)} »</span>` : ''}${ficheLink(o.w)}</div></div>
      <div class="row2" style="margin-top:8px"><button class="btn" data-a="acceptOffer" data-x="${o.id}">Accepter</button><button class="btn alt" data-a="refuseOffer" data-x="${o.id}">Refuser</button></div>`).join('') : '<p class="tiny">En attente de candidatures…</p>'}
    <button class="btn alt" data-a="adresse" data-x="${m.id}" data-k="${esc(m.city)}">Corriger l'adresse</button>
    <button class="btn red" data-a="cancelMission" data-x="${m.id}">Annuler la demande</button></div>`; };

  // celles qui ont expiré sans que personne soit choisi restent affichées 7 jours
  const miennes = (myMissions.data || []).filter(m => m.status === 'open' || (!(m.jobs || []).length && Date.now() - Date.parse(m.slot_start) < 7 * 86400000));
  // La prochaine mission tout en haut, quel que soit mon rôle ; ce qui est fini est rangé dessous, le plus récent d'abord
  const refusee = o => `<div class="card"><span class="badge o">Refusée</span><h3 style="margin-top:8px">${esc(o.missions?.title)}</h3><p class="tiny">${['cancelled', 'closed'].includes(o.missions?.status) && o.auto_refused ? "La demande n'est plus en ligne." : 'Le demandeur a choisi une autre personne ou refusé.'} D'autres missions vous attendent.</p></div>`;
  const vivant = x => ['awaiting_payment', 'paid', 'in_review', 'disputed'].includes(x.status);
  const tout = [
    ...work.map(j => ({ a: vivant(j), t: j.missions.slot_start, je: 1, h: () => workCard(j) })),
    ...asked.map(j => ({ a: vivant(j), t: j.missions.slot_start, h: () => askCard(j) })),
    ...(offers.data || []).map(o => ({ a: o.status === 'pending', t: o.missions?.slot_start || o.created_at, je: 1, h: () => o.status === 'pending' ? `<div class="card">${waitBox(o)}</div>` : refusee(o) })),
    ...miennes.map(m => ({ a: m.status === 'open', t: m.slot_start, h: () => openCard(m) })),
  ];
  const carte = x => `<p class="role">${x.je ? '💪 Je fais cette mission' : '🙋 Ma demande'}</p>${x.h()}`;
  const venir = tout.filter(x => x.a).sort((a, b) => Date.parse(a.t) - Date.parse(b.t)), finies = tout.filter(x => !x.a).sort((a, b) => Date.parse(b.t) - Date.parse(a.t));
  return `<h2 class="sec">En cours et à venir</h2>
  ${venir.map(carte).join('') || '<p class="mut">Rien de prévu. <a href="#publier">Publier une demande</a> ou <a href="#missions">trouver une mission</a>.</p>'}
  ${finies.length ? `<button class="btn alt" data-a="finies" aria-expanded="${!!S.finies}" style="margin-top:24px">${S.finies ? 'Cacher les missions terminées' : `Missions terminées (${finies.length})`}</button>${S.finies ? finies.map(carte).join('') : ''}` : ''}`;
};

// Écran « mission en cours » de l'intervenant : carte, Commencer, preuves / code, Terminer, Annuler
V.travail = async id => {
  const { data: j } = await sb.from('jobs').select('*, missions(*)').eq('id', id).single();
  if (!j || j.worker !== S.session?.user.id) return '<p>Mission introuvable.</p>';
  const { data: ad } = await sb.from('mission_private').select('address, lat, lng').eq('mission_id', j.mission_id).maybeSingle();
  const pj = m0proche(j) ? (await rpc('proche_of_job', { p_job: j.id }).catch(() => null))?.[0] : null;
  const m = j.missions, now = Date.now(), start = Date.parse(m.slot_start), end = Date.parse(m.slot_end);
  S.mapFor = { dest: ad?.lat ? [ad.lat, ad.lng] : null };
  let top = `<a class="back" href="#suivi">← Suivi</a>
    <div id="map" class="map"></div><p id="dist" class="tiny" style="margin:6px 0 0">Localisation en cours…</p>
    <h2>${esc(m.title)}</h2>
    <div class="info"><div><span>Adresse</span><b>${esc(ad?.address || '—')}${ad?.address ? `<br><a class="tiny" href="https://maps.apple.com/?daddr=${encodeURIComponent(ad.address)}" target="_blank" rel="noopener">Itinéraire</a>` : ''}</b></div>
    <div><span>Créneau</span><b>${slot(m)}</b></div><div><span>Vous recevez</span><b>${eur(j.price_cents - j.fee_cents)}</b></div></div>
    ${pj ? `<div class="card resa"><b>🏡 Vous intervenez chez ${esc(pj.first_name)} ${esc(pj.last_name)}</b>
      <p class="tiny">${esc(RELDE[pj.relation] || 'Le proche')} de ${esc(pj.demandeur)}, qui suit la mission à distance.</p>
      ${pj.phone ? `<p><a class="btn alt" href="tel:${esc(pj.phone)}">📞 Appeler ${esc(pj.first_name)} · ${esc(telLisible(pj.phone))}</a></p><p class="tiny">Prévenez-la de votre arrivée, cela rassure.</p>` : ''}
      ${pj.notes ? `<p class="tiny"><b>Consignes :</b> « ${esc(pj.notes)} »</p>` : ''}</div>` : ''}`;
  if (j.status === 'paid') top += `<p class="tiny">${LITIGE_COURT}</p>`;
  if (j.status !== 'paid') return top + `${j.status === 'disputed' ? `<a class="btn" href="#litige-${j.id}">Donner ma version</a>` : ''}<div class="card"><b>${JST[j.status]}</b>${j.started_at ? `<p class="tiny">Commencée à ${hm(j.started_at)}${j.ended_at ? ` · terminée à ${hm(j.ended_at)}` : ''}</p>` : ''}</div>`;

  const lateCancel = start - now < 24 * 3600000 && start - Date.parse(j.paid_at) >= 2 * 3600000; // payée moins de 2 h avant : pas de carton
  const cancelBtn = now > end ? '' : `<button class="btn red" data-a="cancelJob" data-x="${j.id}" data-k="worker" data-late="${lateCancel ? 1 : ''}">Annuler la mission</button>`;

  const absent = j.absence_signalee_at && !j.started_at ? `<div class="ask"><b>Le demandeur dit que vous n'êtes pas venu</b><p class="tiny">Répondez avant ${hm(finAbsence(j))} : sinon il est remboursé et vous recevez un carton jaune.</p><button class="btn" data-a="workerReport" data-x="${j.id}">Je suis venu</button></div>` : '';

  // 1) Pas encore commencée
  if (!j.started_at) {
    const parPhoto = j.validation === 'photo';
    const bu = parPhoto && j.before_path ? (await sb.storage.from('proofs').createSignedUrl(j.before_path, 900)).data?.signedUrl : null;
    const can = now >= start - 3600000 && now <= end && (!parPhoto || !!j.before_path);
    return top + absent + `${now >= start - 600000 ? '<div class="live"><span class="dot"></span> 📍 Votre position est partagée avec le demandeur</div>' : `<p class="tiny">📍 Votre position sera partagée avec le demandeur à partir de ${hm(start - 600000)}.</p>`}<div class="step"><span class="badge o">Étape 1 sur 2</span><h3>Commencer la mission</h3>
      <p class="tiny">${can ? 'Touchez le bouton en arrivant sur place : votre heure et votre position sont enregistrées.' : now < start - 3600000 ? `Le bouton s'activera le ${dt(start - 3600000)} (1 h avant le début).` : 'Le créneau est terminé.'}</p>
      ${parPhoto ? `<div class="pics one"><figure><div class="ill">${bu ? `<img src="${esc(bu)}" alt="Avant">` : ''}</div><figcaption>${bu ? 'Avant · ' + dt(j.before_at) : 'Avant : pas encore prise'}</figcaption></figure></div>
      <label for="pb">📷 Photo avant de commencer <span class="hint">obligatoire</span></label>
      <input id="pb" type="file" accept="image/*" capture="environment" data-proof="before" data-job="${j.id}" ${j.before_path || now < start - 3600000 ? 'disabled' : ''}>
      <p class="tiny">${j.before_path ? 'Photo enregistrée. Vous pouvez commencer.' : "Prenez l'état des lieux en arrivant : sans cette photo, le bouton reste bloqué."}</p>` : ''}
      <button class="btn big-go" data-a="startJob" data-x="${j.id}" ${can ? '' : 'disabled'}>▶ Commencer la mission</button></div>
      ${cancelBtn}<p class="tiny">${now > end ? '' : lateCancel ? 'Attention : annuler moins de 24 h avant le début donne un carton jaune (pas de candidature pendant 48 h).' : start - now < 24 * 3600000 ? 'Mission payée au dernier moment : vous pouvez annuler sans carton.' : "Annulation gratuite jusqu'à 24 h avant le début."}</p>${now > end ? `<div class="ask"><b>Vous avez travaillé et oublié « Commencer » ?</b><p class="tiny">Dites-le dans les 2 h après la fin du créneau : l'argent reste bloqué et l'équipe Confia tranche. Sinon, le demandeur est remboursé.</p><button class="btn" data-a="workerReport" data-x="${j.id}">J'ai travaillé</button></div>` : ''}`;
  }

  // 2) Commencée : terminer avec les photos ou le code
  const head = `<div class="live"><span class="dot"></span> Mission commencée à ${hm(j.started_at)} · 📍 position partagée avec le demandeur jusqu'à la fin</div>`;
  if (j.validation === 'photo') {
    const url = async p => p ? (await sb.storage.from('proofs').createSignedUrl(p, 900)).data?.signedUrl : null;
    const [bp, ap] = await Promise.all([url(j.before_path), url(j.after_path)]);
    return top + head + `<div class="step"><span class="badge o">Étape 2 sur 2</span><h3>Terminer la mission</h3>
    <p class="tiny">Photos prises avec l'appareil, au même endroit et sous le même angle. À la fin, le demandeur vous donne son code. Sans code, ou si la mission dure à peine quelques minutes, pas de paiement automatique.</p>
    <div class="pics"><figure><div class="ill">${bp ? `<img src="${esc(bp)}" alt="Avant">` : ''}</div><figcaption>${bp ? 'Avant · ' + dt(j.before_at) : 'Avant : pas encore'}</figcaption></figure>
    <figure><div class="ill">${ap ? `<img src="${esc(ap)}" alt="Après">` : ''}</div><figcaption>${ap ? 'Après · ' + dt(j.after_at) : 'Après : pas encore'}</figcaption></figure></div>
    <label for="pa2">📷 Photo une fois fini <span class="hint">obligatoire</span></label><input id="pa2" type="file" accept="image/*" capture="environment" data-proof="after" data-job="${j.id}" ${j.after_path ? 'disabled' : ''}>
    <p class="tiny">${j.after_path ? 'Photo enregistrée. Vous pouvez terminer.' : "Sans cette photo, le bouton Terminer reste bloqué."}</p>
    <label for="cd">Code de fin donné par le demandeur</label><input id="cd" inputmode="numeric" maxlength="4" placeholder="4 chiffres"><div id="ec" class="err"></div>
    <button class="btn big-go" data-a="submitPics" data-x="${j.id}" ${j.before_path && j.after_path ? '' : 'disabled'}>■ Terminer la mission</button></div>
    <button class="btn alt" data-a="sansCode" data-x="${j.id}" ${j.before_path && j.after_path ? '' : 'disabled'}>Je n'ai pas eu le code</button>`;
  }
  const { data: log } = await sb.from('code_attempts').select('*').eq('job_id', j.id).order('at');
  const blocked = (log || []).length >= 5;
  return top + head + `<div class="step"><span class="badge o">Étape 2 sur 2</span><h3>Terminer la mission</h3>
    <p class="tiny">À la fin, le demandeur vous donne son code. Saisissez-le <b>au plus tard 2 h après la fin du créneau</b>. Il a ensuite 6 h pour confirmer, sinon vous êtes payé automatiquement.</p>
    <label for="cd">Code de validation</label><input id="cd" inputmode="numeric" maxlength="4" placeholder="4 chiffres" ${blocked ? 'disabled' : ''}>
    <div id="ec" class="err"></div><button class="btn big-go" data-a="checkCode" data-x="${j.id}" ${blocked ? 'disabled' : ''}>■ Terminer la mission</button>
    ${(log || []).length ? `<table class="log"><tr><th>Heure</th><th>Résultat</th></tr>${log.map(l => `<tr><td>${hm(l.at)}</td><td>${l.ok ? (l.in_slot ? 'Bon' : 'Bon, hors créneau') : 'Faux'}</td></tr>`).join('')}</table>` : ''}</div>
    <button class="btn red" data-a="workerReport" data-x="${j.id}">Le demandeur refuse de donner le code</button>`;
};

// Versions et photos d'un litige, lues par les deux personnes et par l'équipe
const versionsHtml = async (l, j) => (await Promise.all((l || []).map(async v => {
  const urls = await Promise.all((v.photos || []).map(async p => (await sb.storage.from('proofs').createSignedUrl(p, 900)).data?.signedUrl));
  return `<div class="card"><b>${v.auteur === j.worker ? 'Intervenant' : 'Demandeur'}</b> <span class="tiny">· ${dt(v.at)}</span><p style="overflow-wrap:anywhere">${esc(v.texte)}</p>${urls.filter(Boolean).length ? `<div class="pics">${urls.filter(Boolean).map(u => `<figure><a href="${esc(u)}" target="_blank" rel="noopener"><div class="ill"><img src="${esc(u)}" alt="Photo du litige"></div></a></figure>`).join('')}</div>` : ''}</div>`;
}))).join('');
// Écran du litige : la règle, la date limite, la version de chacun
V.litige = async id => {
  const uid = S.session?.user.id, { data: j } = await sb.from('jobs').select('id, status, requester, worker, missions(title)').eq('id', id).maybeSingle();
  if (!j || ![j.requester, j.worker].includes(uid)) return '<p>Mission introuvable.</p>';
  const { data: d } = await sb.from('disputes').select('*, dispute_versions(*)').eq('job_id', j.id).order('id', { ascending: false }).limit(1).maybeSingle();
  const back = `<a class="back" href="#suivi">← Suivi</a><h2>Litige : ${esc(j.missions.title)}</h2>`;
  if (!d) return back + '<p>Aucun litige sur cette mission.</p>';
  const vs = (d.dispute_versions || []).sort((a, b) => a.id - b.id), n = vs.filter(v => v.auteur === uid).length, ouvert = d.status === 'open' && j.status === 'disputed';
  return `${back}${ouvert ? `<div class="ask"><b>L'argent est bloqué.</b> Donnez votre version avant le ${dt(d.limite_at)}.</div>` : `<div class="card"><b>${JST[j.status]}</b></div>`}
  <div class="card"><h3>La règle</h3><p class="tiny">${REGLE_LITIGE}</p></div>
  <div class="card"><b>Motif</b><p style="overflow-wrap:anywhere">${esc(d.reason)}</p></div>
  ${await versionsHtml(vs, j)}
  ${ouvert && n < 5 ? `<div class="step"><h3>${n ? 'Ajouter quelque chose' : 'Votre version'}</h3><label for="lv">Que s'est-il passé ?</label><textarea id="lv" maxlength="2000"></textarea>
    <label for="lp">Photos <span class="hint">4 au plus, facultatif</span></label><input id="lp" type="file" accept="image/*" multiple><p class="tiny">L'autre personne verra votre texte et vos photos.</p><div id="el" class="err"></div>
    <button class="btn" data-a="versionGo" data-x="${j.id}">Envoyer ma version</button></div>` : ouvert ? '<p class="tiny">Vous avez envoyé vos cinq messages. L\'équipe a tout reçu.</p>' : ''}`;
};

// Écran « mission en cours » du demandeur : intervenant, arrivée, code en grand, validation, signalement
V.encours = async id => {
  const { data: j } = await sb.from('jobs').select('*, missions(*), worker_p:profiles!jobs_worker_fkey(first_name,last_initial,avatar_url,rating,missions_done)').eq('id', id).single();
  if (!j || j.requester !== S.session?.user.id) return '<p>Mission introuvable.</p>';
  const m = j.missions, w = j.worker_p, now = Date.now();
  const [{ data: ad }, { data: sec }] = await Promise.all([
    sb.from('mission_private').select('address, lat, lng').eq('mission_id', j.mission_id).maybeSingle(),
    sb.from('job_secrets').select('code').eq('job_id', j.id).maybeSingle(),
  ]);
  S.mapFor = { dest: ad?.lat ? [ad.lat, ad.lng] : null, arrived: j.start_lat ? [j.start_lat, j.start_lng] : null, noWatch: true, liveJob: j.status === 'paid' && !j.ended_at ? j.id : null, liveFrom: Date.parse(m.slot_start) - 600000, workerName: w?.first_name,
    caption: j.started_at ? `${w?.first_name || "L'intervenant"} a signalé son arrivée à ${hm(j.started_at)}.` : 'Lieu de la mission' };
  const step = (on, t, sub) => `<div class="tl ${on ? 'on' : ''}"><span></span><div><b>${t}</b>${sub ? `<span class="tiny">${sub}</span>` : ''}</div></div>`;
  let body = '';
  if (j.status === 'paid') {
    body = `<div class="step"><h3>Votre code de fin de mission</h3><p class="tiny">À la fin, <b>jamais avant</b>, et si tout s'est bien passé, donnez ce code à ${nm(w)}. Il le saisit dans son appli, au plus tard 2 h après la fin du créneau.${j.validation === 'photo' ? " Pas sur place ? Vous recevrez les photos ici et pourrez valider d'un bouton." : ' Pas sur place ? Vous pourrez confirmer ici une fois le créneau terminé.'}</p><div class="code big-code">${esc(sec?.code || '····')}</div></div>`
      + (j.validation === 'photo' ? `<div class="step"><h3>Photos</h3><p class="tiny">${nm(w)} prendra aussi une photo avant et une photo après dans l'appli. Vous les verrez ici avant de valider.</p></div>` : '');
    if (over(j)) body += `<div class="ask"><b>Le créneau est terminé. La mission a-t-elle bien eu lieu ?</b><div class="row2" style="margin-top:10px"><button class="btn" data-a="confirm" data-x="${j.id}">Oui, payer</button><button class="btn red" data-a="report" data-x="${j.id}">Non, signaler</button></div></div>`;
    else if (peutSignaler(j)) body += `<button class="btn red" data-a="report" data-x="${j.id}">Signaler un problème</button>`;
    body += avantDebut(j);
  } else if (j.status === 'in_review') {
    let pics = '';
    if (j.before_path) {
      const [b, a] = await Promise.all([j.before_path, j.after_path].map(async p => p ? (await sb.storage.from('proofs').createSignedUrl(p, 900)).data?.signedUrl : null));
      pics = `<div class="pics"><figure><div class="ill">${b ? `<img src="${esc(b)}" alt="Avant">` : ''}</div><figcaption>Avant · ${dt(j.before_at)}</figcaption></figure><figure><div class="ill">${a ? `<img src="${esc(a)}" alt="Après">` : ''}</div><figcaption>Après · ${dt(j.after_at)}</figcaption></figure></div>`;
    }
    body = `<div class="step"><h3>Mission terminée</h3>${pics}${reviewNote(j, w)}
      <div class="row2" style="margin-top:10px"><button class="btn" data-a="confirm" data-x="${j.id}">Valider</button><button class="btn red" data-a="report" data-x="${j.id}">Signaler</button></div></div>`;
  } else body = `<div class="card"><b>${JST[j.status]}</b></div>`;
  return `<a class="back" href="#suivi">← Suivi</a>
    <div id="map" class="map"></div><p id="dist" class="tiny" style="margin:6px 0 0"></p>
    <h2>${esc(m.title)}</h2><p class="tiny">${slot(m)}${ad?.address ? ' · ' + esc(ad.address) : ''}</p>
    <div class="card who">${av(w)}<div style="flex:1"><b>${nm(w)}</b><span class="tiny">${w?.rating ? '★ ' + w.rating + ' · ' : ''}${w?.missions_done || 0} missions · identité vérifiée</span></div></div>
    <div class="timeline">${step(true, 'Mission payée', 'Argent bloqué en sécurité')}${step(!!j.started_at, j.started_at ? `Arrivé à ${hm(j.started_at)}` : 'Arrivée de l\'intervenant', j.started_at ? 'Position enregistrée' : `Prévue à ${hm(m.slot_start)}`)}${step(!!j.ended_at, j.ended_at ? `Terminé à ${hm(j.ended_at)}` : 'Fin de mission', '')}${step(['released'].includes(j.status), 'Paiement versé', '')}</div>
    ${body}`;
};

// Carte (Leaflet + OpenStreetMap) : position de l'intervenant et de l'adresse
let mapObj, meMarker, watchId;
function mountMap() {
  clearInterval(followTimer);
  if (watchId != null) { navigator.geolocation?.clearWatch(watchId); watchId = null; }
  const el = document.getElementById('map');
  if (!el || !window.L) { mapObj = null; return; }
  const dest = S.mapFor?.dest;
  mapObj = L.map(el, { zoomControl: false, attributionControl: true }).setView(dest || [46.6, 2.4], dest ? 15 : 5);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(mapObj);
  if (dest) L.marker(dest).addTo(mapObj).bindPopup('Lieu de la mission');
  if (S.mapFor?.arrived) {
    L.circleMarker(S.mapFor.arrived, { radius: 9, color: '#0b0b0b', fillColor: '#2f9e64', fillOpacity: 1, weight: 3 }).addTo(mapObj).bindPopup("Point d'arrivée de l'intervenant");
    if (dest) mapObj.fitBounds([S.mapFor.arrived, dest], { padding: [30, 30], maxZoom: 16 });
  }
  if (S.mapFor?.noWatch) {
    const d = document.getElementById('dist'); if (d) d.textContent = S.mapFor.caption || '';
    if (S.mapFor.liveJob) followWorker(S.mapFor.liveJob, dest);
    return;
  }
  if (!navigator.geolocation) { document.getElementById('dist').textContent = 'Localisation indisponible sur cet appareil.'; return; }
  watchId = navigator.geolocation.watchPosition(p => {
    const me = [p.coords.latitude, p.coords.longitude];
    if (!document.getElementById('map')) { navigator.geolocation.clearWatch(watchId); watchId = null; return; }
    if (!meMarker || !mapObj.hasLayer(meMarker)) meMarker = L.circleMarker(me, { radius: 9, color: '#0b0b0b', fillColor: '#2f9e64', fillOpacity: 1, weight: 3 }).addTo(mapObj);
    else meMarker.setLatLng(me);
    const d = document.getElementById('dist');
    if (dest) { const km = mapObj.distance(me, dest) / 1000; d.textContent = km < 0.15 ? 'Vous êtes sur place ✓' : `Vous êtes à ${km < 10 ? km.toFixed(1) : Math.round(km)} km du lieu de la mission.`; mapObj.fitBounds([me, dest], { padding: [30, 30], maxZoom: 16 }); }
    else { d.textContent = 'Votre position est affichée sur la carte.'; mapObj.setView(me, 15); }
  }, () => { const d = document.getElementById('dist'); if (d) d.textContent = 'Autorisez la localisation pour afficher votre position.'; }, { enableHighAccuracy: true, maximumAge: 15000 });
}

// Suivi en direct : l'intervenant envoie sa position toutes les 15 s, de 10 min avant le début jusqu'à la fin
let trackWatch = null, trackJobId = null, lastPush = 0;
function stopTracking() { if (trackWatch != null) navigator.geolocation?.clearWatch(trackWatch); trackWatch = null; trackJobId = null; }
async function ensureTracking(lj) {
  const active = lj && lj.role === 'worker' && lj.status === 'paid' && Date.now() >= Date.parse(lj.missions.slot_start) - 10 * 60000;
  if (!active) return stopTracking();
  if (trackJobId === lj.id || !navigator.geolocation) return;
  stopTracking(); trackJobId = lj.id;
  trackWatch = navigator.geolocation.watchPosition(async p => {
    if (Date.now() - lastPush < 15000) return;
    lastPush = Date.now();
    const { data } = await sb.rpc('push_location', { p_job: trackJobId, p_lat: p.coords.latitude, p_lng: p.coords.longitude, p_acc: p.coords.accuracy });
    if (data === false) stopTracking();
  }, () => {}, { enableHighAccuracy: true, maximumAge: 10000 });
}

// Le demandeur suit l'intervenant en direct
let followTimer = null, liveMarker = null;
function followWorker(jobId, dest) {
  clearInterval(followTimer); liveMarker = null;
  const tick = async () => {
    const el = document.getElementById('dist');
    if (!el || !mapObj) return clearInterval(followTimer);
    if (Date.now() < S.mapFor.liveFrom) { el.textContent = `📍 Suivi en direct à partir de ${hm(S.mapFor.liveFrom)}.`; return; }
    const { data: p } = await sb.from('job_locations').select('*').eq('job_id', jobId).maybeSingle();
    if (!p) { el.textContent = `📍 En attente de la position de ${S.mapFor.workerName || "l'intervenant"}…`; return; }
    const pt = [p.lat, p.lng];
    if (!liveMarker) liveMarker = L.circleMarker(pt, { radius: 10, color: '#fff', fillColor: '#e5484d', fillOpacity: 1, weight: 3 }).addTo(mapObj).bindPopup(S.mapFor.workerName || 'Intervenant');
    else liveMarker.setLatLng(pt);
    const ago = Math.max(0, Math.round((Date.now() - Date.parse(p.updated_at)) / 1000));
    const km = dest ? mapObj.distance(pt, dest) / 1000 : null;
    el.innerHTML = `<span class="dot" style="display:inline-block;vertical-align:middle"></span> <b>En direct</b> · ${esc(S.mapFor.workerName || "L'intervenant")} ${km == null ? '' : km < 0.15 ? 'est sur place' : `est à ${km < 10 ? km.toFixed(1) : Math.round(km)} km`} · mis à jour il y a ${ago < 60 ? ago + ' s' : Math.round(ago / 60) + ' min'}`;
    if (dest) mapObj.fitBounds([pt, dest], { padding: [30, 30], maxZoom: 16 }); else mapObj.setView(pt, 15);
  };
  tick(); followTimer = setInterval(tick, 15000);
}

// Mission en cours pour l'intervenant (fenêtre : 1 h avant le début → 2 h après la fin)
async function liveJob() {
  if (!S.session) return null;
  const uid = S.session.user.id;
  const { data } = await sb.from('jobs').select('id, worker, requester, status, started_at, missions(title, slot_start, slot_end)')
    .or(`worker.eq.${uid},requester.eq.${uid}`).in('status', ['paid', 'in_review']);
  const now = Date.now();
  const j = (data || []).find(j => now >= Date.parse(j.missions.slot_start) - 3600000
    && (j.status === 'in_review' ? j.requester === uid : (j.started_at || now <= Date.parse(j.missions.slot_end) + 2 * 3600000)));
  if (!j) return null;
  j.role = j.worker === uid ? 'worker' : 'requester';
  j.href = j.role === 'worker' ? `#travail-${j.id}` : `#encours-${j.id}`;
  return j;
}
async function liveBar(cur) {
  const el = document.getElementById('livebar'); if (!el) return;
  const lj = await liveJob();
  ensureTracking(lj);
  const j = ['travail', 'encours'].includes(cur) ? null : lj;
  const label = !j ? '' : j.status === 'in_review' ? 'Mission terminée : à valider' : j.started_at ? 'Mission en cours' : "C'est l'heure de votre mission";
  const sharing = j && j.role === 'worker' && trackJobId === j.id ? ' · 📍 position partagée' : '';
  el.innerHTML = j ? `<a class="livebar" href="${j.href}"><span class="dot"></span><span><b>${label}${sharing}</b>${esc(j.missions.title)}</span><b>Ouvrir →</b></a>` : '';
}

V.admin = async () => {
  if (!S.me?.is_admin) return '<p>Accès réservé.</p>';
  const stale = await (async () => {
    const { data } = await sb.from('jobs').select('id, price_cents, requester, missions(title, slot_end), req_p:profiles!jobs_requester_fkey(first_name,last_initial,avatar_url), worker_p:profiles!jobs_worker_fkey(first_name,last_initial,avatar_url)').eq('status', 'paid');
    const late = (data || []).filter(j => Date.now() - Date.parse(j.missions.slot_end) > 24 * 3600000);
    if (!late.length) return [];
    const { data: phones } = await sb.from('profiles_private').select('id, phone').in('id', late.map(j => j.requester));
    const ph = Object.fromEntries((phones || []).map(p => [p.id, p.phone]));
    return late.map(j => `<div class="card"><span class="badge o">Sans nouvelles</span><h3 style="margin-top:8px">${esc(j.missions.title)} · ${eur(j.price_cents)}</h3>
      <p class="tiny">Créneau terminé le ${dt(j.missions.slot_end)}. Ni preuve de ${nm(j.worker_p)}, ni réponse de ${nm(j.req_p)}.</p>
      <p>À relancer : <b>${nm(j.req_p)}</b>${ph[j.requester] ? ` · <a href="tel:${esc(ph[j.requester])}">${esc(ph[j.requester])}</a>` : ''}</p></div>`);
  })();
  const [{ data: ds }, { data: addr }] = await Promise.all([
    sb.from('disputes').select('*, dispute_versions(*), jobs(*, missions(*), worker_p:profiles!jobs_worker_fkey(id,first_name,last_initial,avatar_url,id_verified,address_ok,rating,rating_count,score,missions_done,quiz), req_p:profiles!jobs_requester_fkey(id,first_name,last_initial,avatar_url,id_verified,address_ok,rating,rating_count,score,missions_done,quiz))').eq('status', 'open').order('created_at'),
    sb.from('profiles_private').select('id,last_name,address_doc_path').eq('address_status', 'pending').limit(30),
  ]);
  const avis = ds?.length ? await rpc('litiges_avis').catch(() => ({})) : {};
  const cards = await Promise.all((ds || []).map(async d => {
    const j = d.jobs, signed = async p => p ? (await sb.storage.from('proofs').createSignedUrl(p, 900)).data?.signedUrl : null;
    const [b, a] = await Promise.all([signed(j.before_path), signed(j.after_path)]);
    const { data: log } = await sb.from('code_attempts').select('*').eq('job_id', j.id).order('at');
    const gps = (la, ln) => la ? ` · <a href="https://www.openstreetmap.org/?mlat=${la}&mlon=${ln}#map=18/${la}/${ln}" target="_blank" rel="noopener">GPS</a>` : '';
    return `<div class="card"><span class="badge r">À trancher</span><h3 style="margin-top:8px">${esc(j.missions.title)} · ${eur(j.price_cents)}</h3>
    <p class="tiny">Demandeur : ${nm(j.req_p)} · Intervenant : ${nm(j.worker_p)} · Créneau ${slot(j.missions)}</p>
    <div class="row2"><button class="btn alt" data-a="ficheAdmin" data-x="${j.requester}">Fiche demandeur</button><button class="btn alt" data-a="ficheAdmin" data-x="${j.worker}">Fiche intervenant</button></div>
    <p class="tiny">Début : ${j.started_at ? dt(j.started_at) + gps(j.start_lat, j.start_lng) : 'jamais commencée'} · Fin : ${j.ended_at ? dt(j.ended_at) + gps(j.end_lat, j.end_lng) : '—'}</p>
    <p><b>Motif :</b> ${esc(d.reason)}</p>
    ${avis[d.id] ? `<div class="ask"><b>${j.banque === 'ouverte' ? 'La banque n\'a pas encore répondu' : avis[d.id].issue === 'vous' ? `🔴 À vous de décider. Sans réponse, remboursé au demandeur le ${dt(d.fin_at)}` : `Sans réponse de vous le ${dt(d.limite_at)} : ${avis[d.id].issue === 'release' ? "l'intervenant sera payé" : 'le demandeur sera remboursé'}`}</b><p class="tiny">${esc(avis[d.id].raison)}</p></div>` : ''}
    ${await versionsHtml((d.dispute_versions || []).sort((a, b) => a.id - b.id), j)}
    ${j.validation === 'photo' ? `<div class="pics"><figure><div class="ill">${b ? `<img src="${esc(b)}" alt="Avant">` : ''}</div><figcaption>Avant${j.before_at ? ' · ' + dt(j.before_at) : ' : aucune'}${gps(j.before_lat, j.before_lng)}</figcaption></figure>
      <figure><div class="ill">${a ? `<img src="${esc(a)}" alt="Après">` : ''}</div><figcaption>Après${j.after_at ? ' · ' + dt(j.after_at) : ' : aucune'}${gps(j.after_lat, j.after_lng)}</figcaption></figure></div>`
    : `<table class="log"><tr><th>Heure</th><th>Code</th><th>Créneau</th></tr>${(log || []).map(l => `<tr><td>${dt(l.at)}${gps(l.lat, l.lng)}</td><td>${l.ok ? '✓' : '✗'}</td><td>${l.in_slot ? 'Dedans' : 'Hors'}</td></tr>`).join('') || '<tr><td colspan="3">Aucun code saisi</td></tr>'}</table>`}
    <label for="note${d.id}">Note (facultatif)</label><input id="note${d.id}">
    <button class="btn" data-a="decide" data-x="${d.id}" data-k="pay_worker" data-p="${j.price_cents}" data-f="${j.fee_cents}">Payer l'intervenant</button>
    <div class="row2" style="margin-top:10px"><button class="btn alt" data-a="decide" data-x="${d.id}" data-k="refund" data-p="${j.price_cents}" data-f="${j.fee_cents}">Rembourser</button><button class="btn alt" data-a="decide" data-x="${d.id}" data-k="split" data-p="${j.price_cents}" data-f="${j.fee_cents}">Partager 50/50</button></div></div>`;
  }));
  const docs = await Promise.all((addr || []).map(async u => {
    const url = u.address_doc_path ? (await sb.storage.from('address-docs').createSignedUrl(u.address_doc_path, 900)).data?.signedUrl : null;
    return `<div class="card"><b>${esc(u.last_name)}</b> ${url ? `· <a href="${esc(url)}" target="_blank" rel="noopener">voir le document</a>` : ''}
    <div class="row2" style="margin-top:10px"><button class="btn" data-a="addrOk" data-x="${u.id}">Valider</button><button class="btn red" data-a="addrKo" data-x="${u.id}">Refuser</button></div></div>`;
  }));
  const [reps, als, phs] = (await Promise.all(['reports_list', 'alertes_liste', 'photos_liste'].map(f => sb.rpc(f)))).map(x => x.data || []);
  return `<a class="back" href="#profil">← Profil</a><h2>Modération</h2>
  ${als.length ? `<h3 class="sec">⚠️ Alertes (${als.length})</h3>${als.map(a => `<div class="card"><p style="margin-top:0;overflow-wrap:anywhere">${esc(a.message)}</p><p class="tiny">${dt(a.at)}</p><button class="btn alt" data-a="alerteFermer" data-x="${a.id}">C'est réglé</button></div>`).join('')}` : ''}
  <h3 class="sec">Sans nouvelles depuis 24 h (${stale.length})</h3><p class="mut">Créneau passé, rien reçu de l'intervenant, pas de réponse du demandeur. L'argent reste bloqué : relancez le demandeur.</p>${stale.join('') || '<p class="mut">Personne à relancer.</p>'}
  <h3 class="sec">Litiges (${cards.length})</h3><p class="mut">Après 14 jours sans réponse de vous, les preuves claires tranchent. Les cas douteux attendent votre décision ; sans réponse 85 jours après le paiement, le demandeur est remboursé.</p>${cards.join('') || '<p class="mut">Aucun litige 🎉</p>'}
  <h3 class="sec">Communauté : signalements (${reps.length})</h3>${reps.map(r => `<div class="card"><b>${esc(r.who?.p || 'Membre')}</b> <span class="tiny">· ${{ chat: 'chat public', dm: 'message privé', membre: 'profil' }[r.kind]} · ${dt(r.at)} · ${r.total} signalement${r.total > 1 ? 's' : ''} en tout</span>
    ${r.excerpt ? `<p style="overflow-wrap:anywhere">« ${esc(r.excerpt)} »</p>` : ''}<p class="tiny">Motif : ${esc(r.reason)}</p>
    <div class="row2"><button class="btn alt" data-a="repClose" data-x="${r.id}" data-k="rien">Rien à faire</button><button class="btn alt" data-a="repClose" data-x="${r.id}" data-k="${r.kind === 'chat' ? 'supprimer' : 'suspendre'}">${r.kind === 'chat' ? 'Supprimer le message' : 'Suspendre 7 jours'}</button></div>
    <div class="row2" style="margin-top:10px">${r.kind === 'chat' ? `<button class="btn red" data-a="repClose" data-x="${r.id}" data-k="suspendre">Suspendre 7 jours</button>` : `<button class="btn alt" data-a="ficheAdmin" data-x="${r.user}">Voir le compte</button>`}<button class="btn red" data-a="repClose" data-x="${r.id}" data-k="exclure">Exclure</button></div></div>`).join('') || '<p class="mut">Aucun signalement.</p>'}
  <h3 class="sec">Nouvelles photos de profil (${phs.length})</h3>${phs.map(p => `<div class="card"><b>${esc(p.nom)}</b><div class="pics"><figure><div class="ill">${p.avant ? `<img src="${esc(p.avant)}" alt="Photo actuelle">` : ''}</div><figcaption>Actuelle</figcaption></figure><figure><div class="ill"><img src="${esc(p.url)}" alt="Nouvelle photo"></div><figcaption>Nouvelle</figcaption></figure></div>
    <div class="row2" style="margin-top:10px"><button class="btn" data-a="photoOk" data-x="${p.id}">Accepter</button><button class="btn red" data-a="photoKo" data-x="${p.id}">Refuser</button></div></div>`).join('') || '<p class="mut">Rien à contrôler.</p>'}
  <h3 class="sec">Justificatifs de domicile (${docs.length})</h3>${docs.join('') || '<p class="mut">Rien à contrôler.</p>'}`;
};

// ───────── Fenêtres ─────────
function sheet(html) {
  $('#sheet').innerHTML = html ? `<div class="ov" data-a="close"><div class="sheet" role="dialog" aria-modal="true">${html}<button class="btn alt" data-a="close">Annuler</button></div></div>` : '';
}

const shareSheet = url => sheet(`<h3>Partager Confia</h3><p>Envoyez ce lien à vos amis :</p><p class="card" style="overflow-wrap:anywhere;user-select:all">${esc(url)}</p><button class="btn" data-a="copy" data-x="${esc(url)}">Copier le lien</button>`);

// ───────── Navigation ─────────
function route() {
  const h = /access_token/.test(location.hash) ? 'inscription' : /error_description/.test(location.hash) ? (regGet() ? 'inscription' : 'connexion') : (location.hash.slice(1) || 'accueil');
  const [name, id] = h.split('-');
  if (h === 'identite') return { name: 'inscription' };
  if (name === 'missions') return { name: 'missions' };
  return { name: V[name] ? name : 'missions', id };
}
function navBar(cur) {
  const it = [...(S.session ? [['accueil','Accueil','maison']] : []), ['missions','Missions','loupe'], ['publier','Publier','plus'], ['suivi','Suivi','liste']];
  const map = {mission:'missions', inscription:'profil', questionnaire:'profil', admin:'profil', versements:'profil', aide:'profil', argent:'profil', score:'accueil', pseudo:'accueil', communaute:'accueil', ami:'accueil', connexion:'profil', motdepasse:'profil', travail:'suivi', encours:'suivi'};
  if (!S.session) map.accueil = 'missions';
  const c = map[cur] || cur;
  $('#nav').innerHTML = it.map(([v, l, d]) => `<a class="${c === v ? 'on' : ''}" href="#${v}">${ico(d)}${l}</a>`).join(''); pastille();
  $('#hdr').innerHTML = S.session ? `<a class="sm mint bprofil" href="#profil" aria-label="Mon profil, complété à ${pct(S.me)} %">${ico('profil')}<span>Profil ${pct(S.me)} %</span></a>` : `<a class="sm line" href="#connexion">Se connecter</a><a class="sm" href="#inscription">S'inscrire</a>`;
}
let rendering = 0;
// Pages déjà vues : elles s'affichent aussitôt, puis se mettent à jour toutes seules
const SEEN = new Map(), KEEP = ['accueil', 'missions', 'suivi', 'profil', 'aide', 'communaute', 'score', 'publier'];
const calm = matchMedia('(prefers-reduced-motion:reduce)');
const WAIT = '<div class="wait" role="status" aria-label="Chargement"><i></i><i></i><i></i></div>';
const glide = el => requestAnimationFrame(() => el.scrollIntoView({ behavior: calm.matches ? 'auto' : 'smooth', block: 'start' }));
async function render(go = false) {
  const r = route(), my = ++rendering, key = (S.session?.user.id || '') + r.name + '-' + (r.id || ''), main = $('#main');
  const show = html => {
    main.innerHTML = html;
    document.body.classList.toggle('chat', r.name === 'ami' || (r.name === 'mon' && !!S.session) || (r.name === 'equipe' && !!r.id) || (r.name === 'communaute' && !r.id));
    document.body.classList.toggle('commu', r.name === 'communaute' || r.name === 'ami');
  };
  navBar(r.name);
  bulle(r.name);
  const old = go ? SEEN.get(key) : undefined;
  window.appPrete?.(); window.appPrete = null;
  if (go) { show(old ?? WAIT); scrollTo(0, 0); const cote = S.glisse; S.glisse = 0;
    if (!calm.matches) cote ? main.animate([{ transform: `translateX(${cote * 40}%)`, opacity: .3 }, { transform: 'none', opacity: 1 }], { duration: 220, easing: 'cubic-bezier(.2,.8,.3,1)' }) : eclair(main); }
  try {
    const html = await V[r.name](r.id);
    window.appOuverte?.();
    if (my !== rendering) return;
    if (html !== old) show(html);
    if (KEEP.includes(r.name)) SEEN.set(key, html);
    if (r.name === 'travail' || r.name === 'encours') mountMap();
    liveBar(r.name); if (r.name !== 'accueil') aFaire().catch(() => {});
  } catch (e) { console.error(e); window.appOuverte?.(); if (my === rendering) show('<p class="err" style="padding:20px 0">Impossible de charger. Vérifiez votre connexion.</p><button class="btn" onclick="location.reload()">Réessayer</button>'); }
}
(window.requestIdleCallback || setTimeout)(() => ['maison', 'loupe', 'plus', 'liste', 'profil', 'monnaie', 'aide', 'bulles', 'etoile', 'travaux', 'jardin', 'camion', 'coeur', 'patte', 'tel', 'livre', 'points', 'avatar', 'cloche', 'quiz', 'cle', 'sortie'].forEach(n => { new Image().src = `i3/${n}.webp`; }));
const reload = async () => { await loadMe(); await render(); };

// ───────── Actions ─────────
const busy = async (btn, f) => { if (btn) btn.disabled = true; try { await f(); } catch (e) { console.error(e); toast(e instanceof TypeError || e instanceof DOMException || !e?.message ? 'Connexion difficile, veuillez réessayer.' : e.message); } finally { if (btn && document.contains(btn)) btn.disabled = false; } };
// Un proche peut avoir un fixe : on accepte tous les indicatifs français
const m0proche = j => !!j.missions?.proche_id;
// +33478123456 se lit mal : on l'affiche 04 78 12 34 56
const telLisible = t => { const d = (t || '').replace(/^\+33/, '0'); return /^0\d{9}$/.test(d) ? d.replace(/(\d{2})(?=\d)/g, '$1 ').trim() : (t || ''); };
const frPhoneFixe = t => { const d = (t || '').replace(/[\s.\-]/g, ''); if (/^0[1-9]\d{8}$/.test(d)) return '+33' + d.slice(1); if (/^\+33[1-9]\d{8}$/.test(d)) return d; return null; };
const frPhone = t => { const d = t.replace(/[\s.\-]/g, ''); if (/^0[67]\d{8}$/.test(d)) return '+33' + d.slice(1); if (/^\+33[67]\d{8}$/.test(d)) return d; return null; };

const A = {
  filter: x => { S.filter = x; render(); },
  async fiche(x) {
    const p = FICHES[+x]; if (!p) return;
    const { data: revs } = p.id ? await sb.from('reviews').select('stars, comment, created_at, a:profiles!reviews_author_fkey(first_name,last_initial)').eq('target', p.id).order('created_at', { ascending: false }).limit(10) : { data: [] };
    const avis = (revs || []).map(r => `<div class="qq"><b>${'★'.repeat(r.stars)}${'☆'.repeat(5 - r.stars)}</b> <span class="tiny">${nm(r.a)} · ${new Date(r.created_at).toLocaleDateString('fr-FR')}</span>${r.comment ? `<p class="tiny" style="margin:4px 0 0">« ${esc(r.comment)} »</p>` : ''}</div>`).join('');
    sheet(`<div class="who">${av(p, 'av-xl')}<div><h3 style="margin:0">${nm(p)}</h3>
      <span class="tiny"><b>${starTxt(p)}</b> · ${p.missions_done || 0} missions · profil ${pct(p)} %</span>
      <span class="tiny" style="display:block">${p.id_verified ? "✓ Identité vérifiée" : ''}${p.address_ok ? ' · ✓ Domicile vérifié' : ''}</span></div></div>
      <h3 style="margin-top:16px">Présentation</h3>${bio(p.quiz) || '<p class="tiny">Pas encore de présentation.</p>'}
      <h3 style="margin-top:16px">Avis</h3>${avis || '<p class="tiny">Pas encore d\'avis.</p>'}`);
  },
  toList: () => document.getElementById('missions-liste')?.scrollIntoView({ behavior: 'smooth' }),
  close: (x, e) => { if (e.target.closest('.sheet') && !e.target.matches('[data-a=close]')) return; sheet(''); },

  showPw(x, e, k, btn) { const f = $('#' + x), on = f.type === 'password'; f.type = on ? 'text' : 'password'; btn.textContent = on ? 'Cacher' : 'Voir'; },
  async login() {
    S.email = val('em').toLowerCase().replace(/\s/g, '');
    if (!emailOk(S.email)) return err('e1', 'Adresse email invalide.');
    if (!$('#pw').value) return err('e1', 'Écrivez votre mot de passe.');
    const { error } = await sb.auth.signInWithPassword({ email: S.email, password: $('#pw').value });
    if (error) return err('e1', /invalid/i.test(error.message) ? 'Email ou mot de passe incorrect. Si vous n\'avez pas encore de mot de passe, demandez un lien ci-dessous.' : /rate|limit/i.test(error.message) ? 'Trop d\'essais : attendez quelques minutes.' : 'Connexion impossible, veuillez réessayer.');
    S.mailSent = false; await loadMe(); toast('✓ Vous êtes connecté'); location.hash = isVerified() ? '#accueil' : '#inscription';
  },
  async setPw() {
    const pw = $('#np').value;
    const faible = faiblesse(pw, S.session?.user?.email, S.me, S.priv);
    if (faible) return err('e1', faible);
    const { error } = await sb.auth.updateUser({ password: pw, data: { has_password: true } });
    if (error) return err('e1', /different/i.test(error.message) ? 'C\'est déjà votre mot de passe actuel. Choisissez-en un autre.' : /weak|leaked|pwned|easy/i.test(error.message) ? 'Mot de passe trop facile à deviner. Choisissez-en un autre.' : /reauth|recent|session/i.test(error.message) ? 'Par sécurité, reconnectez-vous avec un lien par email, puis réessayez.' : 'Enregistrement impossible, veuillez réessayer.');
    await loadMe(); toast('✓ Mot de passe enregistré', 5000); location.hash = isVerified() && !S.com ? '#pseudo' : '#accueil';
  },
  async loginMail() {
    S.email = val('em').toLowerCase().replace(/\s/g, '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(S.email)) return err('e1', 'Adresse email invalide.');
    const { error } = await sb.auth.signInWithOtp({ email: S.email, options: { shouldCreateUser: false, emailRedirectTo: window.NATIF ? 'https://confia-service.fr/' : location.origin + location.pathname } });
    if (error) return err('e1', /rate|limit|seconds/i.test(error.message) ? 'Trop de demandes : attendez quelques minutes avant de réessayer.' : /signups? not allowed|not found/i.test(error.message) ? "Aucun compte avec cet email. Créez un compte." : "L'envoi de l'email a échoué.");
    S.mailSent = true; await render(); toast('Email envoyé. Regardez votre boîte mail (et les spams).', 6000);
  },
  async regStart() {
    if (!$('#ok3')?.checked) { $('#e3').textContent = "Veuillez accepter les conditions d'utilisation pour continuer."; $('#ok3').focus(); return; }
    const r = S.reg = { ...(S.reg || {}), last_name: val('ln'), first_name: val('fn'), birthdate: val('bd'), birth_city: val('bc'), birth_country: val('bp'), email: val('em').toLowerCase().replace(/\s/g, ''), tel: val('tel') };
    if (r.last_name.length < 2 || r.first_name.length < 2) return err('e3', 'Nom et prénom obligatoires.');
    if (!r.birthdate) return err('e3', 'Date de naissance obligatoire.');
    if (r.birthdate > maxBirth()) return err('e3', 'Vous devez avoir 18 ans ou plus pour vous inscrire.');
    if (r.birth_city.length < 2 || r.birth_country.length < 2) return err('e3', 'Ville et pays de naissance obligatoires.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(r.email)) return err('e3', 'Adresse email invalide.');
    const phone = frPhone(r.tel); if (!phone) return err('e3', 'Numéro de mobile français obligatoire (06 ou 07).');
    if (!r.photo) return err('e3', 'Ajoutez votre photo de profil.');
    const out = await fn('signup', { action: 'start', first_name: r.first_name, last_name: r.last_name, birthdate: r.birthdate, birth_city: r.birth_city, birth_country: r.birth_country, email: r.email, phone, photo: r.photo }).catch(e => (err('e3', e.message), null));
    if (!out) return;
    regSet({ id: out.id, token: out.token, email: r.email, state: 'identity' });
    aller(out.url);
  },
  async regRetry() {
    const R = regGet(); if (!R) return render();
    const { url } = await fn('signup', { action: 'retry', id: R.id, token: R.token }); aller(url);
  },
  async regCheck() { await regFinish(); },
  async regComplete(x, e, k, btn) {
    const R = regGet(); if (!R) return render();
    const addr = S.regAddr = val('pa0'), f = $('#dom').files?.[0];
    if (addr.length < 8) return err('e4', 'Adresse postale complète obligatoire.');
    if (!f) return err('e4', 'Ajoutez votre justificatif de domicile.');
    let doc;
    if (f.type === 'application/pdf') {
      if (f.size > 8e6) return err('e4', 'Fichier trop lourd (8 Mo max).');
      doc = await new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = ko; r.readAsDataURL(f); });
    } else {
      try {
        const img = await createImageBitmap(f), k2 = Math.min(1, 1800 / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * k2); c.height = Math.round(img.height * k2);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); doc = c.toDataURL('image/jpeg', 0.85);
      } catch { return err('e4', 'Image illisible, essayez une autre photo ou un PDF.'); }
    }
    toast('Envoi du justificatif…', 8000);
    const out = await fn('signup', { action: 'complete', id: R.id, token: R.token, postal_address: addr, doc }).catch(e2 => (err('e4', e2.message), null));
    if (!out) return;
    regSet({ ...R, state: 'mail' });
    await sendRegMail(R.email); await render();
  },
  regRestart() { regSet(null); S.regStatus = null; render(); },
  async resendReg() {
    const R = regGet(); if (!R) return render();
    const { error } = await sb.auth.signInWithOtp({ email: R.email, options: { shouldCreateUser: false, emailRedirectTo: window.NATIF ? 'https://confia-service.fr/' : location.origin + location.pathname } });
    if (error) return err('e1', /rate|limit|seconds/i.test(error.message) ? 'Trop de demandes : attendez quelques minutes avant de réessayer.' : "L'envoi de l'email a échoué.");
    toast('Email renvoyé.', 5000);
  },
  async checkMailCode() {
    const token = val('otp').replace(/\s/g, '');
    if (!/^\d{6}$/.test(token)) return err('e2', 'Le code fait 6 chiffres.');
    const { error } = await sb.auth.verifyOtp({ email: S.email || regGet()?.email, token, type: 'email' });
    if (error) return err('e2', 'Code incorrect ou expiré. Utilisez le dernier email reçu.');
    S.mailSent = false; viaLink = true; await loadMe(); toast('✓ Email confirmé'); if (!afterLink()) render();
  },
  async saveName() {
    const f = val('fn'), l = val('ln'), phone = frPhone(val('tel')), bd = val('bd');
    if (l.length < 2 || f.length < 2) return err('e3', 'Nom et prénom obligatoires.');
    if (!phone) return err('e3', 'Numéro de mobile français obligatoire (06 ou 07).');
    if (!bd) return err('e3', 'Date de naissance obligatoire.');
    const b = new Date(bd), lim = new Date(); lim.setFullYear(lim.getFullYear() - 18);
    if (b > lim) return err('e3', 'Vous devez avoir 18 ans ou plus pour vous inscrire.');
    const uid = S.session.user.id;
    // on enregistre d'abord les informations (la photo peut être ajoutée ensuite)
    const { error: e1 } = await sb.from('profiles').update({ first_name: f, last_initial: [...l][0].toUpperCase() }).eq('id', uid);
    if (e1) return err('e3', /vérifiée/.test(e1.message) ? e1.message : 'Enregistrement impossible, veuillez réessayer.');
    const { error } = await sb.from('profiles_private').update({ last_name: l, phone, birthdate: bd }).eq('id', uid);
    if (error) return err('e3', /vérifiée/.test(error.message) ? error.message : /duplicate|unique/i.test(error.message) ? 'Ce numéro est déjà utilisé par un autre compte. Un seul compte par personne.' : 'Enregistrement impossible, veuillez réessayer.');
    if (!S.me?.avatar_url) { await loadMe(); return err('e3', 'Ajoutez votre photo de profil pour continuer.'); }
    await reload();
  },
  async identity() { const { url } = await fn('identity-start'); aller(url); },
  async refresh() { try { await fn('identity-start', { check: true }); } catch {} await reload(); },
  async sendAddress() {
    const addr = val('pa0'), f = $('#dom')?.files?.[0];
    if (addr.length < 8) return err('e4', 'Adresse postale complète obligatoire.');
    const { error: e0 } = await sb.from('profiles_private').update({ postal_address: addr }).eq('id', S.session.user.id);
    if (e0) return err('e4', 'Enregistrement impossible, veuillez réessayer.');
    if (f) {
      if (f.size > 10e6) return err('e4', 'Fichier trop lourd (10 Mo max).');
      const path = `${S.session.user.id}/${Date.now()}-${f.name.replace(/[^\w.\-]/g, '_')}`;
      const up = await sb.storage.from('address-docs').upload(path, f);
      if (up.error) return err('e4', "L'envoi a échoué, veuillez réessayer.");
      const { error } = await sb.rpc('submit_address', { p_path: path });
      if (error) return err('e4', msgErr(error));
    }
    await reload(); toast(f ? 'Justificatif envoyé, il sera contrôlé.' : '✓ Adresse enregistrée');
  },
  async consentLoc() {
    // on demande vraiment l'autorisation au téléphone ; sans elle, l'accord n'est pas enregistré
    if (!navigator.geolocation) return toast("Ce navigateur ne permet pas la localisation.", 6000);
    toast('Votre téléphone va demander l\'autorisation : touchez « Autoriser ».', 6000);
    const okLoc = await new Promise(res => navigator.geolocation.getCurrentPosition(() => res(true), e2 => res(e2.code === 1 ? 'denied' : 'error'), { enableHighAccuracy: true, timeout: 20000 }));
    if (okLoc === 'denied') return sheet(`<h3>Localisation refusée</h3><p class="mut">Pour proposer vos services, autorisez la localisation :</p>
      <p class="tiny">1. Ouvrez <b>Réglages</b> sur l'iPhone<br>2. <b>Confidentialité et sécurité</b> → <b>Service de localisation</b> (activé)<br>3. Choisissez votre navigateur (<b>Chrome</b> ou <b>Sites Safari</b>) → <b>Lorsque l'app est active</b> et <b>Position exacte</b> activée<br>4. Revenez ici et touchez de nouveau « J'accepte le partage de position ».</p>`);
    if (okLoc !== true) return toast('Position introuvable. Activez la localisation du téléphone et réessayez.', 7000);
    const { error } = await sb.from('profiles_private').update({ location_consent_at: new Date().toISOString() }).eq('id', S.session.user.id);
    if (error) return toast('Enregistrement impossible, veuillez réessayer.');
    S.priv.location_consent_at = new Date().toISOString(); sheet(''); toast('✓ Partage de position accepté'); render();
  },
  async revokeLoc() {
    await sb.from('profiles_private').update({ location_consent_at: null }).eq('id', S.session.user.id);
    S.priv.location_consent_at = null; toast('Accord retiré : vous ne pouvez plus proposer vos services.'); render();
  },
  async connect() { const { url } = await fn('connect-onboard'); aller(url); },
  async notifOn() {
    const p = await Notification.requestPermission();
    if (p === 'granted') {
      await pushOn(); await rpc('push_test'); toast('✓ Notifications activées. Un essai arrive.', 5000);
    }
    await render();
  },
  async notifTest() { await rpc('push_test'); toast('Essai envoyé : il arrive dans quelques secondes.', 5000); },
  async notifOff() { const s = await pushSub(); if (s) { await rpc('push_drop', { p_endpoint: s.endpoint }); await s.unsubscribe(); } try { localStorage.setItem('sansNotif', '1'); } catch {} toast('Notifications désactivées sur ce téléphone'); await render(); },
  fold(x, e, k, btn) {
    S.fold = !S.fold; btn.setAttribute('aria-expanded', S.fold);
    btn.firstElementChild.textContent = S.fold ? 'Masquer le détail' : 'Voir le détail';
    S.fold ? $('#pdet').removeAttribute('aria-hidden') : $('#pdet').setAttribute('aria-hidden', 'true');
  },
  async closeAsk() {
    const b = await rpc('close_blockers').catch(() => null);
    const n = (b?.demandes || 0) + (b?.candidatures || 0) + (b?.missions || 0);
    if (b?.admin) return sheet('<h3>Fermer mon compte</h3><p>Un compte administrateur ne peut pas être fermé depuis l\'application.</p>');
    if (n) return sheet(`<h3>Pas tout de suite</h3><p>Il reste ${n === 1 ? 'une chose' : n + ' choses'} en cours sur votre compte :</p>
      <ul>${[[b.demandes, 'demande publiée', 'demandes publiées'], [b.candidatures, 'candidature en attente', 'candidatures en attente'], [b.missions, 'mission en cours', 'missions en cours']]
        .filter(([c]) => c > 0).map(([c, u, p]) => `<li>${c} ${c > 1 ? p : u}</li>`).join('')}</ul>
      <p>Terminez-les ou annulez-les d'abord. C'est la garantie que personne ne disparaît avec l'argent ou le travail de quelqu'un d'autre.</p>`);
    sheet(`<h3>Fermer mon compte</h3>
      <p><b>Ce qui est effacé :</b> votre nom, votre téléphone, votre date et votre lieu de naissance, votre adresse, votre justificatif de domicile, votre photo, votre pseudo, vos messages privés et vos amis.</p>
      <p><b>Ce qui reste :</b> les factures des missions terminées, que la loi oblige à conserver, et vos messages dans le chat public, qui ne seront plus reliés à votre nom. Si vous avez été payé pour des missions, vos nom, naissance et adresse sont gardés à part, seulement pour la déclaration obligatoire aux impôts.</p>
      <p><b>C'est définitif.</b> Vous ne pourrez plus vous connecter avec cette adresse e-mail.</p>
      <p class="tiny">Si de l'argent vous attend dans votre porte-monnaie, virez-le avant de fermer. Sinon, il part vers votre banque 14 jours après votre dernière mission payée, sauf une somme contestée à la banque, qui attend la réponse.</p>
      <label for="cfm">Écrivez FERMER pour confirmer</label><input id="cfm" autocapitalize="characters" autocomplete="off" placeholder="FERMER">
      <button class="btn red" data-a="closeGo">Fermer définitivement mon compte</button>`);
  },
  async closeGo(x, e, k, btn) {
    const v = ($('#cfm')?.value || '').trim().toUpperCase();
    if (v !== 'FERMER') return toast('Écrivez FERMER pour confirmer.');
    btn.textContent = 'Fermeture…';
    await fn('close-account', { confirm: 'FERMER' });
    try { const sub = await pushSub(); if (sub) await rpc('push_drop', { p_endpoint: sub.endpoint }); } catch {}
    await sb.auth.signOut({ scope: 'local' });
    SEEN.clear(); location.hash = '#accueil'; await reload();
    sheet('<h3>Votre compte est fermé</h3><p>Vos données personnelles ont été effacées. Merci d\'être passé par Confia.</p>');
  },

  async addProche() {
    const f = val('nf'), l = val('nl'), v = val('nv'), ad = val('na'), tel = val('np2'), n = val('nn');
    if (f.length < 2 || l.length < 1) return err('enp', 'Prénom et nom obligatoires.');
    if (v.length < 2) return err('enp', 'Ville obligatoire.');
    if (ad.length < 8) return err('enp', 'Adresse exacte obligatoire.');
    const t = tel ? frPhoneFixe(tel) : null;
    if (tel && !t) return err('enp', 'Téléphone français à 10 chiffres, ou laissez vide.');
    if (!$('#nok').checked) return err('enp', 'Cochez la case : cette personne doit être au courant et d\'accord.');
    const { error } = await sb.from('proches').insert({ owner: S.session.user.id, first_name: f, last_name: l,
      relation: val('nr'), city: v, address: ad, phone: t, notes: n || null });
    if (error) return err('enp', /nb_proches|row-level/.test(error.message) ? 'Vous avez atteint les 5 proches.' : 'Ajout impossible, veuillez réessayer.');
    toast('✓ Proche ajouté'); SEEN.delete('proches'); render();
  },
  delProche(x, e, k) {
    sheet(`<h3>Retirer ${esc(k)} ?</h3><p>Ses coordonnées sont effacées. Les missions déjà faites chez cette personne ne changent pas.</p>
      <button class="btn red" data-a="delProcheGo" data-x="${x}">Oui, retirer</button>`);
  },
  async delProcheGo(x) {
    await sb.from('proches').delete().eq('id', +x);
    sheet(''); toast('Proche retiré.'); SEEN.delete('proches'); render();
  },
  pourProche(x) {
    const p = (S.proches || []).find(q => String(q.id) === String(x));
    if (!p) return;
    S.proche = p; S.wanted = null;
    location.hash = '#publier';
    toast(`Publiez votre demande : elle aura lieu chez ${p.first_name}.`, 5000);
  },
  annulerProche() { S.proche = null; render(); },

  // Redemander la même personne : on lui réserve la demande et on la prévient tout de suite
  again(x, e, k) {
    S.wanted = { id: x, name: k || 'cette personne' };
    S.wantedName = S.wanted.name;
    location.hash = '#publier';
    toast(`Publiez votre demande : elle sera réservée à ${S.wanted.name} pendant 24 h.`, 6000);
  },
  annulerWanted() { S.wanted = null; S.wantedName = null; render(); },
  async refuseWanted(x) {
    sheet(`<h3>Vous n'êtes pas disponible ?</h3>
      <p>Pas de souci, et aucune conséquence sur votre compte : ce n'est pas une annulation.</p>
      <p class="tiny">Le demandeur sera prévenu et sa demande s'ouvrira aussitôt aux autres intervenants.</p>
      <label for="rw">Un mot pour lui (facultatif)</label>
      <textarea id="rw" maxlength="200" placeholder="Ex. Je suis en vacances cette semaine-là."></textarea>
      <button class="btn red" data-a="refuseWantedGo" data-x="${x}">Confirmer que je ne peux pas</button>`);
  },
  async refuseWantedGo(x) {
    await rpc('wanted_refuse', { p_mission: +x, p_raison: val('rw') || null });
    sheet(''); toast('C\'est noté, le demandeur est prévenu.', 5000);
    SEEN.clear(); location.hash = '#missions'; render();
  },

  logoutAsk() { sheet('<h3>Se déconnecter ?</h3><p>Il faudra votre email et votre mot de passe pour revenir.</p><button class="btn red" data-a="logout">Oui, me déconnecter</button>'); },
  async logout() { try { const s = await pushSub(); if (s) await rpc('push_drop', { p_endpoint: s.endpoint }); } catch {} await sb.auth.signOut({ scope: 'local' }); // ce téléphone seulement, pas les autres
    SEEN.clear(); location.hash = '#accueil'; await reload(); },

  qc(x, e, k, btn) {
    const q = S.me.quiz = S.me.quiz || {}; const a = q[x] = q[x] || { c: [], t: '' }; const c = (String(x).startsWith('r') ? QUIZ_R[+x.slice(1)] : QUIZ[+x])[1][k];
    a.c = (a.c || []).includes(c) ? a.c.filter(y => y !== c) : [...(a.c || []), c];
    btn.classList.toggle('on'); updPct(); saveQuizSoon();
  },
  async saveQuiz() { await saveQuiz(); toast(pct(S.me) >= 100 ? 'Profil complet à 100 % ✓' : 'Questionnaire enregistré.'); location.hash = '#profil'; },
  async qrole(x) { const q = S.me.quiz = S.me.quiz || {}; q.role = x; await saveQuiz(); render(); },

  async publish() {
    if (!val('pc')) return toast("Choisissez d'abord un type d'aide.");
    const d = [...qLines(), val('pd')].filter(Boolean).join('\n'), t = CATS[val('pc')] || 'Demande',
      p = Math.round(parseFloat(val('pp').replace(',', '.')) * 100), city = val('pv'), addr = val('pa');
    const start = new Date(`${val('pda')}T${val('ps')}`), end = new Date(`${val('pda')}T${val('pe')}`);
    if (d.length < 10) return err('ep', 'Décrivez votre demande en quelques mots, ou répondez à au moins une précision.');
    if (!(p >= 500)) return err('ep', 'Prix minimum : 5 €.');
    if (p > 500000) return err('ep', 'Prix maximum : 5 000 €. Vérifiez que vous n\'avez pas tapé un zéro de trop.');
    if (!city || !addr) return err('ep', 'Ville et adresse obligatoires.');
    if (isNaN(start) || !(end > start)) return err('ep', "L'heure de fin doit être après le début.");
    if (start < new Date()) return err('ep', 'Le créneau doit être dans le futur.');
    const { data: m, error } = await sb.from('missions').insert({
      requester: S.session.user.id, category: val('pc'), title: t, description: d, price_cents: p, city,
      slot_start: start.toISOString(), slot_end: end.toISOString(),
      ...(S.wanted ? { wanted_worker: S.wanted.id, wanted_until: new Date(Date.now() + 86400000).toISOString() } : {}),
      ...(S.proche ? { proche_id: S.proche.id } : {}),
    }).select('id').single();
    if (error) return err('ep', /redemander/.test(error.message) ? error.message
      : /plus disponible/.test(error.message) ? error.message
      : error.code === 'P0001' ? error.message
      : /creneau_raisonnable/.test(error.message) ? 'Le créneau doit être dans l\'année qui vient.' : /prix_max/.test(error.message) ? 'Prix maximum : 5 000 €.' : 'Publication refusée : vérifiez votre compte.');
    const { error: eAd } = await sb.from('mission_private').insert({ mission_id: m.id, address: addr, ...(await surLaCarte(addr, city)) });
    if (eAd) { await sb.from('missions').update({ status: 'cancelled' }).eq('id', m.id); return err('ep', "L'adresse n'a pas pu être enregistrée : rien n'est publié. Réessayez."); }
    const nom = S.wanted?.name; S.wanted = null; S.proche = null;
    toast(nom ? `Demande publiée et réservée à ${nom} pendant 24 h.` : 'Demande publiée.', nom ? 6000 : 3500);
    location.hash = `#mission-${m.id}`;
  },

  // Avant de postuler : on dit simplement ce qu'il manque, et on y emmène
  ready(x) {
    if (!isVerified()) { sheet(`<h3>${S.session ? 'Terminez votre inscription' : 'Créez votre compte'}</h3><p>Pour postuler, votre identité doit être vérifiée.</p><a class="btn big-go" href="#inscription">Continuer</a>${S.session ? '' : '<a class="btn alt" href="#connexion">J\'ai déjà un compte</a>'}`); return false; }
    if (!S.priv?.payouts_enabled) { wantSet(x); sheet(`<h3>Ajoutez votre compte bancaire</h3><p>Pour postuler à une mission, il faut d'abord indiquer où recevoir votre argent. <b>Sans cela, vous ne pourrez pas être payé.</b></p><p class="tiny">À faire une seule fois. Vous reviendrez ensuite à cette mission.</p><a class="btn big-go" href="#versements">Continuer</a>`); return false; }
    if (!S.priv?.location_consent_at) { wantSet(x); sheet(consentBox()); return false; }
    if (S.priv?.address_status !== 'ok') { sheet('<h3>Justificatif en cours de contrôle</h3><p>Pour intervenir chez quelqu\'un, votre justificatif de domicile doit d\'abord être accepté par l\'équipe Confia. Vous serez prévenu dès que c\'est fait.</p>'); return false; }
    return true;
  },
  async apply(x, e, k) {
    if (!A.ready(x)) return;
    const { error } = await sb.from('offers').insert({ mission_id: +x, worker: S.session.user.id, price_cents: +k });
    if (error) return toast(error.code === 'P0001' ? error.message : 'Candidature impossible.', 6000);
    wantSet(null); toast('✓ Candidature envoyée au demandeur.'); render();
  },
  counter(x, e, k) {
    if (!A.ready(x)) return;
    sheet(`<h3>Proposer un autre prix</h3><p class="mut">Prix actuel : vous recevez ${eur(net(+k))}. Le demandeur pourra accepter ou refuser.</p>
    <label for="cp">Combien voulez-vous recevoir ? (€)</label><input id="cp" type="number" inputmode="decimal" value="${net(+k) / 100}">
    <label for="cm">Message (facultatif)</label><textarea id="cm" maxlength="500" placeholder="Ex. Il faut 3 couches vu l'état des murs."></textarea>
    <div id="ecp" class="err"></div><button class="btn" data-a="sendCounter" data-x="${x}">Envoyer la proposition</button>`);
  },
  async sendCounter(x) {
    const n = Math.round(parseFloat(val('cp').replace(',', '.')) * 100);
    if (!(n >= net(500))) return err('ecp', `Minimum : ${eur(net(500))}.`);
    if (gross(n) > 500000) return err('ecp', `Maximum : ${eur(net(500000))}. Vérifiez que vous n'avez pas tapé un zéro de trop.`);
    const { error } = await sb.from('offers').insert({ mission_id: +x, worker: S.session.user.id, price_cents: gross(n), message: val('cm') || null });
    if (error) return err('ecp', error.code === 'P0001' ? error.message : 'Proposition impossible.');
    wantSet(null); sheet(''); toast(`✓ Proposition envoyée : vous recevrez ${eur(n)} si elle est acceptée.`, 5000); render();
  },
  payout(x, e, k) {
    const [n, fee] = String(k).split('-').map(Number);
    sheet(`<h3>Virer ${eur(n)} ?</h3>
    ${fee ? `<div class="info"><div><span>Pris dans votre porte-monnaie</span><b>${eur(n + fee)}</b></div><div><span>Frais de virement instantané</span><b>− ${eur(fee)}</b></div><div><span>Vous recevez</span><b>${eur(n)}</b></div></div>` : ''}
    <p>L'argent part sur votre compte bancaire${x === 'instant' ? ', en général en moins de 30 minutes' : ' et arrive en quelques jours ouvrés. C\'est gratuit'}.</p><button class="btn big-go" data-a="payoutGo" data-x="${x}">Oui, virer</button>`);
  },
  async payoutGo(x) {
    let r; try { r = await fn('wallet', { action: 'payout', method: x }); } finally { sheet(''); }
    toast(`✓ ${eur(r.amount)} envoyés vers votre compte bancaire.`, 6000); await render();
  },
  async share() {
    const inv = S.invite || await loadInvite();
    const url = `${window.NATIF ? 'https://confia-service.fr' : location.origin}/${inv?.code ? '?ref=' + inv.code : ''}`, text = "Je te conseille Confia : de l'aide du quotidien par des personnes vérifiées, près de chez toi.";
    if (navigator.share) { try { await navigator.share({ title: 'Confia', text, url }); } catch (e) { if (e.name !== 'AbortError') shareSheet(url); } return; }
    shareSheet(url);
  },
  async copy(x) { try { await navigator.clipboard.writeText(x); toast('✓ Lien copié'); } catch { toast('Appuyez longtemps sur le lien pour le copier.'); } },
  avDice() { S.av = avRandom(pick(AV_ORDER)); drawAv(); },
  avStyle(x) { S.av = avRandom(x); drawAv(); },
  avNext(x, e, k) { const l = avChoices(S.av.style, x), i = l.indexOf(S.av.opts[x] ?? l[0]); S.av.opts[x] = l[(i + +k + l.length) % l.length]; $('#avimg').src = avSvg(S.av); },
  like(x, e, k, btn) { S.likes.has(x) ? S.likes.delete(x) : S.likes.add(x); btn.classList.toggle('on', S.likes.has(x)); },
  async saveCom() {
    const ps = val('ps');
    if (!/^[\p{L}\p{N}_.-]{3,20}$/u.test(ps)) return err('ec', 'Pseudo : 3 à 20 lettres ou chiffres, sans espace.');
    const { error } = await sb.rpc('save_community', { p_pseudo: ps, p_city: val('cy'), p_interests: [...S.likes], p_avatar: S.av, p_joined: $('#cj').checked });
    if (error) return err('ec', error.code === 'P0001' ? error.message : 'Enregistrement impossible, veuillez réessayer.');
    await loadMe(); toast('✓ Votre profil est enregistré'); location.hash = S.com?.joined ? '#communaute' : '#accueil';
  },
  async cSend() {
    const f = document.querySelector('.cbar'), i = $('#cmsg'), t = i.value.trim(); if (!t) return;
    const kd = f.dataset.kind, dm = kd === 'dm', h = f.dataset.h;
    if (kd === 'mon') { await rpc('team_send', { p_body: t, p_topic: S.topic || null }); S.topic = null; }
    else if (kd === 'eq') await rpc('team_reply', { p_h: h, p_body: t });
    else await rpc(dm ? 'dm_send' : 'chat_send', dm ? { p_h: h, p_body: t } : { p_body: t });
    i.value = ''; i.focus(); await chatLoop(f.dataset.kind, h, true);
  },
  topic(x) { const i = $('#cmsg'), t = TOPICS[+x]; S.topic = t[0]; if (!i.value.trim() || TOPICS.some(o => o[1] && o[1].trim() === i.value.trim())) i.value = t[1]; i.focus(); },
  async teamDone(x) { await rpc('team_done', { p_h: x }); toast('✓ Classé'); location.hash = '#equipe'; },
  helperAsk() { const p = val('hp'); if (!p) return; sheet(`<h3>Ajouter ${esc(p)} ?</h3><p>Cette personne pourra lire tous les messages privés envoyés à l'équipe, et y répondre.</p><button class="btn" data-a="helperOn" data-x="${esc(p)}">Oui, ajouter</button>`); },
  async helperOn(x) { await rpc('helper_set', { p_pseudo: x, p_on: true }); sheet(''); toast('✓ Aidant ajouté'); render(); },
  async helperOff(x) { await rpc('helper_set', { p_pseudo: x, p_on: false }); toast('Aidant retiré'); render(); },
  askBot() { const i = $('#cmsg'); if (!/@confiabot/i.test(i.value)) i.value = '@ConfiaBot ' + i.value; i.focus(); },
  async cFind() { S.fCity = val('fc'); await render(); },
  cLike(x) { S.fLike = x; render(); },
  async fAsk(x) { const r = await rpc('friend_request', { p_h: x }); sheet(''); toast(r === 'ami' ? '✓ Vous êtes amis' : '✓ Demande envoyée'); if (route().id) render(); },
  async fAns(x, e, k) { await rpc('friend_answer', { p_h: x, p_ok: !!k }); toast(k ? '✓ Vous êtes amis' : 'Demande refusée'); render(); },
  async cUnblock(x) { await rpc('member_unblock', { p_h: x }); render(); },
  msgMenu(x) {
    const m = S.msgs?.find(y => y.id === +x); if (!m) return;
    const chat = route().name === 'communaute', w = m.who;
    sheet(`${w ? `<div class="frow" style="border:0">${avImg(w.a)}<div><b>${esc(w.p)}</b><span>${[w.city, 'Niveau ' + w.lvl].filter(Boolean).map(esc).join(' · ')}</span></div></div>` : '<h3>Message</h3>'}
      ${w && S.com?.joined ? `<button class="btn" style="background:#6b4eff;color:#fff" data-a="fAsk" data-x="${w.h}">Ajouter en ami</button>` : ''}
      <button class="btn alt" data-a="repAsk" data-x="${m.id}" data-k="${chat ? 'chat' : 'dm'}">Signaler ce message</button>
      ${w ? `<button class="btn red" data-a="cBlock" data-x="${w.h}">Bloquer cette personne</button>` : ''}
      ${S.me?.is_admin && chat ? `<button class="btn red" data-a="msgDel" data-x="${m.id}">Supprimer (modération)</button>` : ''}`);
  },
  async msgDel(x) { await rpc('chat_delete', { p_id: +x }); sheet(''); toast('Message supprimé'); await chatLoop('chat', '', true); },
  repAsk(x, e, k) { sheet(`<h3>Pourquoi signaler ?</h3>${['Insulte ou harcèlement', 'Proposition sexuelle', 'Arnaque ou publicité', 'Haine ou violence', 'Autre problème'].map(r => `<button class="btn alt" data-a="repSend" data-x="${x}" data-k="${k}">${r}</button>`).join('')}`); },
  async repSend(x, e, k, btn) { await rpc('member_report', { p_kind: k, p_ref: String(x), p_reason: btn.textContent }); sheet(''); toast('Merci. L\'équipe Confia va regarder.', 5000); },
  async cBlock(x) { await rpc('member_block', { p_h: x }); sheet(''); toast('Personne bloquée. Vous ne vous verrez plus.', 5000); if (route().name === 'ami') location.hash = '#communaute-amis'; else render(); },
  friendMenu(x) { sheet(`<h3>${esc(S.dm?.p || '')}</h3><button class="btn alt" data-a="repAsk" data-x="${x}" data-k="membre">Signaler cette personne</button><button class="btn red" data-a="fDel" data-x="${x}">Retirer de mes amis</button><p class="tiny">La conversation sera effacée pour vous deux.</p><button class="btn red" data-a="cBlock" data-x="${x}">Bloquer</button>`); },
  async fDel(x) { await rpc('friend_remove', { p_h: x }); sheet(''); location.hash = '#communaute-amis'; },
  async shareMission(x, e, k) {
    await loadAv(); const fr = (await rpc('friends_list')).filter(m => m.link === 'ami');
    sheet(`<h3>Partager cette mission</h3>${k ? '<p class="tiny">C\'est votre mission : votre prénom y est affiché. En la partageant, on pourra le relier à votre pseudo.</p>' : ''}<button class="btn" style="background:#6b4eff;color:#fff" data-a="shareTo" data-x="${x}">Dans le chat public</button>
    ${fr.map(m => `<button class="btn alt" data-a="shareTo" data-x="${x}" data-k="${m.h}">À ${esc(m.p)}</button>`).join('')}`);
  },
  async shareTo(x, e, k) {
    const t = 'Je partage une mission :';
    await rpc(k ? 'dm_send' : 'chat_send', k ? { p_h: k, p_body: t, p_mission: +x } : { p_body: t, p_mission: +x });
    sheet(''); toast('✓ Mission partagée'); location.hash = k ? '#ami-' + k : '#communaute';
  },
  async repClose(x, e, k) { await rpc('report_close', { p_id: +x, p_action: k }); toast('✓ C\'est fait'); render(); },
  async nudge(x) {
    const { error } = await sb.rpc('nudge_offer', { p_offer: +x });
    toast(error ? msgErr(error) : '✓ Le demandeur a été relancé par email.', 5000); render();
  },
  pickGroup(x, e, k, btn) {
    document.querySelectorAll('#pg button').forEach(b => b.classList.toggle('on', b === btn));
    $('#pc').value = ''; $('#prest').hidden = true;
    const subs = GROUPS[+x][1];
    $('#psub').innerHTML = subs.length < 2 ? '' : `<label>2. Plus précisément ?</label><div class="choix">${subs.map(([c, l]) => `<button data-a="pickCat" data-x="${c}">${l}</button>`).join('')}</div>`;
    if (subs.length < 2) A.pickCat(subs[0][0]); else glide($('#psub'));
  },
  pickCat(x, e, k, btn) {
    document.querySelectorAll('#psub button').forEach(b => b.classList.toggle('on', b === btn));
    $('#pc').value = x; $('#prest').hidden = false;
    $('#pq').innerHTML = qBox(x); qUp();
    $('#pd').placeholder = `Ex. ${EX[x][0]}. ${EX[x][1].replace(/^Ex\.\s*/, '')}`;
    $('#pval').innerHTML = byPhoto(x) ? "📷 <b>Validation par photos.</b> L'intervenant enverra une photo avant et une photo après. Vous recevrez aussi un code à lui donner à la fin." : "🔢 <b>Validation par code.</b> Vous recevrez un code à 4 chiffres, à donner à l'intervenant à la fin, si tout s'est bien passé.";
    glide($('#prest'));
  },
  async withdraw(x) { const { error } = await sb.from('offers').update({ status: 'withdrawn' }).eq('id', x); if (error) toast('Impossible de retirer. Réessayez.'); render(); },
  annee(x) { S.an = +x; render(); },
  async recapCsv() {
    // une valeur qui commence par = + - @ serait exécutée par Excel : on la neutralise
    const c = v => { v = String(v ?? ''); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return `"${v.replace(/"/g, '""')}"`; }, e = n => (n / 100).toFixed(2).replace('.', ',');
    const tete = ['Nom', 'Prénom', 'Date de naissance', 'Ville de naissance', 'Pays de naissance', 'Adresse', 'Compte Stripe', 'Compte fermé', ...[1, 2, 3, 4].flatMap(t => [`T${t} opérations`, `T${t} versé net`, `T${t} commission`]), 'Total net', 'Total commission'];
    const li = S.recap.map(x => [x.nom, x.prenom, x.naissance, x.ville, x.pays, x.adresse, x.compte, x.ferme ? 'oui' : 'non', ...x.trimestres.flatMap(t => [t.n, e(t.net), e(t.frais)]), e(x.net), e(x.frais)]);
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + [tete, ...li].map(l => l.map(c).join(';')).join('\r\n')], { type: 'text/csv' })); a.download = `Confia impots ${S.an}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  },
  finies() { S.finies = !S.finies; render(); },
  async acceptOffer(x) {
    const { data: jobId, error } = await sb.rpc('accept_offer', { p_offer: +x });
    if (error) return toast(msgErr(error));
    const { url } = await fn('pay', { job_id: jobId }); aller(url);
  },
  async refuseOffer(x) { const { error } = await sb.from('offers').update({ status: 'refused' }).eq('id', x); if (error) toast('Impossible de refuser. Réessayez.'); render(); },
  async cancelMission(x) { const { error } = await sb.from('missions').update({ status: 'cancelled' }).eq('id', x); toast(error ? "La demande n'a pas pu être annulée. Réessayez." : 'Demande annulée.'); render(); },
  adresse(x, e, k) {
    sheet(`<h3>Corriger l'adresse</h3><p class="mut">L'intervenant la voit seulement une fois la mission payée. S'il l'a déjà, il sera prévenu.</p>
      <label for="na">Numéro et rue, à ${esc(k)}</label><input id="na" autocomplete="street-address" maxlength="200"><div id="ena" class="err"></div><button class="btn" data-a="adresseGo" data-x="${x}" data-k="${esc(k)}">Enregistrer</button>`);
  },
  async adresseGo(x, e, k) {
    const a = val('na'); if (a.length < 5) return err('ena', "Écrivez l'adresse complète.");
    const g = await surLaCarte(a, k), { error } = await sb.rpc('corriger_adresse', { p_mission: +x, p_address: a, p_lat: g.lat ?? null, p_lng: g.lng ?? null });
    if (error) return err('ena', error.code === 'P0001' ? error.message : 'Enregistrement impossible, veuillez réessayer.');
    sheet(''); toast('Adresse corrigée ✓'); render();
  },
  absent(x) {
    sheet(`<h3>Personne n'est venu ?</h3><p>L'intervenant est prévenu tout de suite. Il a <b>2 h</b> pour répondre. Sans réponse à la fin du créneau, vous êtes <b>remboursé en totalité</b> et il reçoit un carton jaune.</p><button class="btn red" data-a="absentGo" data-x="${x}">Oui, personne n'est venu</button>`);
  },
  async absentGo(x) { await fn('job-action', { job_id: +x, action: 'absent' }); sheet(''); toast("C'est noté. L'intervenant est prévenu."); render(); },
  async pay(x) { const { url } = await fn('pay', { job_id: +x }); aller(url); },
  async confirm(x) { await fn('job-action', { job_id: +x, action: 'confirm' }); toast('Merci ! Le paiement est envoyé.'); render(); },
  report(x) { reportSheet(x, 'report'); },
  workerReport(x) { reportSheet(x, 'worker_report'); },
  async sendReport(x, e, k) {
    const reason = val('rr'); if (reason.length < 5) return err('er', 'Expliquez en quelques mots.');
    await fn('job-action', { job_id: +x, action: k, reason }); sheet(''); toast("Signalement envoyé. Ajoutez vos photos si vous en avez.", 5000); location.hash = '#litige-' + x;
  },
  async versionGo(x, e, k, btn) {
    const t = val('lv'), fs = [...($('#lp')?.files || [])];
    if (t.length < 10) return err('el', "Expliquez ce qui s'est passé en une phrase au moins.");
    if (fs.length > 4) return err('el', 'Quatre photos au plus à la fois.');
    const photos = [];
    for (const [i, f] of fs.entries()) {
      toast(`Envoi de la photo ${i + 1} sur ${fs.length}…`, 10000);
      let blob;
      try {
        const img = await createImageBitmap(f), k2 = Math.min(1, 1800 / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * k2); c.height = Math.round(img.height * k2); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.85));
      } catch { return err('el', 'Image illisible, essayez une autre photo.'); }
      const path = `${x}/litige-${S.session.user.id}-${Date.now()}-${i}.jpg`, up = await sb.storage.from('proofs').upload(path, blob, { contentType: 'image/jpeg' });
      if (up.error) return err('el', "L'envoi d'une photo a échoué, réessayez.");
      photos.push(path);
    }
    const { error } = await sb.rpc('litige_version', { p_job: +x, p_texte: t, p_photos: photos });
    if (error) return err('el', msgErr(error));
    toast("✓ Votre version est envoyée. L'autre personne et l'équipe la voient.", 5000); render();
  },
  async startJob(x) {
    toast('Localisation…', 4000);
    await fn('job-action', { job_id: +x, action: 'start', ...(await pos()) });
    toast('✓ Mission commencée. Bon travail !'); render();
  },
  cancelJob(x, e, k, btn) {
    const late = !!btn.dataset.late;
    const msg = k === 'worker'
      ? (late ? `Vous annulez moins de 24 h avant le début : vous recevrez un <b>carton jaune</b> et ne pourrez plus proposer vos services pendant <b>48 h</b>.${S.me?.yellow_cards ? ' <b>Vous avez déjà un carton jaune : celui-ci entraîne votre exclusion définitive.</b>' : ' Au 2e carton jaune, le compte est exclu définitivement.'} Le demandeur est remboursé.` : "Annulation gratuite. Le demandeur est remboursé et la mission est remise en ligne.")
      : (late ? "Vous annulez moins de 24 h avant le début : <b>30 % du prix</b> sont retenus comme frais d'annulation, dont la moitié dédommage l'intervenant qui s'était libéré. Les 70 % restants vous sont remboursés." : "Annulation gratuite : vous êtes remboursé en totalité.");
    sheet(`<h3>Annuler la mission ?</h3><p class="mut">${msg}</p><label for="cr">Raison (facultatif)</label><textarea id="cr" maxlength="500"></textarea>
      <button class="btn red" data-a="cancelGo" data-x="${x}">Confirmer l'annulation</button>`);
  },
  async cancelGo(x) {
    const r = await fn('job-action', { job_id: +x, action: 'cancel', reason: val('cr') });
    sheet(''); toast(r.red_card ? 'Mission annulée. Deuxième carton jaune : votre compte est exclu définitivement.' : r.yellow_card ? 'Mission annulée. Carton jaune : candidatures bloquées 48 h.' : r.fee_cents ? `Mission annulée. ${eur(r.fee_cents)} de frais retenus, le reste est remboursé.` : 'Mission annulée.', 6000);
    location.hash = '#suivi';
  },
  async submitPics(x) {
    const code = val('cd'); if (!/^\d{4}$/.test(code)) return err('ec', "4 chiffres. Pas de code ? Touchez « Je n'ai pas eu le code ».");
    await A.finPics(x, { code });
  },
  sansCode(x) {
    sheet(`<h3>Terminer sans le code ?</h3><p class="mut">Vos photos partent quand même au demandeur, mais <b>rien n'est payé tout seul</b> : il doit valider lui-même. S'il ne répond pas sous 48 h, l'équipe Confia regarde les preuves et décide. S'il est là, demandez-lui d'abord le code.</p>
      <button class="btn" data-a="sansCodeGo" data-x="${x}">Envoyer sans le code</button>`);
  },
  async sansCodeGo(x) { sheet(''); await A.finPics(x, {}); },
  async finPics(x, plus) {
    const r = await fn('job-action', { job_id: +x, action: 'submit', ...plus, ...(await pos()) });
    if (r.result === 'wrong') return err('ec', `Code faux. Encore ${r.left} essai(s).`);
    toast(r.flagged ? "Mission envoyée. Pas de paiement automatique : le demandeur doit valider lui-même." : 'Mission terminée. Le demandeur a 6 h pour signaler un problème, sinon vous êtes payé automatiquement.', 6000); location.hash = '#suivi';
  },
  async checkCode(x) {
    const code = val('cd'); if (!/^\d{4}$/.test(code)) return err('ec', '4 chiffres.');
    const r = await fn('job-action', { job_id: +x, action: 'code', code, ...(await pos()) });
    if (r.result === 'ok') { toast('✓ Code bon. Le demandeur a 6 h pour confirmer, sinon vous êtes payé automatiquement.', 6000); location.hash = '#suivi'; }
    else if (r.result === 'out_of_slot') { toast('Code bon mais hors créneau : Confia va vérifier.', 6000); location.hash = '#suivi'; }
    else if (r.result === 'blocked') { toast('5 codes faux : saisie bloquée, litige ouvert.', 6000); location.hash = '#suivi'; }
    else { await render(); err('ec', `Code faux. Encore ${r.left} essai(s).`); }
  },
  review(x, e, k) {
    S.stars = 0;
    sheet(`<h3>Notez ${esc(k || 'cette personne')}</h3><p class="tiny">Votre note et votre commentaire apparaissent sur sa fiche : les autres utilisateurs savent ainsi à qui ils ont affaire. Restez factuel et respectueux.</p>
    <div class="chips">${[1,2,3,4,5].map(n => `<button class="chip" data-a="star" data-x="${n}">${'★'.repeat(n)}</button>`).join('')}</div>
    <label for="rc">Commentaire (facultatif)</label><textarea id="rc" maxlength="500" placeholder="Ponctuel, soigneux, agréable…"></textarea><div id="erv" class="err"></div>
    <button class="btn" data-a="sendReview" data-x="${x}">Envoyer ma note</button>`);
  },
  star(x, e, k, btn) { S.stars = +x; document.querySelectorAll('[data-a=star]').forEach(b => b.classList.toggle('on', b === btn)); },
  async sendReview(x) {
    if (!S.stars) return err('erv', 'Choisissez une note.');
    const { error } = await sb.rpc('leave_review', { p_job: +x, p_stars: S.stars, p_comment: val('rc') || null });
    if (error) return err('erv', /duplicate|déjà/.test(error.message) ? 'Vous avez déjà noté cette mission.' : error.message);
    S.myReviews = { ...(S.myReviews || {}), [x]: S.stars };
    sheet(''); toast('Merci pour votre note.'); render();
  },
  async decide(x, e, k, btn) {
    const p = +btn.dataset.p, f = +btn.dataset.f, half = Math.floor(p / 2), hw = half - Math.round(half * .15);
    const [dem, int] = { pay_worker: [0, p - f], refund: [p, 0], split: [half, hw] }[k];
    const label = { pay_worker: "payer l'intervenant", refund: 'rembourser le demandeur', split: 'partager 50/50' }[k];
    sheet(`<h3>Confirmer : ${label} ?</h3><div class="info"><div><span>Remboursé au demandeur</span><b>${eur(dem)}</b></div><div><span>Reçu par l'intervenant</span><b>${eur(int)}</b></div><div><span>Gardé par Confia</span><b>${eur(p - dem - int)}</b></div></div><p class="mut">L'argent part tout de suite, ce n'est pas annulable.</p><button class="btn" data-a="decideGo" data-x="${x}" data-k="${k}" data-n="${esc(val('note' + x))}">Oui, ${label}</button>`);
  },
  async decideGo(x, e, k, btn) { await fn('admin-decide', { dispute_id: +x, decision: k, note: btn.dataset.n || null }); sheet(''); toast('Décision appliquée.'); render(); },
  // Fiche complète d'un compte (litiges) : identité, contact, historique, liens vers les preuves
  async ficheAdmin(x) {
    const { data: u, error } = await sb.rpc('admin_user_info', { p_user: x });
    if (error || !u) return toast('Fiche indisponible.');
    const doc = u.address_doc_path ? (await sb.storage.from('address-docs').createSignedUrl(u.address_doc_path, 900)).data?.signedUrl : null;
    const row = (a, b) => `<div><span>${a}</span><b>${b}</b></div>`;
    sheet(`<div class="who">${u.avatar_url ? `<img class="av-xl" src="${esc(u.avatar_url)}" alt="">` : ''}<h3>${esc(u.first_name)} ${esc(u.last_name)}</h3></div>
      ${u.avatar_url ? `<button class="btn alt" data-a="rmAvatar" data-x="${esc(u.id)}">Retirer cette photo (inappropriée)</button>` : ''}<div class="info">
      ${row('Email', `<a href="mailto:${esc(u.email)}">${esc(u.email)}</a>`)}
      ${row('Date de naissance', u.birthdate ? new Date(u.birthdate).toLocaleDateString('fr-FR') : '—')}
      ${row('Lieu de naissance', u.birth_city ? esc(u.birth_city + ' (' + (u.birth_country || '') + ')') : '—')}
      ${row('Adresse postale', esc(u.postal_address || '—'))}
      ${row('Mobile', u.phone ? `<a href="tel:${esc(u.phone)}">${esc(u.phone)}</a>` : '—')}
      ${row('Inscrit le', dt(u.created_at))}
      ${row('Dernière connexion', u.last_sign_in_at ? dt(u.last_sign_in_at) : '—')}
      ${row("Pièce d'identité", u.id_verified ? '✓ vérifiée' : esc(u.identity_status))}
      ${row('Pièce + selfie', u.identity_session_id ? `<a href="https://dashboard.stripe.com/identity/verification-sessions/${esc(u.identity_session_id)}" target="_blank" rel="noopener">voir chez Stripe</a>` : '—')}
      ${row('Justificatif de domicile', doc ? `<a href="${esc(doc)}" target="_blank" rel="noopener">voir le document</a> (${esc(u.address_status)})` : esc(u.address_status))}
      ${row('Versements', u.payouts_enabled ? '✓ actifs' : 'non')}
      ${row('Missions demandées / faites', `${u.missions_requested} / ${u.missions_worked}`)}
      ${row('Note', u.rating ? '★ ' + u.rating : '—')}
      ${row('Litiges', u.disputes)}
      ${u.paiement_bloque ? row('Demandes', '⛔ bloquées : paiement contesté à la banque') : ''}
      ${row('Cartons', u.excluded ? '🟥 exclu' : u.yellow_cards ? '🟨 × ' + u.yellow_cards : 'aucun')}
    </div>${u.yellow_cards || u.excluded ? `<button class="btn alt" data-a="cartonRetirer" data-x="${esc(u.id)}">${!u.excluded ? 'Retirer un carton' : u.yellow_cards >= 2 ? 'Retirer un carton et rouvrir le compte' : 'Rouvrir le compte'}</button>` : ''}
    ${u.paiement_bloque ? `<button class="btn alt" data-a="debloquer" data-x="${esc(u.id)}">Autoriser de nouveau ses demandes</button>` : ''}
    ${u.is_admin ? '' : `<h3>Sanctionner</h3><p class="tiny">La raison est envoyée à la personne. Exclure annule et rembourse ses missions à venir${u.a_venir ? ` (${u.a_venir})` : ''}, et bloque l'argent des missions en cours.</p>
    <label for="mot">Raison</label><textarea id="mot" maxlength="500"></textarea><div id="emo" class="err"></div>
    <div class="row2"><button class="btn alt" data-a="cartonDonner" data-x="${esc(u.id)}">Carton jaune</button>${u.excluded ? '' : `<button class="btn red" data-a="exclure" data-x="${esc(u.id)}">Exclure</button>`}</div>`}
    ${(u.decisions || []).length ? `<h3>Décisions passées</h3>${u.decisions.map(d => `<p class="tiny">${dt(d.at)} · ${{ carton: 'Carton jaune', exclure: 'Exclusion', retirer_carton: 'Carton retiré', debloquer_paiement: 'Demandes réautorisées' }[d.action] || esc(d.action)}${d.motif ? ` : « ${esc(d.motif)} »` : ''}</p>`).join('')}` : ''}
    <h3>Corriger l'identité</h3><p class="tiny">Le membre ne peut plus le faire lui-même. Demandez-lui un justificatif avant.</p>
    <label for="cof">Prénom</label><input id="cof" value="${esc(u.first_name)}"><label for="con">Nom</label><input id="con" value="${esc(u.last_name)}">
    <label for="cot">Mobile</label><input id="cot" type="tel" value="${esc(u.phone || '')}"><div id="eco" class="err"></div><button class="btn" data-a="corriger" data-x="${esc(u.id)}">Enregistrer la correction</button>`);
  },
  async rmAvatar(x) { await sb.rpc('admin_remove_avatar', { p_user: x }); sheet(''); toast('Photo retirée : la personne devra en remettre une.'); },
  async alerteFermer(x) { await rpc('alerte_fermer', { p_id: +x }); render(); },
  async photoOk(x) { await rpc('photo_decider', { p_user: x, p_ok: true }); toast('Photo acceptée ✓'); render(); },
  async photoKo(x) { await rpc('photo_decider', { p_user: x, p_ok: false }); toast('Photo refusée : l\'ancienne reste.'); render(); },
  async cartonRetirer(x) { await rpc('carton_retirer', { p_user: x }); sheet(''); toast('Carton retiré ✓'); render(); },
  async debloquer(x) { await rpc('paiement_debloquer', { p_user: x }); sheet(''); toast('Demandes réautorisées ✓'); },
  async cartonDonner(x) {
    if (val('mot').length < 5) return err('emo', 'Écrivez la raison en quelques mots.');
    const rouge = await rpc('carton_donner', { p_user: x, p_motif: val('mot') }); sheet(''); toast(rouge ? 'Deuxième carton : le compte est exclu.' : 'Carton jaune donné.'); render();
  },
  exclure(x) {
    const m = val('mot'); if (m.length < 5) return err('emo', 'Écrivez la raison en quelques mots.');
    sheet(`<h3>Exclure ce compte ?</h3><p>Ses missions à venir sont annulées et remboursées, ses demandes retirées. Il est prévenu avec cette raison : « ${esc(m)} ». Vous pourrez rouvrir le compte.</p><button class="btn red" data-a="exclureGo" data-x="${esc(x)}" data-k="${esc(m)}">Oui, exclure</button>`);
  },
  async exclureGo(x, e, k) { await rpc('compte_exclure', { p_user: x, p_motif: k }); sheet(''); toast('Compte exclu. Remboursements sous 15 minutes.', 5000); render(); },
  async corriger(x) {
    const { error } = await sb.rpc('admin_corriger', { p_user: x, p_first: val('cof'), p_last: val('con'), p_phone: frPhone(val('cot')) || val('cot') });
    if (error) return err('eco', msgErr(error));
    sheet(''); toast('Identité corrigée ✓'); render();
  },
  async addrOk(x) { await sb.rpc('review_address', { p_user: x, p_ok: true }); render(); },
  addrKo(x) { sheet(`<h3>Refuser ce justificatif ?</h3><p>La personne est prévenue et doit en renvoyer un. Si elle avait des missions à venir comme intervenant, elles sont annulées et remboursées.</p><button class="btn red" data-a="addrKoGo" data-x="${esc(x)}">Oui, refuser</button>`); },
  async addrKoGo(x) { await rpc('review_address', { p_user: x, p_ok: false }); sheet(''); toast('Justificatif refusé.'); render(); },
};
// La règle des litiges, montrée avant, pendant et dans les conditions
const LITIGE_COURT = 'En cas de litige : chacun a 14 jours pour donner sa version, puis l\'équipe ou les preuves tranchent. <a href="#aide">La règle complète</a>.';
const REGLE_LITIGE = "En cas de litige, chacun a 14 jours pour donner sa version et ses photos. L'équipe Confia peut décider à tout moment. Sans décision au bout de 14 jours : si les preuves sont complètes et que le demandeur n'a rien signalé, l'intervenant est payé ; s'il n'y a aucune preuve et que l'intervenant n'a pas répondu, le demandeur est remboursé. Si les preuves sont douteuses ou se contredisent, c'est l'équipe qui décide ; sans décision 85 jours après le paiement, le demandeur est remboursé.";
function reportSheet(x, kind) {
  sheet(`<h3>Signaler un problème</h3><p class="mut">L'argent reste bloqué. L'équipe Confia compare les preuves (photos, code, horaires, GPS) et tranche.</p><p class="tiny">${REGLE_LITIGE}</p>
  <label for="rr">Que s'est-il passé ?</label><textarea id="rr" maxlength="1000"></textarea><div id="er" class="err"></div>
  <button class="btn red" data-a="sendReport" data-x="${x}" data-k="${kind}">Envoyer le signalement</button>`);
}
function updPct() { const p = pct(S.me); if ($('#qp')) { $('#qp').textContent = p + ' %'; $('#qb').style.width = p + '%'; } }
async function saveQuiz() {
  const { error } = await sb.from('profiles').update({ quiz: S.me.quiz || {} }).eq('id', S.session.user.id);
  if (error) throw new Error(error.code === 'P0001' ? error.message : 'Votre présentation n\'est pas enregistrée. Réessayez.');
  navBar(route().name);
}
// L'adresse sur la carte (OpenStreetMap). Introuvable ou carte en panne : on continue sans.
async function surLaCarte(addr, city) {
  try {
    const g = await (await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=fr&q=${encodeURIComponent(addr + ', ' + city)}`, { signal: AbortSignal.timeout?.(8000) })).json();
    if (g[0]) return { lat: +g[0].lat, lng: +g[0].lon };
  } catch {}
  return {};
}
let qt; const saveQuizSoon = () => { clearTimeout(qt); qt = setTimeout(() => saveQuiz().catch(e => toast(e.message, 6000)), 1200); };

// Photo de profil : redimensionnée (512 px) puis envoyée dans le stockage public
async function sendAvatar(input) {
  const f = input.files?.[0]; if (!f) return;
  try {
    toast('Envoi de la photo…', 8000);
    const img = await createImageBitmap(f);
    const side = Math.min(img.width, img.height), c = document.createElement('canvas'); c.width = c.height = 512;
    c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 512, 512);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
    const path = `${S.session.user.id}/${Date.now()}.jpg`;
    const up = await sb.storage.from('avatars').upload(path, blob, { contentType: 'image/jpeg' });
    if (up.error) throw new Error("L'envoi de la photo a échoué.");
    const url = sb.storage.from('avatars').getPublicUrl(path).data.publicUrl;
    const { error } = await sb.from('profiles').update({ avatar_url: url }).eq('id', S.session.user.id);
    if (error) throw new Error("Enregistrement de la photo impossible.");
    if (S.me.id_verified) return toast('Photo envoyée ✓ Elle remplacera l\'ancienne après contrôle par l\'équipe Confia.', 7000);
    S.me.avatar_url = url;
    if (S.priv && document.getElementById('ln')) Object.assign(S.priv, { last_name: val('ln'), phone: frPhone(val('tel')) || S.priv.phone, birthdate: val('bd') || S.priv.birthdate, postal_address: val('pa0') || S.priv.postal_address });
    if (S.me && document.getElementById('fn')) S.me.first_name = val('fn') || S.me.first_name;
    toast('✓ Photo enregistrée'); render();
  } catch (e) { toast(e.message || 'Photo illisible, essayez une autre.'); }
}

// Photo de profil choisie pendant l'inscription (avant le compte) : recadrée 512 px, gardée en mémoire
async function regPhoto(input) {
  const f = input.files?.[0]; if (!f) return;
  try {
    const img = await createImageBitmap(f);
    const side = Math.min(img.width, img.height), c = document.createElement('canvas'); c.width = c.height = 512;
    c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 512, 512);
    S.reg = { ...(S.reg || {}), photo: c.toDataURL('image/jpeg', 0.85) };
    const el = $('#regimg'); if (el) el.outerHTML = `<img id="regimg" class="av-xl" src="${S.reg.photo}" alt="Votre photo">`;
  } catch { toast('Photo illisible, essayez une autre.'); }
}

async function sendRegMail(email) {
  const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: window.NATIF ? 'https://confia-service.fr/' : location.origin + location.pathname } });
  if (error) toast(/rate|limit|seconds/i.test(error.message) ? "Trop d'emails envoyés : touchez « Renvoyer l'email » dans quelques minutes." : "L'envoi de l'email a échoué : touchez « Renvoyer l'email ».", 7000);
  else toast('Email de connexion envoyé ✓', 6000);
}

// Retour de Stripe pendant l'inscription : si l'identité est vérifiée, le compte est créé et l'email de connexion part
async function regFinish(tries = 1) {
  const R = regGet(); if (!R) return;
  S.regStatus = 'checking'; await render();
  for (let i = 0; i < tries; i++) {
    let out; try { out = await fn('signup', { action: 'finish', id: R.id, token: R.token }); } catch (e) { S.regStatus = 'processing'; toast(e.message); break; }
    S.regStatus = out.status;
    if (out.status === 'verified') { regSet({ ...R, state: 'address' }); toast('Identité vérifiée ✓', 4000); break; }
    if (out.status === 'done') { regSet({ ...R, state: 'mail' }); break; }
    if (out.status !== 'processing') break;
    if (i < tries - 1) await new Promise(r => setTimeout(r, 4000));
  }
  await render();
}

// Photo avant / après : envoi dans le stockage privé puis enregistrement côté serveur
async function sendProof(input) {
  const f = input.files?.[0]; if (!f) return;
  const job = input.dataset.job, kind = input.dataset.proof;
  input.disabled = true; toast('Envoi de la photo…', 10000);
  try {
    const path = `${job}/${kind}-${Date.now()}.jpg`;
    const [up, where] = await Promise.all([sb.storage.from('proofs').upload(path, f, { contentType: f.type || 'image/jpeg' }), pos()]);
    if (up.error) throw new Error("L'envoi a échoué.");
    await fn('job-action', { job_id: +job, action: 'proof', kind, path, ...where });
    toast('✓ Photo enregistrée'); render();
  } catch (e) { toast(e.message); input.disabled = false; }
}

// ───────── Écouteurs ─────────
// Comme une vraie appli : pas de zoom de la page avec deux doigts (l'iPhone ignore le réglage de la page, il faut le refuser ici)
document.addEventListener('gesturestart', e => e.preventDefault(), { passive: false });
// Les photos s'ouvrent en grand, entières ; on touche encore pour grossir, et on glisse le doigt pour se déplacer
function voirPhoto(src) {
  const d = document.createElement('div'); d.className = 'voir'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-label', 'Photo en grand');
  d.innerHTML = `<div class="vz"><img src="${esc(src)}" alt="Photo en grand"></div><button type="button" class="btn">Fermer</button>`;
  d.querySelector('button').onclick = () => d.remove();
  const z = d.firstChild, i = z.firstChild;
  i.onclick = e => { const r = i.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    if (d.classList.toggle('gros')) { z.scrollLeft = x * i.offsetWidth - z.clientWidth / 2; z.scrollTop = y * i.offsetHeight - z.clientHeight / 2; } };
  document.body.append(d);
}
addEventListener('hashchange', () => document.querySelector('.voir')?.remove());
// Glisser le doigt vers la gauche ou la droite : rubrique suivante ou précédente
const voisine = sens => {
  const r = route(), l = r.name === 'communaute' ? ['communaute', 'communaute-trouver', 'communaute-amis'] : [...document.querySelectorAll('#nav a')].map(a => a.hash.slice(1));
  const i = l.indexOf(!S.session && r.name === 'accueil' ? 'missions' : r.name + (r.id ? '-' + r.id : '')); return i < 0 ? null : l[i + sens] || null; // ailleurs (mission en cours, paiement, litige, inscription…) : on reste sur la page
};
const onReste = cible => $('#sheet').innerHTML || document.querySelector('.voir') || $('#psub')?.innerHTML // fenêtre ouverte, photo en grand, demande commencée
  || [...$('#main').querySelectorAll('input:not([type=hidden]),textarea')].some(f => f.type === 'checkbox' ? f.checked !== f.defaultChecked : f.value !== f.defaultValue) // quelque chose est écrit
  || (() => { for (let e = cible; e && e !== document.body; e = e.parentElement) if (e.matches('.leaflet-container,input,textarea,select') || (e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX))) return true; })(); // la carte et les listes qui défilent sur le côté
{
  let d = null; const main = $('#main');
  const lache = () => { if (d?.va && main.style.transform) { main.animate([{ transform: main.style.transform }, { transform: 'none' }], { duration: 160, easing: 'ease-out' }); main.style.transform = ''; } d = null; };
  addEventListener('touchstart', e => { lache(); const t = e.touches[0];
    // le bord de l'écran appartient au téléphone (geste « retour »)
    if (e.touches.length === 1 && !e.target.closest?.('nav,header,#sheet,.voir,#combulle,#livebar,#splash') && t.clientX > 24 && t.clientX < innerWidth - 24 && !onReste(e.target)) d = { x: t.clientX, y: t.clientY, va: false }; }, { passive: true });
  addEventListener('touchmove', e => { if (!d) return; if (e.touches.length > 1) return lache();
    const x = e.touches[0].clientX - d.x, y = e.touches[0].clientY - d.y;
    if (!d.va) { if (Math.abs(x) < 8 && Math.abs(y) < 8) return; if (Math.abs(x) < 1.5 * Math.abs(y)) { d = null; return; } d.va = true; } // plutôt vertical : c'est un défilement
    if (e.cancelable) e.preventDefault(); d.dx = x;
    if (!calm.matches && !document.body.classList.contains('commu')) main.style.transform = `translateX(${voisine(x < 0 ? 1 : -1) ? x * .5 : x * .12}px)`; }, { passive: false });
  addEventListener('touchend', () => { const x = d?.va ? d.dx : 0, but = Math.abs(x) > 60 && voisine(x < 0 ? 1 : -1);
    if (!but) return lache(); main.style.transform = ''; d = null; S.glisse = document.body.classList.contains('commu') ? 0 : x < 0 ? 1 : -1; location.hash = '#' + but; }, { passive: true });
  addEventListener('touchcancel', lache, { passive: true });
}
document.addEventListener('click', e => {
  if (e.target.matches('.ill img') && !e.target.closest('[data-a]:not(.ov),a')) return voirPhoto(e.target.src);
  const b = e.target.closest('[data-a]'); if (!b) return;
  const link = e.target.closest('a[href]'); if (link && b !== link && b.contains(link)) return; // un lien dans une fenêtre doit s'ouvrir
  const f = A[b.dataset.a]; if (!f) return;
  e.preventDefault();
  busy(b.tagName === 'BUTTON' ? b : null, () => f(b.dataset.x, e, b.dataset.k, b));
});
document.addEventListener('submit', e => {
  const f = A[e.target.dataset.form]; if (!f) return;
  e.preventDefault(); busy(e.target.querySelector('[type=submit]'), f);
});
document.addEventListener('input', e => {
  if (e.target.dataset.ql !== undefined) return qUp();
  if (e.target.id === 'pp') { const c = Math.round(parseFloat(e.target.value.replace(',', '.')) * 100); $('#pnet').innerHTML = c >= 500 ? `Vous payez <b>${eur(c)}</b>, l'intervenant reçoit <b>${eur(net(c))}</b>.` : ''; return; }
  const q = e.target.dataset.q; if (q === undefined || !S.me) return;
  const quiz = S.me.quiz = S.me.quiz || {}; (quiz[q] = quiz[q] || { c: [], t: '' }).t = e.target.value; updPct(); saveQuizSoon();
});
document.addEventListener('change', async e => {
  if (e.target.dataset.ql !== undefined) qUp();
  if (e.target.dataset.pseudo) { const v = val('ps'); if (v.length < 3) return; const { data } = await sb.rpc('pseudo_free', { p: v }); if ($('#psok') && val('ps') === v) $('#psok').innerHTML = data ? '<b style="color:#1f8a55">✓ Ce pseudo est libre</b>' : '<b style="color:var(--red)">Ce pseudo n\'est pas disponible</b>'; return; }
 if (e.target.dataset.proof) sendProof(e.target); if (e.target.dataset.avatar) sendAvatar(e.target); if (e.target.dataset.regphoto) regPhoto(e.target); });
addEventListener('hashchange', () => { sheet(''); clearInterval(followTimer); clearTimeout(payTimer); clearTimeout(chatTimer); render(true); });
sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT' || ev === 'SIGNED_IN') setTimeout(() => loadMe().then(() => { if (S.session) { regSet(null); pushSync(); } if (!afterLink()) render(); }), 0); });

(async () => {
  if (window.RETOUR) return; // fenêtre de Stripe ouverte par l'appli : index.html renvoie vers elle
  if (!cfg.supabaseUrl) { $('#main').innerHTML = '<p class="err" style="padding:20px 0">Configuration manquante : voir le guide (README).</p>'; return; }
  await loadMe();
  if (S.session) { regSet(null); pushSync(); }
  if (afterLink()) return;
  if (location.hash === '#inscription-retour') { location.hash = '#inscription'; if (!S.session) { regFinish(8); return; } }
  if (!S.session && regGet()?.state === 'identity' && location.hash === '#inscription') { regFinish(1); return; }
  if (!location.hash || location.hash === '#accueil') { const lj = await liveJob(); if (lj) location.hash = lj.href; }
  await render();
  // retour de la vérification d'identité : on actualise quelques fois le temps que Stripe confirme
  if (location.hash === '#identite-retour') { location.hash = '#inscription'; for (let i = 0; i < 8 && !S.me?.id_verified; i++) { try { await fn('identity-start', { check: true }); } catch {} await reload(); if (S.me?.id_verified) break; await new Promise(r => setTimeout(r, 4000)); } }
})().catch(e => { console.error(e); window.appPanne?.(); });
}
