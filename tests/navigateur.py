#!/usr/bin/env python3
# L'appli ouverte dans un vrai navigateur, avec un faux serveur : pannes au chargement, et ce que l'accueil annonce.
import base64, functools, http.server, json, os, pathlib, re, shutil, sys, threading, time
from playwright.sync_api import sync_playwright
R = pathlib.Path(__file__).resolve().parent.parent
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(H, directory=str(R / 'web')))
threading.Thread(target=srv.serve_forever, daemon=True).start()
SITE = f'http://127.0.0.1:{srv.server_port}/'
REF = re.search(r'https://(\w+)\.supabase\.co', (R / 'web/config.js').read_text()).group(1)
KAMEL, ELODIE = '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'
ko = 0
def ck(nom, vrai, detail=''):
    global ko; ko += not vrai; print(('ok  ' if vrai else 'KO  ') + nom + ('' if vrai else f'  {detail}'))
heure = lambda h: time.strftime('%Y-%m-%dT%H:%M:%S+00:00', time.gmtime(time.time() + h * 3600))
M = {'title': 'Aller à un rendez-vous', 'slot_start': heure(15), 'slot_end': heure(26)}
P = {KAMEL: {'first_name': 'Kamel', 'last_initial': 'B'}, ELODIE: {'first_name': 'Elodie', 'last_initial': 'R'}}
def job(statut, **k): return {'id': 8, 'status': statut, 'worker': ELODIE, 'requester': KAMEL, 'started_at': None, 'missions': {**M, **k}, 'worker_p': P[ELODIE], 'req_p': P[KAMEL]}
offre = {'id': 39, 'title': M['title'], 'offers': [{'id': 13, 'status': 'pending', 'w': P[ELODIE]}]}
b64 = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip('=')

class Page:
    def __init__(s, nav, uid=None, ailleurs='abort', casse=None, base='ok', etat=None, tactile=False):
        s.c = nav.new_context(viewport={'width': 390, 'height': 844}, service_workers='block', is_mobile=tactile, has_touch=tactile); s.p = s.c.new_page()
        s.uid, s.ailleurs, s.casse, s.base, s.e = uid, ailleurs, casse, base, etat or {}
        s.dehors = []
        s.c.route('**/*', s.route)
        if uid:
            exp = int(time.time()) + 3000; u = {'id': uid, 'aud': 'authenticated', 'email': 'a@b.fr', 'user_metadata': {'has_password': True}}
            jeton = {'access_token': f"{b64({'alg': 'HS256'})}.{b64({'sub': uid, 'exp': exp})}.x", 'refresh_token': 'x', 'token_type': 'bearer', 'expires_in': 3000, 'expires_at': exp, 'user': u}
            s.c.add_init_script(f"localStorage.setItem('sb-{REF}-auth-token', {json.dumps(json.dumps(jeton))})")
    def route(s, r):
        u = r.request.url
        if u.startswith(SITE): return r.abort() if s.casse and s.casse in u else r.continue_()
        if f'{REF}.supabase.co' not in u:
            s.dehors.append(u); return r.abort() if s.ailleurs == 'abort' else None  # None : ne répond jamais
        if s.base == 'muet': return None
        if s.base == 'panne': return r.abort()
        ent = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}
        if r.request.method == 'OPTIONS': return r.fulfill(status=200, headers=ent)
        t = re.search(r'/rest/v1/(?:rpc/)?(\w+)', u); t = t and t.group(1); d = []
        if t == 'mon_profil': d = {'id': s.uid, **P[s.uid], 'quiz': {}, 'id_verified': True, 'address_ok': True, 'is_admin': bool(s.e.get('admin'))}
        elif t == 'profiles_private': d = {'id': s.uid, 'phone': '+33600000000', 'birthdate': '1990-01-01', 'postal_address': '1 rue X', 'address_status': 'ok'}
        elif t in ('community_profiles',): d = None
        elif t == 'jobs': d = s.e.get('jobs', []) if 'awaiting_payment' in u or 'limit=50' in u else []
        elif t == 'missions': d = s.e.get('missions', []) if 'requester=eq' in u else []
        elif t == 'recap_fiscal': d = s.e.get('recap', [])
        elif t == 'mes_gains': d = s.e.get('gains')
        elif t == 'offers': d = s.e.get('offres', [])
        elif t in ('team_badge', 'my_invite', 'community_badge', 'push_key'): d = None
        r.fulfill(status=200, headers=ent, content_type='application/json', body=json.dumps(d))
    def ouvrir(s, hash='', ms=20000, attendre='.tile, .hero, [role=alert]'):
        s.p.goto(SITE + hash, wait_until='commit')
        try: s.p.wait_for_selector(attendre, timeout=ms, state='attached')
        except Exception: pass
        return s.p.inner_text('#main')
    def fin(s): s.c.unroute_all(behavior='ignoreErrors'); s.c.close()

with sync_playwright() as pw:
    nav = pw.chromium.launch(executable_path=os.environ.get('CHROME') or shutil.which('google-chrome') or shutil.which('chromium'), args=['--no-sandbox'])
    for mode, dit in [('abort', 'en panne'), ('muet', 'qui ne répondent jamais')]:
        g = Page(nav, ailleurs=mode); t = g.ouvrir(ms=8000)
        ck(f'jsdelivr, unpkg et Google {dit} : l\'appli s\'ouvre', "L'aide du quotidien" in t, t[:80])
        ck('  aucun code de l\'appli ne vient d\'ailleurs', all('fonts.g' in x for x in g.dehors), g.dehors); g.fin()
    for f in ['supabase-', 'app.js', 'config.js']:
        g = Page(nav, casse=f); t = g.ouvrir(ms=6000)
        ck(f'{f} introuvable : message clair et bouton Réessayer', "n'a pas pu s'ouvrir" in t and 'Réessayer' in t and 'Chargement' not in t, t[:80])
        ck('  l\'écran d\'ouverture ne cache pas le message', not g.p.is_visible('#splash') if g.p.query_selector('#splash') else True)
        g.casse = None; g.p.click('text=Réessayer')
        try: g.p.wait_for_selector('.hero', timeout=8000); bon = True
        except Exception: bon = False
        ck('  « Réessayer » rouvre l\'appli', bon); g.fin()
    g = Page(nav, base='muet'); g.ouvrir(ms=18000, attendre='[role=alert]'); t = g.p.inner_text('#main')
    ck('serveur muet : message après 15 secondes au plus', 'Réessayer' in t, t[:80]); g.fin()
    g = Page(nav, base='panne'); g.ouvrir(ms=18000, attendre='#main .btn'); t = g.p.inner_text('#main')
    ck('serveur en panne : bouton Réessayer, et pas « aucune mission »', 'Réessayer' in t and 'Aucune mission' not in t, t[:80]); g.fin()

    pas = lambda g: g.p.inner_text('.pastille') if g.p.query_selector('.pastille') else ''
    def revenir(g): g.p.evaluate("document.dispatchEvent(new Event('visibilitychange'))"); g.p.wait_for_timeout(1200); return g.p.inner_text('#main')
    g = Page(nav, KAMEL); t = g.ouvrir()
    ck('accueil sans rien à faire : pas de pastille', 'Bonjour Kamel' in t and pas(g) == '', t[:80])
    g.e = {'missions': [offre]}; t = revenir(g)
    ck('une candidature arrive : l\'accueil ouvert l\'affiche tout seul', 'Elodie R. veut faire votre mission' in t and pas(g) == '1', t[:200])
    g.e = {'jobs': [job('awaiting_payment')]}; t = revenir(g)
    ck('mission acceptée, pas payée : « Payez pour confirmer »', 'Payez pour confirmer Elodie R.' in t and pas(g) == '1', t[:200])
    if os.environ.get('IMAGE'): g.p.wait_for_timeout(3500); g.p.screenshot(path=os.environ['IMAGE'])
    g.e = {'jobs': [job('paid')]}; t = revenir(g)
    ck('mission payée : affichée comme confirmée, sans pastille', 'Mission confirmée avec Elodie R.' in t and pas(g) == '', t[:200])
    g.e = {'jobs': [job('awaiting_payment', slot_start=heure(-1))]}; t = revenir(g)
    ck('créneau commencé : on ne demande plus de payer', 'Payez' not in t, t[:200]); g.fin()
    g = Page(nav, KAMEL, etat={'missions': [offre]}); g.ouvrir('#missions', attendre='#main h2'); g.p.wait_for_timeout(1000)
    ck('la pastille est aussi sur les autres pages', pas(g) == '1'); g.fin()
    g = Page(nav, ELODIE, etat={'jobs': [job('awaiting_payment')]}); t = g.ouvrir()
    ck('intervenant accepté : prévenu d\'attendre le paiement', 'Votre candidature est acceptée' in t and 'Payez' not in t, t[:200])
    g.e = {'jobs': [job('paid')]}; t = revenir(g); ck('intervenant : mission confirmée', 'Mission confirmée' in t, t[:200]); g.fin()
    g = Page(nav, KAMEL, etat={'missions': [{**offre, 'title': '<img src=x onerror=alert(1)>'}]}); g.ouvrir()
    ck('un titre piégé reste du texte', not g.p.query_selector('.alert img')); g.fin()
    # Suivi : la prochaine mission en haut, le reste rangé
    def j2(i, titre, statut, h, w=ELODIE, r=KAMEL): return {**job(statut, title=titre, slot_start=heure(h), slot_end=heure(h + 2)), 'id': i, 'worker': w, 'requester': r, 'price_cents': 5000, 'fee_cents': 750, 'validation': 'code'}
    def d2(i, titre, statut, h): return {'id': i, 'title': titre, 'status': statut, 'slot_start': heure(h), 'slot_end': heure(h + 2), 'price_cents': 5000, 'city': 'Lyon', 'jobs': [], 'offers': []}
    g = Page(nav, KAMEL, etat={'jobs': [j2(9, 'LOIN', 'paid', 90), j2(8, 'DEMAIN', 'paid', 15), j2(7, 'JEFAIS', 'paid', 40, KAMEL, ELODIE), j2(5, 'VIEILLE', 'split', -90), j2(4, 'ANNULEE', 'cancelled', -80)],
        'missions': [d2(39, 'EXPIREE', 'closed', -3), d2(40, 'OUVERTE', 'open', 60)]})
    g.ouvrir('#suivi', attendre='.card'); g.p.wait_for_timeout(600)
    titres = lambda: g.p.eval_on_selector_all('#main .card h3', 'l => l.map(x => x.textContent)')
    ck('suivi : la prochaine mission est tout en haut, puis dans l\'ordre des dates', titres() == ['DEMAIN', 'JEFAIS', 'OUVERTE', 'LOIN'], titres())
    if os.environ.get('IMAGE'): g.p.wait_for_timeout(3500); g.p.screenshot(path=os.environ['IMAGE'].replace('.png', '-suivi.png'))
    g.p.click('text=Missions terminées (3)'); g.p.wait_for_selector('text=VIEILLE', timeout=8000)
    ck('suivi : les terminées s\'ouvrent dessous, la plus récente d\'abord', titres()[4:] == ['EXPIREE', 'ANNULEE', 'VIEILLE'], titres()); g.fin()
    g = Page(nav, KAMEL); t = g.ouvrir('#suivi', attendre='#main h2'); g.p.wait_for_timeout(600); t = g.p.inner_text('#main')
    ck('suivi vide : une phrase claire', 'Rien de prévu' in t and 'terminées' not in t, t[:100]); g.fin()
    # Impôts : la liste, ce qui manque, et un fichier qu'Excel ouvre sans danger
    g = Page(nav, KAMEL); g.e = {'recap': [{'id': ELODIE, 'nom': '=2+2', 'prenom': 'Zoé', 'naissance': '1980-02-03', 'ville': 'Lyon', 'pays': None, 'adresse': '1 rue "X"; Lyon', 'compte': 'acct_1', 'ferme': True, 'nombre': 2, 'net': 8502, 'frais': 1500, 'contestees': 1,
        'trimestres': [{'n': 0, 'net': 0, 'frais': 0}] * 3 + [{'n': 2, 'net': 8502, 'frais': 1500}]}], 'admin': True}
    g.ouvrir('#impots', attendre='#main .card'); g.p.wait_for_selector('#splash', state='detached', timeout=12000); t = g.p.inner_text('#main')
    ck('impôts : montants, compte fermé, contestation et information manquante', all(x in t for x in ['85,02', 'Compte fermé', 'contestation bancaire perdue', 'Il manque : pays de naissance', '31 janvier']), t[:400])
    with g.p.expect_download() as f: g.p.click('text=Télécharger le fichier')
    f = pathlib.Path(f.value.path()).read_bytes().decode('utf-8-sig').split('\r\n')
    ck('impôts : fichier complet et sans formule cachée', len(f) == 2 and f[0].count(';') == f[1].count(';') - 1 and f[1].startswith('"\'=2+2";"Zoé"') and '"1 rue ""X""; Lyon"' in f[1] and f[1].endswith('"85,02";"15,00"'), f); g.fin()
    g = Page(nav, ELODIE, etat={'gains': {'nombre': 2, 'net': 8502, 'frais': 1500, 'trimestres': [0, 0, 0, 8502]}}); g.ouvrir('#gains', attendre='#main .lock'); t = g.p.inner_text('#main')
    ck('intervenant : ses revenus de l\'année', '85,02' in t and 'octobre à décembre' in t, t[:200])
    g.p.goto(SITE + '#impots'); g.p.wait_for_timeout(1500); ck('intervenant : pas d\'accès à la déclaration', 'Accès réservé' in g.p.inner_text('#main')); g.fin()
    # Appli iPhone / Android : aller chez Stripe et en revenir
    g = Page(nav); vu = []; g.c.route('https://checkout.stripe.com/**', lambda r: (vu.append(r.request.url), r.fulfill(status=200, content_type='text/html', body='<p>Stripe</p>')))
    g.p.goto(SITE + 'aller.html#' + 'https%3A%2F%2Fcheckout.stripe.com%2Fc%2Fx%3Fa%3D1%23b'); g.p.wait_for_timeout(800)
    ck('appli : aller.html ouvre bien la page de Stripe', g.p.url == 'https://checkout.stripe.com/c/x?a=1#b', g.p.url)
    g.p.goto(SITE + '#suivi', wait_until='commit'); g.p.wait_for_timeout(1500); lien = g.p.eval_on_selector('body a', 'a => a.href') if g.p.query_selector('body a') else ''
    ck('appli : au retour, un bouton ramène dans l\'appli, au bon endroit', lien == 'confia://suivi', lien)
    g.p.goto(SITE + '#suivi"><img src=x>', wait_until='commit'); g.p.reload(wait_until='commit'); g.p.wait_for_timeout(800); ck('  une adresse piégée ne passe pas', g.p.eval_on_selector('body a', 'a => a.href') == 'confia://accueil' and not g.p.query_selector('body img')); g.fin()
    for mauvais in ['https://pirate.fr/', 'https://stripe.com.pirate.fr/', 'javascript:alert(1)', 'https://checkout.stripe.com@pirate.fr/', 'http://checkout.stripe.com/', '%E0%A4%A']:
        g = Page(nav); g.p.goto(SITE + 'aller.html#' + mauvais); g.p.wait_for_timeout(300)
        ck(f'  aller.html refuse {mauvais}', 'aller.html' in g.p.url and 'Lien non valide' in g.p.inner_text('body'), g.p.url); g.fin()
    # Comme une vraie appli : la page ne grossit pas avec deux doigts, et les photos s'ouvrent en grand
    c = nav.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, service_workers='block'); s = Page.__new__(Page)
    s.c, s.p, s.uid, s.ailleurs, s.casse, s.base, s.e, s.dehors = c, c.new_page(), None, 'abort', None, 'ok', {}, []
    c.route('**/*', s.route); s.ouvrir(attendre='.hero'); s.p.wait_for_selector('#splash', state='detached', timeout=12000)
    cdp = c.new_cdp_session(s.p); ech = lambda: s.p.evaluate('visualViewport.scale')
    def doigts(*etapes):  # chaque étape : la position de chaque doigt ; puis on lève
        for n, pts in enumerate(etapes): cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove' if n else 'touchStart', 'touchPoints': [{'x': x, 'y': y, 'id': k} for k, (x, y) in enumerate(pts)]}); s.p.wait_for_timeout(20)
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}); s.p.wait_for_timeout(500)
    doigts(*[[(195, 380 - 12 * n), (195, 420 + 12 * n)] for n in range(15)])
    ck('deux doigts : la page ne grossit pas', abs(ech() - 1) < .01, ech())
    ck('iPhone : le geste de zoom est refusé', s.p.evaluate("!document.querySelector('.hero').dispatchEvent(new Event('gesturestart', { bubbles: true, cancelable: true }))"))
    s.p.evaluate('scrollTo(0, 0)'); doigts(*[[(195, 600 - 25 * n)] for n in range(15)])
    ck('un doigt : la page défile toujours', s.p.evaluate('scrollY') > 100, s.p.evaluate('scrollY'))
    s.p.evaluate("document.querySelector('#main').innerHTML = '<div class=\"ill\"><img src=\"icon-512.png\"></div>'; scrollTo(0, 0)")
    s.p.click('.ill img'); larg = lambda: s.p.evaluate("document.querySelector('.voir img').getBoundingClientRect().width"); a = larg()
    s.p.click('.voir img'); b = larg(); s.p.click('.voir .btn')
    ck('une photo s\'ouvre en grand, grossit, puis se ferme', a > 300 and b > 2 * a and not s.p.query_selector('.voir'), (a, b)); s.fin()
    # Glisser d'une rubrique à l'autre
    def tactile(uid, etat, hash):
        g = Page(nav, uid, etat=etat, tactile=True); g.ouvrir(hash, attendre='#main h2, #main .hero'); g.p.wait_for_selector('#splash', state='detached', timeout=12000); g.cdp = g.c.new_cdp_session(g.p); return g
    def glisser(g, x1, x2, y1=500, y2=500, doigts=1):
        for n in range(11): g.cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove' if n else 'touchStart', 'touchPoints': [{'x': x1 + (x2 - x1) * n / 10, 'y': y1 + (y2 - y1) * n / 10 + 60 * k, 'id': k} for k in range(doigts)]}); g.p.wait_for_timeout(12)
        g.cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}); g.p.wait_for_timeout(500); return g.p.evaluate("location.hash.slice(1) || 'accueil'")
    g = tactile(KAMEL, {}, '#accueil'); suite = [glisser(g, 300, 120) for _ in range(4)]; retour = [glisser(g, 100, 290) for _ in range(4)]
    ck('glisser vers la gauche : Accueil, Missions, Publier, Suivi, puis ça s\'arrête', suite == ['missions', 'publier', 'suivi', 'suivi'], suite)
    ck('glisser vers la droite : on revient dans l\'autre sens', retour == ['publier', 'missions', 'accueil', 'accueil'], retour)
    ck('  la page est bien remise en place', g.p.evaluate("getComputedStyle(document.querySelector('#main')).transform") in ('none', 'matrix(1, 0, 0, 1, 0, 0)'))
    ck('petit geste, défilement, deux doigts, bord de l\'écran : on ne change pas', [glisser(g, 300, 260), glisser(g, 300, 200, 600, 300), glisser(g, 300, 120, doigts=2), glisser(g, 10, 220), glisser(g, 382, 180)] == ['accueil'] * 5)
    g.p.evaluate("location.hash = '#publier'"); g.p.wait_for_selector('#pg button'); g.p.tap('#pg button >> nth=0'); g.p.wait_for_timeout(300)
    ck('demande commencée : on reste, rien n\'est perdu', glisser(g, 300, 120) == 'publier' and bool(g.p.inner_html('#psub')))
    g.p.evaluate("location.hash = '#missions'"); g.p.wait_for_selector('.chips'); y = g.p.evaluate("(() => { const r = document.querySelector('.chips').getBoundingClientRect(); return r.top + r.height / 2 })()")
    r = glisser(g, 300, 120, y, y); ck('les catégories défilent sur le côté sans changer de rubrique', r == 'missions' and g.p.evaluate("document.querySelector('.chips').scrollLeft") > 30, (r, g.p.evaluate("document.querySelector('.chips').scrollLeft")))
    g.p.evaluate("location.hash = '#aide'"); g.p.wait_for_timeout(700); ck('page secondaire : on reste', glisser(g, 300, 120) == 'aide' and glisser(g, 100, 290) == 'aide')
    g.p.evaluate("location.hash = '#communaute'"); g.p.wait_for_timeout(1200); r = [glisser(g, 300, 120), glisser(g, 300, 120), glisser(g, 300, 120)]
    ck('communauté : Chat, Trouver, Mes amis', r == ['communaute-trouver', 'communaute-amis', 'communaute-amis'], r); g.fin()
    g = tactile(None, {}, ''); r = [glisser(g, 300, 120), glisser(g, 100, 290), glisser(g, 100, 290)]; ck('visiteur : pas de rubrique Accueil, ça marche quand même', r == ['publier', 'missions', 'missions'], r); g.fin()
    nav.close()
print(f'\n{ko} échec(s) dans le navigateur'); sys.exit(1 if ko else 0)
