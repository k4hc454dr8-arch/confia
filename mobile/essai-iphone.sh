set -euxo pipefail; mkdir -p sortie; X=$(ls -d /Applications/Xcode_26*.app 2>/dev/null | sort -V | tail -1); [ -n "$X" ] && sudo xcode-select -s "$X"; xcodebuild -version
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug -sdk iphonesimulator -derivedDataPath dd CODE_SIGNING_ALLOWED=NO build | tail -5
ID=$(xcrun simctl list devices available -j | python3 -c "import json,sys;d=json.load(sys.stdin)['devices'];print([x['udid'] for k in sorted(d) if 'iOS' in k for x in d[k] if 'iPhone' in x['name']][-1])")
xcrun simctl boot "$ID" || true; xcrun simctl bootstatus "$ID" -b
xcrun simctl install "$ID" dd/Build/Products/Debug-iphonesimulator/App.app
xcrun simctl launch "$ID" fr.confiaservice.app; sleep 25; xcrun simctl io "$ID" screenshot sortie/accueil.png
xcrun simctl openurl "$ID" confia://aide; sleep 6; xcrun simctl io "$ID" screenshot sortie/lien-confia.png
xcrun simctl spawn "$ID" launchctl list | grep fr.confiaservice.app
(cd dd/Build/Products/Debug-iphonesimulator && zip -qr "$OLDPWD/sortie/Confia-simulateur.zip" App.app)
