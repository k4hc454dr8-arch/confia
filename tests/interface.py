#!/usr/bin/env python3
# Garde-fous de l'interface et des réglages (audit du 25/12/2026).
import pathlib, re, sys
R = pathlib.Path(__file__).resolve().parent.parent
app = (R / 'web/app.js').read_text(encoding='utf8'); conf = (R / 'supabase/config.toml').read_text(); ko = 0
def ck(nom, vrai):
    global ko; ko += not vrai; print(('ok  ' if vrai else 'KO  ') + nom)
ck("04. l'intervenant a le bouton « J'ai travaillé »", """data-a="workerReport" data-x="${j.id}">J'ai travaillé""" in app)
ck('09. les consignes préviennent : ni code ni clé', "un code d'entrée ni l'endroit d'une clé" in app)
ck('11. un candidat retiré ou écarté automatiquement peut se représenter', "o.status === 'withdrawn' || (o.status === 'refused' && o.auto_refused)" in app)
ck('12. le code reste affiché 2 h après le créneau', "j.status === 'paid' && codeOuvert(j) ?" in app and 'pendant le créneau' not in app)
ck('15. les alertes sont affichées en modération', "'alertes_liste'" in app and 'data-a="alerteFermer"' in app)
# audit 2 (26/12/2026)
css = (R / 'web/style.css').read_text(encoding='utf8')
ck('01. l\'administrateur a le bouton « Exclure » avec une raison', 'data-a="exclure"' in app and "'compte_exclure'" in app)
ck('04. l\'appli lit son propre profil par mon_profil', "rpc('mon_profil')" in app and "from('profiles').select('*')" not in app)
ck('06. le demandeur a le bouton « L\'intervenant n\'est pas venu »', 'data-a="absent"' in app)
ck('16. on peut corriger une adresse, et une demande sans adresse n\'est pas publiée', 'data-a="adresse"' in app and 'if (eAd)' in app)
ck('fenêtres : devant la barre du bas', '.ov{z-index:45}' in css)
ck('C. mission à photos : champ du code et bouton « Je n\'ai pas eu le code »', 'data-a="sansCode"' in app and 'Je n\'ai pas eu le code</button>' in app and 'jamais avant' in app)
ck('V. la durée affichée vient du réglage', 'au bout de ${w.auto_jours || 75} jours' in app)
# audit 3 (28/12/2026)
ck("A11. l'initiale affichée est protégée", '${esc(ini(p))}' in app and '${ini(p)}' not in app)
ck("A12. aucun message technique affiché tel quel", not re.search(r"(toast|err)\((?:'\w+', )?error(?: \? error)?\.message\b", app))
ck("A13. l'écran n'attend jamais sans fin", 'global: { fetch: fetchLimite }' in app)
nus = [f.parent.name for f in (R / 'supabase/functions').glob('*/index.ts') if re.search(r'(?<![\w.])fetch\(', f.read_text(encoding='utf8')) and 'AbortSignal.timeout' not in f.read_text(encoding='utf8')]
ck('A14. chaque appel du serveur a un délai maximum' + ''.join(' : ' + n for n in nus), not nus)
# Google Play : une page web, hors de l'appli, pour demander la suppression du compte
sup = R / 'web/supprimer-mon-compte.html'; sup = sup.read_text(encoding='utf8') if sup.exists() else ''
ck('page web de suppression du compte : les deux chemins, ce qui part et ce qui reste', all(x in sup for x in ['Fermer mon compte', 'mailto:contact@service-confia.com', 'Ce qui est effacé', 'Ce qui est conservé', '10 ans']))
ck('  la page Confidentialité y mène', 'supprimer-mon-compte.html' in app)
# Chaque bouton doit avoir son action
actions = set(re.findall(r'data-a="(\w+)"', app)); corps = app[app.index('const A = {'):]
for a in sorted(x for x in actions if not re.search(r'(^|[\s,{])(async )?' + x + r'\s*[(:]', corps, re.M)): ck(f'le bouton « {a} » a une action', False)
# 16. Une fonction appelée sans connexion doit être déclarée, sinon la prochaine mise en ligne la casse
for f in sorted((R / 'supabase/functions').glob('*/index.ts')):
    src = f.read_text(encoding='utf8'); ouverte = not re.search(r'currentUser\(req\)|auth\.getUser\(', src)
    ck(f'16. réglage de connexion de {f.parent.name}', ouverte == (f'[functions.{f.parent.name}]' in conf))
# 16. Toute tâche programmée doit être créée par le projet, pas à la main
mig = ''.join(p.read_text(encoding='utf8') for p in (R / 'supabase/migrations').glob('*.sql'))
for t in ['release-due', 'payout-due', 'menage']: ck(f'16. la tâche {t} est créée par le projet', f"cron.schedule('confia-{t}'" in mig)
print(f'\n{ko} échec(s) dans l\'interface et les réglages'); sys.exit(1 if ko else 0)
