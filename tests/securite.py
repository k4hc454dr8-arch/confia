#!/usr/bin/env python3
# Garde-fous de securite. Se lance sans navigateur et sans reseau :
#     python3 tests/securite.py
# Chaque controle correspond a une faille reelle trouvee le 25/12/2026.
import re, sys, pathlib

RACINE = pathlib.Path(__file__).resolve().parent.parent
ok = ko = 0

def ck(nom, vrai, detail=''):
    global ok, ko
    if vrai: ok += 1; print('ok  ' + nom)
    else:    ko += 1; print('KO  ' + nom + ('  -> ' + detail if detail else ''))

# 1. Aucun filtre de requete construit par collage de texte dans les fonctions serveur.
#    Un email contenant une virgule devenait une condition supplementaire et effacait
#    les lignes d'autres personnes.
for f in sorted((RACINE / 'supabase/functions').rglob('*.ts')):
    src = f.read_text(encoding='utf8')
    mauvais = [m.group(0)[:70] for m in re.finditer(r'\.or\(`[^`]*\$\{[^`]*`\)', src)]
    ck(f'{f.relative_to(RACINE)} : pas de filtre colle', not mauvais, ' | '.join(mauvais))

# 2. L'email n'accepte ni virgule, ni parenthese, ni guillemet.
sign = (RACINE / 'supabase/functions/signup/index.ts').read_text(encoding='utf8')
m = re.search(r'test\(f\.email\)', sign)
ligne = next(l for l in sign.splitlines() if 'test(f.email)' in l)
rx = re.search(r'/\^(.+)\$/', ligne).group(1)
motif = re.compile('^' + rx + '$')
for mauvais in ['zz,status.eq.identity,email.neq.x@exemple.fr', 'a(b)@x.fr', 'a"b@x.fr', 'a,b@x.fr']:
    ck(f'email refuse : {mauvais[:34]}', not motif.match(mauvais))
for bon in ['alex.dupont@gmail.com', 'a_b+c@sous.domaine.fr', 'ELODIE28@orange.fr'.lower()]:
    ck(f'email accepte : {bon}', bool(motif.match(bon)))

# 3. La limite de 5 tentatives compte AVANT le menage.
#    Avant correction, l'effacement precedait le comptage : la limite s'effacait elle-meme.
i_compte = sign.find('count: "exact"')
i_efface = sign.find('.delete().neq("status", "done")')
ck('la limite compte avant d effacer', 0 < i_compte < i_efface,
   f'comptage a {i_compte}, effacement a {i_efface}')
ck('le menage epargne les 24 dernieres heures', '.lt("created_at", depuis)' in sign)

# 4. esc() doit neutraliser aussi les guillemets, sinon tout attribut HTML est ouvrable.
app = (RACINE / 'web/app.js').read_text(encoding='utf8')
l_esc = next(l for l in app.splitlines() if l.startswith('const esc'))
classe = re.search(r'replace\(/\[([^\]]+)\]/g', l_esc).group(1)
for c in ['&', '<', '>', '"', "'"]:
    ck(f'esc() neutralise  {c}', c in classe)

print(f'\n{ok} controles passes, {ko} echecs')
sys.exit(1 if ko else 0)
