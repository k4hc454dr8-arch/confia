set -ux; mkdir -p sortie; A=fr.confiaservice.app
adb install -r android/app/build/outputs/apk/debug/app-debug.apk || exit 1
adb logcat -c; adb shell am start -W -n $A/.MainActivity; sleep 25; adb exec-out screencap -p > sortie/accueil.png
adb shell am start -W -a android.intent.action.VIEW -d confia://aide $A; sleep 6; adb exec-out screencap -p > sortie/retour-confia-aide.png
adb shell input keyevent 4; sleep 3; adb exec-out screencap -p > sortie/bouton-retour.png
adb shell pidof $A > sortie/vivant.txt; adb logcat -d | grep -E "Capacitor|FATAL|AndroidRuntime" | tail -80 > sortie/journal.txt; cat sortie/journal.txt
test -s sortie/vivant.txt && ! grep -q "FATAL EXCEPTION" sortie/journal.txt
