#!/usr/bin/env python3
"""Le serveur en ligne est-il le même que ce dossier ?
  python3 outils/versions.py            met à jour les numéros de version (à faire après chaque modification du serveur)
  python3 outils/versions.py --verifier  échoue si un numéro n'est plus à jour
  python3 outils/versions.py --en-ligne  compare avec les fonctions réellement en ligne
"""
import hashlib, pathlib, re, sys, urllib.request, urllib.error
R = pathlib.Path(__file__).resolve().parent.parent
F = R / 'supabase/functions'
URL = re.search(r'supabaseUrl: "([^"]+)"', (R / 'web/config.js').read_text()).group(1) + '/functions/v1/'
commun = b''.join(p.read_bytes() for p in sorted((F / '_shared').glob('*.ts')))
mode = sys.argv[1] if len(sys.argv) > 1 else ''
ko = 0
for d in sorted(p.parent for p in F.glob('*/index.ts')):
    v = hashlib.sha256(commun + b''.join(p.read_bytes() for p in sorted(d.glob('*.ts')) if p.name != 'version.ts')).hexdigest()[:12]
    f = d / 'version.ts'; texte = f'export const VERSION = "{v}";\n'
    if mode == '--verifier':
        if not f.exists() or f.read_text() != texte: ko += 1; print(f'KO  {d.name} : lancez python3 outils/versions.py')
    elif mode == '--en-ligne':
        try: r = urllib.request.urlopen(urllib.request.Request(URL + d.name, method='OPTIONS'), timeout=30).headers
        except urllib.error.HTTPError as e: r = e.headers
        ligne = r.get('x-confia-version') or 'inconnue (ancienne)'
        if ligne != v: ko += 1; print(f'KO  {d.name} : en ligne {ligne}, projet {v}')
        else: print(f'ok  {d.name}')
    else: f.write_text(texte)
if mode: print('Serveur à jour.' if not ko else f'{ko} fonction(s) en retard.')
sys.exit(1 if ko else 0)
