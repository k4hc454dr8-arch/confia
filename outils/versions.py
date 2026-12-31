#!/usr/bin/env python3
"""Le serveur en ligne est-il le même que ce dossier ?
  python3 outils/versions.py            met à jour les numéros de version (à faire après chaque modification du serveur)
  python3 outils/versions.py --verifier  échoue si un numéro n'est plus à jour
  python3 outils/versions.py --en-ligne  compare avec les fonctions réellement en ligne
"""
import hashlib, pathlib, re, sys, time, urllib.request, urllib.error
R = pathlib.Path(__file__).resolve().parent.parent
F = R / 'supabase/functions'
URL = re.search(r'supabaseUrl: "([^"]+)"', (R / 'web/config.js').read_text()).group(1) + '/functions/v1/'
commun = b''.join(p.read_bytes() for p in sorted((F / '_shared').glob('*.ts')))
mode = sys.argv[1] if len(sys.argv) > 1 else ''
ko = 0; injoignables = 0

def en_ligne(nom, essais=3, pause=10):
    """En-têtes de la fonction en ligne, ou None si le serveur ne répond pas après 3 essais."""
    for i in range(essais):
        try: return urllib.request.urlopen(urllib.request.Request(URL + nom, method='OPTIONS'), timeout=30).headers
        except urllib.error.HTTPError as e:
            if e.code < 500 or e.headers.get('x-confia-version'): return e.headers
            raison = f'erreur {e.code}'
        except OSError as e: raison = str(e)
        print(f'..  {nom} : essai {i + 1}/{essais} raté ({raison})')
        if i + 1 < essais: time.sleep(pause)

for d in sorted(p.parent for p in F.glob('*/index.ts')):
    v = hashlib.sha256(commun + b''.join(p.read_bytes() for p in sorted(d.glob('*.ts')) if p.name != 'version.ts')).hexdigest()[:12]
    f = d / 'version.ts'; texte = f'export const VERSION = "{v}";\n'
    if mode == '--verifier':
        if not f.exists() or f.read_text() != texte: ko += 1; print(f'KO  {d.name} : lancez python3 outils/versions.py')
    elif mode == '--en-ligne':
        r = en_ligne(d.name, essais=1 if injoignables else 3)
        if r is None: injoignables += 1; print(f'KO  {d.name} : serveur injoignable'); continue
        ligne = r.get('x-confia-version') or 'inconnue (ancienne)'
        if ligne != v: ko += 1; print(f'KO  {d.name} : en ligne {ligne}, projet {v}')
        else: print(f'ok  {d.name}')
    else: f.write_text(texte)
if injoignables: print(f'::error::Serveur injoignable : {injoignables} fonction(s) sans réponse.')
if ko: print(f'::error::{ko} fonction(s) en retard.')
if mode and not ko and not injoignables: print('Serveur à jour.')
sys.exit(1 if ko or injoignables else 0)
