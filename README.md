<div align="center">

# Cortex Nova

**Offline-first clinical voice-to-handover Android system with authenticated hospital portal sync.**

Record emergency dictation, filter siren/background noise, transcribe on-device with **MedASR INT8**, **Whisper `small.en` Q5_1**, and **Silero VAD v5** (including optional two-pass verification), extract structured dosages and routes deterministically, seal records in a tamper-evident SHA-256 ledger, export native PDF / offline QR / FHIR R4 handovers, and sync idempotently to the hospital portal whenever connectivity returns.

[![Platform](https://img.shields.io/badge/Android-API_24%2B-3DDC84?style=flat-square&logo=android&logoColor=white)](#quick-start)
[![Mode](https://img.shields.io/badge/Sync-Offline--First_%2B_Live_HTTPS-2563EB?style=flat-square)](#hospital-portal-sync)
[![React Native](https://img.shields.io/badge/React_Native-0.88.2-61DAFB?style=flat-square&logo=react&logoColor=black)](#models--signal-processing-details)
[![ASR](https://img.shields.io/badge/On--Device_ASR-MedASR_%2B_Whisper_Q5__1-16A34A?style=flat-square)](#models--signal-processing-details)
[![VAD](https://img.shields.io/badge/On--Device_VAD-Silero_VAD_v5_ONNX-7C3AED?style=flat-square)](#models--signal-processing-details)

[Highlights](#key-highlights) · [Architecture](#architecture) · [App Screens](#app-screens) · [Models](#models--signal-processing-details) · [Hospital Sync](#hospital-portal-sync) · [Quick Start](#quick-start) · [Structure](#project-structure) · [Verification](#verification--testing) · [Context](PROJECT_CONTEXT.md)

</div>

---

Built for ambulances, tunnels, basements, rural responses, and disaster zones where connectivity drops frequently. All recording, denoising, VAD, transcription, extraction, safety checks, ledger sealing, encryption, and PDF/QR export run **100% on-device**; queued JSON records sync automatically over system-trusted HTTPS once online.

> [!IMPORTANT]
> **Active codebase layout:** The Android app lives in `field-to-record-android-main/` and links `:pdfexport` directly from `json-to-pdf-updated/pdfexport/`. The legacy Python reference backend (`edge_server/`, `Field-to-Record-main/`, `speech-to-text-engine-main/`, `start_backend.*`) has been moved to `archive/` and is not used by the app.

---

## Key Highlights

| Area | What Cortex Nova Does |
| :--- | :--- |
| **Audio, VAD & On-Device ASR** | Captures 16 kHz mono WAV with live metering. Pure-Kotlin DSP (`MedAsrDenoiser.kt`) applies DC removal, Butterworth HPF, 512-pt FFT spectral gating, and narrow-band siren suppression. **Silero VAD v5** segments speech for bundled **MedASR Conformer CTC INT8** (EMS hotword trie), bundled **Whisper `small.en` Q5_1** (`:whisperlib`), or **Two-Pass Ensemble** verification (`TwoPassEnsembleHelper.kt`). |
| **Clinical NLP, Dosage & Route** | Deterministic extraction (`offlineExtraction.ts` + `med_lexicon.json`): demographics, `SAMPLE`/`MIST` summaries, brand-to-generic & combination expansion, bare single-digit & embedded brand strengths (`Dolo 650` → `650 mg`, `Sorbitrate 5` → `5 mg`, `Augmentin 625` → `500 mg` + `125 mg`), standardized routes (`PO`, `IV`, `SL`, `Nebulized`, `Inhaled`, `IM`, `IN`, `SC`, `IO`, `PR`, `Topical`, `Face Mask`/`Nasal Cannula`), dotted-route handling (`I.V.`, `P.O.`), route inheritance across combo drugs, clause-boundary isolation, structured `homeMedications`, 4-tier vitals, **10× dose checks**, and **cross-class allergy–medication conflict alerts**. |
| **Security & Audit** | At-rest **AES-256-GCM** encryption via Android Keystore (`CNENC1:`, StrongBox preferred, TEE fallback), optional device PIN/biometric History lock, `FLAG_SECURE` in release builds, cloud backup disabled, and a canonical JSON **SHA-256 hash-chain ledger (v2)** with append-only `#v2` amendments. |
| **On-Device Handoff** | Native Kotlin PDF rendering (`LETTER`/`A4`, **`Medicine \| Dosage \| Route \| Time`** 4-column table matching the 14-section hospital server layout, severity banner, watermark, `Page X of Y`), **offline QR** handover (`CNZ1:` zlib), **FHIR R4 Bundle**, JSON, plain-text export, `Downloads` save, share sheet, and Android `PrintManager`. |
| **Hospital Portal Sync** | Passwordless 3-field paramedic onboarding & approval flow (`ParamedicAccessScreen.tsx`), persistent offline sync outbox (`syncOutbox.ts`), `Idempotency-Key` record ingestion over HTTPS (`SYNC_MODE = 'live'`), exponential backoff, `#vN` amendment handling, and a local 3-hour offline reconnect notification (`OfflineNotificationHelper.kt`). |

---

## Architecture

Cortex Nova separates **offline-first clinical capture** (100% on-device) from **store-and-forward hospital synchronization** (system-trusted HTTPS). No cloud ASR, cloud LLM, or external API is required to record, transcribe, extract, seal, or export a handover PDF.

### 1. End-to-End Runtime Pipeline

```mermaid
flowchart TD
  MIC["16 kHz Mono PCM16 Audio Capture\n(PdfExportModule / AudioRecord)"] --> RAW["Raw WAV Retention\n(filesDir/audio/*.wav — unmodified for replay)"]
  MIC --> DSP["Pure-Kotlin DSP (MedAsrDenoiser.kt)\nDC Removal + 85 Hz HPF + Siren Gate + 512-pt FFT"]
  DSP --> VAD["Silero VAD v5 (silero_vad.onnx)\nSpeech Segmentation -> Close Immediately"]
  VAD --> ASR["Sequential Memory-Safe ASR (AUTO Mode)\nPass 1: Whisper small.en Q5_1 -> close()\nPass 2: MedASR INT8 (flagged chunks) -> close()"]
  ASR --> ITN["Clinical ITN + LASA-Safe Suggestions\n(MedAsrClinicalItn + medicalTermCorrector.ts)"]
  ITN --> NLP["Deterministic Clinical NLP (offlineExtraction.ts)\nmed_lexicon.json: Dosage, Route, Combos,\nHome Meds, Vitals, Allergies, SAMPLE/MIST"]
  NLP --> LEDGER["localLedger.ts (SHA-256 Hash Chain v2)\n+ Append-Only #v2 Amendments"]
  LEDGER --> STORE["secureStorage.ts -> Android Keystore\nAES-256-GCM (CNENC1:, StrongBox / TEE)"]
  LEDGER --> FAN["jsonPipeline.ts: dispatchGeneratedJson()\n(Single Stable Root Encounter ID)"]
  FAN --> PDF["json-to-pdf-updated/:pdfexport\n14-Section Native PDF\n(Medicine | Dosage | Route | Time)"]
  FAN --> EXP["Offline QR (CNZ1:) / FHIR R4 / JSON / TXT"]
  FAN --> OUTBOX["syncOutbox.ts (Persistent Outbox)\nIdempotency-Key + Exponential Backoff"]
  OUTBOX -->|"System-trusted HTTPS (20 s timeout)\nPOST /api/v1/records/ingest"| PORTAL["Live Vercel Hospital Portal"]
```

### 2. Security, Encryption & Audit Architecture

```mermaid
flowchart LR
  subgraph Device["Android Device (com.fieldtorecord)"]
    KS["Android Keystore\n(StrongBox preferred, TEE fallback)\nAES-256-GCM (128-bit tag)"]
    LED["SHA-256 Hash Chain v2\n(canonical JSON array prefixed 'v2')"]
    ENC["Encrypted AsyncStorage\nnotes-index-v3\nnote-payload-v3:<id>\nlocal-ledger-blocks-v1"]
    OS["OS Protections\nFLAG_SECURE (release)\nallowBackup='false'\nOptional PIN / Biometric Lock"]
  end
  subgraph Net["Transport Security"]
    NSC["network_security_config.xml\nSystem <trust-anchors>\ncleartextTrafficPermitted='false'\n(localhost / 10.0.2.2 dev only)"]
    AUTH["Bearer Access Token\n(passwordless approval flow)\n+ Idempotency-Key"]
  end
  KS --> ENC
  LED --> ENC
  ENC -->|"Immutable ClinicalNote JSON"| NSC --> AUTH
```

### 3. Hospital Sync & Offline Notification Flow

- **Passwordless onboarding (`ParamedicAccessScreen.tsx` + `src/sync/paramedicAccess.ts`):** Submits `name`, `email`, `hospital`, and `device_id` to `POST /api/v1/paramedics/signup`, polls `POST /api/v1/paramedics/status` until approved, receives a one-time Bearer `access_token`, and checks revocation via `GET /api/v1/paramedics/me` on foreground/Profile opens.
- **Single fan-out root ID (`src/jsonPipeline.ts`):** `dispatchGeneratedJson()` writes the sealed record to local History/PDF storage and enqueues the identical JSON payload into `syncOutbox.ts` under the same root encounter ID.
- **Resilient delivery (`src/sync/syncOutbox.ts`):** Flushes on connectivity regain, app foreground, manual `Sync Now`, and earliest backoff wake-up timer (`20,000 ms` HTTP timeout; handles `201`, `200` idempotent replay, `401`/`403` auth pause, `409` `#vN` amendment, `422`, and `429`/`5xx`/timeout exponential backoff).
- **Local offline reminder (`OfflineNotificationHelper.kt` + `src/utils/offlineReminder.ts`):** If `isOnline === false` for longer than `OFFLINE_REMINDER_CUTOFF_MS` (**3 hours**) while unsent records remain queued, posts a local Android notification and auto-cancels on reconnect or queue drain.

### 4. Module & Repository Boundaries

- **`field-to-record-android-main/`** — React Native `0.88.2` UI, offline clinical NLP, encrypted storage, local ledger, sync client/outbox, and Kotlin native bridge (`PdfExportModule.kt`, `39` `@ReactMethod`s).
- **`field-to-record-android-main/android/whisperlib/`** — Native C++/JNI bridge (`whisper_jni.cpp` + `WhisperEngine.kt`) around `whisper.cpp`.
- **`json-to-pdf-updated/pdfexport/`** — Linked Gradle library `:pdfexport` rendering the 14-section hospital handover PDF via `android.graphics.pdf.PdfDocument` (alongside standalone Python ReportLab `pdf_generator.py`).
- **Deployed Hospital Portal** — Strictly separate repository hosted at `https://cortex-nova-hospital-portal-mu.vercel.app/api/v1` (zero cross-repo file imports; communicates only over HTTPS JSON).
- **`archive/`** — Archived legacy Python reference stack (`edge_server/`, `Field-to-Record-main/`, `speech-to-text-engine-main/`), excluded from Android builds.

For live endpoint contracts and environment switching, see [field-to-record-android-main/SERVER_INTEGRATION_SWITCH.md](field-to-record-android-main/SERVER_INTEGRATION_SWITCH.md).

---

## App Screens

| Screen | Purpose |
| :--- | :--- |
| **Paramedic Access (Onboarding)** | Passwordless 3-field sign-up (`name`, `email`, `hospital`), automatic pending approval polling, revocation review, and **Advanced** server URL presets (`Default`, `Emulator`, `USB`, custom, `Reset to Default`). |
| **Top Status Header** | `CORTEX NOVA` wordmark, live shift clock, active recording timer, connectivity indicator, pending drafts badge, and offline sync queue count. |
| **`RECORD`** | One-tap 16 kHz mono WAV capture with live level/dB meter, pause/resume/cancel, mic source selector, and typed dictation fallback. |
| **Transcript** | Engine status (`MedASR` / `Whisper` / `Two-Pass`), progress/cancel controls, persistent audio replay (`1x` / `1.25x` / `1.5x`), collapsible DSP/siren log, and editable transcript with flagged medical term suggestions. |
| **Note** | Structured handover view showing allergy–drug conflicts, 4-tier vitals, medications with `DOSE`, `ROUTE`, and `FREQ`, structured `Prior Conditions & Home Meds`, `SAMPLE`/`MIST` summary, inline editing, safety-interlock sign-off (`APPROVE & SIGN OFF`), and append-only `#v2` amendments. |
| **PDF / Export** | Live Genesis-to-Tip ledger verification before render, `LETTER`/`A4` toggle, transcript toggle, offline QR handover card (`CNZ1:`), PDF preview/save/share/print, and **JSON / FHIR R4 / TXT** export. |
| **`HISTORY`** | Searchable, filterable list of local sealed records and drafts with quick open/PDF actions. |
| **`PROFILE`** | Clinician name & unit call sign, hospital sync status & manual `Sync Now`, server URL settings, optional History Lock (device credential), security posture summary, on-device ledger chain verifier, Whisper model status/remove/import, local JSON backup export, bundled license viewer, and record wipe. |

---

## Models & Signal Processing Details

### Complete Model Overview

| Status | Component | Model / Algorithm | Size | Runtime / Precision | License |
| :--- | :--- | :--- | ---: | :--- | :--- |
| **Active (Android)** | Medical ASR | `moisf56/medasr-conformer-ctc-int8-onnx` (from `google/medasr`) | `101.60 MB` | ONNX Runtime Android `1.32.0` (INT8, CPU) | Google HAI-DEF Terms (+ Apache 2.0 artifacts) |
| **Active (Android)** | Fluent General ASR | OpenAI Whisper `small.en` `Q5_1` (`ggml-small.en-q5_1.bin`) | `181.29 MB` | `whisper.cpp` JNI (`:whisperlib`, GGML `Q5_1`, CPU) | MIT (`WHISPER-MIT.txt`) |
| **Active (Android)** | Voice Activity Detection | Silero VAD v5 (`silero_vad.onnx`) | `2.10 MB` | ONNX Runtime Android `1.32.0` (FP32, 1 thread) | MIT (`snakers4/silero-vad`) |
| **Active (Android)** | Two-Pass Verification | `TwoPassEnsembleHelper.kt` (rule-gated orchestration) | `0 MB` | Pure Kotlin (sequential peak-RAM-safe) | Project code |
| **Active (Android)** | DSP Denoiser & Siren Gate | `MedAsrDenoiser.kt` + `MedAsrAudioPreprocessor` | `0 MB` | Pure Kotlin 512-pt FFT / Butterworth HPF | Project code |
| **Active (Android)** | Clinical NLP & Safety | `offlineExtraction.ts` + `medicalTermCorrector.ts` + `med_lexicon.json` | `0 MB` ML (`11 KB` lexicon) | Deterministic TypeScript rules (zero cloud LLM) | Project code |
| **Active (Android)** | PDF Engine | `JsonToPdfMapper.kt` + `NativePdfRenderer.kt` (`:pdfexport`) | `0 MB` | Android `PdfDocument` + `StaticLayout` | Project code |
| **Archived (`archive/`)** | Reference Edge ASR | `Systran/faster-whisper-base.en` (`model.bin`) | `138.49 MB` | CTranslate2 INT8 (Python reference only) | MIT |
| **Archived (`archive/`)** | Reference Edge VAD | Silero VAD v5 (`silero_vad.onnx`) | `2.10 MB` | ONNX Runtime Python (archived copy) | MIT |
| **Archived (`archive/`)** | Optional Biomedical NER | `d4data/biomedical-ner-all` | Not cached locally | Hugging Face `transformers` (optional Python only) | Upstream model card |
| **Removed** | Legacy Live Preview | Vosk (`vosk-model-small-en-us-0.15`) | Removed | Replaced by Whisper + MedASR + Silero VAD | — |

---

### 1. MedASR Conformer CTC INT8 ONNX (Medical-Domain ASR)

- **Origin:** Quantized derivative of `google/medasr` (`moisf56/medasr-conformer-ctc-int8-onnx`, preprocessing/decoding reference from `moisf56/capsule`).
- **Asset path:** `field-to-record-android-main/android/app/src/main/assets/medasr/` (`noCompress += ["onnx", "bin"]`).
- **Bundled artifacts:**
  - `medasr_int8.onnx` — `106,530,816 B` (`101.60 MB`), SHA-256 `11DE0FB59CAC1BFE89ABC43A685408A6EBA8CD29826B761BE0991F27E5A0441B`
  - `medasr_vocab.json` — `5,142 B` (`512` SentencePiece/CTC tokens)
  - `mel_filters.json` — `172,104 B` (`257 × 128` mel filterbank matrix)
  - `med_lexicon.json` — `11,147 B` (synced from `src/data/med_lexicon.json` via Gradle `syncMedLexiconAsset`)
- **Feature extraction (`PdfExportModule.kt`):** `16 kHz` mono audio, Hann window `WINDOW_SIZE = 400` (`25 ms`), `HOP_SIZE = 160` (`10 ms`), `FFT_SIZE = 512`, `MEL_BIN_COUNT = 128`, power floor `MEL_POWER_FLOOR = 1e-5`.
- **ONNX tensor contract:** Inputs `input_features` (`float32[1, frameCount, 128]`) + boolean `attention_mask` (`bool[1, frameCount]`); output `logits` (`float32[1, timeSteps, 512]`).
- **Chunking & decoding (`MedAsrDecoder.kt`):** `30 s` max chunk (`480,000` samples), `2 s` fallback overlap (`32,000` samples), `28 s` max VAD span; `MedAsrCtcBeamDecoder` runs CTC prefix beam search with **`beamWidth = 28`**, **`topK = 20`**, EMS hotword trie (`maxWordBonus = 1.55`, `CONTEXT_EXTRA_BONUS = 0.30`, `SHORT_ABBREV_BONUS = 0.55`, `PHRASE_BIGRAM_BONUS = 0.35`, `FUZZY_MATCH_SCALE = 0.65`), and N-best uncertainty detection (`UNCERTAINTY_SCORE_GAP = 2.5`).
- **License:** Weights governed by Google **HAI-DEF Terms of Use** and Prohibited Use Policy; vocabulary/quantization/mel-filter artifacts under Apache License 2.0.

### 2. Whisper `small.en` `Q5_1` GGML (General Fluent ASR)

- **Origin:** OpenAI Whisper `small.en` weights converted to GGML and `Q5_1`-quantized by `whisper.cpp` (source: `characteragent/whisper-small-ggml`, commit `dd0dd0a8da1de989590da570482eb37a61c66106`).
- **Build-time bundling:** Gradle task `downloadWhisperModel` fetches and verifies `whisper/ggml-small.en-q5_1.bin` into `android/app/build/generated/whisperAssets/whisper/` (`noCompress`).
- **Size & integrity:** `190,098,681 B` (`181.29 MB`), SHA-256 `BFDFF4894DCB76BBF647D56263EA2A96645423F1669176F4844A1BF8E478AD30`. Also supports side-loading/removal via `importWhisperModel` / `removeWhisperModel` (`q5_1`, `q4_0`, `q8_0`, and `base.en-q5_1` fallback filenames).
- **Runtime (`:whisperlib` / `WhisperEngine.kt` + `whisper_jni.cpp`):** Runs `16 kHz` mono float audio on CPU with `numThreads = max(2, min(4, availableProcessors()))` and greedy decoding (`useBeamSearch = false`) by default.
- **Clinical conditioning (`buildEmsInitialPrompt`):** Prepends user custom terms first, followed by priority Indian/US/UK EMS drug names, routes, and vitals (e.g., `Dolo 650`, `Ecosprin 75`, `Augmentin 625`, `Duolin`, `Sorbitrate`, `Asthalin`, `SpO2`, `GCS`, `ROSC`, `IV`/`PO`/`SL`/`IM`), capped at `< 85` terms (`~< 220` tokens).
- **License:** MIT License (`assets/licenses/WHISPER-MIT.txt`). Falls back seamlessly to MedASR if the native library or model file is absent.

### 3. Silero VAD v5 (`silero_vad.onnx`, Voice Activity Detection)

- **Asset path:** `field-to-record-android-main/android/app/src/main/assets/vad/silero_vad.onnx` (`2,204,103 B` / `2.10 MB`, SHA-256 `F6F4407B41E05E277E7F5CFD9B9AE957B1DFE763C6076A934734C0B448E09B31`).
- **Runtime (`SileroVadSegmenter.kt`):** Reuses ONNX Runtime Android `1.32.0` (`intraOpNumThreads = 1`, `interOpNumThreads = 1`, `OptLevel.ALL_OPT`). Auto-detects Silero v5 (`input` + `state [2,1,128]` + `sr` with `64`-sample context at `16 kHz` / `32` at `8 kHz`) and legacy v4 (`h`/`c [2,1,64]`).
- **Hysteresis & chunking:** `512`-sample frames (`32 ms`), `onsetThreshold = 0.45`, `releaseThreshold = 0.30`, `preRollMs = 320`, `hangoverMs = 550`, `minSpeechMs = 160`, `mergeGapMs = 800`, `maxChunkSamples = 28 s` (`448,000` samples). Preserves pre-roll/hangover padding so word-initial drug consonants are not clipped. Closed immediately after segmentation to minimize peak RAM.

### 4. Two-Pass On-Device Ensemble (`TwoPassEnsembleHelper.kt`)

In **`AUTO`** engine mode, `PdfExportModule.kt` executes a **sequential memory-safe pipeline** so peak RAM equals `max(model)` rather than `sum(models)`:
1. Run `SileroVadSegmenter` to split speech → **close VAD session**.
2. Run **Pass 1 (Whisper `small.en` Q5_1)** across speech chunks with EMS `initial_prompt` → **`whisperEngine.close()`**.
3. Run **Pass 2 (MedASR INT8 ONNX)** **only** on chunks flagged by `shouldVerifyChunkWithMedAsr()` → **close ONNX session**.
- **Trigger conditions:** Whisper emitted `< 3` characters on a speech chunk `>= 0.8 s`, **or** text matches high-risk clinical regexes (dosage/unit patterns, vitals/routes like `bp`/`hr`/`rr`/`spo2`/`o2`/`gcs`/`iv`/`im`/`io`/`po`/`sl`/`txa`/`rosc`/`cpr`, or critical medication names).
- **Merge rule (`mergeChunkTranscript`):** Uses MedASR when Whisper is blank or missed clinical terms that MedASR detected; otherwise keeps Whisper primary and returns both outputs as alternatives for clinician review.

### 5. Pure-Kotlin Audio DSP Denoiser & Siren Gate (`MedAsrDenoiser.kt`)

- **Zero ML overhead (`0 MB` extra):** Runs purely on CPU `FloatArray` buffers in memory (saved replay WAVs remain raw).
- **Pre-conditioning (`MedAsrAudioPreprocessor`):** DC offset removal, 2nd-order `85 Hz` Butterworth HPF, silence gate (`rms < 0.002` / `peak < 0.015`), silence trim (`160 ms` pad), and quiet speech gain boost (`TARGET_PEAK = 0.70`, `MAX_GAIN = 8.0`).
- **Pass 1 — Siren / tonality gate:** `500 ms` windows (`8,000` samples, `250 ms` hop) attenuated to `0.15×` when narrow-band siren or non-vocal noise dominates.
- **Pass 2 — Spectral subtraction:** `512`-pt radix-2 FFT with `sqrt-Hann` 50%-overlap (`hop = 256`, exact COLA reconstruction), `OVER_SUBTRACT = 1.35`, `GAIN_SMOOTH_PREV = 0.65`, **`MIN_SPECTRAL_GAIN = 0.22`** (soft floor preserves unvoiced drug consonants like `p/t/k/f/s`), bypassed automatically above `20.0 dB` SNR or silence floor `< 0.002`.

### 6. Deterministic Clinical NLP & Safety Engine (`0 MB` ML)

- **`src/offlineExtraction.ts` + `src/data/med_lexicon.json`:** No generative LLM hallucinations. Uses deterministic regexes, `med_lexicon.json` (`47` single brands, `5` combo brands, `10` safety rules, `24` phonetic phrases), dotted-route normalization, embedded single-digit & multi-digit brand strengths, standardized route mapping, combo route/time inheritance, clause-boundary isolation, structured `homeMedications`, 4-tier vitals, 10× dose safety checks, and cross-class allergy–medication conflict detection.
- **`src/medicalTermCorrector.ts`:** LASA-safe post-ASR suggestion engine using phonetic/Soundex/Damerau-Levenshtein matching; ambiguous/LASA drug pairs are never auto-applied.

### 7. Archived / Reference Models (`archive/` — Not Bundled in APK)

- **`Systran/faster-whisper-base.en` INT8 (`model.bin`, `145,216,508 B` / `138.49 MB`):** Earlier Python reference STT engine (`archive/speech-to-text-engine-main/`).
- **`silero_vad.onnx` v5 (`2,204,103 B` / `2.10 MB`):** Archived Python copy of Silero VAD (promoted to Android assets above).
- **`d4data/biomedical-ner-all`:** Optional Hugging Face token-classification NER referenced in `archive/Field-to-Record-main/nlp/ner_extractor.py` (not cached locally or used on Android).
- **`AcousticSpeakerEmbedder`:** 42-D pure-NumPy speaker diarization helper in `archive/speech-to-text-engine-main/`.

---

## Hospital Portal Sync

Production builds default to **`SYNC_MODE = 'live'`** in [hospitalConfig.ts](field-to-record-android-main/src/sync/hospitalConfig.ts):

- **Default Base URL:** `https://cortex-nova-hospital-portal-mu.vercel.app/api/v1`
- **HTTP Timeout:** `20,000 ms` (covers serverless cold starts)
- **Permissions (`AndroidManifest.xml` / `release/AndroidManifest.xml`):** Declares `RECORD_AUDIO`, `INTERNET`, `ACCESS_NETWORK_STATE`, and `POST_NOTIFICATIONS`; strips `ACCESS_WIFI_STATE` in release builds.
- **TLS / Network Security (`network_security_config.xml`):** Enforces system-trusted HTTPS by default (`cleartextTrafficPermitted="false"`); cleartext HTTP is limited to `10.0.2.2`, `127.0.0.1`, and `localhost` for local dev/USB testing.
- **Endpoints Used:** `POST /paramedics/signup`, `POST /paramedics/status`, `GET /paramedics/me`, and `POST /records/ingest` (`Idempotency-Key` header; handles `201`, `200` replay, `401`/`403`, `409` `#vN` amendments, `422`, `429`/`5xx`/timeout exponential backoff).
- **Offline Reminders:** `OfflineNotificationHelper.kt` + `src/utils/offlineReminder.ts` trigger a local Android notification if the device remains offline past `OFFLINE_REMINDER_CUTOFF_MS` (**3 hours**) with unsent records in the queue, and cancel it on reconnect or queue drain.

See [SERVER_INTEGRATION_SWITCH.md](field-to-record-android-main/SERVER_INTEGRATION_SWITCH.md) for full details and optional `WorkManager` headless hookup notes.

---

## Security, Privacy & Latest Release APK

Latest verified standalone `arm64-v8a` release APK (built `2026-12-23 03:02:52`):

- **Path:** `field-to-record-android-main/android/app/build/outputs/apk/release/app-arm64-v8a-release.apk`
- **Size:** **342.56 MB** (`359,203,441` bytes; bundles MedASR `101.60 MB` + Whisper `small.en` `Q5_1` `181.29 MB` + Silero VAD `2.10 MB` + native runtimes, R8-minified & resource-shrunk)
- **SHA-256:** `E9624C81178AF560189688F77949A4FC31691DB7097D98378CA2DFBCC2F60830`
- **Signing:** `-PallowDebugSign` (no production `keystore.properties` or `KEYSTORE_PATH` configured yet)
- **At-rest protections:** Hardware-backed `AES-256-GCM` (`CNENC1:`) for local note index, note payloads, and hash-chain ledger blocks; `FLAG_SECURE` in release builds; `allowBackup="false"` (`data_extraction_rules.xml`, `full_backup_content.xml`).

> Historical size/permission numbers in [BENCHMARKS.md](BENCHMARKS.md) reflect the earlier `2026-12-20` zero-network MedASR-only build (`156.46 MB`) prior to bundling Whisper, Silero VAD, and live HTTPS hospital sync.

---

## Quick Start

### Prerequisites

- Node.js `>= 22.11.0`, `npm`
- JDK `17` (`JAVA_HOME`)
- Android SDK (`ANDROID_HOME`) with Platform-Tools, Compile SDK `35` (`:pdfexport`) & `37` (`:app`), Target SDK `36`, Build-Tools `37.0.0`, NDK `27.1.12297006`, and CMake
- First Gradle build requires internet access to download & SHA-256-verify `ggml-small.en-q5_1.bin` (`181.29 MB`)

### Build & Install the Android App

1. Configure SDK location in `field-to-record-android-main/android/local.properties`:
   ```properties
   sdk.dir=C\:\\Users\\<you>\\AppData\\Local\\Android\\Sdk
   ```
2. Install JS dependencies:
   ```powershell
   cd field-to-record-android-main
   npm install
   ```
3. Build the `arm64-v8a` release APK (runs `:pdfexport:testDebugUnitTest` + `:app:assembleRelease`):
   ```powershell
   cd android
   .\gradlew.bat :pdfexport:testDebugUnitTest :app:assembleRelease -PenableAbiSplits -PreactNativeArchitectures=arm64-v8a -PallowDebugSign "-Dorg.gradle.jvmargs=-Xmx4096m -XX:MaxMetaspaceSize=1024m"
   ```
   Install on a connected `arm64-v8a` phone (Android 7.0 / API 24+):
   ```powershell
   adb install -r app\build\outputs\apk\release\app-arm64-v8a-release.apk
   adb shell am start -n com.fieldtorecord/.MainActivity
   ```
   > For production signing, configure `field-to-record-android-main/android/keystore.properties` or `KEYSTORE_PATH` / `KEYSTORE_PASSWORD` / `KEY_ALIAS` / `KEY_PASSWORD` env vars instead of `-PallowDebugSign`. Note that `scripts/build_release_apk.ps1` passes `--offline`, so run one online build first if `ggml-small.en-q5_1.bin` is not yet cached in `build/generated/whisperAssets/`.

4. **Debug / Emulator build** (bundles Hermes JS bytecode; no Metro server required):
   ```powershell
   .\gradlew.bat :pdfexport:testDebugUnitTest :app:assembleDebug -PenableAbiSplits -PreactNativeArchitectures=arm64-v8a,armeabi-v7a "-Dorg.gradle.jvmargs=-Xmx4096m -XX:MaxMetaspaceSize=1024m"
   ```

---

## Project Structure

| Path | Role |
| :--- | :--- |
| `field-to-record-android-main/` | React Native `0.88.2` / React `19.3.0` Android app, offline extraction, encrypted local ledger, hospital portal sync outbox, and Kotlin native modules (`PdfExportModule`, `MedAsrDecoder`, `MedAsrDenoiser`, `SileroVadSegmenter`, `TwoPassEnsembleHelper`, `OfflineNotificationHelper`, `SecureKeystoreCrypto`). |
| `json-to-pdf-updated/` | Linked Kotlin Android `:pdfexport` module (`NativePdfRenderer`, `JsonToPdfMapper`, `PdfConfig`, `PdfExportManager`, `PdfFileWriter`) plus standalone Python ReportLab converter (`pdf_generator.py`, `clinical_note_schema.py`, `sample_note.json`). |
| `shared/` | Legacy/shared `med_lexicon.json` (`45` single brands; Android copy in `field-to-record-android-main/src/data/med_lexicon.json` currently leads with `47` single brands — see [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md#10-known-drift-gotchas--open-gaps)). |
| `scripts/` | `build_release_apk.ps1` helper script (offline release APK build + SHA-256 report). |
| `archive/` | Archived Python reference stack (`edge_server/`, `Field-to-Record-main/`, `speech-to-text-engine-main/`, `start_backend.ps1`, `start_backend.sh`) — not used by the Android app. |

---

## Verification & Testing

```powershell
# TypeScript, ESLint & Jest
cd field-to-record-android-main
npx tsc --noEmit
npm run lint
npm test -- --watchAll=false

# Native :pdfexport JVM tests & arm64-v8a release APK
cd android
.\gradlew.bat :pdfexport:testDebugUnitTest :app:assembleRelease -PenableAbiSplits -PreactNativeArchitectures=arm64-v8a -PallowDebugSign "-Dorg.gradle.jvmargs=-Xmx4096m -XX:MaxMetaspaceSize=1024m"
```

Latest verified results (`2026-12-23`):
- `npx tsc --noEmit`: exit `0`
- `npm run lint`: exit `0` (`0` errors, `0` warnings)
- `npm test`: **6/6 suites, 40/40 tests passed** (`App.test.tsx`, `dosageAndRoute.test.tsx`, `medicalTermCorrector.test.ts`, `offlineAndPdf.test.ts`, `paramedicAccessAndOutbox.test.tsx`, `standalone.test.ts`)
- `:pdfexport:testDebugUnitTest`: **7/7 tests passed** (`JsonToPdfMapperTest`)
- `:app:assembleRelease`: **`BUILD SUCCESSFUL in 5m 57s`** (`375` actionable tasks)

---

## Documentation

| Document | Contents |
| :--- | :--- |
| [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) | Verified technical reference snapshot for contributors and AI coding agents |
| [field-to-record-android-main/SERVER_INTEGRATION_SWITCH.md](field-to-record-android-main/SERVER_INTEGRATION_SWITCH.md) | Live Vercel server config, routes, timeouts, security, and `WorkManager` hookup notes |
| [json-to-pdf-updated/README.md](json-to-pdf-updated/README.md) | Standalone Python + Kotlin `:pdfexport` 14-section PDF engine documentation |
| [ARCHITECTURE.md](ARCHITECTURE.md) | High-level system architecture diagrams (historical baseline from `2026-12-20`) |
| [BENCHMARKS.md](BENCHMARKS.md) | Historical `2026-12-20` footprint and host CPU benchmarks (pre-Whisper/sync) |
| [implementation_plan.md](implementation_plan.md) | Historical milestone log |

---

## Safety & License Notices

> [!WARNING]
> **Educational / Demo Prototype — Not for Patient Care:** Cortex Nova is not a certified medical device. Automatic speech recognition and rule-based extraction can misrecognize clinical terms, doses, routes, or allergies. Always manually verify every field and suggested correction before clinical use.

Bundled **MedASR** weights are subject to Google's **HAI-DEF Terms of Use**. Bundled **Whisper `small.en` Q5_1** weights are under the **MIT License**. Full notices and licenses are packaged in [`field-to-record-android-main/android/app/src/main/assets/licenses/`](field-to-record-android-main/android/app/src/main/assets/licenses/) and viewable in-app via **PROFILE → VIEW BUNDLED LICENSES**.
