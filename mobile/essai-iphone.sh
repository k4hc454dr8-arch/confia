set -euxo pipefail; mkdir -p sortie; X=$(ls -d /Applications/Xcode_26*.app 2>/dev/null | sort -V | tail -1); [ -n "$X" ] && sudo xcode-select -s "$X"; xcodebuild -version
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug -sdk iphonesimulator -derivedDataPath dd CODE_SIGNING_ALLOWED=NO build | tail -5
ID=$(xcrun simctl list devices available -j | python3 -c "import json,sys;d=json.load(sys.stdin)['devices'];print([x['udid'] for k in sorted(d) if 'iOS' in k for x in d[k] if 'iPhone' in x['name']][-1])")
xcrun simctl boot "$ID" || true; xcrun simctl bootstatus "$ID" -b
xcrun simctl install "$ID" dd/Build/Products/Debug-iphonesimulator/App.app
(xcrun simctl launch --console-pty "$ID" fr.confiaservice.app > sortie/journal.txt 2>&1 &)
for n in 1 2 3 4 5 6; do sleep 40; xcrun simctl io "$ID" screenshot sortie/accueil-$n.png; done
xcrun simctl spawn "$ID" launchctl list | grep fr.confiaservice.app
(cd dd/Build/Products/Debug-iphonesimulator && zip -qr "$OLDPWD/sortie/Confia-simulateur.zip" App.app)
tail -60 sortie/journal.txt | cut -c1-300
# un écran vide se compresse presque à rien : l'appli doit vraiment s'afficher
T=$(stat -f %z sortie/accueil-6.png); echo "image : $T octets"; test "$T" -gt 100000
