#!/usr/bin/env python3
"""Prouve que la copie de secours se restaure : base remplie de fausses données -> copie chiffrée -> base vide -> tout comparer.
Usage : sauvegarde.py <dossier de travail du banc déjà démarré, PostgREST arrêté>"""
import hashlib, http.server, json, os, pathlib, random, subprocess, sys, tempfile, threading, urllib.parse
R = pathlib.Path(__file__).resolve().parent.parent; OUTIL = [sys.executable, str(R / 'outils/sauvegarde.py')]
SRC, CIB = 'postgres://postgres@127.0.0.1:55432/postgres', 'postgres://postgres@127.0.0.1:55432/cible'
ko = 0
def ck(nom, vrai, detail=''):
    global ko; ko += not vrai; print(('ok  ' if vrai else 'KO  ') + nom + ('' if vrai else f'  -> {detail}'))
def q(base, sql, bon=True):
    r = subprocess.run(['psql', base, '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-f', '-'], input=sql, capture_output=True, text=True)
    if bon and r.returncode: sys.exit('SQL : ' + r.stderr[-800:])
    return r.stdout.strip() if bon else r
# Faux stockage : un vrai petit serveur, avec clé
docs, panne, recus, vu = {}, {'n': 0}, {}, set()
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def rep(self, c, b=b''): self.send_response(c); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def cle(self): return urllib.parse.unquote(self.path.split('/storage/v1/object/')[1])
    def do_GET(self):
        if self.headers.get('Authorization') != 'Bearer cle-de-test': return self.rep(400)
        if panne['n'] > 0: panne['n'] -= 1; return self.rep(503)
        s = recus if self.headers.get('Host', '').startswith('localhost') else docs
        self.rep(200, s[self.cle()]) if self.cle() in s else self.rep(400)
    def do_POST(self):
        corps = self.rfile.read(int(self.headers['Content-Length']))
        if self.path == '/functions/v1/copie-fichier':  # la vraie fonction est essayée dans limites.test.ts (S1)
            vu.add(self.headers.get('x-ticket'))
            if panne['n'] > 0: panne['n'] -= 1; return self.rep(503)
            if panne.get('refus') or q(SRC, f"select public.copie_ticket_ok('{self.headers.get('x-ticket')}')") != 't': return self.rep(401)
            b = json.loads(corps); n = f"{b['dossier']}/{b['nom']}"
            return self.rep(200, docs[n]) if n in docs else self.rep(404)
        if self.headers.get('Authorization') != 'Bearer cle-de-test': return self.rep(400)
        recus[self.cle()] = corps; self.rep(200, b'{}')
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
ANCIEN, NOUVEAU = f'http://127.0.0.1:{srv.server_port}', f'http://localhost:{srv.server_port}'
PHRASE = 'une phrase de test longue et sans valeur 42'
def outil(*a, base=SRC, phrase=PHRASE, url=ANCIEN, cle='cle-de-test'):
    r = subprocess.run([*OUTIL, *map(str, a)], capture_output=True, text=True, env={**os.environ, 'BASE_URL': base, 'PHRASE_SECRETE': phrase, 'SUPABASE_URL': url, 'CLE_FICHIERS': cle, 'ESSAI_RAPIDE': '1'})
    return r.returncode, r.stdout + r.stderr

# 1. Deux bases identiques et vides, puis des données fictives dans la première, dont des textes pièges
q(SRC, (R / 'tests/banc/comme-en-ligne.sql').read_text())
q(SRC, 'drop database if exists cible'); q(SRC, 'create database cible template postgres'); q(SRC, 'drop database if exists modele'); q(SRC, 'create database modele template postgres')
N = 40
q(SRC, f"""
insert into auth.users(email, email_confirmed_at, encrypted_password, raw_user_meta_data) select 'personne'||i||'@exemple.fr', now(), 'x'||i, jsonb_build_object('n', i, 'texte', E'é"\\\\ \\n') from generate_series(1,{N}) i;
insert into auth.identities(provider_id, user_id, identity_data, provider) select id::text, id, jsonb_build_object('email', email), 'email' from auth.users;
set session_replication_role = replica;
update profiles p set first_name = E'Zoé\\tL''été\\\\N', last_initial='D', id_verified=true from auth.users u where u.id=p.id;
update profiles_private set last_name='Dupont 🌞', postal_address = E'1 rue\\nde la Paix; drop table jobs;--';
insert into missions(requester, category, title, description, price_cents, city, slot_start, slot_end) select id, 'menage', 'Ménage n°'||row_number() over (), E'ligne 1\\nligne 2\\t\\\\.', 5000, 'Lyon', now()+interval '3 days', now()+interval '3 days 2 hours' from profiles;
insert into mission_private(mission_id, address, lat, lng) select id, '1 rue de la Paix', 45.764043210987, 4.835659 from missions;
insert into offers(mission_id, worker, price_cents, status) select m.id, (select id from profiles where id <> m.requester limit 1), 5000, 'accepted' from missions m;
insert into jobs(offer_id, mission_id, requester, worker, price_cents, fee_cents, validation, status) select o.id, m.id, m.requester, o.worker, 5000, 750, 'code', 'paid' from missions m join offers o on o.mission_id = m.id;
insert into job_secrets(job_id, code) select id, '0042' from jobs on conflict do nothing;
""")
q(SRC, "insert into auth.users(id, email) values ('11111111-1111-1111-1111-111111111111', 'partie@exemple.fr'); insert into auth.identities(provider_id, user_id, identity_data, provider) values ('z', '11111111-1111-1111-1111-111111111111', '{\"email\":\"partie@exemple.fr\"}', 'email'); set session_replication_role = replica; update profiles set first_name = 'Partie', avatar_url = 'https://x/storage/v1/object/public/avatars/signup/zz.png' where id = '11111111-1111-1111-1111-111111111111'; update profiles_private set last_name = 'Dupont', address_doc_path = '11111111-1111-1111-1111-111111111111/d.pdf' where id = '11111111-1111-1111-1111-111111111111'"); PARTIE = '11111111-1111-1111-1111-111111111111'
alea = random.Random(7)
for i, (b, n, debut) in enumerate([('address-docs', 'a/justificatif.pdf', b'%PDF'), ('proofs', '1/avant.jpg', b'\xff\xd8'), ('avatars', 'b/photo é (1).png', b'\x89PNG'), ('mission-photos', 'm/1.jpg', b'\xff\xd8'), ('avatars', 'signup/zz.png', b'\x89PNG'), ('address-docs', '11111111-1111-1111-1111-111111111111/d.pdf', b'%PDF')]):
    docs[f'{b}/{n}'] = debut + alea.randbytes(200_000 + i)
    q(SRC, f"insert into storage.objects(bucket_id, name) values ('{b}', '{n}')")

# 2. Le compte de lecture : il lit tout, il n'écrit rien
q(SRC, "alter role sauvegarde login password 'banc'"); LECT = 'postgres://sauvegarde:banc@127.0.0.1:55432/postgres'
ck('le compte de lecture voit toutes les personnes', q(LECT, 'select count(*) from public.profiles_private') == str(N + 1))
for s in ['delete from public.jobs', "update public.profiles set is_admin = true", 'delete from auth.users', 'delete from storage.objects', 'create table public.x(a int)', "select public.tache_ok('menage')", 'truncate public.jobs', "select public.veille()"]:
    ck(f'le compte de lecture ne peut pas : {s[:38]}', q(LECT, 'set default_transaction_read_only = off; ' + s, bon=False).returncode != 0)

for t in ['public.app_config', 'public.copie_ticket', 'auth.users', 'auth.identities', 'auth.sessions', 'cron.job', 'net.http_request_queue']:
    ck(f'le compte de lecture ne voit pas : {t}', q(LECT, f'select * from {t}', bon=False).returncode != 0)
ck('aucun droit d\'écriture nulle part dans la base', q(SRC, """select count(*) from pg_class c join pg_namespace n on n.oid = relnamespace where relkind in ('r','p','v') and nspname not in ('pg_catalog','information_schema','net','cron')
  and nspname !~ '^pg_' and has_schema_privilege('sauvegarde', n.oid, 'usage') and has_table_privilege('sauvegarde', c.oid, 'insert, update, delete, truncate')""") == '0')
q(SRC, 'create table public.table_future(a int); insert into table_future values (1)'); ck('une table ajoutée plus tard sera copiée aussi', q(LECT, 'select count(*) from public.table_future') == '1'); q(SRC, 'drop table public.table_future')
ck('les comptes sont lus sans mot de passe', q(LECT, "select count(*) filter (where c->>'encrypted_password' = '')||'/'||count(*) from public.copie_comptes('users') c") == f'{N+1}/{N+1}')

# Le mot de passe calculé à partir de la phrase : seule son empreinte entre dans la base
v = outil('verrou')[1].strip(); ck('empreinte bien formée, sans la phrase ni le mot de passe', v.startswith('SCRAM-SHA-256$4096:') and PHRASE not in v)
q(SRC, f"alter role sauvegarde password '{v}'"); q(SRC, "alter system set password_encryption = 'scram-sha-256'")
import importlib.util; sp = importlib.util.spec_from_file_location('s', R / 'outils/sauvegarde.py'); mod = importlib.util.module_from_spec(sp); sp.loader.exec_module(mod)
os.environ['PHRASE_SECRETE'] = PHRASE; mp = mod.mot_de_passe(); del os.environ['PHRASE_SECRETE']
_, sel, stored = v.split('$')[0], v.split('$')[1].split(':')[1], v.split('$')[2].split(':')[0]
import base64, hmac; sp_ = hashlib.pbkdf2_hmac('sha256', mp.encode(), base64.b64decode(sel), 4096)
ck('l\'empreinte correspond au mot de passe calculé', base64.b64encode(hashlib.sha256(hmac.new(sp_, b'Client Key', hashlib.sha256).digest()).digest()).decode() == stored)
hba = pathlib.Path(q(SRC, 'show hba_file')); ancien = hba.read_text(); hba.write_text('host all sauvegarde 127.0.0.1/32 scram-sha-256\n' + ancien); q(SRC, 'select pg_reload_conf()')
SANSMDP = 'postgres://sauvegarde@127.0.0.1:55432/postgres'
def outil2(*a, phrase=PHRASE): 
    r = subprocess.run([*OUTIL, *map(str, a)], capture_output=True, text=True, env={**os.environ, 'BASE_URL': SANSMDP, 'PHRASE_SECRETE': phrase, 'SUPABASE_URL': ANCIEN, 'MOT_DE_PASSE_DERIVE': '1', 'SANS_DOCUMENTS': '1', 'ESSAI_RAPIDE': '1'}); return r.returncode, r.stdout + r.stderr
with tempfile.TemporaryDirectory() as T2:
    c, s_ = outil2('faire', T2); ck('connexion réelle avec le mot de passe calculé, copie sans documents clairement annoncée', c == 0 and '6 documents NON copiés' in s_, s_); print('    ' + s_.strip().split('\n')[0])
    ck('une copie sans documents n\'est pas notée « faite »', q(SRC, "select count(*) from taches where nom = 'sauvegarde'") == '0')
    ck('autre phrase : la base refuse la connexion', outil2('faire', T2, phrase='une autre phrase bien assez longue')[0] == 1)
hba.write_text(ancien); q(SRC, 'select pg_reload_conf()'); q(SRC, "alter role sauvegarde password 'banc'")

with tempfile.TemporaryDirectory() as T:
    T = pathlib.Path(T)
    # 3. La copie
    panne['n'] = 2; c, s = outil('faire', T / 'c', base=LECT); f = list((T / 'c').glob('*.gpg')); ck('copie faite malgré deux pannes passagères du stockage', c == 0 and len(f) == 1, s); print('    ' + s.strip().split('\n')[0])
    f = f[0]; brut = f.read_bytes()
    ck('le fichier est chiffré : aucun nom, email ou document lisible dedans', not any(x in brut for x in [b'Dupont', b'exemple.fr', b'%PDF', b'profiles']) and 'AES256' in subprocess.run(['gpg', '--list-packets', '--batch', '--passphrase', 'non', '--pinentry-mode', 'loopback', str(f)], capture_output=True, text=True).stderr)
    ck('rien de personnel dans ce que le robot affiche', not any(x in s for x in ['Dupont', 'exemple.fr', 'Zo', PHRASE, 'banc@']))
    ck('le ticket qui a servi n\'est affiché nulle part et ne vaut plus rien', len(vu) == 1 and list(vu)[0] not in s and q(SRC, f"select public.copie_ticket_ok('{list(vu)[0]}')") == 'f')
    ck('le ticket est fermé après la copie', q(SRC, 'select count(*) from copie_ticket') == '0')
    ck('la veille sait que la copie est faite', q(SRC, "select derniere_reussite > now() - interval '1 minute' and max_heures = 36 from taches where nom='sauvegarde'") == 't')
    q(SRC, "update taches set derniere_reussite = now() - interval '37 hours' where nom='sauvegarde'; select veille()"); ck('aucune copie depuis 37 h : alerte', q(SRC, "select count(*) from alertes where genre='tache_muette' and ref='sauvegarde' and fermee_at is null") == '1')
    # 4. Tout ce qui doit être refusé
    ck('mauvaise phrase : refusé', (lambda r: r[0] == 1 and 'phrase secrète' in r[1])(outil('verifier', f, phrase='une autre phrase bien assez longue')))
    for nom, x in [('un octet changé au milieu', brut[:len(brut)//2] + bytes([brut[len(brut)//2] ^ 1]) + brut[len(brut)//2+1:]), ('fichier coupé', brut[:-5000]), ('fichier vide', b'')]:
        (T / 'x.gpg').write_bytes(x); ck(f'{nom} : refusé', outil('verifier', T / 'x.gpg')[0] == 1)
    ck('phrase trop courte : refusée', outil('faire', T / 'd', phrase='court')[0] == 1)
    panne['refus'] = 1; ck('ticket refusé : la copie échoue au lieu d\'oublier les documents', outil('faire', T / 'd')[0] == 1 and not list(T.glob('d/*'))); panne['refus'] = 0
    vu.clear(); perdu0 = docs.pop('avatars/b/photo é (1).png'); outil('faire', T / 'd'); docs['avatars/b/photo é (1).png'] = perdu0
    ck('copie ratée en route : le ticket est annulé aussi', len(vu) == 1 and q(SRC, f"select public.copie_ticket_ok('{list(vu)[0]}')") == 'f', vu)
    perdu = docs.pop('proofs/1/avant.jpg'); ck('un document manquant : la copie échoue', outil('faire', T / 'd')[0] == 1); docs['proofs/1/avant.jpg'] = perdu
    ck('stockage en panne : la copie échoue', (panne.update(n=99), outil('faire', T / 'd')[0] == 1, panne.update(n=0))[1])
    ck('sans droit de lecture : la copie échoue', outil('faire', T / 'd', base='postgres://authenticator:banc@127.0.0.1:55432/postgres')[0] == 1)
    ck('restaurer sur la vraie base : refusé', 'vraie base' in outil('restaurer', f, T / 'r', base='postgres://postgres@db.bsdmkjthbebklbwfgbph.supabase.co/postgres')[1])
    ck('restaurer sur une base déjà remplie : refusé', 'déjà des comptes' in outil('restaurer', f, T / 'r')[1])
    # 5. La restauration
    c, s = outil('restaurer', f, T / 'r', base=CIB); ck('restauration dans la base vide', c == 0, s); print('    ' + s.strip())
    ck('tous les documents sont revenus, identiques', all((T / 'r' / n).read_bytes() == x for n, x in docs.items()))
    c, s = outil('renvoyer', f, T / 'r', url=NOUVEAU); ck('documents remis dans le nouveau stockage', c == 0 and recus == docs, s)
    # 6. Contrôle indépendant de l'outil : chaque table des deux bases, ligne par ligne
    ts = q(SRC, "select format('%I.%I', nspname, relname) from pg_class c join pg_namespace n on n.oid=relnamespace where relkind='r' and (nspname='public' or (nspname,relname) in (('auth','users'),('auth','identities'),('storage','objects'),('storage','buckets')))").split()
    q(SRC, "update auth.users set encrypted_password = '', confirmation_token = '', recovery_token = '', email_change_token_new = '', email_change_token_current = '', phone_change_token = '', reauthentication_token = ''")  # volontairement absent de la copie
    e = lambda b, t: q(b, f"select count(*)||md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from {t} x")
    diff = [t for t in ts if t not in ('public.taches', 'public.alertes', 'public.app_config', 'public.copie_ticket') and e(SRC, t) != e(CIB, t)]
    ck(f'{len(ts) - 4} tables identiques dans les deux bases', not diff, diff)
    # 7. La base restaurée vit : compteurs, règles d'accès et déclencheurs
    ck('la prochaine mission prend un numéro libre', q(CIB, "select nextval(pg_get_serial_sequence('public.missions','id')) > (select max(id) from missions)") == 't')
    ck('un nouveau compte crée bien son profil', q(CIB, "insert into auth.users(email) values ('nouveau@exemple.fr'); select count(*) from profiles") == str(N + 2))
    # 8. Une personne ferme son compte APRÈS la copie : on restaure l'ancienne copie, elle est effacée de nouveau
    q(SRC, 'drop database if exists cible2'); q(SRC, 'create database cible2 template modele'); C2 = CIB.replace('cible', 'cible2')
    x, y = q(SRC, "select id from profiles p where exists (select 1 from jobs where requester = p.id) order by id limit 2").split(); (T / 'partis.txt').write_text(f'{x}\n{y}\n00000000-0000-0000-0000-000000000000\n')
    c, s = outil('restaurer', f, T / 'r2', T / 'partis.txt', base=C2); print('    ' + s.strip().split('\n')[-1])
    ck('mission en cours dans la copie : signalé, jamais oublié en silence', c == 0 and '2 À EFFACER À LA MAIN' in s, s)
    q(SRC, 'drop database cible2'); q(SRC, 'create database cible2 template modele'); (T / 'partis.txt').write_text(PARTIE); c, s = outil('restaurer', f, T / 'r3', T / 'partis.txt', base=C2)
    ck('compte fermé depuis : nom, email, photo et justificatif effacés de la base restaurée et du dossier', c == 0 and '1 effacées' in s and q(C2, f"select first_name||(select last_name from profiles_private where id = p.id)||(select email like 'ferme+%' from auth.users where id = p.id) from profiles p where id = '{PARTIE}'") == 'Comptetrue'
       and q(C2, "select count(*) from storage.objects where name in ('signup/zz.png', '11111111-1111-1111-1111-111111111111/d.pdf')") == '0' and not (T / 'r3/avatars/signup/zz.png').exists() and not (T / 'r3/address-docs' / PARTIE / 'd.pdf').exists() and (T / 'r3/proofs/1/avant.jpg').exists(), s)
    recus.clear(); outil('renvoyer', f, T / 'r3', url=NOUVEAU); ck('ses documents ne sont pas remis en ligne', len(recus) == len(docs) - 2 and not any('signup/zz' in k or PARTIE in k for k in recus), list(recus))
print(f'\n{ko} échec(s) dans la copie de secours'); sys.exit(1 if ko else 0)
