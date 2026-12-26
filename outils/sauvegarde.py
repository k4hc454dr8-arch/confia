#!/usr/bin/env python3
"""Copie de secours de Confia : base, comptes et fichiers, dans UN fichier chiffré.
  sauvegarde.py faire <dossier>                    crée confia-AAAA-MM-JJ-HHMM.tar.gz.gpg, puis le relit pour vérifier
  sauvegarde.py verifier <fichier>                 ouvre le fichier et contrôle chaque table et chaque document
  sauvegarde.py restaurer <fichier> <dossier>      recharge une base VIDE déjà construite par les migrations ; les documents vont dans <dossier>
  sauvegarde.py renvoyer <fichier>                 remet les documents dans le nouveau projet (après « restaurer »)
Réglages (variables) : PHRASE_SECRETE, BASE_URL ; pour « faire » et « renvoyer » aussi SUPABASE_URL et CLE_FICHIERS.
N'affiche jamais une donnée personnelle : seulement des nombres.
"""
import datetime, hashlib, json, os, pathlib, re, subprocess, sys, tarfile, tempfile, time, urllib.error, urllib.parse, urllib.request
HORS_PUBLIC = ['auth.users', 'auth.identities', 'storage.buckets', 'storage.objects']
VRAIE_BASE = 'bsdmkjthbebklbwfgbph'
ENV = {**os.environ, 'PGTZ': 'UTC', 'PGCLIENTENCODING': 'UTF8', 'PGCONNECT_TIMEOUT': '30'}

class Stop(Exception): pass
def var(n):
    v = os.environ.get(n, '')
    if not v: raise Stop(f'Réglage manquant : {n}')
    return v
def phrase():
    p = var('PHRASE_SECRETE')
    if len(p) < 20: raise Stop('Phrase secrète trop courte : 20 caractères au minimum.')
    return p
def lancer(cmd, **k):
    r = subprocess.run(cmd, env=ENV, stdout=subprocess.PIPE, stderr=subprocess.PIPE, **k)
    if r.returncode: raise Stop(f'{pathlib.Path(cmd[0]).name} a échoué : ' + r.stderr.decode(errors='replace').strip().replace(os.environ.get('BASE_URL') or '\0', '***')[-600:])
    return r.stdout
def psql(sql, *a): return lancer(['psql', var('BASE_URL'), '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', *a, '-c', sql]).decode()
def gpg(args, src, dst):
    r, w = os.pipe(); os.write(w, phrase().encode()); os.close(w)
    with tempfile.TemporaryDirectory() as h:
        os.chmod(h, 0o700)
        p = subprocess.run(['gpg', '--homedir', h, '--batch', '--yes', '--quiet', '--pinentry-mode', 'loopback', '--passphrase-fd', str(r), *args, '-o', str(dst), str(src)], pass_fds=[r], capture_output=True)
        subprocess.run(['gpgconf', '--homedir', h, '--kill', 'all'], capture_output=True)
    os.close(r)
    return p.returncode == 0
def empreinte(lignes): return hashlib.sha256('\n'.join(sorted(lignes)).encode()).hexdigest()

def tables_du_dump(texte):
    """Nombre de lignes et empreinte de chaque table, lus dans la copie elle-même."""
    t, nom = {}, None
    for l in texte.split('\n'):
        if nom is None:
            m = re.match(r'COPY (\S+) \((.*)\) FROM stdin;$', l)
            if m: nom, cols, lignes = m[1], m[2], []
        elif l == '\\.': t[nom] = {'colonnes': cols, 'lignes': len(lignes), 'empreinte': empreinte(lignes)}; nom = None
        else: lignes.append(l)
    if nom: raise Stop(f'Copie de la base coupée au milieu de {nom}.')
    return t
def objets(texte):
    m = re.search(r'^COPY storage\.objects \((.*?)\) FROM stdin;\n(.*?)^\\\.$', texte, re.M | re.S)
    if not m: raise Stop('Liste des documents absente de la copie.')
    c = [x.strip() for x in m[1].split(',')]; b, n = c.index('bucket_id'), c.index('name')
    return [(l.split('\t')[b], l.split('\t')[n]) for l in m[2].split('\n') if l]
def lire_document(bucket, nom):
    u = f"{var('SUPABASE_URL')}/storage/v1/object/{urllib.parse.quote(bucket)}/{urllib.parse.quote(nom)}"; k = var('CLE_FICHIERS')
    for essai in range(4):
        try: return urllib.request.urlopen(urllib.request.Request(u, headers={'Authorization': f'Bearer {k}', 'apikey': k}), timeout=60).read()
        except urllib.error.HTTPError as e:
            if e.code in (400, 404): return None  # effacé entre-temps ?
            faute = f'code {e.code}'
        except (urllib.error.URLError, TimeoutError) as e: faute = type(e).__name__
        time.sleep(2 ** essai if not os.environ.get('ESSAI_RAPIDE') else 0)
    raise Stop(f'Un document du dossier {bucket} est illisible ({faute}).')

def faire(dossier):
    phrase(); dossier = pathlib.Path(dossier); dossier.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t); d = t / 'confia'; (d / 'documents').mkdir(parents=True)
        # un seul passage : toutes les tables sont prises au même instant
        lancer(['pg_dump', var('BASE_URL'), '--data-only', '--no-owner', '--no-privileges', '-t', 'public.*', *sum([['-t', x] for x in HORS_PUBLIC], []), '-f', str(d / 'donnees.sql')])
        lancer(['pg_dump', var('BASE_URL'), '--schema-only', '--no-owner', '-n', 'public', '-f', str(d / 'structure.sql')])
        texte = (d / 'donnees.sql').read_text(encoding='utf8'); tables = tables_du_dump(texte)
        manque = [x for x in ['public.profiles', 'public.profiles_private', 'public.missions', 'public.jobs', *HORS_PUBLIC] if x not in tables]
        if manque: raise Stop('Tables absentes de la copie : ' + ', '.join(manque))
        docs, effaces = {}, 0
        for i, (b, n) in enumerate(objets(texte)):
            c = lire_document(b, n)
            if c is None:
                q = lambda s: "'" + s.replace("'", "''") + "'"
                if psql(f'select count(*) from storage.objects where bucket_id = {q(b)} and name = {q(n)}').strip() != '0': raise Stop(f'Un document du dossier {b} est introuvable alors qu\'il devrait exister.')
                effaces += 1; continue
            (d / 'documents' / str(i)).write_bytes(c); docs[str(i)] = {'dossier': b, 'nom': n, 'empreinte': hashlib.sha256(c).hexdigest()}
        (d / 'inventaire.json').write_text(json.dumps({'date': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'tables': tables, 'documents': docs,
            'fichiers': {f: hashlib.sha256((d / f).read_bytes()).hexdigest() for f in ('donnees.sql', 'structure.sql')}}, ensure_ascii=False))
        with tarfile.open(t / 'c.tar.gz', 'w:gz') as z: z.add(d, 'confia')
        sortie = dossier / f"confia-{datetime.datetime.now(datetime.timezone.utc):%Y-%m-%d-%H%M}.tar.gz.gpg"
        if not gpg(['--symmetric', '--cipher-algo', 'AES256', '--s2k-digest-algo', 'SHA512', '--s2k-count', '65011712', '--compress-algo', 'none'], t / 'c.tar.gz', sortie): raise Stop('Le chiffrement a échoué.')
    ouvrir(sortie, lambda d, inv: resume('Copie faite et relue', inv, sortie))
    # la veille de Confia sait ainsi que la copie de cette nuit existe ; silence de 36 h = alerte dans l'appli
    psql('set default_transaction_read_only = off; set transaction read write; select public.sauvegarde_ok()')
    print(f'fichier={sortie.name}')

def ouvrir(fichier, suite):
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        if not gpg(['--decrypt'], fichier, t / 'c.tar.gz'): raise Stop('Impossible d\'ouvrir la copie : mauvaise phrase secrète, ou fichier abîmé.')
        with tarfile.open(t / 'c.tar.gz') as z: z.extractall(t, filter='data')
        d = t / 'confia'; inv = json.loads((d / 'inventaire.json').read_text(encoding='utf8'))
        for f, h in inv['fichiers'].items():
            if hashlib.sha256((d / f).read_bytes()).hexdigest() != h: raise Stop(f'{f} ne correspond pas à l\'inventaire.')
        if tables_du_dump((d / 'donnees.sql').read_text(encoding='utf8')) != inv['tables']: raise Stop('Les tables ne correspondent pas à l\'inventaire.')
        for i, x in inv['documents'].items():
            if hashlib.sha256((d / 'documents' / i).read_bytes()).hexdigest() != x['empreinte']: raise Stop('Un document ne correspond pas à l\'inventaire.')
        return suite(d, inv)
def resume(titre, inv, f):
    print(f"{titre} : {len(inv['tables'])} tables, {sum(x['lignes'] for x in inv['tables'].values())} lignes, {len(inv['documents'])} documents, {pathlib.Path(f).stat().st_size / 1e6:.1f} Mo, du {inv['date'][:16].replace('T', ' à ')} UTC")

def restaurer(fichier, dossier):
    if VRAIE_BASE in var('BASE_URL'): raise Stop('Refusé : cette adresse est celle de la vraie base de Confia. On restaure dans un projet vide.')
    if psql('select (select count(*) from public.profiles) + (select count(*) from auth.users)').strip() != '0': raise Stop('Refusé : cette base contient déjà des comptes. On restaure dans une base vide.')
    def suite(d, inv):
        pub = [x for x in inv['tables'] if x.startswith('public.')]
        ici = set(psql("select 'public.'||relname from pg_class where relnamespace='public'::regnamespace and relkind='r'").split())
        if set(pub) - ici: raise Stop('La base vide n\'a pas toutes les tables (migrations en retard) : ' + ', '.join(sorted(set(pub) - ici)))
        # tout ou rien ; les déclencheurs sont coupés, sinon chaque ligne enverrait des notifications
        avant = d / 'avant.sql'; avant.write_text(f"set session_replication_role = replica;\ntruncate {', '.join(sorted(pub))}, storage.objects, storage.buckets cascade;\n")
        lancer(['psql', var('BASE_URL'), '-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', str(avant), '-f', str(d / 'donnees.sql')])
        faux = []
        for n, x in inv['tables'].items():
            l = lancer(['psql', var('BASE_URL'), '-X', '-q', '-c', f"copy (select {x['colonnes']} from {n}) to stdout"]).decode().split('\n')[:-1]
            if len(l) != x['lignes'] or empreinte(l) != x['empreinte']: faux.append(n)
        if faux: raise Stop('Tables différentes après restauration : ' + ', '.join(faux))
        for i, x in inv['documents'].items():
            p = (pathlib.Path(dossier) / x['dossier'] / x['nom']).resolve()
            if pathlib.Path(dossier).resolve() not in p.parents: raise Stop('Nom de document dangereux.')
            p.parent.mkdir(parents=True, exist_ok=True); p.write_bytes((d / 'documents' / i).read_bytes())
        resume('Restauration réussie, chaque table comparée', inv, fichier)
    ouvrir(fichier, suite)

def renvoyer(fichier):
    if VRAIE_BASE in var('SUPABASE_URL'): raise Stop('Refusé : cette adresse est celle du vrai Confia. On renvoie les documents vers le nouveau projet.')
    k = var('CLE_FICHIERS')
    def suite(d, inv):
        for i, x in inv['documents'].items():
            c = (d / 'documents' / i).read_bytes(); u = f"{var('SUPABASE_URL')}/storage/v1/object/{urllib.parse.quote(x['dossier'])}/{urllib.parse.quote(x['nom'])}"
            t = 'application/pdf' if c[:4] == b'%PDF' else 'image/png' if c[:4] == b'\x89PNG' else 'image/webp' if c[8:12] == b'WEBP' else 'image/jpeg'
            try: urllib.request.urlopen(urllib.request.Request(u, data=c, method='POST', headers={'Authorization': f'Bearer {k}', 'apikey': k, 'Content-Type': t, 'x-upsert': 'true'}), timeout=60).read()
            except urllib.error.URLError as e: raise Stop(f"Un document du dossier {x['dossier']} n'est pas passé ({e}).")
            if hashlib.sha256(lire_document(x['dossier'], x['nom']) or b'').hexdigest() != x['empreinte']: raise Stop(f"Un document du dossier {x['dossier']} est arrivé abîmé.")
        print(f"{len(inv['documents'])} documents remis et relus.")
    ouvrir(fichier, suite)

if __name__ == '__main__':
    try:
        a = sys.argv[1:]
        if a[:1] == ['faire'] and len(a) == 2: faire(a[1])
        elif a[:1] == ['verifier'] and len(a) == 2: ouvrir(a[1], lambda d, inv: resume('Copie bonne', inv, a[1]))
        elif a[:1] == ['restaurer'] and len(a) == 3: restaurer(a[1], a[2])
        elif a[:1] == ['renvoyer'] and len(a) == 2: renvoyer(a[1])
        else: print(__doc__); sys.exit(2)
    except Stop as e: print('ÉCHEC :', e); sys.exit(1)
