# Cortex Nova (`Coders Nova`) — Complete AI-Agent Project Context

> **Purpose:** Feed this file directly to an AI coding agent before making changes so every teammate shares accurate, verified context on repository layout, models, clinical extraction, sync contracts, build steps, known drift/gotchas, and current state.
>
> **Snapshot date:** `2026-12-23` · **Git HEAD:** `980aee3` (`feat: implement new passwordless Sign Up and Approval flow UI`) + uncommitted working-tree updates (live Vercel sync switch, dosage & route extraction/propagation fix, 4-column PDF medications table, and `dosageAndRoute.test.tsx`).
>
> **Verification rule:** Paths, file counts, LOC counts, byte sizes, SHA-256 hashes, manifest permissions, Gradle configuration, routes, and test/build outputs below were verified directly from source files and disk artifacts on `2026-12-23` unless explicitly labeled as historical (`2026-12-20`).

---

## 1. Quick AI-Agent Orientation

### 1.1 What This Project Is
**Cortex Nova** (internal RN/Android package name `FieldToRecord` / `com.fieldtorecord`) is an **offline-first emergency clinical voice-to-handover Android app** with **live authenticated HTTPS sync** to the deployed Vercel Hospital Portal (`https://cortex-nova-hospital-portal-mu.vercel.app/api/v1`).

- **Active shipping app (`field-to-record-android-main/` + `json-to-pdf-updated/pdfexport/`):** Records 16 kHz mono PCM WAV locally, denoises audio with pure-Kotlin DSP (`MedAsrDenoiser.kt`), segments speech with bundled **Silero VAD v5** (`silero_vad.onnx`), transcribes fully on-device via **MedASR Conformer CTC INT8 ONNX**, **Whisper `small.en` Q5_1** (`:whisperlib`), or **Two-Pass Ensemble** (`TwoPassEnsembleHelper.kt`), extracts structured clinical events (including normalized dosage, route, brand/combo expansion, and home meds), runs allergy conflict & 10× dose safety checks, encrypts local storage with **Android Keystore AES-256-GCM**, seals records into a canonical **SHA-256 v2 hash-chain ledger**, renders 14-section native PDFs (`Medicine | Dosage | Route | Time`), generates offline QR handovers & FHIR R4 Bundles, and queues idempotent JSON payloads in a persistent outbox for automatic HTTPS sync.
- **Archived reference Python stack (`archive/`):** `edge_server/`, `Field-to-Record-main/`, `speech-to-text-engine-main/`, `start_backend.ps1`, and `start_backend.sh` are archived and **not** invoked by the Android app.
- **Hospital Portal repository separation:** Keep `field-to-record-android-main/` strictly decoupled from any separate hospital-portal repository — zero cross-repo file imports. The only references to `cortex-nova-hospital-portal` inside Android `src/` and `__tests__/` are the HTTPS endpoint URL string in `src/sync/hospitalConfig.ts` and `paramedicAccessAndOutbox.test.tsx`.

### 1.2 Do-Not-Break Rules for AI Agents
1. **Preserve offline-first behavior alongside live HTTPS sync:** Do **not** strip `INTERNET` or `ACCESS_NETWORK_STATE` from `src/main/AndroidManifest.xml` or `src/release/AndroidManifest.xml` (only `ACCESS_WIFI_STATE` is stripped in release). Keep `usesCleartextTraffic="false"` and system `<trust-anchors>` in `network_security_config.xml` (cleartext limited to `10.0.2.2`, `127.0.0.1`, `localhost`).
2. **Never break bundled model integrity:**
   - `medasr/medasr_int8.onnx` (`106,530,816 B`) and `noCompress += ["onnx", "bin"]` in `android/app/build.gradle`.
   - `downloadWhisperModel` downloads & verifies `whisper/ggml-small.en-q5_1.bin` (`190,098,681 B`, SHA-256 `bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30`).
3. **Treat `field-to-record-android-main/src/data/med_lexicon.json` as the Android source of truth:** Gradle task `syncMedLexiconAsset` copies it to `android/app/src/main/assets/medasr/med_lexicon.json` before `preBuild`. Keep both identical (`11,147 B`, SHA-256 `8A207E469FADE02759CA4A0C15F6F710D958B6D2413EAE609E23B0B12A09D677`). Note `shared/med_lexicon.json` currently drifts behind (see [§10.1](#101-known-drift--stale-documentation)).
4. **Never auto-apply LASA or fuzzy medication corrections:** Look-Alike/Sound-Alike groups and acoustic alternatives remain user-reviewed suggestions.
5. **Preserve dosage & route schema consistency:** Keep both `dosage: { value, unit, route }` **and** top-level `dose`, `unit`, `route`, `frequency`, `timing` populated on `MedicationAdministration` rows (and `homeMedications` for structured chronic meds) so `NoteScreen`, `pdfPayload.ts`, `JsonToPdfMapper.kt`, and `POST /api/v1/records/ingest` stay aligned.
6. **Keep Windows AGP / `MAX_PATH` workarounds:** Do not remove `buildStagingDirectory = file("../../../.cxx")` in `android/app/build.gradle` (and root `android/build.gradle` settings).
7. **Preserve raw audio for clinical replay:** Denoising/gating operates in memory; saved WAVs under `filesDir/audio/` stay unmodified.
8. **Keep the canonical v2 hash-chain format stable:** `sha256(canonical_json(["v2", encounter_id, timestamp, unit, clinician, title, transcript, payload_hash, previous_hash]))`.

### 1.3 Current Working-Tree Status (`2026-12-23`)
Uncommitted modifications on top of Git HEAD `980aee3`:
- **Live Vercel sync hardening (prior pass):** `App.tsx`, `SERVER_INTEGRATION_SWITCH.md`, `__tests__/App.test.tsx`, `__tests__/paramedicAccessAndOutbox.test.tsx`, `android/app/src/main/res/xml/network_security_config.xml`, `src/screens/ParamedicAccessScreen.tsx`, `src/screens/ProfileScreen.tsx`, `src/sync/hospitalClient.ts`, `src/sync/hospitalConfig.ts`, `src/sync/paramedicAccess.ts`.
- **Dosage & route extraction/propagation fix (latest pass):**
  - `field-to-record-android-main/src/data/med_lexicon.json` & `android/app/src/main/assets/medasr/med_lexicon.json`
  - `field-to-record-android-main/src/types.ts`
  - `field-to-record-android-main/src/api.ts`
  - `field-to-record-android-main/src/offlineExtraction.ts`
  - `field-to-record-android-main/src/screens/NoteScreen.tsx`
  - `field-to-record-android-main/__tests__/offlineAndPdf.test.ts`
  - `field-to-record-android-main/__tests__/dosageAndRoute.test.tsx` (untracked new file)
  - `json-to-pdf-updated/pdfexport/src/main/java/com/fieldtorecord/pdfexport/mapper/JsonToPdfMapper.kt`
  - `json-to-pdf-updated/pdfexport/src/test/java/com/fieldtorecord/pdfexport/JsonToPdfMapperTest.kt`
- **Other working-tree items:** `prompt.txt` (modified), `field-to-record-android-main/third_party/` (untracked), plus this update to `README.md` and `PROJECT_CONTEXT.md`.

---

## 2. End-to-End Architecture

```mermaid
flowchart TD
  MIC["AudioRecord (16 kHz Mono PCM16 WAV)\nPdfExportModule.startLiveAudioCapture()"] --> DEN["MedAsrDenoiser (Pure Kotlin, 0 MB ML)\nHPF + 512-pt FFT Spectral Gate + Siren Gate"]
  DEN --> VAD["SileroVadSegmenter (silero_vad.onnx, 2.10 MB)\nSpeech Chunking"]
  VAD --> ASR["On-Device ASR\n- MedASR INT8 ONNX (101.60 MB, Hotword CTC)\n- Whisper small.en Q5_1 (181.29 MB, :whisperlib)\n- TwoPassEnsembleHelper (Whisper + MedASR verify)"]
  ASR --> ITN["Clinical ITN + medicalTermCorrector.ts\n(LASA-Safe Flagged Suggestions)"]
  ITN --> NLP["offlineExtraction.ts + med_lexicon.json\nNormalized Dosage, Standardized Route, Combos,\nHome Meds, Vitals, Allergies, SAMPLE/MIST"]
  NLP --> LED["localLedger.ts (SHA-256 Hash Chain v2)\n+ #v2 Append-Only Amendments"]
  LED --> KS["secureStorage.ts -> SecureKeystoreCrypto.kt\nAES-256-GCM (CNENC1:, StrongBox / TEE)"]
  LED --> FAN["jsonPipeline.ts: dispatchGeneratedJson()\n(Stable Root Encounter ID)"]
  FAN --> PDF["json-to-pdf-updated/:pdfexport\n14-Section Native PDF\n(Medicine | Dosage | Route | Time)"]
  FAN --> EXP["Offline QR (CNZ1:) / FHIR R4 / JSON / TXT"]
  FAN --> OUT["syncOutbox.ts (Persistent Outbox)\nIdempotency-Key + Exponential Backoff"]
  OUT -->|"HTTPS (20 s timeout)\nPOST /api/v1/records/ingest"| SRV["Vercel Hospital Portal\ncortex-nova-hospital-portal-mu.vercel.app"]
```

---

## 3. Repository Directory Structure (Verified `2026-12-23`)

```text
Coders Nova/
├── .gitattributes
├── .gitignore
├── ARCHITECTURE.md                         # Historical architecture baseline (2026-12-20)
├── BENCHMARKS.md                           # Historical APK/CPU benchmarks (2026-12-20, pre-Whisper/sync)
├── implementation_plan.md                  # Historical milestone plan (2026-12-20)
├── PROJECT_CONTEXT.md                      # This AI-agent technical reference
├── README.md                               # Root project overview & quick start
├── SESSION_TRACKER.md                      # Local notification session tracker (2026-12-21)
├── prompt.txt                              # Active task prompt file
│
├── field-to-record-android-main/           # PRIMARY: React Native 0.88.2 Android app ("Cortex Nova")
│   ├── App.tsx                             # 809 LOC: Onboarding/approval gate, MainTabs shell, sync & offline reminder loops
│   ├── SERVER_INTEGRATION_SWITCH.md        # Live Vercel API configuration & WorkManager hookup guide
│   ├── README.md                           # Older app README (stale in places — see §10.1)
│   ├── package.json                        # RN 0.88.2, React 19.3.0, TS 6.0.3, Jest 29.6.3, ESLint 8.19.0
│   ├── __tests__/                          # 6 Jest suites (40 tests total)
│   │   ├── App.test.tsx
│   │   ├── dosageAndRoute.test.tsx         # New: 9 required phrases + edge cases + UI/PDF/ingest propagation
│   │   ├── medicalTermCorrector.test.ts
│   │   ├── offlineAndPdf.test.ts
│   │   ├── paramedicAccessAndOutbox.test.tsx
│   │   └── standalone.test.ts
│   ├── src/                                # 36 files
│   │   ├── api.ts (164)                    # Local extraction facade (title includes dose + route, propagates homeMedications)
│   │   ├── jsonPipeline.ts (61)            # Single fan-out point: History/PDF + syncOutbox under stable root ID
│   │   ├── localLedger.ts (250)            # Encrypted SHA-256 v2 append-only ledger & #v2 amendments
│   │   ├── medicalTermCorrector.ts (962)   # LASA-safe post-ASR suggestion engine
│   │   ├── offlineExtraction.ts (1,768)    # Deterministic clinical NLP + dosage/route/homeMed extraction
│   │   ├── serverQueue.ts (447)            # Server queue helpers (decoupled from auth/paramedicAccess)
│   │   ├── storage.ts (436)                # Split encrypted AsyncStorage index/payloads + prefs
│   │   ├── theme.ts (22)                   # Matte dark palette tokens
│   │   ├── types.ts (208)                  # ClinicalNote, HomeMedicationEntry, NoteEntry, nav types
│   │   ├── data/med_lexicon.json (164)     # 11,147 B, 47 single brands, 5 combos, 10 safety rules, 24 phonetic phrases
│   │   ├── native/PdfExport.ts (577)       # Typed JS bridge for PdfExportModule
│   │   ├── components/
│   │   │   ├── BottomNavBar.tsx (147)
│   │   │   ├── Button.tsx (82)
│   │   │   ├── Card.tsx (18)
│   │   │   ├── ErrorState.tsx (33)
│   │   │   ├── QrCodeMatrix.tsx (67)
│   │   │   ├── StatusBadge.tsx (34)
│   │   │   └── TopStatusHeader.tsx (140)
│   │   ├── screens/
│   │   │   ├── HistoryScreen.tsx (636)
│   │   │   ├── NoteScreen.tsx (1,300)
│   │   │   ├── ParamedicAccessScreen.tsx (750) # Passwordless 3-field signup, status polling, Advanced server URL
│   │   │   ├── PdfScreen.tsx (423)
│   │   │   ├── ProfileScreen.tsx (493)
│   │   │   ├── RecordScreen.tsx (608)
│   │   │   ├── ServerQueueScreen.tsx (508)
│   │   │   └── TranscriptScreen.tsx (775)
│   │   ├── sync/
│   │   │   ├── hospitalClient.ts (525)     # LiveHospitalClient (20 s timeout, Vercel /api/v1 endpoints)
│   │   │   ├── hospitalConfig.ts (92)      # SYNC_MODE = 'live', DEFAULT_SERVER_API_BASE_URL, normalization
│   │   │   ├── paramedicAccess.ts (353)    # Passwordless approval state, polling, revocation check
│   │   │   └── syncOutbox.ts (667)         # Persistent outbox, backoff, lease recovery, runBackgroundSyncFlush
│   │   └── utils/
│   │       ├── fhirExport.ts (171)
│   │       ├── offlineReminder.ts (51)     # OFFLINE_REMINDER_CUTOFF_MS = 3 * 60 * 60_000 (3 hrs)
│   │       ├── pdfPayload.ts (97)          # Spreads ...note cleanly into :pdfexport JSON
│   │       ├── qrCode.ts (445)
│   │       ├── secureStorage.ts (30)
│   │       └── sha256.ts (139)
│   └── android/
│       ├── settings.gradle                 # Includes :app, :whisperlib, :pdfexport (../../json-to-pdf-updated/pdfexport)
│       └── app/
│           ├── build.gradle                # noCompress [onnx, bin], syncMedLexiconAsset, downloadWhisperModel, ABI splits
│           └── src/
│               ├── main/
│               │   ├── AndroidManifest.xml # RECORD_AUDIO, INTERNET, ACCESS_NETWORK_STATE, POST_NOTIFICATIONS; cleartext=false
│               │   ├── assets/
│               │   │   ├── licenses/       # APACHE-2.0, HAI-DEF Terms & Policy, NOTICE, ONNX-RUNTIME-MIT, THIRD_PARTY, WHISPER-MIT
│               │   │   ├── medasr/         # medasr_int8.onnx, medasr_vocab.json, med_lexicon.json, mel_filters.json
│               │   │   └── vad/            # silero_vad.onnx (2,204,103 B)
│               │   ├── java/com/fieldtorecord/
│               │   │   ├── MainActivity.kt (34)
│               │   │   ├── MainApplication.kt (28)
│               │   │   └── pdf/
│               │   │       ├── MedAsrDecoder.kt (1,833)
│               │   │       ├── MedAsrDenoiser.kt (359)
│               │   │       ├── OfflineNotificationHelper.kt (103)
│               │   │       ├── PdfExportModule.kt (2,414) # 39 @ReactMethods
│               │   │       ├── PdfExportPackage.kt (16)
│               │   │       ├── SecureKeystoreCrypto.kt (137)
│               │   │       ├── SileroVadSegmenter.kt (313)
│               │   │       └── TwoPassEnsembleHelper.kt (61)
│               │   └── res/xml/network_security_config.xml # System <trust-anchors>; cleartext only 10.0.2.2/127.0.0.1/localhost
│               └── release/AndroidManifest.xml # Strips ACCESS_WIFI_STATE only (keeps INTERNET & ACCESS_NETWORK_STATE)
│
├── json-to-pdf-updated/                    # Native Kotlin :pdfexport + standalone Python ReportLab engine
│   ├── README.md
│   ├── __init__.py · clinical_note_schema.py · pdf_generator.py · requirements.txt · sample_note.json · test_pdf_generator.py
│   └── pdfexport/src/
│       ├── main/AndroidManifest.xml
│       ├── main/java/com/fieldtorecord/pdfexport/
│       │   ├── engine/{NativePdfRenderer.kt,PdfConfig.kt}
│       │   ├── io/{PdfExportManager.kt,PdfFileWriter.kt}
│       │   ├── mapper/JsonToPdfMapper.kt   # 14-section mapping; 4-col Medicine | Dosage | Route | Time table
│       │   └── model/{PdfBlock.kt,PdfDocumentInput.kt}
│       ├── test/java/com/fieldtorecord/pdfexport/JsonToPdfMapperTest.kt  # 7 JVM tests
│       └── androidTest/java/com/fieldtorecord/pdfexport/PdfExportInstrumentedTest.kt
│
├── shared/
│   └── med_lexicon.json                    # 10,855 B, 45 single brands (slightly behind Android copy — see §10.1)
│
├── scripts/
│   └── build_release_apk.ps1               # Offline release APK helper script (see §8.2 caveat)
│
└── archive/                                # ARCHIVED — NOT used by Android app
    ├── edge_server/
    ├── Field-to-Record-main/
    ├── speech-to-text-engine-main/
    ├── start_backend.ps1
    └── start_backend.sh
```

*(Ignored / transient directories: `.cxx/`, `.venv/`, `.pytest_cache/`, `node_modules/`, `build/`.)*

---

## 4. Bundled Models & Assets (Verified `2026-12-23`)

| Asset | Exact Size | Notes / Source |
| --- | ---: | --- |
| `assets/medasr/medasr_int8.onnx` | `106,530,816 B` (`101.60 MB`) | INT8 ONNX (`input_features` `[1,T,128]` + bool `attention_mask`); ONNX Runtime Android `1.32.0` |
| `assets/medasr/medasr_vocab.json` | `5,142 B` | 512 SentencePiece/CTC tokens |
| `assets/medasr/mel_filters.json` | `172,104 B` | 257×128 mel filterbank matrix |
| `assets/medasr/med_lexicon.json` | `11,147 B` | Synced from `src/data/med_lexicon.json` by Gradle `syncMedLexiconAsset` |
| `assets/vad/silero_vad.onnx` | `2,204,103 B` (`2.10 MB`) | Silero VAD v5, used by `SileroVadSegmenter.kt` |
| `build/generated/whisperAssets/whisper/ggml-small.en-q5_1.bin` | `190,098,681 B` (`181.29 MB`) | Downloaded & verified by Gradle `downloadWhisperModel` (`SHA-256: bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30`) |
| `assets/licenses/APACHE-2.0.txt` | `11,358 B` | Apache 2.0 |
| `assets/licenses/HAI-DEF-PROHIBITED-USE-POLICY.html` | `75,207 B` | Google HAI-DEF policy |
| `assets/licenses/HAI-DEF-TERMS.html` | `84,730 B` | Google HAI-DEF terms |
| `assets/licenses/NOTICE.txt` | `805 B` | Attribution notice |
| `assets/licenses/ONNX-RUNTIME-MIT.txt` | `1,073 B` | ONNX Runtime MIT license |
| `assets/licenses/THIRD_PARTY_NOTICES.txt` | `1,245 B` | Third-party notices |
| `assets/licenses/WHISPER-MIT.txt` | `1,084 B` | Whisper MIT license |

### Two-Pass Ensemble Helper (`TwoPassEnsembleHelper.kt`)
Pure-Kotlin trigger & merge logic (zero Android deps):
- `shouldVerifyChunkWithMedAsr(whisperText, chunkSamples, sampleRate=16000)` returns `true` when Whisper produces `< 3` chars on a speech chunk `>= 0.8 s`, or when the chunk matches high-risk clinical regexes (units/doses, vitals/routes like `bp|hr|rr|spo2|o2|gcs|iv|im|io|po|sl|txa|rosc|cpr`, or critical meds).
- `mergeChunkTranscript(whisperText, medAsrText)` prefers MedASR if Whisper is blank or lacks clinical matches while MedASR has them; otherwise keeps Whisper primary and exposes both as alternatives.

---

## 5. Key Subsystems & Recent Changes

### 5.1 Dosage & Route Extraction and Propagation (`2026-12-23`)
Every layer now carries consistent dosage and route data:
- **`med_lexicon.json` (`src/data/` & `assets/medasr/`):** Added `eltroxin` and `thyronorm` (`levothyroxine`) to `single_brands` (note: `eltroxin` also lists `"thyronorm"` in `aliases`). Total: `47` single brands, `5` combo brands, `10` safety rules, `24` phonetic brand phrases.
- **`src/offlineExtraction.ts`:**
  - Normalizes dotted routes (`I.V.`, `P.O.`, `I.M.`, `S.L.`, `S.C.`, `I.O.`, `I.N.`), `grams` → `g`, and standalone `liters` → `L` **before** sentence splitting so periods inside abbreviations do not split route from drug.
  - `BRAND_STRENGTH_PATTERN` allows single-digit bare strengths (e.g., `"Sorbitrate 5"` → `5 mg`).
  - Expanded `ROUTE_PATTERN` (before or after drug) for `by mouth`, `under the tongue`, `intra venous`, `intra muscular`, `sub lingual`, `via nebulizer`/`neb`/`nebuliser`, `inhaler`/`puff(s)`, `nasal spray`, `sub-q`/`sub q`, `p o`/`i v`/`i m`/`s l`, `topically`/`rectally`.
  - Standardized `normalizeRoute` labels: `PO`, `IV`, `IM`, `IO`, `SC`, `ID`, `IN`, `SL`, `Nebulized`, `Inhaled`, `PR`, `Topical`, `Buccal`, `Transdermal`, `NG`, `OG`, `ETT` (or `UNSPECIFIED`). Mapped back to canonical words via `ROUTE_CANONICAL_ALIASES` inside `checkMedicationSafety`.
  - Added `FREQUENCY_PATTERN` / `extractFrequency` and `HOME_MED` status + structured `homeMedications`.
  - Combination expansion (`Augmentin 625`, `Duolin`) inherits `route` and `effectiveTime` on every split row.
  - Oxygen delivery routes (`Face Mask`, `Nasal Cannula`, `Non-Rebreather Mask`) work without a leading verb (`"Oxygen 4 liters per minute via face mask"`), while duplicate nebulizer/mask procedure rows are suppressed.
  - Populates top-level `dose`, `unit`, `route`, `frequency`, `timing` alongside `dosage: { value, unit, route }`.
- **`src/types.ts` & `src/api.ts`:** Added `HomeMedicationEntry`, `ClinicalNote.homeMedications?`, and optional top-level `dose`, `unit`, `route`, `frequency`, `timing` on `MedicationAdministration`; updated `buildLocalNote` titles to include formatted dose and route (omitting `UNSPECIFIED`).
- **`src/screens/NoteScreen.tsx`:** Renders `DOSE`, `ROUTE`, and `FREQ` cleanly, displays structured `homeMedications`, and syncs top-level fields on edits without uppercasing `Nebulized`.
- **`json-to-pdf-updated/.../JsonToPdfMapper.kt`:** Renders Medications table as 4 columns **`Medicine | Dosage | Route | Time`** (`MEDS_COL_WIDTHS_IN = listOf(2.4f, 1.5f, 1.4f, 2.0f)`), adds fallbacks to top-level `dose`/`unit`/`route`/`timing`/`frequency`, displays spoken brand as `drug (spoken)`, and prints `—` instead of `N/A / UNSPECIFIED`.
- **Pass-through verified:** `src/utils/pdfPayload.ts` spreads `...note`; `LiveHospitalClient.ingestRecord` sends the JSON body verbatim.

Sample serialized `MedicationAdministration` for `"Dolo 650 orally 15 minutes ago"`:
```json
{
  "resource": "MedicationAdministration",
  "drug": "paracetamol",
  "brandName": "Dolo",
  "spokenPhrase": "Dolo 650",
  "normalizationType": "BRAND_TO_GENERIC",
  "dosage": { "value": 650, "unit": "mg", "route": "PO" },
  "dose": "650 mg",
  "unit": "mg",
  "route": "PO",
  "frequency": null,
  "timing": "15 minutes ago (~02:49)",
  "status": "NEEDS_REVIEW",
  "reason": null,
  "effectiveTime": "15 minutes ago (~02:49)",
  "reviewStatus": "PENDING",
  "warnings": []
}
```

### 5.2 Live Hospital Portal Sync (`src/sync/` + `App.tsx`)
- **`src/sync/hospitalConfig.ts`:** `SYNC_MODE = 'live'`, `DEFAULT_SERVER_API_BASE_URL = 'https://cortex-nova-hospital-portal-mu.vercel.app/api/v1'`, URL normalization (`EMULATOR_API_BASE_URL = 'http://10.0.2.2:8000/api/v1'`, `USB_API_BASE_URL = 'http://127.0.0.1:8000/api/v1'`), AsyncStorage key `hospital-api-base-url-v1`.
- **Live endpoints:** `POST /paramedics/signup` (`name`, `email`, `hospital`, `device_id`), `POST /paramedics/status` (`request_id`, `claim_secret`), `GET /paramedics/me` (Bearer token), `POST /records/ingest` (Bearer token + `Idempotency-Key`; `201`, `200`, `401/403`, `409` `#vN` amendment, `422`, `429`/`5xx`/timeout backoff).
- **Fan-out (`src/jsonPipeline.ts`):** `dispatchGeneratedJson()` writes History/PDF and calls `enqueueOutboxNote()` using the same stable root encounter ID.
- **Offline reminder (`src/utils/offlineReminder.ts` + `App.tsx`):** `OFFLINE_REMINDER_CUTOFF_MS = 3 * 60 * 60_000` (3 hours offline) with `LAST_ONLINE_STORAGE_KEY = 'last-online-at-v1'`, only fires when `isOnline === false` and `unsentCount > 0`, cancels on reconnect or empty queue.
- **Note on `App.tsx`:** Uses `ParamedicAccessScreen` when unapproved/revoked (or when reviewing access overlay); `MainTabsScreen` renders `Record`, `History`, `Profile`, monitors network status (`getNetworkStatus` every `3s` + listener), schedules a wake-up timer for earliest backoff `nextRetryAt`, and verifies access on foreground/Profile open.

### 5.3 Native Bridge (`PdfExportModule.kt`, 39 `@ReactMethod`s)
- **Events/lifecycle:** `addListener`, `removeListeners`
- **Audio capture/storage:** `startLiveAudioCapture`, `startLiveAudioCaptureWithSource`, `pauseLiveAudioCapture`, `resumeLiveAudioCapture`, `stopLiveAudioCapture`, `persistAudioFile`, `deleteLocalFile`, `getLocalStorageStats`
- **ASR & engine management:** `transcribeMedicalAudio`, `transcribeMedicalAudioDetailed`, `transcribeMedicalAudioDetailedWithOptions`, `transcribeMedicalAudioWithEngine`, `cancelMedicalTranscription`, `getAsrEngineStatus`, `importWhisperModel`, `removeWhisperModel`
- **PDF export/actions:** `exportToDownloads`, `exportToDownloadsWithConfig`, `exportToCache`, `exportToCacheWithConfig`, `openPdf`, `sharePdf`, `shareTextContent`, `printPdf`
- **Crypto/security/QR/licenses:** `encryptSensitiveText`, `decryptSensitiveText`, `getSecurityPosture`, `confirmDeviceCredential`, `compressQrPayload`, `decompressQrPayload`, `listBundledLicenses`, `getBundledLicenseText`
- **Network & local notifications:** `getNetworkStatus`, `startNetworkMonitoring`, `stopNetworkMonitoring`, `showOfflineNotification`, `cancelOfflineNotification`

### 5.4 Android Manifests, Network Security & Gradle
- `android/settings.gradle`: `:app`, `:whisperlib`, `:pdfexport` → `../../json-to-pdf-updated/pdfexport`.
- `android/app/build.gradle`: `debuggableVariants = []`, `noCompress += ["onnx", "bin"]`, `minifyEnabled = true` & `shrinkResources = true` on `release`, `preBuild` depends on `syncMedLexiconAsset` and `downloadWhisperModel`, optional `splits.abi` via `-PenableAbiSplits`, production signing via `keystore.properties` / `KEYSTORE_*` env vars or `-PallowDebugSign` fallback.
- `android/app/src/main/AndroidManifest.xml`: `RECORD_AUDIO`, `INTERNET`, `ACCESS_NETWORK_STATE`, `POST_NOTIFICATIONS`; `allowBackup="false"`, `usesCleartextTraffic="false"`, `networkSecurityConfig="@xml/network_security_config"`.
- `android/app/src/release/AndroidManifest.xml`: Removes `ACCESS_WIFI_STATE` only (preserves `INTERNET` and `ACCESS_NETWORK_STATE`).
- `android/app/src/main/res/xml/network_security_config.xml`: Base `cleartextTrafficPermitted="false"` with explicit system `<trust-anchors>`; cleartext enabled only for `10.0.2.2`, `127.0.0.1`, `localhost`.

---

## 6. Lexicon Checksums & Parity

| Path | Size | SHA-256 | Counts (`v1.0.0`) |
| --- | ---: | --- | --- |
| `field-to-record-android-main/src/data/med_lexicon.json` | `11,147 B` | `8A207E469FADE02759CA4A0C15F6F710D958B6D2413EAE609E23B0B12A09D677` | `47` single, `5` combo, `10` safety, `24` phonetic |
| `field-to-record-android-main/android/app/src/main/assets/medasr/med_lexicon.json` | `11,147 B` | `8A207E469FADE02759CA4A0C15F6F710D958B6D2413EAE609E23B0B12A09D677` | Identical to `src/data/` |
| `shared/med_lexicon.json` | `10,855 B` | `332005059764775A396E0E7E8D828356F8030B7C42D6A0523D151E2A64DF334D` | `45` single, `5` combo, `10` safety, `24` phonetic (missing latest 2 Android entries) |

---

## 7. Cryptographic & Sync Contracts

- **Hash Chain v2 (`localLedger.ts`):** `block_hash = sha256(canonical_json(["v2", encounter_id, timestamp, unit, clinician, title, transcript, payload_hash, previous_hash]))` (`GENESIS_HASH = "0" * 64`).
- **Encrypted Storage (`SecureKeystoreCrypto.kt` ↔ `secureStorage.ts`):** `CNENC1:<ivB64>:<ciphertext+tagB64>` (`AES/GCM/NoPadding`, 256-bit key, StrongBox/TEE).
- **Compressed QR (`SecureKeystoreCrypto.kt` ↔ `PdfScreen.tsx`):** `CNZ1:<deflateB64>`. *(Note: `QrCodeEncoder.kt` inside `json-to-pdf-updated/pdfexport/` was removed in commit `1f85e3e`; RN QR matrix rendering uses `src/utils/qrCode.ts` + `QrCodeMatrix.tsx`.)*
- **Live Server Contract:** Documented in [field-to-record-android-main/SERVER_INTEGRATION_SWITCH.md](field-to-record-android-main/SERVER_INTEGRATION_SWITCH.md).

---

## 8. Verified Tests & Build Commands (`2026-12-23`)

### 8.1 Latest Results
- **`npx tsc --noEmit`** (`field-to-record-android-main/`): exit `0`
- **`npm run lint`**: exit `0` (`0` errors, `0` warnings)
- **`npm test`**: **6/6 test suites, 40/40 tests passed** (`Time: 14.021 s`):
  - `medicalTermCorrector.test.ts`
  - `paramedicAccessAndOutbox.test.tsx`
  - `offlineAndPdf.test.ts`
  - `standalone.test.ts`
  - `dosageAndRoute.test.tsx`
  - `App.test.tsx`
- **`:pdfexport:testDebugUnitTest`**: `TEST-com.fieldtorecord.pdfexport.JsonToPdfMapperTest.xml` — **`tests="7" skipped="0" failures="0" errors="0" time="0.946"`**
- **`:app:assembleRelease`**: **`BUILD SUCCESSFUL in 5m 57s`** (`375 actionable tasks: 36 executed, 339 up-to-date`, `GRADLE_EXIT=0`)

### 8.2 Key Commands (PowerShell)
```powershell
# JS / TS / ESLint / Jest
cd field-to-record-android-main
npx tsc --noEmit
npm run lint
npm test -- --watchAll=false

# Gradle :pdfexport tests + standalone arm64-v8a release APK
cd android
.\gradlew.bat :pdfexport:testDebugUnitTest :app:assembleRelease -PenableAbiSplits -PreactNativeArchitectures=arm64-v8a -PallowDebugSign "-Dorg.gradle.jvmargs=-Xmx4096m -XX:MaxMetaspaceSize=1024m"

# Install release APK on device
adb install -r app\build\outputs\apk\release\app-arm64-v8a-release.apk
adb shell am start -n com.fieldtorecord/.MainActivity
```

> **Windows Gradle note:** Use `-Dorg.gradle.jvmargs=-Xmx4096m -XX:MaxMetaspaceSize=1024m` to avoid `OutOfMemoryError` during release packaging (`ApkFlinger`). Run `scripts/build_release_apk.ps1 -AllowDebugSign` only after `ggml-small.en-q5_1.bin` is already cached in `build/generated/whisperAssets/` because the script passes `--offline`.

---

## 9. Latest Standalone Release APK (`2026-12-23`)

- **Sole `.apk` in workspace (`APK_COUNT=1`):** `field-to-record-android-main/android/app/build/outputs/apk/release/app-arm64-v8a-release.apk`
- **Size:** `359,203,441 B` (**`342.56 MB`**)
- **Modified:** `2026-12-23 03:02:52`
- **SHA-256:** `E9624C81178AF560189688F77949A4FC31691DB7097D98378CA2DFBCC2F60830`
- **Signing:** `-PallowDebugSign` (local sideload keystore; no production keystore configured).

---

## 10. Known Drift, Gotchas & Open Gaps

### 10.1 Known Drift & Stale Documentation
- **`shared/med_lexicon.json` vs Android copy:** `shared/med_lexicon.json` (`10,855 B`, `45` single brands) lags `field-to-record-android-main/src/data/med_lexicon.json` (`11,147 B`, `47` single brands — adds `eltroxin` and `thyronorm`). Android's asset copy is automatically synced from `src/data/` by Gradle.
- **Stale docs in repo:**
  - `field-to-record-android-main/README.md` still references Vosk, `.mp4` AAC recording, optional edge server, and re-prompting terms before each MedASR run.
  - `ARCHITECTURE.md`, `BENCHMARKS.md`, and `implementation_plan.md` reflect the `2026-12-20` baseline (zero-network `156.46 MB` APK, `json_to_pdf/`, pre-Whisper/Silero/sync).
  - `SESSION_TRACKER.md` (`2026-12-21`) cites a `60_000 ms` testing threshold in `TopStatusHeader.tsx`; the current code uses `OFFLINE_REMINDER_CUTOFF_MS = 3 * 60 * 60_000` (**3 hours**) in `src/utils/offlineReminder.ts` driven from `App.tsx`.
- **Minor lexicon duplicate:** `eltroxin` lists `"thyronorm"` in `aliases` while `thyronorm` also has its own row (harmless; both map to `levothyroxine`).

### 10.2 Open Engineering Gaps / Notes
- **Production release signing:** No `keystore.properties` / `KEYSTORE_*` env vars configured yet (`-PallowDebugSign` used).
- **Audio/pref encryption:** `notes-index-v3`, `note-payload-v3:<id>`, and `local-ledger-blocks-v1` are encrypted with `CNENC1:`; clinician profile, terms flag, history lock toggle, and saved WAVs under `filesDir/audio/` remain unencrypted.
- **Background sync trigger:** Sync currently runs on foreground, connectivity change, manual tap, and backoff wake-up timer; optional `WorkManager` headless registration for `runBackgroundSyncFlush()` is documented in `SERVER_INTEGRATION_SWITCH.md`.
- **Standalone Python PDF converter:** `json-to-pdf-updated/pdf_generator.py` was left untouched; hospital portal rendering runs in its own deployed repo.
- **iOS:** Default RN boilerplate only (no native ASR/VAD/PDF/crypto modules).

---

## 11. Recent Git History (Last 15 Commits)

```text
980aee3 feat: implement new passwordless Sign Up and Approval flow UI
1f85e3e Remove QR Code Encoder and JSON to PDF Mapper implementations along with associated model classes and tests
0e86b39 feat: add Two-Pass Ensemble helper for clinical term verification and merging transcripts
6b32b1a feat: bundle Whisper model during APK builds
af0516a feat: implement offline notification system with reminders and UI updates
cd0cf21 feat: add offline push/local notification feature and server queue management
9343617 Merge branch 'main' of https://github.com/akul-sairam/Coders-Nova
2623f4d feat: Enhance voice recognition settings and ASR engine management
ec1d075 fix: Fix typed notes keyboard/scrolling, audio retention, and transcript back modal
8de5b86 feat: Revise README for clarity and structure; enhance descriptions of system components and functionalities
aecab09 Remove demo audio files and associated scripts; update implementation plan to reflect changes
7121be4 feat: Remove demo functionality and related assets; update app notices for clarity
8a7883e feat: Add QR code encoding functionality and secure storage utilities
35ddf7b feat: enhance audio processing and transcription normalization
f6c6b35 feat: Introduce local seal functionality and enhance patient data handling
```
