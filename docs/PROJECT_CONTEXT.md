# Cortex Nova — Complete Technical Reference & Documentation Source (`PROJECT_CONTEXT.md`)

> **Purpose:** Authoritative, verified, single-file technical reference for **Cortex Nova** (internal React Native / Android identifier `FieldToRecord` / `com.fieldtorecord`). Use this document directly to generate official product documentation, user/operator manuals, architecture whitepapers, security reviews, API integration guides, and AI coding-agent context.
>
> **Snapshot date:** `2026-12-23` · **Base commit:** `627169d` (`feat: Implement dosage and route extraction for medications`) + post-refactor feature-first working tree · **Legacy backend Git tag:** `legacy-python-backend` (`627169d`)
>
> **Verification rule:** Every file path, line count, byte size, SHA-256 hash, constant, manifest permission, storage key, native bridge method, API endpoint, test result, and APK metric in this document was verified directly against disk artifacts and source files on `2026-12-23` unless explicitly marked as historical (`2026-12-20`).

---

## Table of Contents

1. [Product Overview & Design Principles](#1-product-overview--design-principles)
2. [Do-Not-Break Architectural Invariants](#2-do-not-break-architectural-invariants)
3. [System Architecture & Data Flows](#3-system-architecture--data-flows)
4. [Repository Structure & Complete File Inventory](#4-repository-structure--complete-file-inventory)
5. [Application Screens, Navigation & UI Design System](#5-application-screens-navigation--ui-design-system)
6. [Audio Capture, DSP Denoising, Silero VAD & On-Device ASR](#6-audio-capture-dsp-denoising-silero-vad--on-device-asr)
7. [Bundled Models, Assets & Licenses (Verified Checksums)](#7-bundled-models-assets--licenses-verified-checksums)
8. [Clinical NLP, Medical Term Correction & Safety Engine](#8-clinical-nlp-medical-term-correction--safety-engine)
9. [Security, Encryption, Ledger Integrity & Privacy Architecture](#9-security-encryption-ledger-integrity--privacy-architecture)
10. [Data Schema & Complete Persistence Key Inventory](#10-data-schema--complete-persistence-key-inventory)
11. [Handover Export: 14-Section Native PDF, Offline QR & FHIR R4](#11-handover-export-14-section-native-pdf-offline-qr--fhir-r4)
12. [Hospital Portal Sync, Paramedic Onboarding & Offline Reminders](#12-hospital-portal-sync-paramedic-onboarding--offline-reminders)
13. [Android Native Bridge Reference (`PdfExportModule.kt` — 39 Methods)](#13-android-native-bridge-reference-pdfexportmodulekt--39-methods)
14. [Android Build System, Manifests, Dependencies & Signing](#14-android-build-system-manifests-dependencies--signing)
15. [Verification, Testing & Release APK Metrics](#15-verification-testing--release-apk-metrics)
16. [Documentation Index & Legacy Reference Artifacts](#16-documentation-index--legacy-reference-artifacts)
17. [Known Limitations, Operational Notes & Roadmap Gaps](#17-known-limitations-operational-notes--roadmap-gaps)
18. [Safety Disclaimer & Licensing Summary](#18-safety-disclaimer--licensing-summary)

---

## 1. Product Overview & Design Principles

**Cortex Nova** is an **offline-first emergency clinical voice-to-handover Android application** with **authenticated store-and-forward HTTPS sync** to a deployed companion Hospital Portal (`https://cortex-nova-hospital-portal-mu.vercel.app/api/v1`).

Designed for ambulances, tunnels, basements, rural responses, and disaster zones where connectivity drops frequently, the app guarantees:

- **100% offline clinical capture and handoff:** Recording, pure-Kotlin denoising/siren suppression, Silero VAD v5 speech segmentation, on-device speech recognition (**Whisper `small.en` Q5_1**, **MedASR Conformer CTC INT8**, or **Two-Pass Ensemble**), deterministic clinical extraction, safety checks, AES-256-GCM encryption, SHA-256 v2 hash-chain sealing, PDF generation, offline QR encoding, FHIR R4 export, JSON/TXT export, and printing all execute locally with zero cloud ASR or cloud LLM dependency.
- **Zero-trust, idempotent hospital sync:** Structured `ClinicalNote` JSON bundles are enqueued in a persistent encrypted outbox under a stable root encounter ID and delivered over system-trusted HTTPS whenever connectivity returns using `Bearer` auth and deterministic `Idempotency-Key` headers.
- **Deterministic safety over probabilistic generation:** Medication names, brand-to-generic normalization, combination expansion, dosages, routes, vitals, 10× dose checks, and cross-class allergy–medication conflicts are extracted purely via auditable TypeScript rules and `med_lexicon.json` (`0 MB` generative LLM). Ambiguous Look-Alike/Sound-Alike (LASA) medications and acoustic alternatives are **never auto-applied**.
- **Tamper-evident clinical auditability:** Every sealed record and append-only amendment (`#v2`, `#v3`, …) is chained using canonical JSON SHA-256 v2 hashing matching the companion server ledger format. Genesis-to-tip verification runs before every PDF export.
- **Prototype status:** Cortex Nova is an educational/demo prototype, **not** a certified medical device. Clinicians must manually review every field before clinical use.

### Companion Repository Boundary
- **Mobile app repository (`cortex-nova/` — local folder `Coders Nova/`):** This repository. Contains the React Native `0.88.2` app, Android modules (`:app`, `:whisperlib`, `:pdfexport`), Jest/JVM tests, Python PDF reference converter (`tools/pdf-reference/`), scripts, and docs.
- **Hospital Portal repository (`cortex-nova-hospital-portal/` — separate repo):** Deployed independently on Vercel. Zero cross-repo file imports exist; the only references inside app source are the HTTPS base URL in `src/core/config/hospitalConfig.ts` and test assertions in `__tests__/paramedicAccessAndOutbox.test.tsx`.
- **Legacy Python backend (`legacy-python-backend` Git tag):** The earlier local Python FastAPI/SQLite/NLP/faster-whisper reference stack (`archive/`) was removed from the active working tree and preserved under annotated Git tag `legacy-python-backend` pointing to commit `627169d`.

---

## 2. Do-Not-Break Architectural Invariants

Anyone extending Cortex Nova (human or AI agent) must preserve these invariants:

1. **Offline-first + live HTTPS coexistence:** Keep `INTERNET` and `ACCESS_NETWORK_STATE` declared in `android/app/src/main/AndroidManifest.xml` and retained in `android/app/src/release/AndroidManifest.xml` (only `ACCESS_WIFI_STATE` is stripped in release). Keep `android:usesCleartextTraffic="false"` and system `<trust-anchors>` in `android/app/src/main/res/xml/network_security_config.xml` (cleartext limited strictly to `10.0.2.2`, `127.0.0.1`, `localhost`).
2. **Bundled model integrity:** Keep `noCompress += ["onnx", "bin"]` in `android/app/build.gradle`, keep `medasr/medasr_int8.onnx` tracked via Git LFS in `.gitattributes`, and keep `downloadWhisperModel` SHA-256 verification intact (`bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30`).
3. **Single source of truth for `med_lexicon.json`:** Edit only `src/features/clinical-note/data/med_lexicon.json`. Gradle task `syncMedLexiconAsset` automatically copies it to `android/app/src/main/assets/medasr/med_lexicon.json` before `preBuild`. Both copies must remain byte-identical (`11,147 B`, SHA-256 `8A207E469FADE02759CA4A0C15F6F710D958B6D2413EAE609E23B0B12A09D677`).
4. **Never auto-apply LASA or fuzzy corrections:** `medicalTermCorrector.ts` suggestions, `MedAsrDecoder.kt` N-best uncertainties, and Two-Pass alternatives must remain clinician-reviewed.
5. **Dosage & route dual-field contract:** Keep both `dosage: { value, unit, route }` **and** top-level `dose`, `unit`, `route`, `frequency`, `timing` populated on `MedicationAdministration` rows (and `homeMedications` for chronic meds) so `NoteScreen`, `pdfPayload.ts`, `JsonToPdfMapper.kt`, and `POST /api/v1/records/ingest` stay aligned.
6. **Windows CMake `MAX_PATH` staging:** Preserve `buildStagingDirectory = new File(rootProject.projectDir, "../.cxx/${sub.name}")` in `android/build.gradle` and `buildStagingDirectory = file("../../.cxx")` in `android/app/build.gradle` so native CMake/prefab intermediate paths stay under `<repo>/.cxx/`.
7. **Raw audio preservation:** DSP filtering and siren gating operate purely in memory on `FloatArray` copies; persisted replay WAVs under `filesDir/audio/` stay unmodified.
8. **Canonical SHA-256 v2 hash format:** Do not alter `sha256(JSON.stringify(["v2", encounterId, timestamp, unit, clinician, title, transcript, payloadHash, previousHash]))` or `GENESIS_HASH = "0".repeat(64)`.
9. **Stable root encounter ID across fan-out:** `dispatchGeneratedJson()` in `src/core/pipeline/jsonPipeline.ts` must write History/PDF storage and enqueue `syncOutbox.ts` under the identical root encounter ID.
10. **Kotlin package identity:** Keep `applicationId "com.fieldtorecord"`, namespace `com.fieldtorecord`, `com.fieldtorecord.pdf`, `com.fieldtorecord.pdfexport`, and `com.fieldtorecord.whisper` intact so ProGuard keep rules, JNI symbol bindings (`whisper_jni.cpp`), and Android Keystore access remain unbroken.

---

## 3. System Architecture & Data Flows

### 3.1 End-to-End Runtime Pipeline

```mermaid
flowchart TD
  MIC["16 kHz Mono PCM16 Audio Capture\n(PdfExportModule / AudioRecord)"] --> RAW["Raw WAV Retention\n(filesDir/audio/*.wav — unmodified for replay)"]
  MIC --> DSP["Pure-Kotlin DSP (MedAsrDenoiser.kt)\nDC Removal + 85 Hz HPF + Siren Gate + 512-pt FFT"]
  DSP --> VAD["Silero VAD v5 (silero_vad.onnx, 2.10 MB)\nSpeech Chunking -> Close Session Immediately"]
  VAD --> ASR["Sequential Peak-RAM-Safe ASR (AUTO Mode)\nPass 1: Whisper small.en Q5_1 -> close()\nPass 2: MedASR INT8 (flagged chunks) -> close()"]
  ASR --> ITN["Clinical ITN + LASA-Safe Suggestions\n(MedAsrClinicalItn + medicalTermCorrector.ts)"]
  ITN --> NLP["Deterministic Clinical NLP (offlineExtraction.ts)\nmed_lexicon.json: Dosage, Route, Combos,\nHome Meds, Vitals, Allergies, SAMPLE/MIST"]
  NLP --> LEDGER["localLedger.ts (SHA-256 Hash Chain v2)\n+ Append-Only #v2 Amendments"]
  LEDGER --> STORE["secureStorage.ts -> SecureKeystoreCrypto.kt\nAES-256-GCM (CNENC1:, StrongBox / TEE)"]
  LEDGER --> FAN["jsonPipeline.ts: dispatchGeneratedJson()\n(Single Stable Root Encounter ID)"]
  FAN --> PDF["android/pdfexport (:pdfexport)\n14-Section Native PDF\n(Medicine | Dosage | Route | Time)"]
  FAN --> EXP["Offline QR (CNZ1:) / FHIR R4 / JSON / TXT"]
  FAN --> OUTBOX["syncOutbox.ts (Persistent Outbox)\nIdempotency-Key + Exponential Backoff"]
  OUTBOX -->|"System-trusted HTTPS (20 s timeout)\nPOST /api/v1/records/ingest"| PORTAL["Live Vercel Hospital Portal"]
```

### 3.2 Feature-First Dependency Direction

```mermaid
flowchart LR
  APP["src/app/App.tsx"] --> FEAT["src/features/*\n(auth, recording, clinical-note,\nexport, history, sync, profile)"]
  APP --> SHARED["src/shared/components/*"]
  APP --> CORE["src/core/*\n(config, crypto, ledger, native,\npipeline, storage, theme, types)"]
  FEAT --> SHARED
  FEAT --> CORE
  CORE --> NATIVE["Android Native Bridge\nPdfExportModule.kt (39 @ReactMethods)"]
  NATIVE --> MODS[":whisperlib (whisper.cpp JNI)\n:pdfexport (NativePdfRenderer)\nONNX Runtime 1.32.0 (MedASR + Silero)"]
```

### 3.3 Security & Transport Layer

```mermaid
flowchart LR
  subgraph Device["Android Device (com.fieldtorecord)"]
    KS["Android Keystore\nStrongBox preferred, TEE fallback\nAlias: cortex_nova_pii_key_v1\nAES-256-GCM (128-bit tag)"]
    LED["SHA-256 Hash Chain v2\n['v2', id, ts, unit, clinician,\ntitle, transcript, payloadHash, prevHash]"]
    ENC["Encrypted AsyncStorage\nnotes-index-v3 / note-payload-v3:*\nlocal-ledger-blocks-v1 / pdf-refs-v1\nparamedic-access-state-v1 / paramedic-device-id-v1\nsync-outbox-v1 / server-queue-v1"]
    OS["OS Controls\nFLAG_SECURE (off by default;\n-PenableFlagSecure=true for prod)\nallowBackup='false' + exclude rules\nOptional KeyguardManager Lock (History)"]
  end
  subgraph Net["Transport Layer"]
    NSC["network_security_config.xml\nSystem <trust-anchors>\ncleartextTrafficPermitted='false'\n(10.0.2.2 / 127.0.0.1 / localhost dev only)"]
    AUTH["Bearer Access Token\n+ Deterministic Idempotency-Key"]
  end
  KS --> ENC
  LED --> ENC
  ENC --> NSC --> AUTH
```

### 3.4 Module Boundaries
| Layer / Module | Location | Responsibility |
| :--- | :--- | :--- |
| React Native Entry | `index.js` → `src/app/App.tsx` | Registers `FieldToRecord` component, runs onboarding/approval gate, `MainTabs` shell, network polling, sync loop, and 3-hour offline reminder loop |
| Core Infrastructure | `src/core/` | Shared config, crypto/SHA-256, v2 ledger, typed native bridge, fan-out pipeline, AsyncStorage persistence, design tokens, TypeScript domain types |
| Feature Modules | `src/features/` | Domain-sliced screens, services, NLP engines, lexicon data, and utilities (`auth`, `recording`, `clinical-note`, `export`, `history`, `sync`, `profile`) |
| Shared UI | `src/shared/components/` | Reusable night-ambulance dark UI primitives (`BottomNavBar`, `Button`, `Card`, `ErrorState`, `StatusBadge`, `TopStatusHeader`) |
| Android Host App | `android/app/` | `MainActivity`, `MainApplication`, `PdfExportModule` (`39` `@ReactMethod`s), `MedAsrDecoder`, `MedAsrDenoiser`, `SileroVadSegmenter`, `TwoPassEnsembleHelper`, `OfflineNotificationHelper`, `SecureKeystoreCrypto`, bundled ONNX models & licenses |
| Whisper Native Lib | `android/whisperlib/` | Gradle library compiling `third_party/whisper.cpp` via CMake/NDK into `libwhisper_jni.so` + `WhisperEngine.kt` |
| Native PDF Lib | `android/pdfexport/` | Standalone Gradle Android library `:pdfexport` rendering the exact 14-section hospital handover PDF via `android.graphics.pdf.PdfDocument` |
| Python PDF Reference | `tools/pdf-reference/` | Decoupled ReportLab reference converter (`pdf_generator.py`), Pydantic schema mirror, synthetic `sample_note.json`, and Python tests |

---

## 4. Repository Structure & Complete File Inventory

### 4.1 Directory Tree

```text
cortex-nova/                                    # Local folder: Coders Nova/
├── android/
│   ├── app/                                    # com.fieldtorecord (Android host app)
│   │   ├── build.gradle                        # syncMedLexiconAsset, downloadWhisperModel, R8, ABI splits
│   │   ├── debug.keystore                      # Local debug signing keystore (tracked)
│   │   ├── local.properties                    # Local Android SDK path (gitignored)
│   │   ├── proguard-rules.pro                  # Keeps pdf/pdfexport/whisper/onnxruntime packages
│   │   └── src/
│   │       ├── main/
│   │       │   ├── AndroidManifest.xml         # RECORD_AUDIO, INTERNET, ACCESS_NETWORK_STATE, POST_NOTIFICATIONS
│   │       │   ├── assets/
│   │       │   │   ├── licenses/               # 7 license & notice files
│   │       │   │   ├── medasr/                 # medasr_int8.onnx (LFS), medasr_vocab.json, mel_filters.json, med_lexicon.json
│   │       │   │   └── vad/                    # silero_vad.onnx
│   │       │   ├── java/com/fieldtorecord/     # MainActivity, MainApplication, pdf/*
│   │       │   └── res/                        # drawables, notification layouts, mipmaps, values, xml
│   │       ├── debug/                          # BenchmarkBroadcastReceiver, cleartext network_security_config, storage perms
│   │       ├── release/                        # AndroidManifest.xml (removes ACCESS_WIFI_STATE only)
│   │       └── test/java/com/fieldtorecord/pdf/ # MedAsrDecoderTest.kt, TwoPassEnsembleHelperTest.kt
│   ├── pdfexport/                              # :pdfexport Gradle module (14-section native PDF)
│   │   ├── build.gradle.kts                    # compileSdk 35, minSdk 24
│   │   ├── consumer-rules.pro
│   │   └── src/{main,test,androidTest}/
│   ├── whisperlib/                             # :whisperlib Gradle module (whisper.cpp JNI)
│   │   ├── build.gradle.kts                    # compileSdk 37, ndk 27.1.12297006, arm64-v8a & x86_64
│   │   └── src/main/{AndroidManifest.xml,cpp/{CMakeLists.txt,whisper_jni.cpp},java/com/fieldtorecord/whisper/WhisperEngine.kt}
│   ├── gradle/wrapper/                         # Gradle 9.4.1 wrapper
│   ├── build.gradle                            # SDK versions, RN rootproject plugin, ../.cxx staging
│   ├── gradle.properties                       # newArchEnabled=true, hermesEnabled=true, edgeToEdgeEnabled=true
│   ├── gradlew · gradlew.bat
│   └── settings.gradle                         # Includes :app, :whisperlib, :pdfexport (new File(rootDir, 'pdfexport'))
├── ios/                                        # Default React Native iOS project boilerplate
├── src/
│   ├── app/App.tsx
│   ├── core/
│   │   ├── config/hospitalConfig.ts
│   │   ├── crypto/{secureStorage.ts,sha256.ts}
│   │   ├── ledger/localLedger.ts
│   │   ├── native/PdfExport.ts
│   │   ├── pipeline/jsonPipeline.ts
│   │   ├── storage/storage.ts
│   │   ├── theme/theme.ts
│   │   └── types/types.ts
│   ├── features/
│   │   ├── auth/{screens/ParamedicAccessScreen.tsx,services/paramedicAccess.ts}
│   │   ├── recording/screens/{RecordScreen.tsx,TranscriptScreen.tsx}
│   │   ├── clinical-note/{data/med_lexicon.json,nlp/{medicalTermCorrector.ts,offlineExtraction.ts},screens/NoteScreen.tsx,services/api.ts}
│   │   ├── export/{components/QrCodeMatrix.tsx,screens/PdfScreen.tsx,utils/{fhirExport.ts,pdfPayload.ts,qrCode.ts}}
│   │   ├── history/screens/HistoryScreen.tsx
│   │   ├── sync/{screens/ServerQueueScreen.tsx,services/{hospitalClient.ts,serverQueue.ts,syncOutbox.ts},utils/offlineReminder.ts}
│   │   └── profile/screens/ProfileScreen.tsx
│   └── shared/components/{BottomNavBar.tsx,Button.tsx,Card.tsx,ErrorState.tsx,StatusBadge.tsx,TopStatusHeader.tsx}
├── __tests__/                                  # 6 Jest suites (40 tests)
├── tools/pdf-reference/                        # Standalone Python ReportLab PDF reference engine
├── scripts/build_release_apk.ps1               # Release APK build + SHA-256 report script
├── docs/                                       # Technical & historical documentation
├── third_party/whisper.cpp/                    # Local gitignored checkout for :whisperlib CMake
├── .bundle/ · Gemfile · .watchmanconfig        # Standard RN Ruby/Watchman template files
├── .eslintrc.js · .prettierrc.js · .gitattributes · .gitignore
├── app.json · babel.config.js · index.js · jest.config.js · metro.config.js
├── package.json · package-lock.json · tsconfig.json
└── README.md
```

*(Local gitignored/transient directories: `node_modules/`, `.cxx/`, `android/.gradle/`, `android/app/build/`, `android/pdfexport/build/`, `android/whisperlib/build/`, `third_party/`, `.venv/`, `.pytest_cache/`, leftover gitignored `archive/` models/DB.)*

### 4.2 Exact Source File Metrics (Verified `2026-12-23`)

*(Non-empty line counts measured via PowerShell `Measure-Object -Line`.)*

| File | LOC | Bytes | Role |
| :--- | ---: | ---: | :--- |
| `index.js` | 7 | 195 | Registers `FieldToRecord` root component (`./src/app/App`) |
| `src/app/App.tsx` | 765 | 27,694 | Auth/approval gate, `MainTabs` shell, stack navigation, sync & 3-hr offline reminder loops |
| `src/core/config/hospitalConfig.ts` | 81 | 2,959 | `SYNC_MODE = 'live'`, default Vercel URL, URL normalization & presets |
| `src/core/crypto/secureStorage.ts` | 26 | 1,029 | Transparent `CNENC1:` AES-256-GCM AsyncStorage wrapper |
| `src/core/crypto/sha256.ts` | 126 | 4,541 | Pure-TS SHA-256 hex digest + recursive-sorted `canonicalJson()` |
| `src/core/ledger/localLedger.ts` | 229 | 7,020 | Append-only SHA-256 v2 hash-chain ledger & `#vN` amendment generator |
| `src/core/native/PdfExport.ts` | 557 | 19,824 | Typed JS bridge wrapping all `PdfExportModule` native methods & events |
| `src/core/pipeline/jsonPipeline.ts` | 56 | 1,828 | `dispatchGeneratedJson()` single fan-out point (History/PDF + outbox under stable root ID) |
| `src/core/storage/storage.ts` | 399 | 13,339 | Split encrypted index/payload storage, draft dedup, PDF refs, clinician & ASR prefs |
| `src/core/theme/theme.ts` | 19 | 548 | Night-ambulance matte dark color, spacing, radius, and font tokens |
| `src/core/types/types.ts` | 189 | 5,258 | Domain contracts (`ClinicalNote`, `NoteEntry`, `HomeMedicationEntry`, `VitalEntry`, nav params) |
| `src/features/auth/screens/ParamedicAccessScreen.tsx` | 711 | 23,618 | Passwordless 3-field onboarding, approval polling, revocation screen, Advanced server URL editor |
| `src/features/auth/services/paramedicAccess.ts` | 323 | 10,337 | Encrypted access state, device ID generator, signup/status/revocation lifecycle |
| `src/features/recording/screens/RecordScreen.tsx` | 580 | 20,706 | 16 kHz mono WAV capture, live level/dB meter, pause/resume/cancel, mic source, typed fallback |
| `src/features/recording/screens/TranscriptScreen.tsx` | 744 | 30,382 | ASR engine runner/progress/cancel, audio replay (`1x`/`1.25x`/`1.5x`), DSP siren log, term suggestions |
| `src/features/clinical-note/data/med_lexicon.json` | 164 | 11,147 | Single source of truth: 47 single brands, 5 combos, 10 safety rules, 24 phonetic phrases |
| `src/features/clinical-note/nlp/medicalTermCorrector.ts` | 909 | 34,503 | LASA-safe post-ASR suggestion engine (Soundex, Damerau-Levenshtein, acoustic N-best Pass 0) |
| `src/features/clinical-note/nlp/offlineExtraction.ts` | 1,680 | 74,276 | Deterministic clinical extraction, dosage/route/combo/home-meds/vitals/SAMPLE/MIST/allergy/10× safety |
| `src/features/clinical-note/screens/NoteScreen.tsx` | 1,258 | 55,867 | Structured clinical note editor, allergy banner, safety interlock sign-off, quick-add prior history, `#v2` amendments |
| `src/features/clinical-note/services/api.ts` | 158 | 4,879 | Local extraction facade (`extractNote`, `amendNote`, `verifyLocalChain`, `getHistory`) |
| `src/features/export/components/QrCodeMatrix.tsx` | 63 | 1,748 | Pure-RN View-grid QR matrix renderer |
| `src/features/export/screens/PdfScreen.tsx` | 399 | 17,333 | Ledger check before render, `LETTER`/`A4` toggle, offline QR card, PDF preview/save/share/print, JSON/FHIR/TXT |
| `src/features/export/utils/fhirExport.ts` | 162 | 5,541 | On-device HL7 FHIR R4 collection `Bundle` serializer |
| `src/features/export/utils/pdfPayload.ts` | 87 | 3,810 | Builds non-mutated `:pdfexport` JSON contract + `WARNING_LABELS` + `recordMeta` |
| `src/features/export/utils/qrCode.ts` | 416 | 13,245 | Pure-TS ISO/IEC 18004 QR encoder (Versions 1–10, Byte mode, EC Level L) |
| `src/features/history/screens/HistoryScreen.tsx` | 611 | 21,655 | Searchable/filterable local record & draft history with quick PDF/reopen actions |
| `src/features/profile/screens/ProfileScreen.tsx` | 472 | 18,685 | Clinician profile, sync status, server URL, History Lock, security card, Whisper mgmt, backup, licenses, wipe |
| `src/features/sync/screens/ServerQueueScreen.tsx` | 491 | 16,420 | Legacy/secondary server queue UI screen (present in repo; `MainTabs` currently mounts `Record`, `History`, `Profile`) |
| `src/features/sync/services/hospitalClient.ts` | 478 | 15,821 | `LiveHospitalClient` (`20,000 ms` timeout) + mock test client |
| `src/features/sync/services/serverQueue.ts` | 413 | 12,860 | Legacy queue helper module (`clearServerQueue()` invoked by `clearAllLocalRecords()`) |
| `src/features/sync/services/syncOutbox.ts` | 611 | 18,433 | Persistent encrypted outbox, single-flight mutex, stale lease recovery, backoff, `#vN` amendment |
| `src/features/sync/utils/offlineReminder.ts` | 46 | 1,269 | 3-hour offline reconnect notification eligibility helper |
| `src/shared/components/BottomNavBar.tsx` | 142 | 4,825 | Docked bottom navigation bar |
| `src/shared/components/Button.tsx` | 79 | 2,374 | Accessible button primitive |
| `src/shared/components/Card.tsx` | 16 | 550 | Elevated matte card surface |
| `src/shared/components/ErrorState.tsx` | 30 | 1,151 | Standardized error/retry card |
| `src/shared/components/StatusBadge.tsx` | 30 | 1,036 | Tonal status pill badge |
| `src/shared/components/TopStatusHeader.tsx` | 131 | 3,736 | `CORTEX NOVA` wordmark, shift clock, rec timer, online/offline indicator, draft & queue counts |
| `android/.../MainActivity.kt` | 29 | 1,164 | Gates `FLAG_SECURE` via `BuildConfig.ENABLE_FLAG_SECURE` (default `false`), mounts `FieldToRecord` |
| `android/.../MainApplication.kt` | 24 | 828 | Registers `PdfExportPackage` + autolinked RN packages |
| `android/.../pdf/MedAsrDecoder.kt` | 1,724 | 80,947 | `MedAsrAudioPreprocessor`, `MedAsrLexicon`, `MedAsrClinicalItn`, `MedAsrCtcBeamDecoder` |
| `android/.../pdf/MedAsrDenoiser.kt` | 334 | 13,875 | Pure-Kotlin 512-pt sqrt-Hann FFT spectral gate + siren/tonality gate |
| `android/.../pdf/OfflineNotificationHelper.kt` | 95 | 4,170 | Android `NotificationCompat` offline reconnect alert channel & custom `RemoteViews` |
| `android/.../pdf/PdfExportModule.kt` | 2,289 | 107,776 | Main native bridge (`39` `@ReactMethod`s): audio, VAD, Whisper/MedASR, DSP, PDF, crypto, QR, network, notifications |
| `android/.../pdf/PdfExportPackage.kt` | 13 | 557 | `ReactPackage` exporting `PdfExportModule` |
| `android/.../pdf/SecureKeystoreCrypto.kt` | 128 | 5,516 | Keystore AES-256-GCM (`CNENC1:`) + zlib QR Deflate/Inflate (`CNZ1:`) |
| `android/.../pdf/SileroVadSegmenter.kt` | 294 | 12,103 | Silero VAD v5 (and legacy v4) ONNX session & hysteresis speech segmenter |
| `android/.../pdf/TwoPassEnsembleHelper.kt` | 58 | 2,833 | Pure-Kotlin Pass-2 trigger regexes & merge rules |
| `android/.../debug/.../BenchmarkBroadcastReceiver.kt` | 275 | 13,826 | Debug-only broadcast receiver (`com.fieldtorecord.DEBUG_BENCH`) for adb benchmarking |
| `android/whisperlib/.../cpp/CMakeLists.txt` | 47 | 1,928 | Builds `third_party/whisper.cpp` statically into `libwhisper_jni.so` |
| `android/whisperlib/.../cpp/whisper_jni.cpp` | 118 | 4,096 | JNI bridge (`nativeInitContext`, `nativeFreeContext`, `nativeTranscribe`) |
| `android/whisperlib/.../WhisperEngine.kt` | 118 | 4,554 | Thread-safe GGML Whisper wrapper + `buildEmsInitialPrompt()` |
| `android/pdfexport/.../engine/NativePdfRenderer.kt` | 643 | 25,895 | `android.graphics.pdf.PdfDocument` + `StaticLayout` multi-page renderer |
| `android/pdfexport/.../engine/PdfConfig.kt` | 28 | 990 | `PageSize` (`LETTER`/`A4`), `0.6 in` margins, color palette, watermark config |
| `android/pdfexport/.../io/PdfExportManager.kt` | 114 | 4,486 | Coordinates parsing, block mapping, rendering, and writing |
| `android/pdfexport/.../io/PdfFileWriter.kt` | 139 | 6,559 | Writes PDF to `Downloads` (MediaStore) or private cache + SHA-256/metadata |
| `android/pdfexport/.../mapper/JsonToPdfMapper.kt` | 556 | 24,992 | Maps `ClinicalNote` JSON to 14-section block list (`Medicine \| Dosage \| Route \| Time`) |
| `android/pdfexport/.../model/PdfBlock.kt` | 38 | 1,036 | Sealed block model (`HospitalHeaderBlock`, `StyledTableBlock`, `BulletListBlock`, etc.) |
| `android/pdfexport/.../model/PdfDocumentInput.kt` | 45 | 1,788 | Normalized `HospitalInfo` and document input records |
| `tools/pdf-reference/pdf_generator.py` | 395 | 18,803 | Standalone ReportLab PDF generator & CLI mirroring hospital server layout |
| `tools/pdf-reference/clinical_note_schema.py` | 85 | 3,462 | Standalone Pydantic schema mirroring `src/core/types/types.ts` |
| `tools/pdf-reference/sample_note.json` | 109 | 2,560 | Synthetic fixture exercising all 14 PDF sections (also loaded by `JsonToPdfMapperTest.kt`) |
| `tools/pdf-reference/test_pdf_generator.py` | 62 | 2,366 | Standalone Python tests for `pdf_generator.py` |
| `tools/pdf-reference/__init__.py` | 14 | 310 | Package exports (`generate_pdf_from_json`, etc.) |
| `tools/pdf-reference/requirements.txt` | 3 | 117 | `reportlab>=4.2.5` |
| `tools/pdf-reference/README.md` | 80 | 5,217 | Reference converter docs & CLI usage |
| `scripts/build_release_apk.ps1` | 42 | 1,261 | PowerShell helper for `:pdfexport:testDebugUnitTest :app:assembleRelease` + SHA-256 report |

Test files:
- `__tests__/App.test.tsx` (509 LOC), `__tests__/dosageAndRoute.test.tsx` (247 LOC), `__tests__/medicalTermCorrector.test.ts` (175 LOC), `__tests__/offlineAndPdf.test.ts` (230 LOC), `__tests__/paramedicAccessAndOutbox.test.tsx` (508 LOC), `__tests__/standalone.test.ts` (221 LOC)
- `android/app/src/test/java/com/fieldtorecord/pdf/MedAsrDecoderTest.kt` (278 LOC), `TwoPassEnsembleHelperTest.kt` (41 LOC)
- `android/pdfexport/src/test/java/com/fieldtorecord/pdfexport/JsonToPdfMapperTest.kt` (326 LOC)
- `android/pdfexport/src/androidTest/java/com/fieldtorecord/pdfexport/PdfExportInstrumentedTest.kt` (75 LOC)

---

## 5. Application Screens, Navigation & UI Design System

### 5.1 Navigation Topology (`RootStackParamList`)
- **Unapproved / Revoked Gate:** `App.tsx` renders `ParamedicAccessScreen` before entering `MainTabs` whenever access state is `NONE`, `PENDING`, `REJECTED`, or `REVOKED` (or when reviewing access status from Profile).
- **`MainTabs` (initial tab `Record`):** Displays `TopStatusHeader` + active tab (`Record`, `ViewRecords`/History, `Profile`) + `BottomNavBar`. *(Note: `BottomTabKey` includes `'Queue'` and `src/features/sync/screens/ServerQueueScreen.tsx` exists in the repo, though `App.tsx` currently mounts `Record`, `History`, and `Profile` tabs directly.)*
- **Stack routes:**
  - `Transcript`: `{ audioPath: string }`
  - `Note`: `{ transcript: string; savedNote?: ClinicalNote; draftId?: string; audioPath?: string; audioSha256?: string; verificationValid?: boolean | null }`
  - `Pdf`: `{ note: ClinicalNote; transcript?: string; verificationValid?: boolean | null }`

### 5.2 Screen Responsibilities
| Screen | Key Capabilities |
| :--- | :--- |
| **`ParamedicAccessScreen`** | Passwordless 3-field signup (`name`, `email`, `hospital` — zero password fields), automatic polling of `PENDING` requests, `REJECTED` reason display + edit/resubmit, `REVOKED` notice, and expandable **Advanced** server URL configuration (`Default`, `Emulator`, `USB`, custom URL, `Reset to Default`). |
| **`TopStatusHeader`** | `CORTEX NOVA` wordmark, live shift clock, active recording timer, connectivity indicator, pending draft badge, and unsent sync outbox count. |
| **`RecordScreen`** | One-tap 16 kHz mono PCM16 WAV capture with live amplitude/dB meter, pause/resume/cancel, mic source selector (`VOICE_RECOGNITION`, `MIC`, `UNPROCESSED`), and typed dictation fallback. |
| **`TranscriptScreen`** | Runs `AUTO` (Two-Pass), `WHISPER`, or `MEDASR` transcription with progress/cancel controls, persistent raw WAV replay (`1x` / `1.25x` / `1.5x`), collapsible DSP siren/noise filter log with SNR metrics, editable transcript, and flagged medical term suggestions (never auto-applied for LASA). |
| **`NoteScreen`** | Renders Allergy–Drug Conflict banner, structured allergies, 4-tier vitals (`NORMAL`/`LOW`/`HIGH`/`CRIT`), medications (`DOSE`, `ROUTE`, `FREQ`), structured `Prior Conditions & Home Meds` with quick-add chips, `SAMPLE`/`MIST` summary, inline editing syncing both `dosage` and top-level fields (preserving `Nebulized` casing), Safety Interlock modal on `APPROVE & SIGN OFF`, and append-only `#v2` amendments. |
| **`PdfScreen`** | Runs Genesis-to-Tip ledger chain verification immediately prior to export, `LETTER`/`A4` toggle, include-transcript toggle, offline QR card (`CNZ1:` zlib), PDF preview/save to `Downloads`/share sheet/`PrintManager`, and **FHIR R4 / JSON / TXT** export. |
| **`HistoryScreen`** | Searchable, filterable list of local sealed records (`local`), flagged (`unverified`), and drafts (`pending`) with reopen and quick PDF actions. Optional `KeyguardManager` device lock gates History access when enabled (never blocks instant Recording). |
| **`ProfileScreen`** | Clinician name & unit call sign, hospital sync status & manual `Sync Now`, server URL settings, History Lock toggle, security posture summary card, on-device ledger chain verifier, Whisper model status/import/remove, custom medical terms, local JSON backup export, bundled license viewer, sign-out warning when unsynced records exist, and wipe local records. |

### 5.3 Night-Ambulance Design Tokens (`src/core/theme/theme.ts`)
- **Surfaces:** `background: #0D1117`, `surface: #161B22`, `surfaceRaised: #1F2630`, `border: #2D3643`
- **Text:** `text: #F8FAFC`, `textMuted: #CBD5E1`
- **Semantic:** `primary: #2563EB` (`primaryDark: #1D4ED8`), `danger: #DC2626` (`dangerBg: #2A1417`), `success: #16A34A` (`successBg: #12261B`), `warning: #D97706` (`warningBg: #2B1F11`)
- **Spacing:** `xs: 4`, `sm: 8`, `md: 16`, `lg: 24`, `xl: 32` · **Radius:** `sm: 8`, `md: 10`, `lg: 12`, `round: 999` · **Type:** `small: 13`, `body: 16`, `title: 20`, `heading: 24`

---

## 6. Audio Capture, DSP Denoising, Silero VAD & On-Device ASR

### 6.1 Audio Capture & Storage Limits (`PdfExportModule.kt`)
- **Format:** `16 kHz` mono PCM16 WAV (`SAMPLE_RATE = 16000`).
- **Limits:** `MIN_AUDIO_SAMPLES = 400` (`25 ms`), `MAX_WAV_DATA_BYTES = 16000 * 2 * 1800` (`57,600,000 B`, 30 min max mono), `MIN_FREE_DISK_BYTES = 5 MB`.
- **Input modes:** `VOICE_RECOGNITION` (default), `MIC`, `UNPROCESSED`.
- **Replay retention:** `persistAudioFile` stores unmodified raw WAVs in private `filesDir/audio/`.

### 6.2 Pure-Kotlin DSP Denoiser & Siren Gate (`MedAsrDenoiser.kt` & `MedAsrAudioPreprocessor`)
- **Pre-conditioning (`MedAsrAudioPreprocessor`):**
  - DC offset removal + 2nd-order `85 Hz` Butterworth high-pass filter
  - Silence detection: `SILENCE_RMS_THRESHOLD = 0.002f`, `SILENCE_PEAK_THRESHOLD = 0.015f`
  - Silence trimming: `TRIM_FRAME_SAMPLES = 320` (`20 ms`), `TRIM_RMS_THRESHOLD = 0.003f`, `TRIM_PAD_SAMPLES = 2560` (`160 ms` preserves word-initial plosives)
  - Quiet speech gain normalization: `QUIET_PEAK_THRESHOLD = 0.35f`, `TARGET_PEAK = 0.70f`, `MAX_GAIN = 8.0f`
  - Pause-aware fallback chunking: `DEFAULT_MAX_CHUNK_SAMPLES = 30 s` (`480,000`), `DEFAULT_OVERLAP_SAMPLES = 2 s` (`32,000`), `PAUSE_WINDOW_SAMPLES = 3200` (`200 ms`), `PAUSE_HOP_SAMPLES = 320` (`20 ms`), `PAUSE_MIN_RMS = 0.012f`, `PAUSE_OVERLAP_SAMPLES = 4000` (`250 ms`)
- **Pass 1 — Narrow-band siren / non-vocal gate (`MedAsrDenoiser`):** `SIREN_WINDOW_SAMPLES = 8000` (`500 ms`), `SIREN_HOP_SAMPLES = 4000` (`250 ms`), attenuated to `SIREN_ATTENUATION_GAIN = 0.15f`; logs `FilteredAudioSegment(startS, endS, reason, rms, peakRatio)` for the Transcript UI.
- **Pass 2 — Spectral subtraction:** `FFT_SIZE = 512` (`HALF_BINS = 257`), `HOP = 256` (50% overlap), `sqrt-Hann` analysis/synthesis (exact COLA), `OVER_SUBTRACT = 1.35`, `GAIN_SMOOTH_PREV = 0.65`, **`MIN_SPECTRAL_GAIN = 0.22`** (soft floor preserves unvoiced drug consonants `p/t/k/f/s`). Automatically bypassed when `snrBeforeDb > 20.0` (`CLEAN_SNR_BYPASS_DB`) or noise floor RMS `< 0.002f` (`MIN_NOISE_FLOOR_RMS`).

### 6.3 Silero VAD v5 (`SileroVadSegmenter.kt`)
- **Runtime:** ONNX Runtime Android `1.32.0`, `intraOpNumThreads = 1`, `interOpNumThreads = 1`, `OptLevel.ALL_OPT`. Auto-detects Silero v5 (`input` + `state [2,1,128]` + `sr`) and legacy v4 (`h`/`c [2,1,64]`).
- **Parameters:** `frameSamples = 512` (`32 ms`), `onsetThreshold = 0.45f`, `releaseThreshold = 0.30f`, `preRollMs = 320`, `hangoverMs = 550`, `minSpeechMs = 160`, `mergeGapMs = 800`, `maxChunkSamples = 28 s` (`448,000` samples). Closed immediately after segmentation to keep peak RAM low.

### 6.4 Whisper `small.en` `Q5_1` GGML (`:whisperlib`)
- **JNI Bridge:** `android/whisperlib/src/main/cpp/whisper_jni.cpp` + `CMakeLists.txt` compiling `third_party/whisper.cpp` (ABIs: `arm64-v8a`, `x86_64`; static libs, `-O3`, `-ffunction-sections`, `-fdata-sections`, `--gc-sections`, OpenMP/CUDA/Vulkan/BLAS/Llamafile disabled).
- **Runtime (`WhisperEngine.kt`):** `numThreads = max(2, min(4, availableProcessors()))`, greedy decoding (`useBeamSearch = false`) by default. Supports fallback model names (`ggml-small.en-q5_1.bin`, `ggml-small.en-q4_0.bin`, `ggml-small.en-q8_0.bin`, `ggml-base.en-q5_1.bin`) via `importWhisperModel` / `removeWhisperModel`.
- **EMS Prompt Conditioning (`buildEmsInitialPrompt`):** Prepends user custom terms first, followed by priority Indian/US/UK EMS medications, abbreviations, and routes (`Dolo 650`, `Calpol 650`, `Paracetamol`, `Ecosprin 75`, `Augmentin 625`, `Combiflam`, `Duolin`, `Sorbitrate`, `Asthalin`, `Deriphyllin`, `Lasix`, `Avil`, `Pan-D`, `Metformin`, `SpO2`, `GCS`, `ECG`, `TXA`, `ROSC`, `IV`/`PO`/`SL`/`IM`, etc.), capped at `< 85` terms (`~< 220` tokens).

### 6.5 MedASR Conformer CTC INT8 ONNX (`MedAsrDecoder.kt` + `PdfExportModule.kt`)
- **Mel feature extraction:** `WINDOW_SIZE = 400` (`25 ms`), `HOP_SIZE = 160` (`10 ms`), `FFT_SIZE = 512`, `MEL_BIN_COUNT = 128`, `MEL_POWER_FLOOR = 1e-5`, Hann window, natural log power.
- **ONNX tensor contract:** Inputs `input_features` (`float32[1, frameCount, 128]`) + boolean `attention_mask` (`bool[1, frameCount]`); output `logits` (`float32[1, timeSteps, 512]`).
- **CTC prefix beam decoder (`MedAsrCtcBeamDecoder`):** `beamWidth = 28`, `topK = 20`, `maxWordBonus = 1.55`, `CONTEXT_EXTRA_BONUS = 0.30`, `SHORT_ABBREV_BONUS = 0.55`, `PHRASE_BIGRAM_BONUS = 0.35`, `FUZZY_MATCH_SCALE = 0.65`, `UNCERTAINTY_SCORE_GAP = 2.5`. Applies EMS hotword trie and extracts close N-best acoustic uncertainties without flipping LASA pairs.

### 6.6 Two-Pass Ensemble Orchestration (`TwoPassEnsembleHelper.kt`)
In **`AUTO`** engine mode, execution is **strictly sequential** so peak RAM equals `max(model)` instead of `sum(models)`:
1. `SileroVadSegmenter` splits speech → **close VAD session**.
2. **Pass 1:** `WhisperEngine` transcribes chunks with EMS `initial_prompt` → **`whisperEngine.close()`**.
3. **Pass 2:** MedASR INT8 runs **only** on chunks where `shouldVerifyChunkWithMedAsr()` returns `true` → **close ONNX session**.
- **Trigger rules:** Whisper text `< 3` chars on a speech chunk `>= 0.8 s`, **or** chunk matches high-risk clinical regexes (numbers + units `mg|mcg|g|ml|l|units?|iu|meq|%|bpm|mmhg`, vitals/routes/codes `bp|hr|rr|spo2|o2|gcs|ecg|ekg|iv|im|io|po|sl|txa|rosc|cpr`, or critical EMS medication list).
- **Merge rule (`mergeChunkTranscript`):** Uses MedASR if Whisper is blank or missed clinical regex matches that MedASR captured; otherwise keeps Whisper primary and returns both outputs as reviewable alternatives.

---

## 7. Bundled Models, Assets & Licenses (Verified Checksums)

| Asset Path | Exact Bytes | SHA-256 | Notes |
| :--- | ---: | :--- | :--- |
| `android/app/src/main/assets/medasr/medasr_int8.onnx` | `106,530,816` (`101.60 MB`) | `11DE0FB59CAC1BFE89ABC43A685408A6EBA8CD29826B761BE0991F27E5A0441B` | Git LFS tracked; `google/medasr` INT8 quantized (`moisf56/medasr-conformer-ctc-int8-onnx`); HAI-DEF Terms |
| `android/app/src/main/assets/medasr/medasr_vocab.json` | `5,142` | `B368E245D88BD73AFCD4D2E712D3F56E6B25B94030408B6021F77F5723AD5A56` | 512 SentencePiece/CTC tokens (Apache 2.0) |
| `android/app/src/main/assets/medasr/mel_filters.json` | `172,104` | `8958E1D07E1CA50818DCADE5BA567C5A065AEADFCFFCDD6D61B585094748E3D0` | 257 × 128 mel filterbank matrix (Apache 2.0) |
| `android/app/src/main/assets/medasr/med_lexicon.json` | `11,147` | `8A207E469FADE02759CA4A0C15F6F710D958B6D2413EAE609E23B0B12A09D677` | Synced from `src/features/clinical-note/data/med_lexicon.json` by `syncMedLexiconAsset` |
| `android/app/src/main/assets/vad/silero_vad.onnx` | `2,204,103` (`2.10 MB`) | `F6F4407B41E05E277E7F5CFD9B9AE957B1DFE763C6076A934734C0B448E09B31` | Silero VAD v5 (MIT) |
| `android/app/build/generated/whisperAssets/whisper/ggml-small.en-q5_1.bin` | `190,098,681` (`181.29 MB`) | `BFDFF4894DCB76BBF647D56263EA2A96645423F1669176F4844A1BF8E478AD30` | Fetched & SHA-256-verified by Gradle `downloadWhisperModel` (`characteragent/whisper-small-ggml` commit `dd0dd0a8da1de989590da570482eb37a61c66106`, MIT) |
| `android/app/src/main/assets/licenses/APACHE-2.0.txt` | `11,358` | `CFC7749B96F63BD31C3C42B5C471BF756814053E847C10F3EB003417BC523D30` | Apache 2.0 full text |
| `android/app/src/main/assets/licenses/HAI-DEF-PROHIBITED-USE-POLICY.html` | `75,207` | `BF2CFF3756903D5B5C77C4897DFEE430AE3AB49D2E0A4AA6FB33974CB4BA613C` | Google HAI-DEF Prohibited Use Policy |
| `android/app/src/main/assets/licenses/HAI-DEF-TERMS.html` | `84,730` | `7D6F4CA34D8A562E68C4C1A04CF5BCF1DD64D9FAAA1BB12D10485ED84C44EB1E` | Google HAI-DEF Terms of Use |
| `android/app/src/main/assets/licenses/NOTICE.txt` | `805` | `565913182D09A59F4ED5C79A1B87610081C4913A3B05AA5989CA3F89E9C471DD` | Project attribution notice |
| `android/app/src/main/assets/licenses/ONNX-RUNTIME-MIT.txt` | `1,073` | `2F07C72751AED99790B8A4869CF2311DF85A860B22DED05FA22803587A48922C` | ONNX Runtime MIT license |
| `android/app/src/main/assets/licenses/THIRD_PARTY_NOTICES.txt` | `1,245` | `12FAFADEB23DCFC5491339F3B0D9FCAD78F2208DA757A4936FC73C8EA50FB191` | Aggregated third-party notices |
| `android/app/src/main/assets/licenses/WHISPER-MIT.txt` | `1,084` | `328DF171594796BE1FFA76628981C82BDBE2E391EDB0204AC37ACAC6A63CC852` | OpenAI Whisper / `whisper.cpp` MIT license |

---

## 8. Clinical NLP, Medical Term Correction & Safety Engine

### 8.1 Medication Lexicon (`src/features/clinical-note/data/med_lexicon.json`, `v1.0.0`)
- `single_brands`: **47** entries (includes India + US/UK brands, e.g., `Dolo`, `Calpol`, `Ecosprin`, `Sorbitrate`, `Asthalin`, `Deriphyllin`, `Lasix`, `Avil`, `Pan-D`, `Glycomet`, `Eltroxin`, `Thyronorm`, `Tylenol`, `Zofran`, `Narcan`, `EpiPen`).
- `combination_brands`: **5** entries (e.g., `Augmentin 625` → `Amoxicillin 500 mg` + `Clavulanic Acid 125 mg`, `Combiflam` → `Ibuprofen 400 mg` + `Paracetamol 325 mg`, `Duolin`).
- `safety_rules`: **10** rules (10× single-dose limits & unusual route warnings).
- `phonetic_brand_phrases`: **24** entries (e.g., `"call pole"` → `Calpol`).
- *Note:* `shared/med_lexicon.json` (`10,855 B`, 45 single brands) was verified as a strict subset (0 unique entries) and deleted during the refactor. `eltroxin` still lists `"thyronorm"` in `aliases` while `thyronorm` also has its own row (harmless; both resolve to `levothyroxine`).

### 8.2 Deterministic Extraction (`src/features/clinical-note/nlp/offlineExtraction.ts`)
- **Pre-normalization:** Expands dotted routes (`I.V.`, `P.O.`, `I.M.`, `S.L.`, `S.C.`, `I.O.`, `I.N.`), `grams` → `g`, and standalone `liters` → `L` **before** sentence splitting so periods do not detach routes from medications.
- **Strength & dosage parsing:** `BRAND_STRENGTH_PATTERN` captures single-digit and multi-digit embedded brand strengths (`"Sorbitrate 5"` → `5 mg`, `"Dolo 650"` → `650 mg`).
- **Standardized routes:** Normalizes spoken route phrases (`by mouth`, `under the tongue`, `intra venous`, `intra muscular`, `sub lingual`, `via nebulizer`/`neb`/`nebuliser`, `inhaler`/`puff(s)`, `nasal spray`, `sub-q`/`sub q`, `p o`/`i v`/`i m`/`s l`, `topically`/`rectally`) to canonical labels (`PO`, `IV`, `IM`, `IO`, `SC`, `ID`, `IN`, `SL`, `Nebulized`, `Inhaled`, `PR`, `Topical`, `Buccal`, `Transdermal`, `NG`, `OG`, `ETT`, or `UNSPECIFIED`) with `ROUTE_CANONICAL_ALIASES` mapping back for safety rule checks.
- **Frequency, timing & combination inheritance:** Extracts `FREQUENCY_PATTERN` (`daily`, `BID`, etc.), resolves relative times (`"15 minutes ago (~HH:MM)"`), propagates `route` and `effectiveTime` across split combo rows, isolates clauses so adjacent meds do not bleed doses/routes, handles oxygen delivery routes (`Face Mask`, `Nasal Cannula`, `Non-Rebreather Mask`) without a leading verb, and suppresses duplicate nebulizer/mask procedure rows.
- **Home meds & prior history:** Emits structured `homeMedications: HomeMedicationEntry[]` alongside free-text `historicalContext: string[]`.
- **Demographics, `SAMPLE`/`MIST`, Vitals & Safety:** Extracts patient info (age, sex, weight, pregnancy, allergy status `NKDA`/`REPORTED`/`UNKNOWN`), incident info, chief complaint, disposition, 4-tier vitals (`NORMAL`, `LOW`, `HIGH`, `CRIT`), 10× dose checks (`DOSE_OUT_OF_RANGE`), unusual route flags (`UNUSUAL_ROUTE`), strength mismatches (`STRENGTH_MISMATCH`), and **cross-class allergy–medication conflicts** (`penicillin` ↔ `amoxicillin`/`augmentin`, `nsaid` ↔ `ibuprofen`/`aspirin`, `opioid` ↔ `morphine`/`fentanyl`, etc.).
- **Local title formatting (`src/features/clinical-note/services/api.ts`):** `buildLocalNote()` composes titles containing drug, formatted dose, and route (omitting `UNSPECIFIED`).

### 8.3 LASA-Safe Post-ASR Corrector (`src/features/clinical-note/nlp/medicalTermCorrector.ts`)
- **Suggestion types (`reason`):** `'known-typo' | 'split-word' | 'fused-word' | 'phonetic' | 'fuzzy' | 'lasa-check' | 'acoustic-alternative'`.
- **Pass 0 (acoustic uncertainties):** Surfaces close N-best hypotheses from `MedAsrDecoder.kt` and cross-checks `LASA_LOOKUP` — never auto-applied.
- **Passes 1–2:** Multi-word phonetic phrases, known typos, split/fused brand tokens, Soundex/Damerau-Levenshtein matches, and explicit `LASA_GROUPS` reminders (e.g., `epinephrine`/`ephedrine`, `morphine`/`hydromorphone`, `hydralazine`/`hydroxyzine`, `lorazepam`/`diazepam`).

### 8.4 Clinical Warning Codes (`WARNING_LABELS` in `pdfPayload.ts`)
`MISSING_DOSE`, `MISSING_ROUTE`, `MISSING_EVENT_TIME`, `AMBIGUOUS_EVENT_TIME`, `AMBIGUOUS_EVENT_REFERENCE`, `ADMINISTRATION_STATUS_UNCERTAIN`, `MISSING_OXYGEN_FLOW_RATE`, `MISSING_RECORD_START_TIME`, `AMBIGUOUS_RECORD_START_TIME`, `ASR_FUZZY_MATCH`, `ASR_TERM_NORMALIZED`, `DOSE_OUT_OF_RANGE`, `UNUSUAL_ROUTE`, `STRENGTH_MISMATCH`, `VERIFY_COMBINATION_DOSE`.

---

## 9. Security, Encryption, Ledger Integrity & Privacy Architecture

- **Hardware-backed encryption at rest (`SecureKeystoreCrypto.kt` + `src/core/crypto/secureStorage.ts`):**
  - Android Keystore key alias: `cortex_nova_pii_key_v1`
  - Algorithm: `AES/GCM/NoPadding`, 256-bit key, `setRandomizedEncryptionRequired(true)`, 128-bit authentication tag
  - Backing: **StrongBox** (`FEATURE_STRONGBOX_KEYSTORE`, API 28+) preferred; transparent fallback to TEE/standard Android Keystore if StrongBox rejects keygen
  - Storage envelope: `CNENC1:<ivBase64NoWrap>:<ciphertextPlusTagBase64NoWrap>`
  - Transparently decrypts legacy plaintext values if encountered; falls back outside native Android (Jest unit tests) via mock bridge
- **Tamper-evident hash chain v2 (`src/core/ledger/localLedger.ts` + `sha256.ts`):**
  - `GENESIS_HASH`: `'0'.repeat(64)`
  - `payloadHash = sha256Hex(canonicalJson(corePayload))` (recursively sorted object keys; strips `pdfDocument`, `payloadHash`, `previousHash`, and blanks `auditHash`)
  - `blockHash = sha256Hex(JSON.stringify(['v2', encounterId, timestamp, unit, clinician, title, transcript, payloadHash, previousHash]))`
  - **Append-only amendments:** `nextLocalAmendmentId()` generates `${rootId}#v2`, `#v3`, … chained to the previous tip hash with `supersedes: baseEncounterId`.
  - **Verification:** `verifyLocalLedger()` validates link continuity, `payloadHash`, `blockHash`, and payload transcript parity Genesis-to-Tip. Runs automatically before every PDF render in `PdfScreen.tsx` and produces `VERIFIED`, `UNVERIFIED`, or `MISMATCH`.
- **OS-level protections:**
  - `FLAG_SECURE` is gated by `BuildConfig.ENABLE_FLAG_SECURE` (`android/app/build.gradle`, `MainActivity.kt`, and `PdfExportModule.getSecurityPosture()`). It is **currently disabled by default (`false`)** for hackathon demo screenshots, recording, and live screen sharing; re-enable for production builds by passing `-PenableFlagSecure=true` to Gradle (e.g., `.\gradlew.bat :app:assembleRelease -PenableAbiSplits -PreactNativeArchitectures=arm64-v8a -PenableFlagSecure=true`).
  - `android:allowBackup="false"`, `full_backup_content.xml`, and `data_extraction_rules.xml` exclude `root`, `file`, `database`, `sharedpref`, and `external` domains from cloud backup and device transfer.
  - Optional History Lock (`KeyguardManager` device PIN/pattern/biometric via `confirmDeviceCredential`) protects History/Audit without blocking instant Record launch.
  - Release `network_security_config.xml` enforces system `<trust-anchors>` and `cleartextTrafficPermitted="false"` globally (cleartext permitted only for `10.0.2.2`, `127.0.0.1`, `localhost`). Debug builds use an overlay permitting LAN dev servers and Metro.
  - `FileProvider` (`${applicationId}.fileprovider`, `exported="false"`, `grantUriPermissions="true"`) mediates PDF opening/sharing safely.

---

## 10. Data Schema & Complete Persistence Key Inventory

### 10.1 Serialized `MedicationAdministration` Example
For `"Dolo 650 orally 15 minutes ago"`:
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

### 10.2 AsyncStorage & Encrypted Storage Keys
| Key | Encrypted (`CNENC1:`)? | Owner | Purpose / Limit |
| :--- | :---: | :--- | :--- |
| `notes-index-v3` | Yes | `storage.ts` | History index array (`MAX_HISTORY_ITEMS = 1000`; pending drafts never evicted; migrates `notes-history-v2` and removes legacy key) |
| `note-payload-v3:<id>` | Yes | `storage.ts` | Compacted `ClinicalNote` JSON per record (`pdfDocument` stripped) |
| `pdf-refs-v1` | Yes | `storage.ts` | Cached generated PDF path/hash/page metadata per record |
| `local-ledger-blocks-v1` | Yes | `localLedger.ts` | Append-only SHA-256 v2 ledger blocks array |
| `paramedic-access-state-v1` | Yes | `paramedicAccess.ts` | Onboarding status, `requestId`, `claimSecret`, one-time `accessToken`, profile fields |
| `paramedic-device-id-v1` | Yes | `paramedicAccess.ts` | Persistent device ID (`CN-DEV-<ts36>-<hex16>`) |
| `sync-outbox-v1` | Yes | `syncOutbox.ts` | Persistent outbox entries (`MAX_SYNCED_HISTORY = 500`) |
| `server-queue-v1` | Yes | `serverQueue.ts` | Legacy server queue (`MAX_SENT_ITEMS = 500`) |
| `clinician-profile-v1` | No | `storage.ts` | `{ clinicianName: 'Field Paramedic', unitCallSign: 'Medic 1' }` |
| `medasr-terms-accepted-v1` | No | `storage.ts` | `'true'` once MedASR HAI-DEF terms accepted |
| `history-device-lock-v1` | No | `storage.ts` | `'true'` when optional device credential History lock is enabled |
| `custom-medical-terms-v1` | No | `storage.ts` | User-added hotwords/Whisper prompt terms (deduped, len ≥ 2) |
| `mic-audio-source-v1` | No | `storage.ts` | `'VOICE_RECOGNITION'` (default), `'MIC'`, or `'UNPROCESSED'` |
| `asr-engine-mode-v1` | No | `storage.ts` | `'AUTO'` (default), `'WHISPER'`, or `'MEDASR'` |
| `hospital-api-base-url-v1` | No | `hospitalConfig.ts` | Custom normalized `/api/v1` base URL override |
| `server-endpoint-v1` | No | `serverQueue.ts` | Legacy single-endpoint override |
| `last-online-at-v1` | No | `offlineReminder.ts` | Epoch ms timestamp of last validated online state |

---

## 11. Handover Export: 14-Section Native PDF, Offline QR & FHIR R4

### 11.1 Native Kotlin PDF Engine (`android/pdfexport/`)
Mirrors `tools/pdf-reference/pdf_generator.py` exactly (`PdfConfig.kt` + `JsonToPdfMapper.kt` + `NativePdfRenderer.kt`):
- **Page sizes:** `LETTER` (`612 × 792 pt`) and `A4` (`595 × 842 pt`), margins `43.2 pt` (`0.6 in`).
- **Styling defaults:** Primary navy `#0F3D5E`, allergy header crimson `#7F1D1D`, body `#000000`, muted slate `#475569`, alert crimson `#991B1B`, grid border `#CBD5E1`, zebra row `#F8FAFC`, optional watermark, repeating grid headers, `Page X of Y` footer.
- **Exact 14-section order:**
  1. Hospital Header (`hospital_name`, code, address, contact)
  2. Encounter & Audit Summary Table (cols `1.2 / 2.45 / 1.2 / 2.45 in` = `7.3 in`)
  3. Patient Information (cols `2.0 / 5.3 in`)
  4. Incident & Clinical Summary (cols `2.0 / 5.3 in`)
  5. Emergency Alerts & Safety Warnings (bulleted alerts + allergy–drug conflicts)
  6. Vital Signs (cols `1.8 / 1.3 / 1.1 / 1.3 / 1.8 in`)
  7. Allergies (crimson `#7F1D1D` header, cols `2.4 / 3.3 / 1.6 in`)
  8. Medications Administered (**`Medicine | Dosage | Route | Time`**, cols `2.4 / 1.5 / 1.4 / 2.0 in`; falls back to top-level `dose`/`unit`/`route`/`timing`/`frequency`, displays spoken brand as `drug (spoken)`, renders `—` instead of `UNSPECIFIED`)
  9. Procedures (cols `2.2 / 1.2 / 2.3 / 1.6 in`)
  10. Clinical Observations (cols `2.2 / 1.2 / 1.3 / 2.6 in`)
  11. Clinical Handover Summary (`SAMPLE` / `MIST`)
  12. Medical History & Context
  13. Original Clinical Transcript (toggleable via `includeTranscript`)
  14. Audit & Cryptographic Verification Reference (`payloadHash`, `blockHash` normalizing `UNSEALED-OFFLINE` → `N/A`, `previousHash`)
- **Output actions:** `exportToDownloads*` (MediaStore), `exportToCache*` (preview), `openPdf`, `sharePdf`, `shareTextContent`, `printPdf` (`PrintManager`).

### 11.2 Air-Gapped Offline QR (`CNZ1:` + `qrCode.ts`)
- **Compression (`SecureKeystoreCrypto.kt`):** zlib `Deflater.BEST_COMPRESSION` → `CNZ1:<base64NoWrap>`. Decompression enforces a `65,536 B` safety ceiling.
- **Matrix encoding (`src/features/export/utils/qrCode.ts` + `QrCodeMatrix.tsx`):** Pure-TypeScript ISO/IEC 18004 QR Code encoder, Versions **1–10** (`21×21` to `57×57`), Byte mode, Error Correction Level **L**.

### 11.3 HL7 FHIR R4 Bundle (`src/features/export/utils/fhirExport.ts`)
Produces a FHIR R4 collection `Bundle` containing `Patient`, `Encounter` (`class: EMER`), `MedicationAdministration` (including spoken brand text, dosage/route, reason, status mapping), `Procedure`, `Observation`, and `AllergyIntolerance` resources linked via `urn:uuid:*` references.

---

## 12. Hospital Portal Sync, Paramedic Onboarding & Offline Reminders

### 12.1 Live Configuration (`src/core/config/hospitalConfig.ts`)
- `SYNC_MODE = 'live'`
- `DEFAULT_SERVER_API_BASE_URL = 'https://cortex-nova-hospital-portal-mu.vercel.app/api/v1'`
- Dev presets: `EMULATOR_API_BASE_URL = 'http://10.0.2.2:8000/api/v1'`, `USB_API_BASE_URL = 'http://127.0.0.1:8000/api/v1'`
- `normalizeApiBaseUrl()` collapses duplicate slashes, trims known endpoint suffixes, deduplicates `/api/v1/api/v1`, and appends `/api/v1`.
- HTTP request timeout: **`20,000 ms`** (`AbortController` in `hospitalClient.ts`) to absorb Vercel Python cold starts.

### 12.2 Confirmed `/api/v1` Endpoints
| Endpoint | Method | Headers / Body | Behavior |
| :--- | :--- | :--- | :--- |
| `/api/v1/health` | `GET` | — | Health probe (`200 OK`, `cortex-nova-hospital-api`) |
| `/api/v1/ready` | `GET` | — | Readiness probe (`200 OK`, `database: "connected"`) |
| `/api/v1/paramedics/signup` | `POST` | JSON `{ name, email, hospital, device_id }` | Returns `{ request_id, claim_secret, status: "PENDING" }` |
| `/api/v1/paramedics/status` | `POST` | JSON `{ request_id, claim_secret }` | Returns `PENDING`, `REJECTED` (`rejection_reason`), `REVOKED`, or `APPROVED` (one-time `access_token` or `token_already_claimed: true`) |
| `/api/v1/paramedics/me` | `GET` | `Authorization: Bearer <access_token>` | `401`/`403` revokes; offline/timeout/`5xx` preserves approved offline access |
| `/api/v1/records/ingest` | `POST` | `Authorization: Bearer <access_token>`, `Idempotency-Key` | Immutable `ClinicalNote` JSON; handles `201`, `200` replay, `401`/`403` pause, `409` conflict, `422` schema error, `429`/`5xx`/timeout retry |

### 12.3 Outbox State Machine (`src/features/sync/services/syncOutbox.ts`)
- **Statuses:** `'PENDING' | 'SENDING' | 'SYNCED' | 'CONFLICT' | 'FAILED_SCHEMA' | 'PAUSED_AUTH'`
- **Idempotency key:** `sha256Hex("${deviceId}:${encounterId}:${auditHash || 'UNSEALED'}:${revision}")`
- **Concurrency & crash safety:** Single-flight mutex (`already_flushing`) + stale `SENDING` lease recovery (`STALE_SENDING_LEASE_MS = 2 * 60_000` / 2 min).
- **Exponential backoff schedule (`BACKOFF_DELAYS_MS`, jittered around `1.0`):** `15 s` → `1 m` → `5 m` → `15 m` → `1 h` (cap).
- **409 amendment flow (`submitConflictAsAmendment`):** Creates a fresh `#v2`+ entry with incremented `revision` and new `idempotencyKey`, linking `supersededByQueueId` without mutating the original payload.
- **401/403 pause:** Moves entry to `PAUSED_AUTH`, marks paramedic access `REVOKED`, and preserves all queued items until re-approval (`resumePausedAuthEntries()`).
- **Flush triggers (`App.tsx`):** Connectivity regain (`getNetworkStatus` every `3 s` + listener), app foreground, manual `Sync Now`, and earliest backoff `nextRetryAt` wake-up timer. *(Optional headless `WorkManager` registration via `runBackgroundSyncFlush()` is documented in [SERVER_INTEGRATION_SWITCH.md](SERVER_INTEGRATION_SWITCH.md).)*

### 12.4 Local Offline Reconnect Notification (`OfflineNotificationHelper.kt` + `offlineReminder.ts`)
- Channel ID: `offline_connectivity_alerts` (`IMPORTANCE_HIGH`, custom compact/expanded `RemoteViews`, notification ID `4210`).
- Threshold: `OFFLINE_REMINDER_CUTOFF_MS = 3 * 60 * 60_000` (**3 hours**).
- Message: `"Please connect to the internet to send records to the server."`
- Fires only when `isOnline === false`, `unsentCount > 0`, `alreadyNotified === false`, and `nowMs - lastConnectedTime > cutoffMs`. Auto-cancels on reconnect or queue drain. Requires `POST_NOTIFICATIONS` on Android 13+.

---

## 13. Android Native Bridge Reference (`PdfExportModule.kt` — 39 Methods)

| Category | `@ReactMethod` Signatures |
| :--- | :--- |
| **Events / Lifecycle (2)** | `addListener(eventName)`, `removeListeners(count)` |
| **Audio Capture & Storage (8)** | `startLiveAudioCapture()`, `startLiveAudioCaptureWithSource(audioSourceMode)`, `pauseLiveAudioCapture()`, `resumeLiveAudioCapture()`, `stopLiveAudioCapture()`, `persistAudioFile(audioPath, targetId)`, `getLocalStorageStats()`, `deleteLocalFile(filePath)` |
| **ASR & Engine Management (8)** | `transcribeMedicalAudio(audioPath)`, `transcribeMedicalAudioDetailed(audioPath)`, `transcribeMedicalAudioDetailedWithOptions(audioPath, ...)`, `transcribeMedicalAudioWithEngine(audioPath, ...)`, `cancelMedicalTranscription()`, `getAsrEngineStatus()`, `importWhisperModel()`, `removeWhisperModel()` |
| **PDF Export & Sharing (8)** | `exportToDownloads(jsonString, fileNamePrefix)`, `exportToDownloadsWithConfig(...)`, `exportToCache(jsonString, fileNamePrefix)`, `exportToCacheWithConfig(...)`, `openPdf(targetUriOrPath)`, `sharePdf(targetUriOrPath, title)`, `shareTextContent(content, subject, mimeType)`, `printPdf(filePathOrUri, jobName)` |
| **Crypto, Security, QR & Licenses (8)** | `encryptSensitiveText(plainText)`, `decryptSensitiveText(envelope)`, `getSecurityPosture()`, `confirmDeviceCredential(title, description)`, `compressQrPayload(rawJson)`, `decompressQrPayload(payload)`, `listBundledLicenses()`, `getBundledLicenseText(fileName)` |
| **Network & Local Notifications (5)** | `getNetworkStatus()`, `startNetworkMonitoring()`, `stopNetworkMonitoring()`, `showOfflineNotification(title, message)`, `cancelOfflineNotification()` |

---

## 14. Android Build System, Manifests, Dependencies & Signing

### 14.1 Toolchain & SDK Versions
- **Node / npm:** Node `>= 22.11.0`, React Native `0.88.2`, React `19.3.0`, TypeScript `6.0.3`, Jest `29.6.3`, ESLint `8.19.0`, Prettier `2.8.8`
- **Gradle / Android:** Gradle Wrapper `9.4.1`, JDK `17`, `newArchEnabled=true`, `hermesEnabled=true`, `edgeToEdgeEnabled=true`, `android.builtInKotlin=false`, `android.newDsl=false`
- **SDKs:** `minSdkVersion = 24` (Android 7.0), `targetSdkVersion = 36`, `compileSdkVersion = 37` (`:app`, `:whisperlib`) & `35` (`:pdfexport`), `buildToolsVersion = "37.0.0"`, `ndkVersion = "27.1.12297006"`, `kotlinVersion = "2.2.0"`, CMake `3.22.1`

### 14.2 Key Dependencies
- **JS runtime (`package.json`):** `@react-native-async-storage/async-storage ^2.2.0`, `@react-native/new-app-screen 0.88.2`, `@react-navigation/native ^7.5.3`, `@react-navigation/native-stack ^7.21.2`, `react-native-nitro-modules ^0.37.2`, `react-native-nitro-sound ^0.2.25`, `react-native-safe-area-context ^5.5.2`, `react-native-screens ^4.31.0`
- **Android (`android/app/build.gradle`):** `com.microsoft.onnxruntime:onnxruntime-android:1.32.0`, `project(':whisperlib')`, `project(':pdfexport')`, `org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0`, `androidx.core:core-ktx:1.15.0`, `junit:4.13.2`, `org.json:json:20240303`
- **Android `:pdfexport` (`build.gradle.kts`):** `kotlinx-coroutines-android:1.9.0`, `junit:4.13.2`, `org.json:json:20240303`, `androidx.test:runner:1.6.2`, `core:1.6.1`, `ext:junit:1.2.1`

### 14.3 Manifests & Permissions
- **`main/AndroidManifest.xml`:** `RECORD_AUDIO`, `INTERNET`, `ACCESS_NETWORK_STATE`, `POST_NOTIFICATIONS`; `allowBackup="false"`, `usesCleartextTraffic="false"`, `networkSecurityConfig="@xml/network_security_config"`, `FileProvider` (`exported="false"`).
- **`release/AndroidManifest.xml`:** Removes `ACCESS_WIFI_STATE` via `tools:node="remove"` (retains `INTERNET` and `ACCESS_NETWORK_STATE`).
- **`debug/AndroidManifest.xml`:** Adds `READ_EXTERNAL_STORAGE` (maxSdk 32), `READ_MEDIA_AUDIO`, `requestLegacyExternalStorage="true"`, `usesCleartextTraffic="true"`, and exported `BenchmarkBroadcastReceiver` (`com.fieldtorecord.DEBUG_BENCH`).

### 14.4 Gradle Tasks, Signing & ProGuard
- `debuggableVariants = []` (debug APKs also bundle Hermes JS bytecode; no Metro required on-device).
- `preBuild` depends on `syncMedLexiconAsset` (copies `src/features/clinical-note/data/med_lexicon.json` → `android/app/src/main/assets/medasr/`) and `downloadWhisperModel` (fetches/verifies `ggml-small.en-q5_1.bin` into `build/generated/whisperAssets/whisper/`).
- Release builds enable `minifyEnabled = true` and `shrinkResources = true` with `proguard-rules.pro` keeping `com.fieldtorecord.pdf.**`, `com.fieldtorecord.pdfexport.**`, `com.fieldtorecord.whisper.**`, and `ai.onnxruntime.**`.
- Optional ABI splits via `-PenableAbiSplits -PreactNativeArchitectures=arm64-v8a`.
- Release signing checks `android/keystore.properties` or `KEYSTORE_PATH` / `KEYSTORE_PASSWORD` / `KEY_ALIAS` / `KEY_PASSWORD` env vars, falling back to debug keystore only when `-PallowDebugSign` is explicitly supplied.

---

## 15. Verification, Testing & Release APK Metrics

### 15.1 Verified Post-Refactor Results (`2026-12-23`)
| Check | Command | Result |
| :--- | :--- | :--- |
| TypeScript | `npx tsc --noEmit` | Exit `0` |
| ESLint | `npm run lint` | Exit `0` (**0 errors, 0 warnings**; `.eslintrc.js` ignores `third_party/**`, `android/**/build/**`, `.cxx/**`) |
| Jest Unit & UI | `npm test -- --watchAll=false` | **6/6 suites, 40/40 tests passed** in `7.575 s` |
| Lexicon Asset Sync | `:app:syncMedLexiconAsset` | Verified byte-identical (`11,147 B`, SHA-256 `8A207E469FADE02759CA4A0C15F6F710D958B6D2413EAE609E23B0B12A09D677`) |
| `:pdfexport` JVM Tests | `:pdfexport:testDebugUnitTest` | **7/7 passed** (`JsonToPdfMapperTest`, `0` skipped, `0` failures, `0` errors, `0.095 s`) |
| Release APK Build | `:app:assembleRelease` | **`BUILD SUCCESSFUL in 7m 48s`** (`375 actionable tasks: 375 executed`) |
| Markdown Links | Link check on `README.md`, `docs/*.md`, `tools/pdf-reference/README.md` | **32 links checked, 0 broken** |

*Note:* During post-refactor verification, `__tests__/paramedicAccessAndOutbox.test.tsx:387` was updated from a hardcoded wall-clock date (`Date.parse('2026-12-23T01:00:00Z')`) to `Date.now() + 1_000` so the test does not age out past `enqueueOutboxNote`'s real clock.

### 15.2 Latest Release APK (`2026-12-23 09:15:34`)
- **Path (sole `.apk` in workspace):** `android/app/build/outputs/apk/release/app-arm64-v8a-release.apk`
- **Size:** **`342.56 MB`** (`359,203,041` bytes; R8-minified, resource-shrunk, bundles MedASR `101.60 MB` + Whisper `small.en` `Q5_1` `181.29 MB` + Silero VAD `2.10 MB` + native runtimes)
- **SHA-256:** `FE3E9FB79FA3D319A2D08710222BD4136696497A9087933B8A4D971159A14F29`
- **Signing:** `-PallowDebugSign` (no production keystore configured yet)

### 15.3 Standard Commands (PowerShell from Repository Root)
```powershell
# Install JS deps, type-check, lint, test
npm install
npx tsc --noEmit
npm run lint
npm test -- --watchAll=false

# JVM tests + arm64-v8a release APK (use -Xmx4096m to avoid Windows ApkFlinger OOM)
cd android
.\gradlew.bat :pdfexport:testDebugUnitTest :app:assembleRelease -PenableAbiSplits -PreactNativeArchitectures=arm64-v8a -PallowDebugSign "-Dorg.gradle.jvmargs=-Xmx4096m -XX:MaxMetaspaceSize=1024m"

# Or helper script from repo root:
.\scripts\build_release_apk.ps1 -AllowDebugSign

# Install on connected arm64-v8a Android 7.0+ device
adb install -r android\app\build\outputs\apk\release\app-arm64-v8a-release.apk
adb shell am start -n com.fieldtorecord/.MainActivity
```

*(Optional app JVM unit tests: `.\gradlew.bat :app:testDebugUnitTest` runs `MedAsrDecoderTest` and `TwoPassEnsembleHelperTest`.)*

---

## 16. Documentation Index & Legacy Reference Artifacts

| Document | Status / Contents |
| :--- | :--- |
| [README.md](../README.md) | Current root overview, architecture Mermaid diagrams, new tree, Quick Start, verification results |
| [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) | This complete verified technical reference & official documentation source |
| [SERVER_INTEGRATION_SWITCH.md](SERVER_INTEGRATION_SWITCH.md) | Live Vercel server routes, timeouts, security, and optional `WorkManager` headless hookup |
| [tools/pdf-reference/README.md](../tools/pdf-reference/README.md) | Standalone ReportLab PDF generator reference & CLI usage |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Historical `2026-12-20` baseline architecture (pre-Whisper/Silero/live-sync) |
| [BENCHMARKS.md](BENCHMARKS.md) | Historical `2026-12-20` APK (`156.46 MB` zero-network) & host CPU benchmarks |
| [implementation_plan.md](implementation_plan.md) | Historical `2026-12-20` milestone log |
| [SESSION_TRACKER.md](SESSION_TRACKER.md) | Historical `2026-12-21` notification session log (`60_000 ms` test threshold; code now uses 3 hours) |
| Git tag `legacy-python-backend` | Snapshot (`627169d`) containing archived `edge_server/`, `Field-to-Record-main/`, `speech-to-text-engine-main/` (`faster-whisper-base.en` INT8, optional `d4data/biomedical-ner-all`, Python diarizer), and `start_backend.*` |

---

## 17. Known Limitations, Operational Notes & Roadmap Gaps

1. **Production release signing:** No `android/keystore.properties` or `KEYSTORE_*` env vars are configured yet; release builds currently use `-PallowDebugSign`.
2. **Unencrypted non-note preferences & WAV replay files:** `notes-index-v3`, `note-payload-v3:<id>`, `pdf-refs-v1`, `local-ledger-blocks-v1`, `paramedic-access-state-v1`, `paramedic-device-id-v1`, `sync-outbox-v1`, and `server-queue-v1` are encrypted with `CNENC1:`; clinician profile, terms flag, history lock toggle, custom terms, server URL, and saved replay WAVs under `filesDir/audio/` remain unencrypted.
3. **Background sync execution:** Outbox flushing runs on foreground, connectivity polling (`3 s`), manual `Sync Now`, and backoff wake-up timer; native Android `WorkManager` headless task registration for `runBackgroundSyncFlush()` is not yet wired (instructions in [SERVER_INTEGRATION_SWITCH.md](SERVER_INTEGRATION_SWITCH.md)).
4. **Foreground recording service & audio focus:** Extended locked-screen recording and automatic interruption handling (phone calls / Bluetooth SCO switches) remain follow-up work.
5. **Physical-device telemetry pending:** On-device MedASR/Whisper RTF, peak RAM, `NativePdfRenderer` latency, and live Airplane Mode smoke metrics should be collected on target `arm64-v8a` hardware (`docs/BENCHMARKS.md` reflects earlier `2026-12-20` host benchmarks).
6. **Internal Kotlin package layout:** `android/app/src/main/java/com/fieldtorecord/pdf/` holds ASR, VAD, DSP, crypto, notification, and bridge classes together; splitting into subpackages is an optional follow-up.
7. **Legacy secondary UI/module:** `src/features/sync/screens/ServerQueueScreen.tsx` and `src/features/sync/services/serverQueue.ts` remain in the repo (`clearServerQueue()` is invoked on wipe), while active sync uses `syncOutbox.ts`.
8. **Minor lexicon alias overlap:** `eltroxin` lists `"thyronorm"` in `aliases` while `thyronorm` also has its own row (harmless; both resolve to `levothyroxine`).
9. **Local `third_party/whisper.cpp/` prerequisite:** Developers compiling `:whisperlib` from source must have `third_party/whisper.cpp/` checked out locally (gitignored).
10. **iOS:** Contains default React Native boilerplate only (no native ASR, VAD, PDF, or Keystore crypto modules).
11. **Gitignored local leftovers:** Old untracked `archive/` model weights/DB (`ledger.db`, `faster-whisper-base.en`, `silero_vad.onnx`), `.venv/`, and `.pytest_cache/` remain locally on disk (ignored by `.gitignore`).

---

## 18. Safety Disclaimer & Licensing Summary

> [!WARNING]
> **Educational / Demo Prototype — Not for Patient Care:** Cortex Nova is not a certified medical device or clinical decision-support system. Speech recognition and rule-based extraction can misrecognize drug names, doses, routes, or allergies. Always verify every extracted field and suggested correction manually before clinical use.

- **MedASR INT8 weights:** Subject to Google **HAI-DEF Terms of Use** and Prohibited Use Policy (`HAI-DEF-TERMS.html`, `HAI-DEF-PROHIBITED-USE-POLICY.html`); vocabulary, quantization, and mel-filter artifacts under **Apache 2.0**.
- **Whisper `small.en` `Q5_1` & `whisper.cpp`:** **MIT License** (`WHISPER-MIT.txt`).
- **Silero VAD v5:** **MIT License** (`snakers4/silero-vad`).
- **ONNX Runtime Android `1.32.0`:** **MIT License** (`ONNX-RUNTIME-MIT.txt`).
- **In-app viewer:** Accessible via **PROFILE → VIEW BUNDLED LICENSES**.
