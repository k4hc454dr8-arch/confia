// Copie le site dans l'appli (www/), y ajoute natif.js, puis règle les projets Android et iPhone s'ils existent.
import fs from 'node:fs';
import { buildSync } from 'esbuild';
fs.rmSync('www', { recursive: true, force: true });
fs.cpSync('../web', 'www', { recursive: true });
for (const f of ['sw.js', 'aller.html', 'manifest.webmanifest', 'supprimer-mon-compte.html']) fs.rmSync('www/' + f, { force: true });
buildSync({ entryPoints: ['src/natif.js'], bundle: true, minify: true, format: 'iife', target: 'safari16', outfile: 'www/natif.js' });
const remplace = (f, a, b) => { const s = fs.readFileSync(f, 'utf8'); if (!s.includes(a)) throw new Error(`${f} : introuvable : ${a}`); fs.writeFileSync(f, s.replace(a, b)); };
remplace('www/index.html', '<title>Confia</title>', '<title>Confia</title>\n<script src="natif.js"></script>');
remplace('www/index.html', '<link rel="manifest" href="manifest.webmanifest">', '');
remplace('www/app.js', 'href="supprimer-mon-compte.html"', 'href="https://confia-service.fr/supprimer-mon-compte.html" target="_blank" rel="noopener"');

const man = 'android/app/src/main/AndroidManifest.xml';
if (fs.existsSync(man) && !fs.readFileSync(man, 'utf8').includes('"confia"')) {
  remplace(man, '</activity>', `    <intent-filter>
                <action android:name="android.intent.action.VIEW" /><category android:name="android.intent.category.DEFAULT" /><category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="confia" />
            </intent-filter>
        </activity>`);
  remplace(man, '</manifest>', `    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-feature android:name="android.hardware.camera" android:required="false" />
    <uses-feature android:name="android.hardware.location.gps" android:required="false" />
</manifest>`);
  // ni copie du téléphone ni autre téléphone ne doit emporter la connexion au compte
  const s = fs.readFileSync(man, 'utf8'); fs.writeFileSync(man, s.replace('android:allowBackup="true"', 'android:allowBackup="false"'));
}
const pl = 'ios/App/App/Info.plist';
if (fs.existsSync(pl) && !fs.readFileSync(pl, 'utf8').includes('NSCameraUsageDescription')) {
  const s = fs.readFileSync(pl, 'utf8'), i = s.lastIndexOf('</dict>');
  fs.writeFileSync(pl, s.slice(0, i).replace('<string>en</string>', '<string>fr</string>') + `	<key>NSCameraUsageDescription</key>
	<string>Pour prendre les photos avant et après une mission, votre photo de profil et votre justificatif de domicile.</string>
	<key>NSPhotoLibraryUsageDescription</key>
	<string>Pour choisir votre photo de profil, votre justificatif de domicile ou les photos d'un litige.</string>
	<key>NSLocationWhenInUseUsageDescription</key>
	<string>Pour prouver que l'intervenant est bien sur place, et montrer son arrivée au demandeur, seulement pendant une mission.</string>
	<key>ITSAppUsesNonExemptEncryption</key>
	<false/>
	<key>CFBundleURLTypes</key>
	<array><dict><key>CFBundleURLName</key><string>fr.confiaservice.app</string><key>CFBundleURLSchemes</key><array><string>confia</string></array></dict></array>
` + s.slice(i));
}
console.log('appli prête');
