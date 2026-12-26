#!/usr/bin/env python3
"""Copie de secours de Confia : base, comptes et fichiers, dans UN fichier chiffré.
  sauvegarde.py faire <dossier>                    crée confia-AAAA-MM-JJ-HHMM.tar.gz.gpg, puis le relit pour vérifier
  sauvegarde.py verifier <fichier>                 ouvre le fichier et contrôle chaque table et chaque document
  sauvegarde.py restaurer <fichier> <dossier> [comptes-fermes.txt]   recharge une base VIDE déjà construite par les migrations ; les documents vont dans <dossier>
  sauvegarde.py verrou                             affiche l'empreinte du mot de passe de la base (jamais le mot de passe), à enregistrer dans la base
  sauvegarde.py renvoyer <fichier> <dossier>                 remet les documents dans le nouveau projet (après « restaurer »)
Réglages (variables) : PHRASE_SECRETE, BASE_URL, SUPABASE_URL ; pour « renvoyer » aussi CLE_FICHIERS (clé secrète du NOUVEAU projet).
MOT_DE_PASSE_DERIVE=1 : le mot de passe du compte « sauvegarde » est calculé à partir de la phrase secrète, il n'est écrit nulle part.
SANS_DOCUMENTS=1 : copie de la base et des comptes seulement ; les documents manquants sont comptés et annoncés.
N'affiche jamais une donnée personnelle : seulement des nombres.
"""
import base64, datetime, hashlib, hmac, json, os, pathlib, re, subprocess, sys, tarfile, tempfile, time, urllib.error, urllib.parse, urllib.request
COMPTES = ['auth.users', 'auth.identities']
HORS_PUBLIC = ['storage.buckets', 'storage.objects']
SANS = ['-T', 'public.app_config', '-T', 'public.copie_ticket']  # clés internes : chaque projet a les siennes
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
def mot_de_passe():  # calcul volontairement lent : connaître l'empreinte ne permet pas de retrouver la phrase
    return hashlib.scrypt(phrase().encode(), salt=b'confia/compte-sauvegarde/1', n=2 ** 16, r=8, p=1, maxmem=2 ** 27, dklen=32).hex()
def verrou():
    p, sel, n = mot_de_passe().encode(), os.urandom(16), 4096
    b = lambda x: base64.b64encode(x).decode(); s = hashlib.pbkdf2_hmac('sha256', p, sel, n); h = lambda m: hmac.new(s, m, hashlib.sha256).digest()
    print(f"SCRAM-SHA-256${n}:{b(sel)}${b(hashlib.sha256(h(b'Client Key')).digest())}:{b(h(b'Server Key'))}")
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
def essayer(req, quoi):
    for essai in range(4):
        try: return urllib.request.urlopen(req, timeout=60).read()
        except urllib.error.HTTPError as e:
            if e.code in (400, 404): return None  # effacé entre-temps ?
            faute = f'code {e.code}'
        except (urllib.error.URLError, TimeoutError) as e: faute = type(e).__name__
        time.sleep(2 ** essai if not os.environ.get('ESSAI_RAPIDE') else 0)
    raise Stop(f'{quoi} est illisible ({faute}).')
def lire_document(bucket, nom, ticket):
    return essayer(urllib.request.Request(f"{var('SUPABASE_URL')}/functions/v1/copie-fichier", method='POST', data=json.dumps({'dossier': bucket, 'nom': nom}).encode(),
        headers={'x-ticket': ticket, 'Content-Type': 'application/json'}), f'Un document du dossier {bucket}')
ECRIRE = 'set default_transaction_read_only = off; set transaction read write; '  # sert à deux choses : ouvrir le ticket, dire que c'est fait
class Instant:
    """Une photo de la base à un instant précis : tables et comptes sont pris au même moment."""
    def __enter__(self):
        self.p = subprocess.Popen(['psql', var('BASE_URL'), '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], env=ENV, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding='utf8')
        self.id = self.lire('begin isolation level repeatable read read only; select pg_export_snapshot()')[0]; return self
    def lire(self, sql):
        try: self.p.stdin.write(sql + ";\n\\echo <<FIN>>\n"); self.p.stdin.flush()
        except BrokenPipeError: raise Stop('Connexion à la base impossible ou perdue.')
        r = []
        while True:
            l = self.p.stdout.readline()
            if not l: raise Stop('Connexion à la base impossible ou perdue.')
            if l == '<<FIN>>\n': return r
            r.append(l.rstrip('\n'))
    def __exit__(self, *a): self.p.stdin.close() if self.p.poll() is None else None; self.p.wait()
def fiche(lignes): return {'lignes': len(lignes), 'empreinte': empreinte([json.dumps(json.loads(l), sort_keys=True, ensure_ascii=False) for l in lignes])}

def faire(dossier):
    phrase(); dossier = pathlib.Path(dossier); dossier.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t); d = t / 'confia'; (d / 'documents').mkdir(parents=True)
        # un seul passage : toutes les tables sont prises au même instant
        with Instant() as i:
            lancer(['pg_dump', var('BASE_URL'), '--data-only', '--no-owner', '--no-privileges', '--snapshot', i.id, '-t', 'public.*', *SANS, *sum([['-t', x] for x in HORS_PUBLIC], []), '-f', str(d / 'donnees.sql')])
            comptes = {t: i.lire(f"select public.copie_comptes('{t[5:]}')") for t in COMPTES}
        (d / 'comptes.json').write_text(json.dumps(comptes, ensure_ascii=False), encoding='utf8')
        lancer(['pg_dump', var('BASE_URL'), '--schema-only', '--no-owner', '-n', 'public', *SANS, '-f', str(d / 'structure.sql')])
        texte = (d / 'donnees.sql').read_text(encoding='utf8'); tables = tables_du_dump(texte)
        manque = [x for x in ['public.profiles', 'public.profiles_private', 'public.missions', 'public.jobs', *HORS_PUBLIC] if x not in tables]
        if manque: raise Stop('Tables absentes de la copie : ' + ', '.join(manque))
        tables |= {t: fiche(l) for t, l in comptes.items()}
        docs, effaces, sans = {}, 0, os.environ.get('SANS_DOCUMENTS') == '1'
        ticket = '' if sans else psql(ECRIRE + 'select public.copie_ouvrir()').strip()
        try:
            for i, (b, n) in enumerate([] if sans else objets(texte)):
                c = lire_document(b, n, ticket)
                if c is None:
                    q = lambda s: "'" + s.replace("'", "''") + "'"
                    if psql(f'select count(*) from storage.objects where bucket_id = {q(b)} and name = {q(n)}').strip() != '0': raise Stop(f'Un document du dossier {b} est introuvable alors qu\'il devrait exister.')
                    effaces += 1; continue
                (d / 'documents' / str(i)).write_bytes(c); docs[str(i)] = {'dossier': b, 'nom': n, 'empreinte': hashlib.sha256(c).hexdigest()}
        finally:
            # réussi ou raté, le ticket est annulé tout de suite : un nouveau le remplace, que personne ne lit
            if ticket: psql(ECRIRE + "select length(public.copie_ouvrir())")
        (d / 'inventaire.json').write_text(json.dumps({'date': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'tables': tables, 'documents': docs, 'documents_absents': len(objets(texte)) if sans else 0,
            'fichiers': {f: hashlib.sha256((d / f).read_bytes()).hexdigest() for f in ('donnees.sql', 'structure.sql', 'comptes.json')}}, ensure_ascii=False))
        with tarfile.open(t / 'c.tar.gz', 'w:gz') as z: z.add(d, 'confia')
        sortie = dossier / f"confia-{datetime.datetime.now(datetime.timezone.utc):%Y-%m-%d-%H%M}.tar.gz.gpg"
        if not gpg(['--symmetric', '--cipher-algo', 'AES256', '--s2k-digest-algo', 'SHA512', '--s2k-count', '65011712', '--compress-algo', 'none'], t / 'c.tar.gz', sortie): raise Stop('Le chiffrement a échoué.')
    ouvrir(sortie, lambda d, inv: resume('Copie faite et relue', inv, sortie))
    # la veille de Confia sait ainsi que la copie de cette nuit existe ; silence de 36 h = alerte dans l'appli
    if not sans: psql(ECRIRE + 'select public.sauvegarde_ok()')  # une copie sans les documents n'est pas « faite »
    # Numéros (sans nom) des comptes fermés : après une restauration, ces personnes sont effacées de nouveau
    (dossier / 'comptes-fermes.txt').write_text(psql('select id from public.profiles where closed_at is not null order by 1'))
    print(f'fichier={sortie.name}')

def ouvrir(fichier, suite):
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        if not gpg(['--decrypt'], fichier, t / 'c.tar.gz'): raise Stop('Impossible d\'ouvrir la copie : mauvaise phrase secrète, ou fichier abîmé.')
        with tarfile.open(t / 'c.tar.gz') as z: z.extractall(t, filter='data')
        d = t / 'confia'; inv = json.loads((d / 'inventaire.json').read_text(encoding='utf8'))
        for f, h in inv['fichiers'].items():
            if hashlib.sha256((d / f).read_bytes()).hexdigest() != h: raise Stop(f'{f} ne correspond pas à l\'inventaire.')
        if tables_du_dump((d / 'donnees.sql').read_text(encoding='utf8')) | {t: fiche(l) for t, l in json.loads((d / 'comptes.json').read_text(encoding='utf8')).items()} != inv['tables']: raise Stop('Les tables ne correspondent pas à l\'inventaire.')
        for i, x in inv['documents'].items():
            if hashlib.sha256((d / 'documents' / i).read_bytes()).hexdigest() != x['empreinte']: raise Stop('Un document ne correspond pas à l\'inventaire.')
        return suite(d, inv)
def resume(titre, inv, f):
    print(f"{titre} : {len(inv['tables'])} tables, {sum(x['lignes'] for x in inv['tables'].values())} lignes, {len(inv['documents'])} documents{', ATTENTION : ' + str(inv['documents_absents']) + ' documents NON copiés' if inv.get('documents_absents') else ''}, {pathlib.Path(f).stat().st_size / 1e6:.1f} Mo, du {inv['date'][:16].replace('T', ' à ')} UTC")

def oublier(liste, dossier):
    """Une ancienne copie contient encore les personnes parties depuis : on les efface de nouveau, avec leurs documents."""
    ids = [x for x in pathlib.Path(liste).read_text().split() if re.fullmatch(r'[0-9a-f-]{36}', x)]
    faits, main = 0, 0
    for u in ids:
        if psql(f"select count(*) from public.profiles where id = '{u}' and closed_at is null").strip() == '0': continue
        try: f = json.loads(psql(f"select public.close_account_do('{u}')"))
        except Stop: main += 1; continue
        psql(f"update auth.users set email = 'ferme+{u}@comptes-fermes.invalid', phone = null, raw_user_meta_data = '{{}}', banned_until = now() + interval '100 years' where id = '{u}'; delete from auth.identities where user_id = '{u}'")
        noms = [('address-docs', f.get('justificatif') or ''), ('avatars', urllib.parse.unquote((f.get('avatar') or '').split('/avatars/')[-1].split('?')[0]))]
        racine = pathlib.Path(dossier).resolve()
        for b in ('address-docs', 'avatars'): noms += [(b, str(p.relative_to(racine / b))) for p in (racine / b / u).rglob('*') if p.is_file()]
        for b, n in noms:
            p = (racine / b / n).resolve()
            if n and racine in p.parents and p.is_file(): p.unlink()
            if n: psql(f"set session_replication_role = replica; delete from storage.objects where bucket_id = '{b}' and name = '" + n.replace("'", "''") + "'")
        faits += 1
    print(f'Personnes parties depuis cette copie : {faits} effacées de nouveau' + (f', {main} À EFFACER À LA MAIN (mission en cours dans la copie)' if main else '') + '.')
def restaurer(fichier, dossier, liste=None):
    if VRAIE_BASE in var('BASE_URL'): raise Stop('Refusé : cette adresse est celle de la vraie base de Confia. On restaure dans un projet vide.')
    if psql('select (select count(*) from public.profiles) + (select count(*) from auth.users)').strip() != '0': raise Stop('Refusé : cette base contient déjà des comptes. On restaure dans une base vide.')
    def suite(d, inv):
        pub = [x for x in inv['tables'] if x.startswith('public.')]
        ici = set(psql("select 'public.'||relname from pg_class where relnamespace='public'::regnamespace and relkind='r'").split())
        if set(pub) - ici: raise Stop('La base vide n\'a pas toutes les tables (migrations en retard) : ' + ', '.join(sorted(set(pub) - ici)))
        # tout ou rien ; les déclencheurs sont coupés, sinon chaque ligne enverrait des notifications
        avant = d / 'avant.sql'; avant.write_text(f"set session_replication_role = replica;\ntruncate {', '.join(sorted(pub))}, storage.objects, storage.buckets, auth.identities, auth.users cascade;\n")
        comptes = json.loads((d / 'comptes.json').read_text(encoding='utf8')); suite_sql = d / 'comptes.sql'
        with suite_sql.open('w', encoding='utf8') as f:
            for t, l in comptes.items():
                cols = psql(f"select string_agg(quote_ident(attname), ', ' order by attnum) from pg_attribute where attrelid = '{t}'::regclass and attnum > 0 and not attisdropped and attgenerated = ''").strip()
                for x in l: f.write(f"insert into {t} ({cols}) select {cols} from jsonb_populate_record(null::{t}, '" + x.replace("'", "''") + "');\n")
        lancer(['psql', var('BASE_URL'), '-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', str(avant), '-f', str(suite_sql), '-f', str(d / 'donnees.sql')])
        faux = []
        for t in COMPTES:
            if fiche(psql(f"select public.copie_comptes('{t[5:]}')").splitlines()) != inv['tables'][t]: faux.append(t)
        for n, x in inv['tables'].items():
            if n in COMPTES: continue
            l = lancer(['psql', var('BASE_URL'), '-X', '-q', '-c', f"copy (select {x['colonnes']} from {n}) to stdout"]).decode().split('\n')[:-1]
            if len(l) != x['lignes'] or empreinte(l) != x['empreinte']: faux.append(n)
        if faux: raise Stop('Tables différentes après restauration : ' + ', '.join(faux))
        for i, x in inv['documents'].items():
            p = (pathlib.Path(dossier) / x['dossier'] / x['nom']).resolve()
            if pathlib.Path(dossier).resolve() not in p.parents: raise Stop('Nom de document dangereux.')
            p.parent.mkdir(parents=True, exist_ok=True); p.write_bytes((d / 'documents' / i).read_bytes())
        resume('Restauration réussie, chaque table comparée', inv, fichier)
        relus = {}
        for x in inv['documents'].values():
            if hashlib.sha256((pathlib.Path(dossier) / x['dossier'] / x['nom']).read_bytes()).hexdigest() != x['empreinte']: raise Stop('Un document restauré est abîmé.')
            relus[x['dossier']] = relus.get(x['dossier'], 0) + 1
        print('Documents revenus à l\'identique : ' + (', '.join(f'{b} {n}' for b, n in sorted(relus.items())) or 'aucun'))
        if liste: oublier(liste, dossier)
    ouvrir(fichier, suite)

def renvoyer(fichier, dossier):
    if VRAIE_BASE in var('SUPABASE_URL'): raise Stop('Refusé : cette adresse est celle du vrai Confia. On renvoie les documents vers le nouveau projet.')
    k = var('CLE_FICHIERS')
    def suite(d, inv):
        n = 0
        for i, x in inv['documents'].items():
            if not (pathlib.Path(dossier) / x['dossier'] / x['nom']).is_file(): continue  # effacé avec le compte de cette personne
            n += 1; c = (d / 'documents' / i).read_bytes(); u = f"{var('SUPABASE_URL')}/storage/v1/object/{urllib.parse.quote(x['dossier'])}/{urllib.parse.quote(x['nom'])}"
            t = 'application/pdf' if c[:4] == b'%PDF' else 'image/png' if c[:4] == b'\x89PNG' else 'image/webp' if c[8:12] == b'WEBP' else 'image/jpeg'
            try: urllib.request.urlopen(urllib.request.Request(u, data=c, method='POST', headers={'Authorization': f'Bearer {k}', 'apikey': k, 'Content-Type': t, 'x-upsert': 'true'}), timeout=60).read()
            except urllib.error.URLError as e: raise Stop(f"Un document du dossier {x['dossier']} n'est pas passé ({e}).")
            relu = essayer(urllib.request.Request(u, headers={'Authorization': f'Bearer {k}', 'apikey': k}), 'Un document remis')
            if hashlib.sha256(relu or b'').hexdigest() != x['empreinte']: raise Stop(f"Un document du dossier {x['dossier']} est arrivé abîmé.")
        print(f'{n} documents remis et relus.')
    ouvrir(fichier, suite)

if __name__ == '__main__':
    try:
        a = sys.argv[1:]
        if os.environ.get('MOT_DE_PASSE_DERIVE') == '1' and a[:1] != ['verrou']: ENV['PGPASSWORD'] = mot_de_passe()
        if a[:1] == ['faire'] and len(a) == 2: faire(a[1])
        elif a[:1] == ['verifier'] and len(a) == 2: ouvrir(a[1], lambda d, inv: resume('Copie bonne', inv, a[1]))
        elif a[:1] == ['restaurer'] and len(a) in (3, 4): restaurer(*a[1:])
        elif a == ['verrou']: verrou()
        elif a[:1] == ['renvoyer'] and len(a) == 3: renvoyer(a[1], a[2])
        else: print(__doc__); sys.exit(2)
    except Stop as e: print('ÉCHEC :', e); sys.exit(1)
