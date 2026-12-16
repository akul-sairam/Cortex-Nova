# Field to Record: Android App

React Native (TypeScript) Android app for the offline clinical note generator.
The paramedic records a voice note, the app turns it into a transcript and a
structured clinical note, and then produces a PDF handover document.

## Current status

| Part | Status |
| --- | --- |
| Screens (Home, Record, Transcript, Note, PDF, History) | Done |
| Real microphone recording (saved as .mp4, AAC, 16 kHz mono) | Done |
| Playback of the recording | Done |
| History saved on the phone | Done |
| Error and "try again" screens | Done |
| Speech-to-text, note extraction, PDF, audit check | **Not connected yet** (runs on sample data) |

The app starts in **sample mode** (`USE_MOCK = true` in `src/api.ts`), so the
transcript, note and PDF screens show fixed example data. Only the audio
recording is real.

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

## Connect to the backend (when it is ready)

All backend calls are in one file: `src/api.ts`.

```ts
export const USE_MOCK = true;                    // true = sample data, false = real backend
export const BASE_URL = 'http://localhost:8000'; // backend address
```

1. Set `USE_MOCK = false`.
2. Set `BASE_URL` to the backend address.
3. If the backend runs on a laptop and the phone is connected by USB:

```bash
adb reverse tcp:8000 tcp:8000
```

The app then reaches the laptop at `http://localhost:8000`.

Endpoints used (the two marked "placeholder" must be updated to match the
real backend):

| Purpose | Endpoint |
| --- | --- |
| Audio to transcript | `POST /api/transcribe` (placeholder) |
| Transcript to structured note | `POST /api/extract` (placeholder) |
| Generate PDF | `POST /api/generate-pdf` |
| Download PDF with audit check | `GET /api/download-pdf/{encounter_id}` |

Android blocks plain `http://` by default, so cleartext traffic must be allowed
in `android/app/src/main/AndroidManifest.xml` before connecting to a local
backend (not added yet).

## Project structure

```
App.tsx                     Navigation (screens and header)
src/
  api.ts                    All backend calls and the USE_MOCK switch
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

- The recorder saves **.mp4 (AAC)**, not WAV. Confirm that the speech model accepts it.
- The PDF screen is not connected to the PDF service yet.
- The History status shows "Sample" until the audit check is connected.

## Troubleshooting

- `adb` not recognized: check `ANDROID_HOME` and the `platform-tools` path, then open a new terminal.
- Red screen after installing a library: run `npx react-native run-android` again.
- App not updating: press `r` in the Metro window.
- Port 8081 in use: close old Metro windows, or accept port 8082.