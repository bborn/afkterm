# afkterm for iPhone

A small native app around afkterm's web page. Everything you see comes from
your Mac, the same as in Safari, so most changes to afkterm reach the app
without a new build. The app adds what Safari can't do:

- **Microphone access stays on.** You allow it once, and the page gets the mic
  every time after that. A Home Screen web app has to ask again after a relaunch.
- **Apple's speech recognition.** The voice button uses iOS's recognizer, on the
  phone when it can, and shows your words while you talk. In a browser, afkterm
  still records for whisper on the Mac.

Notifications still need the Home Screen web app for now: iOS only delivers web
push to Safari and Home Screen apps. Native push (APNs) is the next step.

## Connecting

On first launch the app asks for your Mac's afkterm address, the one
`afkterm status` prints (for example `https://your-mac.your-tailnet.ts.net:9443`).
Then pair as usual with the 6-digit code from `afkterm pair`. You can change the
address in Settings → afkterm, or from the "Change address" button when the Mac
can't be reached.

## Building

There's no Xcode project in the repo. `project.yml` describes the app and
[XcodeGen](https://github.com/yonaskolb/XcodeGen) generates the project from it.

GitHub Actions builds it (`.github/workflows/ios.yml`) on every push that
touches `ios/`, and on `main` uploads the build to TestFlight. That needs:

1. Three repo secrets: `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_KEY_P8` (an App
   Store Connect API key with the App Manager role).
2. The app in App Store Connect with the bundle ID `com.bborn.afkterm`.

With Xcode installed you can also build locally:

```bash
brew install xcodegen
cd ios && xcodegen generate && open Afkterm.xcodeproj
```

## How the page and the app talk

The app sets `window.afktermNative = {version: 1, speech: true}` before the page
loads and adds `afkterm-ios` to the user agent. Speech goes through the
`afktermSpeech` message handler; see `Afkterm/App/SpeechBridge.swift` and
`web/native-speech.ts`.

`Icons/render.sh` turns `Icons/app-icon.svg` into the app icon PNG.
