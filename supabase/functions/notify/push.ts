// Notifications sur le téléphone (Web Push) : chiffrement RFC 8291 et signature VAPID RFC 8292, sans dépendance.
const enc = new TextEncoder();
export const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const cat = (...a: Uint8Array[]) => { const r = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { r.set(x, i); i += x.length; } return r; };
const EC = { name: "ECDH", namedCurve: "P-256" }, DSA = { name: "ECDSA", namedCurve: "P-256" };

export async function newVapid() {
  const k = await crypto.subtle.generateKey(DSA, true, ["sign", "verify"]) as CryptoKeyPair;
  return { pub: b64u(new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey))), priv: JSON.stringify(await crypto.subtle.exportKey("jwk", k.privateKey)) };
}
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, len * 8));
}
export async function encrypt(payload: string, p256dh: string, auth: string) {
  const ua = unb64u(p256dh), me = await crypto.subtle.generateKey(EC, true, ["deriveBits"]) as CryptoKeyPair;
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", me.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", ua, EC, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, me.privateKey, 256));
  const ikm = await hkdf(unb64u(auth), secret, cat(enc.encode("WebPush: info\0"), ua, pub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16), nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, cat(enc.encode(payload), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0, 65]), pub, ct);
}
export async function vapidHeader(endpoint: string, pub: string, priv: string) {
  const j = (o: unknown) => b64u(enc.encode(JSON.stringify(o)));
  const head = j({ typ: "JWT", alg: "ES256" }) + "." + j({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "mailto:notifications@confia-service.fr" });
  const key = await crypto.subtle.importKey("jwk", JSON.parse(priv), DSA, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(head)));
  return `vapid t=${head}.${b64u(sig)}, k=${pub}`;
}
