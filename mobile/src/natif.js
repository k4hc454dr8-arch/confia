// Ce que l'appli iPhone / Android fait et qu'un site ne fait pas. Chargé avant app.js, seulement dans l'appli.
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Share } from '@capacitor/share';
import { SplashScreen } from '@capacitor/splash-screen';
import { Haptics, NotificationType } from '@capacitor/haptics';

window.NATIF = {
  ouvrir: url => Browser.open({ url: 'https://confia-service.fr/aller.html#' + encodeURIComponent(url), presentationStyle: 'fullscreen', toolbarColor: '#0E7C66' }),
};
const vers = h => { if (location.hash === '#' + h) dispatchEvent(new HashChangeEvent('hashchange')); else location.hash = h; };
// Retour de Stripe : confia://suivi
App.addListener('appUrlOpen', ({ url }) => { const m = /^confia:\/\/([a-z-]{1,40})\/?$/.exec(url); Browser.close().catch(() => {}); if (m) vers(m[1]); });
// Fenêtre fermée à la main : on actualise pour voir si le paiement est passé
Browser.addListener('browserFinished', () => setTimeout(() => document.dispatchEvent(new Event('visibilitychange')), 800));
// Bouton « retour » d'Android : ferme la fenêtre ouverte, sinon revient en arrière, sinon quitte
App.addListener('backButton', () => {
  const ph = document.querySelector('.voir'), f = document.querySelector('#sheet .btn[data-a="close"]');
  if (ph) ph.remove(); else if (f) f.click(); else if (['', '#accueil'].includes(location.hash)) App.minimizeApp(); else history.length > 1 ? history.back() : vers('accueil');
});
navigator.share = async d => { try { await Share.share({ title: d.title, text: d.text, url: d.url }); } catch (e) { if (/cancel/i.test(e?.message || '')) { const x = new Error('annulé'); x.name = 'AbortError'; throw x; } throw e; } };
addEventListener('DOMContentLoaded', () => {
  SplashScreen.hide().catch(() => {});
  // une petite vibration quand l'appli confirme quelque chose
  const t = document.getElementById('toast'); if (t) new MutationObserver(() => { if (t.textContent) Haptics.notification({ type: NotificationType.Success }).catch(() => {}); }).observe(t, { childList: true, characterData: true, subtree: true });
});
