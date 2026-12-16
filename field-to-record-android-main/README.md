# Field to Record: Android App

React Native (TypeScript) Android app for offline field dictation. The app
records a voice note, transcribes it on-device using its bundled English Vosk
model, and can produce a PDF handover document without a laptop or network.

## Current status

| Part | Status |
| --- | --- |
| Screens (Home, Record, Transcript, Note, PDF, History) | Done |
| Real microphone recording (saved as .mp4, AAC, 16 kHz mono) | Done |
| Playback of the recording | Done |
| History saved on the phone | Done |
| Error and "try again" screens | Done |
| On-device English speech-to-text, audio playback, PDF export | Available offline |
| Structured clinical extraction and audit ledger | Optional edge backend; offline mode saves an unsealed transcript-only draft |

Speech recognition uses the bundled Vosk small English model and does not
require an account, laptop, internet connection, or speech server. The first
recording unpacks the model into private app storage. When the edge backend is
unavailable, the app preserves the transcript as an unsealed draft and clearly
warns that no clinical events were inferred.

## Requirements

- Node.js LTS (v20 or newer)
- JDK 17
- Android Studio with the Android SDK, and an emulator or a real Android phone
- `ANDROID_HOME` set to your SDK folder, and `platform-tools` added to `Path`

Check them with:

```bash
node -v
java -version
adb --version
```

## Run the app

```bash
git clone https://github.com/bhargavi151/field-to-record-android.git
cd field-to-record-android
npm install
```

Start an emulator (Android Studio > Device Manager) or plug in a phone with
USB debugging on. Check it is detected:

```bash
adb devices
```

Then build and run (the first build takes 10 to 20 minutes):

```bash
npx react-native run-android
```

If it asks about port 8081 being in use, press Enter to use 8082.

To start only the Metro bundler:

```bash
npx react-native start
```

Press `r` in the Metro window to reload the app.

## Microphone on the emulator

In the emulator side toolbar click `...` > Microphone > turn on
**Enable Host Microphone Access**. On a real phone, allow the microphone
when the app asks.

## Optional edge backend

The app works offline for recording, English speech transcription, review,
transcript-only drafts, and PDF export. To enable server-based structured
clinical extraction and ledger verification, start the repository backend
with `.\start_backend.ps1` and configure its URL under **Profile → Edge
Server**. A physical phone and computer must be on the same Wi-Fi; use the
computer's LAN IPv4 address, not `127.0.0.1` or `10.0.2.2`.

## Project structure

```
App.tsx                     Navigation (screens and header)
src/
  api.ts                    Backend calls and offline transcript-note fallback
  storage.ts                Saves note history on the phone
  theme.ts                  Colors, spacing, font sizes
  types.ts                  Navigation types
  components/               Button, Card, StatusBadge, ErrorState
  screens/                  Home, Record, Transcript, Note, Pdf, History
```

## Libraries

- `@react-navigation/native`, `@react-navigation/native-stack`
- `react-native-nitro-sound` (record and play audio)
- `@react-native-async-storage/async-storage` (history)

## Git workflow

```bash
git add .
git commit -m "describe the change"
git push
```

## Known limitations

- The bundled speech model is English (US); recognition quality may vary with accent, noise, and clinical terminology.
- Structured clinical extraction and audit sealing require the optional edge backend. Offline notes are transcript-only and explicitly marked unsealed for manual review.

## Troubleshooting

- `adb` not recognized: check `ANDROID_HOME` and the `platform-tools` path, then open a new terminal.
- Red screen after installing a library: run `npx react-native run-android` again.
- App not updating: press `r` in the Metro window.
- Port 8081 in use: close old Metro windows, or accept port 8082.