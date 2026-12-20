# Cortex Nova (`Coders Nova`) — Complete AI-Agent Project Context

> **Purpose:** Feed this file directly to an AI coding agent before making changes so every teammate shares accurate, verified context on repository layout, models, components, data contracts, build steps, known gotchas, and current state.
>
> **Snapshot date:** `2026-12-20` · **Git HEAD:** `7121be4` (`feat: Remove demo functionality and related assets; update app notices for clarity`) + uncommitted working-tree cleanup noted in [§1.3](#13-current-working-tree-status).
>
> **Verification rule:** All file paths, versions, byte sizes, SHA-256 hashes, API routes, constants, and behaviors in this document were verified directly from source files and disk artifacts in this repository.

---

## 1. Quick AI-Agent Orientation

### 1.1 What This Project Is
**Cortex Nova** (internal RN/Android package name `FieldToRecord` / `com.fieldtorecord`) is an **offline-first, edge-deployed emergency clinical voice-to-handover Android app** designed for ambulances, tunnels, basements, rural responses, and disaster zones where cloud connectivity fails or PHI must never leave the device.

- **Primary shipping product (`field-to-record-android-main/` + `json_to_pdf/pdfexport/`):** A **100% standalone Android APK** with **zero network calls** and **zero network permissions in the release manifest**. It records 16 kHz mono PCM WAV locally, denoises audio with pure-Kotlin DSP (`0 MB` extra ML), transcribes offline with bundled **MedASR Conformer CTC INT8 ONNX**, extracts structured clinical data deterministically using a shared India/US/UK medication lexicon, checks cross-class allergy conflicts and 10× dose errors, encrypts local records with **Android Keystore AES-256-GCM**, seals them into an append-only **SHA-256 v2 hash-chain ledger**, and exports **hospital-grade PDFs**, **offline QR handovers**, **FHIR R4 Bundles**, **JSON**, and **plain text**.
- **Optional reference backend stack (NOT called by Android):** `edge_server/` (FastAPI gateway + SQLite WAL ledger), `speech-to-text-engine-main/` (`faster-whisper` + Silero VAD v5 + pure-NumPy spectral denoiser & speaker diarization), and `Field-to-Record-main/` (Python clinical NLP + optional `d4data/biomedical-ner-all`). Retained in the repository for benchmarking, parity testing, and future centralized hospital sync.

### 1.2 Do-Not-Break Rules for AI Agents
1. **Keep Android 100% standalone / zero-network:** Do not add `fetch`, HTTP clients, or `INTERNET` permission to `src/main/` or `src/release/AndroidManifest.xml`. `INTERNET` belongs **only** in `src/debug/AndroidManifest.xml` for Metro dev tooling.
2. **Never break MedASR integrity constants:** `PdfExportModule.kt` hard-verifies `assets/medasr/medasr_int8.onnx` size (`106530816L` bytes) and SHA-256 (`11DE0FB59CAC1BFE89ABC43A685408A6EBA8CD29826B761BE0991F27E5A0441B`). `noCompress += ["onnx"]` in `android/app/build.gradle` is mandatory.
3. **Keep `med_lexicon.json` byte-identical in both locations:** `shared/med_lexicon.json` and `field-to-record-android-main/src/data/med_lexicon.json` (currently both `9,835 B`, SHA-256 `CCB3A4E002DEF4BB6EA84CA93F25B4B6BD302A46FF0F125E22FA5C19E94CACC8`).
4. **Never auto-apply LASA or fuzzy medication corrections:** Look-Alike/Sound-Alike (LASA) groups and acoustic alternatives must remain user-reviewed suggestions (`ambiguous: true`).
5. **Keep Windows AGP 9 / `MAX_PATH` workarounds:** Do not remove `android.builtInKotlin=false`, `android.newDsl=false` in `android/gradle.properties`, or the `.cxx` `buildStagingDirectory` redirects in `android/build.gradle` and `android/app/build.gradle`.
6. **Preserve raw audio for clinical replay:** DSP filtering (`MedAsrDenoiser` + `applyGentleProximityGate`) runs in memory only. Persisted WAVs under `filesDir/audio/<safeId>.wav` must remain unmodified raw audio.
7. **Keep the canonical v2 hash-chain format aligned across JS and Python:** `sha256(canonical_json(["v2", encounter_id, timestamp, unit, clinician, title, transcript, payload_hash, previous_hash]))`. Note that `SCHEMA_VERSION = 1` in `edge_server/ledger.py` refers to SQLite `PRAGMA user_version`, **not** the hash-chain version (`"v2"`).
8. **Trust source code over stale READMEs:** See [§10.1](#101-stale-documentation-warnings) — `field-to-record-android-main/README.md` and parts of root `README.md` still mention removed components (Vosk, `.mp4` recording, demo UI, `docs/PITCH_AND_FAQ.md`).

### 1.3 Current Working-Tree Status
Uncommitted changes currently on top of `7121be4`:
- **Modified:** `ARCHITECTURE.md`, `BENCHMARKS.md`, `implementation_plan.md` (updated after removing demo assets and rebuilding the release APK).
- **Deleted from working tree (still tracked in Git HEAD `7121be4`):**
  - `edge_server/scripts/demo_noisy_pipeline.py` and `edge_server/scripts/mix_demo_audio.py` (`edge_server/scripts/` directory removed)
  - `docs/PITCH_AND_FAQ.md` and all 4 files under `docs/demo_output/` (`docs/` directory removed)
  - `FUNCTIONALITY_GAPS_REVIEW.md`
- **Built release APK on disk (post-demo-removal):** `field-to-record-android-main/android/app/build/outputs/apk/release/app-arm64-v8a-release.apk` (`164,059,556 B` / **156.46 MB**, SHA-256 `6AB4EAE08DAF13AD4F84432FC51FE42A071EA7CDD81EF79CDD4F3D2EC97BD773`, zero `demo` entries, zero network permissions).

---

## 2. End-to-End Architecture

### 2.1 Primary Standalone Android Pipeline (Zero Network)

```mermaid
flowchart TD
  MIC["AudioRecord (16 kHz Mono PCM16 WAV)\nPdfExportModule.startLiveAudioCapture()"] --> PREP["MedAsrAudioPreprocessor.prepareAudio()\nDC Removal + 2nd-Order Butterworth HPF (85 Hz)\n+ Silence Gate + Trim + Quiet Boost"]
  PREP --> DEN["MedAsrDenoiser (Pure Kotlin, 0 MB ML)\n512-pt sqrt-Hann FFT (50% Overlap)\nNarrow-Band Siren Gate + Soft Floor 0.22"]
  DEN --> PRX["applyGentleProximityGate(floor=0.35)\n+ splitAudioOnPauses() (<=30s chunks)"]
  PRX --> ORT["MedASR Conformer CTC INT8 ONNX (101.60 MB)\ninput_features [1,T,128] + attention_mask [1,T]\nONNX Runtime Android 1.32.0"]
  ORT --> CTC["MedAsrCtcBeamDecoder (beam=16, topK=12)\nEMS Hotword Trie + N-best + Uncertain Spans"]
  CTC --> ITN["MedAsrClinicalItn + medicalTermCorrector.ts\n(Flagged Suggestions, LASA Never Auto-Applied)"]
  ITN --> NLP["offlineExtraction.ts + med_lexicon.json\nDemographics, Meds, Combos, Procedures,\nObservations, Vitals (4-tier), Allergies,\nCross-Class Conflicts, SAMPLE/MIST, PMH"]
  NLP --> LED["localLedger.ts (SHA-256 Hash Chain v2)\n+ #v2 Append-Only Amendments"]
  LED --> KS["secureStorage.ts -> SecureKeystoreCrypto.kt\nAES-256-GCM (CNENC1:, StrongBox / TEE)"]
  LED --> PDF["json_to_pdf/:pdfexport (NativePdfRenderer)\nLetter/A4, Watermark, Trend Arrows,\nCanvas QR Seal, Page X of Y, Signatures"]
  LED --> QR["PdfScreen Offline QR Handover\n(qrCode.ts + optional CNZ1: zlib deflate)"]
  LED --> EXP["fhirExport.ts (FHIR R4 Bundle)\nJSON / Plain Text / Share / Print"]
```

### 2.2 Optional Reference Python Backend & Future Hospital Sync (Not Used by Android)

```mermaid
flowchart LR
  subgraph Edge["edge_server/app.py (FastAPI v1.1.0, :8000)"]
    GW["REST + WS Gateway\n/api/health, /api/transcribe, /api/extract,\n/api/records/{id}[/fhir|/amend],\n/api/history, /api/ledger/verify, /ws/transcribe"]
    DB["AuditLedger (SQLite WAL)\nedge_server/data/ledger.db\nSHA-256 Hash Chain v2"]
    MAP["pdf_mapper.py + fhir_mapper.py"]
  end
  subgraph STT["speech-to-text-engine-main/"]
    ISO["isolation.py\nHPF + Spectral Gate + Siren Gate\n+ 42-D AcousticSpeakerEmbedder"]
    VAD["SileroVAD v5 (silero_vad.onnx)"]
    WHI["OfflineASR (faster-whisper-base.en INT8)"]
    PP["postprocess.py (Clinical ITN)"]
  end
  subgraph NLP["Field-to-Record-main/"]
    SEG["event_segmenter + rule_extractor\n+ negation_detector + normalizer\n+ entity_linker + json_generator"]
    NER["NERExtractor (optional)\nd4data/biomedical-ner-all"]
    LEX["shared/med_lexicon.json"]
  end
  GW --> ISO --> VAD --> WHI --> PP --> GW
  GW --> SEG
  NER -.->|"if cached / MEDICSCRIBE_USE_NER=1"| SEG
  LEX --> SEG
  GW --> DB
  GW --> MAP
```

---

## 3. Complete Repository Directory Structure

Generated from current disk state (excluding `node_modules/`, `.venv/`, `build/`, `.cxx/`, `__pycache__/`, `.pytest_cache/`, `.git/`).

```text
Coders Nova/
├── .gitattributes                         # Git LFS rule for medasr_int8.onnx
├── .gitignore                             # Ignores .venv, models/, edge_server/data, *.db, build/, .cxx/, node_modules/
├── ARCHITECTURE.md                        # High-level architecture diagrams (standalone + future sync)
├── BENCHMARKS.md                          # Measured APK footprint, permissions, host CPU benchmarks, pending device metrics
├── implementation_plan.md                 # Summary of completed build milestones & 2-7 day follow-up roadmap
├── PROJECT_CONTEXT.md                     # This complete AI-agent handover document
├── README.md                              # Project overview & setup commands (note: links to deleted docs/PITCH_AND_FAQ.md)
├── start_backend.ps1                      # Windows launcher: offline env vars, adb reverse :8000, uvicorn 0.0.0.0:8000
├── start_backend.sh                       # Unix launcher: offline env vars, adb reverse, uvicorn EDGE_HOST:EDGE_PORT
│
├── shared/
│   └── med_lexicon.json                   # Single source of truth (9,835 B, v1.0.0) — byte-identical to Android copy
│
├── scripts/
│   └── build_release_apk.ps1              # Runs :pdfexport:testDebugUnitTest + :app:assembleRelease --offline + hashes APKs
│
├── field-to-record-android-main/          # PRIMARY: React Native 0.88.2 + Kotlin Android standalone app ("Cortex Nova")
│   ├── App.tsx                            # Root ErrorBoundary, SafeAreaProvider, Stack + persistent 3-tab shell, Device Lock gate
│   ├── app.json                           # name: "FieldToRecord", displayName: "Cortex Nova"
│   ├── index.js                           # AppRegistry entrypoint
│   ├── package.json                       # RN 0.88.2, React 19.3.0, TS 6.0.3, Jest 29.6.3, ESLint 8.19.0
│   ├── package-lock.json
│   ├── tsconfig.json                      # Extends @react-native/typescript-config
│   ├── babel.config.js                    # module:@react-native/babel-preset
│   ├── metro.config.js                    # Default RN Metro config
│   ├── jest.config.js                     # @react-native/jest-preset + transformIgnorePatterns allowlist
│   ├── .eslintrc.js / .prettierrc.js / .watchmanconfig / .gitignore / .bundle/config / Gemfile
│   ├── README.md                          # STALE (still describes Vosk, .mp4 AAC, optional backend)
│   ├── __tests__/                         # 4 Jest suites (25 tests verified on disk; BENCHMARKS.md notes 26 from prior run)
│   │   ├── App.test.tsx                   # 5 tests: UI shell, no DEMO/SAMPLE, PDF mapping, split storage, no fetch, O2 status
│   │   ├── medicalTermCorrector.test.ts   # 7 tests: typos, splits, LASA blocking, acoustic N-best, fused splits, Damerau-Lev
│   │   ├── offlineAndPdf.test.ts          # 6 tests: full extraction, tamper rejection, migration, spoken doses, brands, FHIR/PDF
│   │   └── standalone.test.ts             # 7 tests: SHA-256 NIST vectors, local seal/#v2, v2 hash, QR vectors, lexicon, conflicts
│   ├── src/                               # 27 TypeScript/JSON files
│   │   ├── api.ts                         # Pure on-device facade (ZERO fetch/network calls)
│   │   ├── localLedger.ts                 # Encrypted SHA-256 v2 append-only ledger & #v2 amendment logic
│   │   ├── storage.ts                     # Split encrypted AsyncStorage index/payloads + plain prefs/flags
│   │   ├── types.ts                       # Shared domain, clinical note, PDF, ledger, and nav types
│   │   ├── theme.ts                       # Night-ambulance matte dark palette, spacing, radii, typography
│   │   ├── offlineExtraction.ts           # 1,586-LOC deterministic clinical extractor (brand/combo/safety/vitals/SAMPLE/MIST)
│   │   ├── medicalTermCorrector.ts        # 799-LOC post-ASR suggestion engine (Soundex, phonetic, OSA, 15 LASA groups)
│   │   ├── data/
│   │   │   └── med_lexicon.json           # Byte-identical copy of shared/med_lexicon.json (9,835 B)
│   │   ├── native/
│   │   │   └── PdfExport.ts               # Typed JS bridge for NativeModules.PdfExportModule + 3 EventEmitter events
│   │   ├── utils/
│   │   │   ├── sha256.ts                  # Pure-TS FIPS 180-4 SHA-256 + canonicalJson()
│   │   │   ├── secureStorage.ts           # Transparent CNENC1: AES-256-GCM wrapper around AsyncStorage
│   │   │   ├── fhirExport.ts              # Client-side HL7 FHIR R4 collection Bundle builder
│   │   │   ├── pdfPayload.ts              # ClinicalNote -> JsonToPdfMapper JSON adapter (trend arrows, seal, conflicts)
│   │   │   └── qrCode.ts                  # Pure-TS ISO/IEC 18004 QR encoder (v1-v10, Byte, EC-L, max 271 B) + payload builder
│   │   ├── components/
│   │   │   ├── BottomNavBar.tsx           # 3-tab dock (RECORD, HISTORY, PROFILE) + pending draft badge (99+ cap)
│   │   │   ├── Button.tsx                 # 5 variants, minHeight 56dp, loading/disabled/compact
│   │   │   ├── Card.tsx                   # Surface card with 1.5dp border
│   │   │   ├── ErrorState.tsx             # Danger-bordered error card with Try again button
│   │   │   ├── QrCodeMatrix.tsx           # Pure RN <View> QR renderer (4-module quiet zone)
│   │   │   ├── StatusBadge.tsx            # Pill badge (success / danger / warning)
│   │   │   └── TopStatusHeader.tsx        # 1s live clock, CORTEX NOVA wordmark, REC timer, ON-DEVICE / draft pill
│   │   └── screens/
│   │       ├── RecordScreen.tsx           # AudioRecord 16 kHz PCM capture, dB/clip meter, pause/resume/cancel, typed notes
│   │       ├── TranscriptScreen.tsx       # HAI-DEF terms gate, MedASR progress/cancel, DSP log, suggestion chips, replay
│   │       ├── NoteScreen.tsx             # Auto-extract+seal, allergy banner, vitals, edits, SAMPLE/MIST, Safety Interlock
│   │       ├── PdfScreen.tsx              # Chain re-verify, CNZ1 QR handover, Letter/A4, watermarks, open/share/print/FHIR
│   │       ├── HistoryScreen.tsx          # Debounced search, ALL/SEALED/DRAFTS/ALERT chips, tamper banner, draft actions
│   │       └── ProfileScreen.tsx          # Security posture card, Device Lock toggle, clinician/unit, chain check, licenses, wipe
│   ├── android/
│   │   ├── build.gradle                   # SDK 37/36/24, NDK 27.1.12297006, Kotlin 2.2.0, subproject .cxx MAX_PATH redirect
│   │   ├── settings.gradle                # Includes :app and :pdfexport (../../json_to_pdf/pdfexport)
│   │   ├── gradle.properties              # newArchEnabled=true, hermesEnabled=true, builtInKotlin=false, newDsl=false
│   │   ├── gradlew / gradlew.bat / gradle/wrapper/ (Gradle 9.4.1)
│   │   └── app/
│   │       ├── build.gradle               # debuggableVariants=[], noCompress onnx, R8+shrinkResources, ABI splits, signing
│   │       ├── debug.keystore             # Local debug/sideload keystore (android / androiddebugkey)
│   │       ├── proguard-rules.pro         # Keeps com.fieldtorecord.pdf**, pdfexport**, ai.onnxruntime**
│   │       └── src/
│   │           ├── main/
│   │           │   ├── AndroidManifest.xml          # Only RECORD_AUDIO; allowBackup=false; cleartext=false; FileProvider
│   │           │   ├── assets/
│   │           │   │   ├── medasr/
│   │           │   │   │   ├── medasr_int8.onnx     # 106,530,816 B (101.60 MB), Git LFS tracked
│   │           │   │   │   ├── medasr_vocab.json    # 5,142 B, 512 SentencePiece/CTC tokens
│   │           │   │   │   └── mel_filters.json     # 172,104 B, 257x128 mel filterbank matrix
│   │           │   │   └── licenses/                # APACHE-2.0, HAI-DEF Terms/Prohibited Use, NOTICE, ORT MIT, 3rd-party
│   │           │   ├── java/com/fieldtorecord/
│   │           │   │   ├── MainActivity.kt          # FLAG_SECURE in non-debug builds, Fabric delegate
│   │           │   │   ├── MainApplication.kt       # Registers PdfExportPackage manually
│   │           │   │   └── pdf/
│   │           │   │       ├── PdfExportPackage.kt  # ReactPackage exposing PdfExportModule
│   │           │   │       ├── PdfExportModule.kt   # 1,567 LOC, 28 @ReactMethods: Audio, MedASR ORT, PDF, Crypto, QR, FS
│   │           │   │       ├── MedAsrDecoder.kt     # 1,341 LOC: Preprocessor, Clinical ITN, Hotword CTC Beam Decoder
│   │           │   │       ├── MedAsrDenoiser.kt    # 359 LOC: sqrt-Hann FFT spectral gate + narrow-band siren attenuator
│   │           │   │       └── SecureKeystoreCrypto.kt # Android Keystore AES-256-GCM (CNENC1:) + zlib QR (CNZ1:)
│   │           │   └── res/
│   │           │       ├── drawable/rn_edit_text_material.xml
│   │           │       ├── mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher{,_round}.png
│   │           │       ├── values/{strings.xml,styles.xml}
│   │           │       └── xml/{data_extraction_rules.xml,full_backup_content.xml,file_paths.xml}
│   │           ├── debug/
│   │           │   ├── AndroidManifest.xml          # Adds INTERNET + cleartext ONLY for debug/Metro builds
│   │           │   └── res/xml/network_security_config.xml # Cleartext allowed only for 10.0.2.2, 127.0.0.1, localhost
│   │           └── release/
│   │               └── AndroidManifest.xml          # tools:node="remove" on INTERNET, ACCESS_NETWORK_STATE, ACCESS_WIFI_STATE
│   └── ios/                               # UNIMPLEMENTED default React Native template boilerplate (no native modules)
│
├── json_to_pdf/                           # Standalone + linked native Kotlin Android :pdfexport library (zero ML deps)
│   ├── build.gradle.kts / settings.gradle.kts / gradle.properties / gradlew* / gradle/ (standalone Gradle 8.10.2, AGP 8.7.3)
│   ├── README.md
│   ├── samples/full_structured_preview.pdf
│   └── pdfexport/
│       ├── build.gradle.kts               # compileSdk 35 (isolated), minSdk 24, JVM 17, kotlinx-coroutines-android:1.9.0
│       ├── consumer-rules.pro             # Comment-only stub
│       └── src/
│           ├── main/
│           │   ├── AndroidManifest.xml    # Empty <manifest />
│           │   └── java/com/fieldtorecord/pdfexport/
│           │       ├── model/{PdfBlock.kt,PdfDocumentInput.kt}
│           │       ├── mapper/JsonToPdfMapper.kt      # Defensive org.json parser (SimpleDateFormat API-1 safe)
│           │       ├── engine/{PdfConfig.kt,PdfMeasurePass.kt,QrCodeEncoder.kt,NativePdfRenderer.kt}
│           │       └── io/{PdfExportManager.kt,PdfFileWriter.kt}
│           ├── test/java/com/fieldtorecord/pdfexport/ # 8 JVM unit tests
│           │   └── {JsonToPdfMapperTest.kt,QrCodeEncoderTest.kt,TestJsonFixtures.kt}
│           └── androidTest/java/com/fieldtorecord/pdfexport/ # 3 instrumented tests
│               └── {PdfExportInstrumentedTest.kt,AndroidTestFixtures.kt}
│
├── edge_server/                           # OPTIONAL reference Python FastAPI gateway (NOT called by Android)
│   ├── __init__.py
│   ├── app.py                             # FastAPI v1.1.0, 9 routes (8 REST + 1 WS), auth, CORS, security headers, lock
│   ├── ledger.py                          # Thread-safe SQLite WAL SHA-256 v2 hash-chain audit ledger
│   ├── fhir_mapper.py                     # AuditLedger record -> FHIR R4 collection Bundle
│   ├── pdf_mapper.py                      # Extraction JSON -> ClinicalNote entries + json_to_pdf schema (15 warning labels)
│   ├── requirements.txt                   # FastAPI, uvicorn, PyAV, onnxruntime, faster-whisper, sounddevice, pytest, etc.
│   ├── requirements-ner.txt               # Optional torch, transformers, safetensors for d4data/biomedical-ner-all
│   ├── data/ledger.db                     # Local gitignored SQLite WAL DB (53,248 B, user_version=1)
│   └── tests/test_gateway.py              # 10 integration tests
│
├── speech-to-text-engine-main/            # OPTIONAL reference Python STT engine (NOT used by Android)
│   ├── pyproject.toml                     # Package stt-engine v0.1.0, Python >=3.10
│   ├── README.md / API_ROUTES.md / run.sh / .gitignore
│   ├── models/                            # Gitignored local model cache
│   │   ├── silero_vad.onnx                # 2,204,103 B (2.10 MB), Silero VAD v5
│   │   └── faster-whisper-base.en/        # 147,772,310 B (140.93 MB); model.bin = 145,216,508 B (138.49 MB)
│   ├── scripts/
│   │   ├── download_models.py             # Downloads Silero VAD + Systran/mobiuslabsgmbh Whisper models (default: tiny.en!)
│   │   ├── benchmark.py                   # VAD & Whisper latency/RTF microbenchmark (default: base.en)
│   │   └── evaluate_edge_tradeoff.py      # Asset size, denoise SNR, VAD/ASR RTF, RAM & optional manifest WER/recall
│   ├── src/stt_engine/
│   │   ├── __init__.py                    # Exports v0.1.0 API
│   │   ├── config.py                      # EngineConfig dataclass (default base.en, beam=3, 16 kHz, 512-sample frames)
│   │   ├── audio.py                       # RingBuffer, MicrophoneStream (sounddevice + Linux fallback), wave/PyAV decoders
│   │   ├── vad.py                         # SileroVAD (v5/v4 auto-detect, ORT CPU) + SpeechSegmenter
│   │   ├── isolation.py                   # Butterworth HPF, spectral gate, siren detector, 42-D speaker embedder, diarization
│   │   ├── asr.py                         # OfflineASR wrapping faster-whisper WhisperModel (local_files_only=True)
│   │   ├── postprocess.py                 # Clinical ITN (numbers, times, brands, units, BP, SpO2, abbreviations)
│   │   ├── pipeline.py                    # STTPipeline (mic/WAV/samples/streaming queue, priority for finals)
│   │   ├── cli.py                         # CLI entrypoint (default --model tiny.en!)
│   │   └── server.py                      # Stdlib HTTP/1.1 + RFC 6455 WS server on 127.0.0.1:8765
│   └── tests/                             # 7 files, 14 test functions
│       └── {test_audio_buffer,test_isolation,test_pipeline_offline,test_pipeline_stream_shutdown,test_postprocess,test_server,test_vad_segmenter}.py
│
└── Field-to-Record-main/                  # OPTIONAL reference Python clinical NLP engine (NOT used by Android)
    ├── main.py                            # CLI wrapper calling process_transcript()
    ├── requirements.txt                   # torch, transformers, safetensors, pytest (no jsonschema)
    ├── data/sample_transcripts.json       # 6 sample transcript strings
    ├── schemas/clinical_event_schema.json # JSON Schema Draft 2020-12 (16 top-level props, 8 required)
    ├── nlp/
    │   ├── __init__.py                    # Exports process_transcript
    │   ├── preprocessing.py               # NFKC/whitespace cleanup (NOT called by json_generator.py!)
    │   ├── event_segmenter.py             # MEDICATION / PROCEDURE / OBSERVATION / OTHER splitter
    │   ├── rule_extractor.py              # Doses, routes, clock times, 201 unique meds, INN stems, guards
    │   ├── negation_detector.py           # 6-status classifier with later-override logic
    │   ├── normalizer.py                  # Loads shared/med_lexicon.json, 57 route aliases, 35 unit aliases, safety checks
    │   ├── ner_extractor.py               # Optional Hugging Face token-classification wrapper (d4data/biomedical-ner-all)
    │   ├── entity_linker.py               # Clause-zoned linking, pre-nominal dose ownership, time assignment
    │   └── json_generator.py              # 1,187-LOC orchestrator -> 16-key structured extraction dict
    ├── test_event_segmenter.py            # 8 tests
    ├── test_status.py                     # 1 parametrized test (7 cases)
    └── tests/
        └── {test_extraction_fixes,test_integration_events,test_negation,test_pipeline}.py # 36 test functions
```

> **Ignored / transient local directories (not committed):** `.cxx/` (CMake staging for Windows `MAX_PATH`), `.venv/` (Python `3.12.10` WindowsApps venv), `.pytest_cache/`, `edge_server/data/` (SQLite WAL DB), `speech-to-text-engine-main/models/`, `node_modules/`, `build/`.
> **Recently deleted from working tree (still in Git HEAD `7121be4`):** `docs/` (`PITCH_AND_FAQ.md`, `demo_output/*`), `edge_server/scripts/` (`demo_noisy_pipeline.py`, `mix_demo_audio.py`), `FUNCTIONALITY_GAPS_REVIEW.md`.

---

## 4. Models, Signal Processing & Bundled Assets

### 4.1 Model Summary Table

| Component | Model / Algorithm | Where Used | Local Path & Exact Size | Runtime / Precision | License / Origin |
| --- | --- | --- | --- | --- | --- |
| **Android Offline ASR** | `moisf56/medasr-conformer-ctc-int8-onnx` (derived from `google/medasr`) | Android APK (primary) | `field-to-record-android-main/android/app/src/main/assets/medasr/medasr_int8.onnx` (**106,530,816 B / 101.60 MB**) | ONNX Runtime Android `1.32.0` (INT8, CPU, up to 4 intra-op threads) | Google **HAI-DEF** Terms & Prohibited Use Policy (vocab/mel reference: Apache 2.0) |
| **Android DSP Denoiser & Siren Gate** | Pure-Kotlin STFT spectral subtraction + narrow-band siren/tonality gate | Android APK (primary) | `MedAsrDenoiser.kt` (**0 B extra ML**) | CPU `FloatArray`, 512-pt sqrt-Hann FFT, 50% overlap | Project code |
| **Android QR Encoder** | Pure-Kotlin & pure-TS ISO/IEC 18004 encoder (v1–v10, Byte, EC-L) | Android APK (primary) | `QrCodeEncoder.kt` & `qrCode.ts` (**0 B extra ML**) | Pure CPU | Project code |
| **Edge Reference ASR** | `Systran/faster-whisper-base.en` (commit `3d3d5dee26484f91867d81cb899cfcf72b96be6c`) | Optional Python backend | `speech-to-text-engine-main/models/faster-whisper-base.en/model.bin` (**145,216,508 B / 138.49 MB**; folder **147,772,310 B / 140.93 MB**) | CTranslate2 via `faster-whisper` (`compute_type="int8"`, `cpu_threads=4`, `beam_size=3`) | MIT (Whisper/Systran) |
| **Edge Reference VAD** | Silero VAD v5 (`silero_vad.onnx`) | Optional Python backend | `speech-to-text-engine-main/models/silero_vad.onnx` (**2,204,103 B / 2.10 MB**) | ONNX Runtime CPU (`intra_op=1`, `inter_op=1`, `ORT_ENABLE_ALL`) | MIT (snakers4/silero-vad) |
| **Edge Reference Speaker Embedder** | `AcousticSpeakerEmbedder` (42-D acoustic features) | Optional Python backend | `isolation.py` (**0 B extra ML**; no PyTorch/pyannote) | NumPy FFT (`n_fft=512`, `hop=160`) | Project code |
| **Optional Biomedical NER** | `d4data/biomedical-ner-all` | Optional Python NLP / `edge_server` | **NOT cached on disk** (`~/.cache/huggingface/hub/models--d4data--biomedical-ner-all` absent) | Hugging Face `transformers` `token-classification` (`device=-1`, `aggregation_strategy="simple"`) | Optional extra (`edge_server/requirements-ner.txt`) |

> **Removed legacy model:** Vosk (`vosk-model-small-en-us-0.15`) was removed earlier (~39.3 MB assets + native libs saved). No model export/quantization scripts exist inside this repo.

### 4.2 Exact Bundled Android Assets (`field-to-record-android-main/android/app/src/main/assets/`)

| Asset Path | Exact Bytes | SHA-256 | Notes |
| --- | ---: | --- | --- |
| `medasr/medasr_int8.onnx` | `106,530,816` | `11DE0FB59CAC1BFE89ABC43A685408A6EBA8CD29826B761BE0991F27E5A0441B` | Git LFS; `noCompress`; verified in `PdfExportModule.kt` |
| `medasr/medasr_vocab.json` | `5,142` | `B368E245D88BD73AFCD4D2E712D3F56E6B25B94030408B6021F77F5723AD5A56` | `512` tokens (`["<epsilon>","<s>","</s>","<unk>",...,"%","q","+","{"]`; SentencePiece `\u2581`) |
| `medasr/mel_filters.json` | `172,104` | `8958E1D07E1CA50818DCADE5BA567C5A065AEADFCFFCDD6D61B585094748E3D0` | `257 × 128` matrix (`FFT_SIZE/2 + 1 × MEL_BIN_COUNT`) |
| `licenses/APACHE-2.0.txt` | `11,358` | `CFC7749B96F63BD31C3C42B5C471BF756814053E847C10F3EB003417BC523D30` | Apache 2.0 text |
| `licenses/HAI-DEF-PROHIBITED-USE-POLICY.html` | `75,207` | `BF2CFF3756903D5B5C77C4897DFEE430AE3AB49D2E0A4AA6FB33974CB4BA613C` | Google HAI-DEF Prohibited Use Policy (contains upstream `#demo-apps` nav link) |
| `licenses/HAI-DEF-TERMS.html` | `84,730` | `7D6F4CA34D8A562E68C4C1A04CF5BCF1DD64D9FAAA1BB12D10485ED84C44EB1E` | Google HAI-DEF Terms of Use |
| `licenses/NOTICE.txt` | `645` | `552EE675C022C656854407FC3AE77B7BE8C706B98B8F00E4846BE84BF6F9094E` | Attribution notice |
| `licenses/ONNX-RUNTIME-MIT.txt` | `1,073` | `2F07C72751AED99790B8A4869CF2311DF85A860B22DED05FA22803587A48922C` | ONNX Runtime Android MIT license |
| `licenses/THIRD_PARTY_NOTICES.txt` | `893` | `565A2DD7B16379E6A3324E5172AC08E5A7BDBEDFDC0CCAAA6D2BB21FE6204370` | Provenance summary (`moisf56/medasr-conformer-ctc-int8-onnx`, `moisf56/capsule`) |

### 4.3 Android MedASR ONNX Inference Contract (`PdfExportModule.kt`)
- Copied once from APK `assets/medasr/medasr_int8.onnx` to `filesDir/medasr/medasr_int8.onnx` with byte-size & SHA-256 verification. `OrtSession` is cached across calls (`intraOpNumThreads = max(1, min(4, availableProcessors()))`).
- **Feature extraction:** `SAMPLE_RATE = 16000`, Hann `WINDOW_SIZE = 400` (25 ms), `HOP_SIZE = 160` (10 ms), `FFT_SIZE = 512` (`FFT_BITS = 9`), `MEL_BIN_COUNT = 128`, sparse mel filters (`mel_filters.json`), `ln(max(melSum, 1e-5))`.
- **Inputs:** `input_features` (`float32[1, frameCount, 128]`), `attention_mask` (`bool[1, frameCount]`, all `true`).
- **Output:** `result[0]` logits (`float32[1, timeSteps, 512]`).
- **Chunking:** `MEDASR_CHUNK_SAMPLES = 480000` (30 s), `MEDASR_CHUNK_OVERLAP_SAMPLES = 32000` (2 s); `splitAudioOnPauses` prefers low-energy pauses inside `[18s, maxChunk]`. Progress emitted via `MedAsrProgress` event per chunk.
- **Decoding (`MedAsrCtcBeamDecoder`):** `beamWidth = 16`, `topK = 12`, `blankId = 0`, ignores `<s>`/`</s>`/`<epsilon>`, blank fast-path `blankLogProb > -0.002`, case-insensitive beam merging, EMS hotword trie (`maxWordBonus = 1.45`, `CONTEXT_EXTRA_BONUS = 0.30`, `SHORT_ABBREV_BONUS = 0.55`, `PHRASE_BIGRAM_BONUS = 0.35`, partial cap `0.45`), extracts top-5 N-best + Levenshtein-aligned `uncertainWords` (`UNCERTAINTY_SCORE_GAP = 2.5`), converts `\u2581` → space, `<unk>` → `" [unclear] "`, `{period}`/`{comma}`/`{new paragraph}` tokens.

### 4.4 Supported Edge Whisper Model Registry (`speech-to-text-engine-main/scripts/download_models.py`)
`tiny.en` (`Systran/faster-whisper-tiny.en`), `base.en` (`Systran/faster-whisper-base.en` — **only Whisper model currently downloaded**), `small.en` (`Systran/faster-whisper-small.en`), `medium.en` (`Systran/faster-whisper-medium.en`), `distil-large-v3` (`Systran/faster-distil-whisper-large-v3`), `large-v3-turbo` (`mobiuslabsgmbh/faster-whisper-large-v3-turbo`).

---

## 5. Module-by-Module Deep Dive

### 5.1 Android React Native App (`field-to-record-android-main/`)

**Stack & Exact Versions (`package.json`):**
- Node engine: `>= 22.11.0` · React `19.3.0` · React Native `0.88.2` (New Arch `newArchEnabled=true`, Hermes `hermesEnabled=true`)
- Navigation: `@react-navigation/native ^7.5.3`, `@react-navigation/native-stack ^7.21.2`, `react-native-screens ^4.31.0`, `react-native-safe-area-context ^5.5.2`
- Storage: `@react-native-async-storage/async-storage ^2.2.0`
- Audio playback (+ non-Android fallback recording): `react-native-nitro-sound ^0.2.25`, `react-native-nitro-modules ^0.37.2`
- Tooling: TypeScript `^6.0.3`, Jest `^29.6.3`, ESLint `^8.19.0`, Prettier `2.8.8`, RN CLI `20.2.0`
- Scripts: `android`, `ios`, `lint` (`eslint .`), `start`, `test` (`jest`)

**Navigation & App Shell (`App.tsx`):**
- Wraps tree in `AppErrorBoundary` → `SafeAreaProvider` → `StatusBar (light-content)` → `NavigationContainer` → native stack (`MainTabs`, `Transcript`, `Note`, `Pdf`).
- `MainTabsScreen` keeps all 3 tabs (`Record`, `ViewRecords`, `Profile`) mounted (`display: 'none'` when inactive) so recording, search, and edits survive tab switches.
- **Non-blocking Device Lock:** When `history-device-lock-v1 === 'true'`, `ViewRecords` and `Profile` (never `Record`) require `PdfExport.confirmDeviceCredential()`; resets `historyUnlocked = false` on `AppState` → `'background'`.

**Every `src/` File (27 files):**

| File | LOC | Key Exports & Responsibilities |
| --- | ---: | --- |
| `src/types.ts` | 187 | `Dosage`, `PatientInfo`, `IncidentInfo`, `StructuredAllergy`, `AllergyConflict`, `HandoverSummary`, `ReviewStatus` (`PENDING\|APPROVED\|EDITED\|REJECTED`), `NoteEntry` (`MedicationAdministration\|Procedure`), `ObservationEntry`, `VitalEntry`, `PdfDocumentJson`, `ClinicalNote` (`sealScope?: 'local'\|null`), `HistoryItem` (`local\|unverified\|pending`), `ClinicianProfile`, `LedgerVerifyResult`, `BottomTabKey`, `RootStackParamList`. |
| `src/theme.ts` | 22 | Dark matte tokens: `background #0D1117`, `surface #161B22`, `surfaceRaised #1F2630`, `border #2D3643`, `primary #2563EB`, `danger #DC2626`, `success #16A34A`, `warning #D97706`, `text #F8FAFC`, `textMuted #CBD5E1`. |
| `src/api.ts` | 155 | Pure on-device facade (**zero `fetch`/network**): `extractNote`, `amendNote`, `verifyLocalChain`, `getHistory` (marks all `'local'` items `'unverified'` if chain verification fails). |
| `src/localLedger.ts` | 250 | Encrypted append-only hash-chain ledger (`local-ledger-blocks-v1`, `GENESIS_HASH='0'.repeat(64)`). `sealLocalRecord` (idempotent on same `encounterId` + `payloadHash`), `nextLocalAmendmentId` (`<root>#v<max+1>`), `amendLocalRecord`, `verifyLocalLedger`, `verifyLocalBlock`, `clearLocalLedger`. |
| `src/storage.ts` | 252 | Split encrypted storage (`notes-index-v3`, `note-payload-v3:<id>`, `MAX_HISTORY_ITEMS = 1000`, never evicts `'pending'` drafts; strips `note.pdfDocument`; converts legacy `'verified'` → `'local'`; migrates & deletes `notes-history-v2`). Plain AsyncStorage keys: `clinician-profile-v1` (default `'Field Paramedic'`/`'Medic 1'`), `medasr-terms-accepted-v1`, `history-device-lock-v1`. |
| `src/offlineExtraction.ts` | 1,586 | Deterministic offline extractor: `extractOfflineEntries`, `extractOfflineNoteData`. Spoken-number/brand/unit ITN, 64+ generic rules + dynamic `med_lexicon.json` brand/combo rules (`DYNAMIC_BRAND_RULES` runs ahead of `MEDICATION_RULES`; `require_strength_or_cue` gate for `pan`), joined strengths (`Dolo650`), fuzzy recovery (`ASR_FUZZY_MATCH`), INN suffix fallback, combo expansion (`VERIFY_COMBINATION_DOSE`), pre-nominal dose linking, relative time resolution `(~HH:MM)`, safety flags (`DOSE_OUT_OF_RANGE`, `UNUSUAL_ROUTE`, `STRENGTH_MISMATCH`), procedure details + O2 flow + DNR CPR override + confirmations, observations (`PRESENT`/`NEGATED`/`UNCERTAIN`), **4-tier vitals (`NORMAL`/`LOW`/`HIGH`/`CRIT`)**, alerts + structured allergies + 6 cross-class conflict groups, PMH/home meds, patient, incident, `SAMPLE`/`MIST`. |
| `src/medicalTermCorrector.ts` | 799 | Suggestion-only post-ASR corrector: `findMedicalTermSuggestions`, `recoverMedicationTerm`, `applyMedicalTermSuggestion`, `applyAllSafeSuggestions`. 3 passes: (0) acoustic N-best (`acoustic-alternative`/`lasa-check`), (1) 2–4 word splits + phonetic phrases, (2) known typos, fused splits, Soundex/clinicalPhonetic/consonantSkeleton/Damerau-Levenshtein. Contains 15 `LASA_GROUPS` (always `ambiguous: true`). |
| `src/data/med_lexicon.json` | 148 | Byte-identical copy of `shared/med_lexicon.json` (see §5.5). |
| `src/native/PdfExport.ts` | 377 | Typed wrapper over `NativeModules.PdfExportModule` + `NativeEventEmitter` (`MedAsrProgress`, `LiveAudioLevel`, `LiveAudioError`). Safe no-op/null fallbacks off Android. |
| `src/utils/sha256.ts` | 139 | Zero-dep FIPS 180-4 `sha256Hex()` + `canonicalJson()` (omits `undefined`, sorts keys lexicographically). |
| `src/utils/secureStorage.ts` | 30 | `secureGetItem` (passes through unencrypted legacy strings), `secureSetItem` (`CNENC1:` AES-256-GCM), `secureRemoveItem`. |
| `src/utils/fhirExport.ts` | 171 | `buildFhirR4Bundle(note)`: FHIR R4 `collection` Bundle (`Patient`, `Encounter` `EMER`, `MedicationAdministration` preserving spoken brand, `Procedure`, vital `Observation`, `AllergyIntolerance`, `meta.tag` audit hash). |
| `src/utils/pdfPayload.ts` | 364 | `WARNING_LABELS` (15 codes) + `buildPdfJsonFromNote(note, transcriptFallback?, verificationValid?)`. Rejects cached `pdfDocument` when `verificationValid` is `false`/`null`; adds vital trend arrows (`↑`/`↓`/`→`), `FHIR Bundle ID`, `SAMPLE`/`MIST`, prior history before raw transcript appendix, honest status labels (`LOCAL SEAL`, `PROVISIONAL (UNSEALED)`, `TAMPER DETECTED`, `UNVERIFIED`). |
| `src/utils/qrCode.ts` | 445 | Pure-TS ISO/IEC 18004 QR encoder (v1–v10, Byte, EC-L, max 271 UTF-8 B) + `buildHandoverQrPayload(note)` (compact JSON `<= 270 B` with `app:'CN'`, `id`, `u`, `cc`, `al`, `cf`, top-3 `m`/`v`, 16-char `h`). |
| `src/components/BottomNavBar.tsx` | 133 | 3-tab dock (`RECORD`, `HISTORY`, `PROFILE`) + pending badge (`99+` cap). |
| `src/components/Button.tsx` | 82 | Variants: `primary`, `danger`, `emergency`, `secondary`, `outline`; `minHeight: 56`. |
| `src/components/Card.tsx` | 18 | Surface card container (`borderWidth: 1.5`). |
| `src/components/ErrorState.tsx` | 34 | Error panel with `Problem` badge, message, offline hint, retry button. |
| `src/components/QrCodeMatrix.tsx` | 67 | Pure RN `<View>` QR renderer (`size=196` default, 4-module white quiet zone). |
| `src/components/StatusBadge.tsx` | 34 | Pill status badge (`success`/`danger`/`warning`). |
| `src/components/TopStatusHeader.tsx` | 116 | 1s clock, `CORTEX NOVA` brand, optional `REC MM:SS`, `ON-DEVICE` / draft badge. |
| `src/screens/RecordScreen.tsx` | 563 | Mic permission flow, native `startLiveAudioCapture()` 16 kHz PCM WAV (dB/clip meter; non-Android nitro-sound fallback), pause/resume/cancel/stop, `BackHandler` guard, typed-note draft/extract. |
| `src/screens/TranscriptScreen.tsx` | 665 | First-run HAI-DEF terms `Alert` (`medasr-terms-accepted-v1`), `transcribeMedicalAudioDetailed` progress/cancel, DSP SNR & filtered-segment log, suggestion chips, `nitro-sound` replay (`-5s`/`+5s`, `1x/1.25x/1.5x`), persists WAV + deletes temp cache WAV. |
| `src/screens/NoteScreen.tsx` | 1,338 | Auto-extracts+seals on mount, audio replay + SHA-256, conflict banner, structured allergies, alerts, 4-tier vitals, editable meds/procedures/patient/disposition/transcript, `SAMPLE`/`MIST`, quick-add prior conditions/home meds (`#v2` amendment), **Safety Interlock Modal** blocking `APPROVE & SIGN OFF` until hazards are ticked & logged in `amendmentNote`. |
| `src/screens/PdfScreen.tsx` | 455 | Re-verifies ledger on mount, compresses QR via `compressQrPayload` (`CNZ1:` if shorter and `<= 270` chars), toggles `LETTER`/`A4`, `TRANSCRIPT ON/OFF`, QR visibility, watermark caching (`${pageSize}\|${watermark}\|${payload}`), Open/Save Downloads/Share PDF/Print/Share JSON/FHIR R4/TXT. |
| `src/screens/HistoryScreen.tsx` | 553 | 150 ms debounced search, `ALL`/`SEALED`/`DRAFTS`/`ALERT` filters, pull-to-refresh `FlatList`, tamper alert banner, draft seal/provisional PDF/delete actions. |
| `src/screens/ProfileScreen.tsx` | 450 | Native `getSecurityPosture()` summary, Device Lock toggle, clinician/unit editor, `VERIFY ON-DEVICE CHAIN` + batch seal drafts, storage stats (MB), bundled license viewer modal, Export Local Backup JSON, reset terms prompt, wipe all local records. |

### 5.2 Android Kotlin Native Layer (`field-to-record-android-main/android/app/src/main/java/`)

- **`com.fieldtorecord.MainActivity`** (`MainActivity.kt`, 34 LOC): `getMainComponentName() = "FieldToRecord"`; sets `WindowManager.LayoutParams.FLAG_SECURE` when `!BuildConfig.DEBUG`; passes `null` to `super.onCreate(null)`; uses `DefaultReactActivityDelegate(..., fabricEnabled)`.
- **`com.fieldtorecord.MainApplication`** (`MainApplication.kt`, 28 LOC): manually adds `PdfExportPackage()` alongside autolinked packages; calls `loadReactNative(this)`.
- **`com.fieldtorecord.pdf.PdfExportPackage`** (`PdfExportPackage.kt`, 16 LOC): registers `PdfExportModule`.
- **`com.fieldtorecord.pdf.SecureKeystoreCrypto`** (`SecureKeystoreCrypto.kt`, 137 LOC):
  - Keystore `"AndroidKeyStore"`, alias `"cortex_nova_pii_key_v1"`, `"AES/GCM/NoPadding"`, 256-bit key, 128-bit tag, `setRandomizedEncryptionRequired(true)`, StrongBox (`API >= 28` + `FEATURE_STRONGBOX_KEYSTORE`) with TEE fallback.
  - Encryption envelope: `"CNENC1:<ivBase64NoWrap>:<ctBase64NoWrap>"` (`decrypt` returns plaintext unchanged if prefix absent).
  - QR compression envelope: `"CNZ1:<base64NoWrap>"` (`Deflater.BEST_COMPRESSION`; `Inflater` caps output at `65,536 B`).
- **`com.fieldtorecord.pdf.MedAsrDenoiser`** (`MedAsrDenoiser.kt`, 359 LOC):
  - `SAMPLE_RATE = 16000`, `FFT_SIZE = 512`, `HALF_BINS = 257`, `HOP = 256`, `sqrtHann` 50%-overlap COLA window.
  - Pass 1 (siren/alarm soft gate): `SIREN_WINDOW_SAMPLES = 8000` (500 ms), `SIREN_HOP_SAMPLES = 4000` (250 ms), vocal band 250–3600 Hz, flags `"narrowband_siren"` (`avgPeakRatio > 0.42`) or `"non_vocal_noise"` (`avgOutBand > 0.80`), skips `rms < 0.01f`, attenuates to `0.15f` smoothed alpha `0.01f`, merges segments within `0.05 s`.
  - Pass 2 (spectral subtraction): bypassed if `snrBefore >= 24.0 dB` or p15 floor `< 0.002f`; `OVER_SUBTRACT = 1.35`, `MIN_SPECTRAL_GAIN = 0.22` (preserves unvoiced consonants), `GAIN_SMOOTH_PREV = 0.65`.
- **`com.fieldtorecord.pdf.MedAsrDecoder`** (`MedAsrDecoder.kt`, 1,341 LOC):
  - `MedAsrAudioPreprocessor`: DC removal → 2nd-order Butterworth HPF (`85 Hz`, Q=`1/√2`) → silence gate (`rms < 0.002f` / `peak < 0.015f`) → silence trim (`160 ms` pad) → quiet boost (target `0.70`, max `8.0×`); `applyGentleProximityGate(floorGain=0.35f)`; `splitAudioOnPauses` (<=30 s chunks, 2 s fallback overlap); `mergeSegments` (up to 32-word overlap match).
  - `MedAsrClinicalItn`: spoken numbers, times, brands/strengths, medical units, spaced abbreviations, BP `"/"`, SpO2 `"%"`, ages `"-year-old"`.
  - `MedAsrCtcBeamDecoder`: detailed in [§4.3](#43-android-medasr-onnx-inference-contract-pdfexportmodulekt).
- **`com.fieldtorecord.pdf.PdfExportModule`** (`PdfExportModule.kt`, 1,567 LOC) — **all 28 `@ReactMethod`s:**
  - Events/lifecycle: `addListener`, `removeListeners`
  - Audio capture/storage: `startLiveAudioCapture` (`AudioRecord.VOICE_RECOGNITION`, writes `cacheDir/live-<uuid>.wav`, max `57,600,000 B` = 30 min, min free disk `5 MB`, purges stale >24h on init), `pauseLiveAudioCapture`, `resumeLiveAudioCapture`, `stopLiveAudioCapture`, `persistAudioFile` (copies to `filesDir/audio/<safeId>.wav` + SHA-256), `deleteLocalFile` (scoped to `cacheDir`, `filesDir`, `externalCacheDir`), `getLocalStorageStats`
  - MedASR transcription: `transcribeMedicalAudio`, `transcribeMedicalAudioDetailed`, `cancelMedicalTranscription`
  - PDF export/actions: `exportToDownloads`, `exportToDownloadsWithConfig`, `exportToCache`, `exportToCacheWithConfig`, `openPdf`, `sharePdf`, `shareTextContent`, `printPdf`
  - Security/Crypto/QR/Licenses: `encryptSensitiveText`, `decryptSensitiveText`, `getSecurityPosture`, `confirmDeviceCredential`, `compressQrPayload`, `decompressQrPayload`, `listBundledLicenses`, `getBundledLicenseText`

### 5.3 Native PDF Library (`json_to_pdf/pdfexport/`)
Namespace: `com.fieldtorecord.pdfexport` · Runtime dep: only `kotlinx-coroutines-android:1.9.0` (built on `android.graphics.pdf.PdfDocument`).
- `model/PdfBlock.kt` — `sealed interface PdfBlock`: `HeaderBannerBlock`, `CalloutBlock`, `KeyValueGridBlock`, `TableBlock`, `TextSectionBlock`, `SealBlock`.
- `model/PdfDocumentInput.kt` — `PdfStatusSeverity { NORMAL, WARNING, CRITICAL }`, `PdfTableSection`, `PdfTextSection`, `PdfSealSection`, `PdfDocumentInput`.
- `mapper/JsonToPdfMapper.kt` — Defensive `org.json` parser using `SimpleDateFormat` + `TimeZone` (API-1 safe, no `java.time` desugaring needed; secondary `ZoneId` constructor for JVM tests). Maps severity synonyms (`PROVISIONAL` → `WARNING`, `ALERT`/`URGENT` → `CRITICAL`). Strips control chars except `\t\n\r`.
- `engine/PdfConfig.kt` — `PageSize.LETTER (612×792 pt)`, `PageSize.A4 (595×842 pt)`, margins `36 pt`, header `42 pt`, footer `30 pt`, optional watermark, `zebraStriping = true`.
- `engine/PdfMeasurePass.kt` — Fast heuristic height/pagination estimator.
- `engine/QrCodeEncoder.kt` — Pure-Kotlin ISO/IEC 18004 QR encoder (v1–v10, Byte, EC-L, max 271 UTF-8 B).
- `engine/NativePdfRenderer.kt` — `PdfDocument` + `StaticLayout`, `tnum` font features, repeating table headers (`(cont.)`), line-sliced text, `-35°` watermark (`alpha 0x1A`), running header/footer (`Page X of Y`), accent banner, seal card with Canvas QR (`"CORTEX_NOVA|<hash32>|<status40>"`), Clinician/Triage-RN signature lines.
- `io/PdfExportManager.kt` — Suspend exports (`Dispatchers.Default` map, `Dispatchers.IO` write), cleans pending MediaStore row on error/cancel.
- `io/PdfFileWriter.kt` — `sanitizeFileName` (116-char stem cap), `writeToCache` (`cacheDir/pdf_exports/`, purges >24h), `MediaStore.Downloads` (`IS_PENDING` atomic commit on API >= 29; `getExternalFilesDir(DIRECTORY_DOWNLOADS)` on API < 29).

### 5.4 Android Gradle, Manifests, Permissions & ProGuard
- **App build (`field-to-record-android-main/android/`):** Gradle `9.4.1`, AGP `9.2.1`, Kotlin `2.2.0`, `compileSdk 37`, `targetSdk 36`, `minSdk 24`, `buildTools 37.0.0`, `ndkVersion 27.1.12297006`, `versionCode 1`, `versionName "1.0"`.
  - `react { debuggableVariants = [] }` bundles JS/Hermes bytecode into **debug APKs too** (zero Metro required).
  - `minifyEnabled = true`, `shrinkResources = true` on `release`; keeps `com.fieldtorecord.pdf.**`, `com.fieldtorecord.pdfexport.**`, `ai.onnxruntime.**`.
  - `splits.abi`: enabled iff `-PenableAbiSplits` is passed (`universalApk false`, ABI list from `-PreactNativeArchitectures`).
  - Signing: reads `android/keystore.properties` or `KEYSTORE_PATH`/`KEYSTORE_PASSWORD`/`KEY_ALIAS`/`KEY_PASSWORD`; falls back to `debug.keystore` **only** with `-PallowDebugSign`.
  - Linked module: `:pdfexport` → `../../json_to_pdf/pdfexport` (note: standalone `json_to_pdf/` wrapper uses Gradle `8.10.2`, AGP `8.7.3`, Kotlin `2.0.21`, `compileSdk 35`, JVM `17`).
- **Manifests & XML:**
  - `src/main/AndroidManifest.xml`: `RECORD_AUDIO` only; `allowBackup="false"`, `usesCleartextTraffic="false"`, `FileProvider` (`${applicationId}.fileprovider`).
  - `src/debug/AndroidManifest.xml`: adds `INTERNET` + `cleartext=true` + `network_security_config.xml` (`10.0.2.2`, `127.0.0.1`, `localhost`).
  - `src/release/AndroidManifest.xml`: `tools:node="remove"` strips `INTERNET`, `ACCESS_NETWORK_STATE`, `ACCESS_WIFI_STATE`.
  - `data_extraction_rules.xml` & `full_backup_content.xml`: exclude `root`, `file`, `database`, `sharedpref`, `external`.
  - `file_paths.xml`: exposes `pdf_exports/` cache and `Download/` external files.
  - `strings.xml`: `app_name = Cortex Nova`.

### 5.5 Shared Clinical Lexicon (`shared/med_lexicon.json`)
- **Version:** `1.0.0` · **Size:** `9,835 B` · **SHA-256:** `CCB3A4E002DEF4BB6EA84CA93F25B4B6BD302A46FF0F125E22FA5C19E94CACC8`
- **Byte-identical copy:** `field-to-record-android-main/src/data/med_lexicon.json`
- **Top-level keys (5):** `version`, `single_brands`, `combination_brands`, `safety_rules`, `phonetic_brand_phrases` *(no `classes` or `allergies` keys here — the 6 allergy cross-reactivity groups live in code in `offlineExtraction.ts` and `json_generator.py`)*.
- **`single_brands` (43 entries → 28 unique generics, 19 aliases, 62 lookup keys):** fields `brand`, `display`, `generic`, `aliases[]`, `common_strengths_mg[]` (empty on `budecort`, `adrenor`, `loxicard`, `ketanest`), `region` (IN/UK/US/EU combos), optional `require_strength_or_cue: true` (set on `pan`). Digit-bearing aliases: `dolo650`, `dolo-650`.
- **`combination_brands` (5 entries, 7 aliases, 12 lookup keys):** `combiflam`, `augmentin` (4 `strength_variants`: `"375"`, `"625"`, `"1000"`, `"1200"`), `duolin`, `pan-d`, `deriphyllin`.
- **`safety_rules` (10 generics):**
  - `paracetamol` (`max_single_mg=1500`), `ibuprofen` (`1000`, unusual `intravenous`), `aspirin` (`650`, unusual `intravenous`/`intramuscular`), `epinephrine` (`1.5`, unusual `oral`), `morphine` (`20`), `naloxone` (`10`), `fentanyl` (`max_single_mcg=250`, `disallow_mg=true`), `nitroglycerin` (`2`), `midazolam` (`15`), `diclofenac` (`150`).
- **`phonetic_brand_phrases` (12 entries):** `call pole`→`calpol`, `cal pol`→`calpol`, `no lock zone`→`naloxone`, `more fine`→`morphine`, `lie do cane`→`lidocaine`, `die a zepam`→`diazepam`, `fent a nil`→`fentanyl`, `eco sprin`→`ecosprin`, `combi flam`→`combiflam`, `nitro stat`→`nitrostat`, `duo lin`→`duolin`, `pan d`→`pan-d`.

### 5.6 Optional Reference Edge Server (`edge_server/`)
- **FastAPI app (`edge_server/app.py`, v`1.1.0`, 745 LOC):** Adds `speech-to-text-engine-main/src` and `Field-to-Record-main` to `sys.path`; defaults `HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`; limits: `MAX_AUDIO_UPLOAD_BYTES = 50 MB`, `MAX_TRANSCRIPT_CHARS = 100,000`, `MAX_WS_BINARY_BYTES = 4 MB`.
- **Middleware / Auth / Concurrency:** `CORSMiddleware` (`EDGE_CORS_ORIGINS`), headers (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `X-Request-ID`), metadata-only logging (no PHI). Optional `EDGE_API_KEY` enforces `X-API-Key` / `Authorization: Bearer` on all routes except `GET /api/health` (WS accepts `api_key` query param, header, or Bearer; fails with code `1008`). Single `asyncio.Lock` serializes STT calls.
- **Launchers:** `start_backend.ps1` (hardcodes `0.0.0.0:8000`, runs `adb reverse tcp:8000 tcp:8000`), `start_backend.sh` (uses `EDGE_HOST`/`EDGE_PORT`, default `127.0.0.1:8000`).

| Method & Path | Auth | Summary |
| --- | --- | --- |
| `GET /api/health` | No | `status` (`ok`/`degraded`), `version`, `offline`, `asr_model`, `beam_size`, `stt_ready`, `stt_error`, `nlp_ready`, `ner_enabled`, `auth_required`, `hmac_enabled`, `ledger_blocks` |
| `POST /api/transcribe` | Yes | Multipart `file` (+ optional `isolate_voice=bool`, `enroll_file`). In-memory wave/PyAV decode → optional diarization/denoise → `OfflineASR`. Errors: `503`, `413`, `400`. |
| `POST /api/extract` | Yes | Body `ExtractRequest` (`transcript`, `encounter_id`/`encounterId`, `unit`, `clinician`, `source_audio_sha256`/`audioSha256`). Idempotent replay returns sealed payload; conflicting content returns `409`. Includes optional detached `auditHmac` if `EDGE_LEDGER_HMAC_KEY` set (not persisted in DB). |
| `GET /api/records/{encounter_id}` | Yes | Query `include_pdf=false`. Returns record + `verification`; `404` if missing. |
| `GET /api/records/{encounter_id}/fhir` | Yes | Returns FHIR R4 collection `Bundle` (`fhir_mapper.py`); `404` if missing. |
| `POST /api/records/{encounter_id}/amend` | Yes | Body `AmendRequest`. Appends immutable `<root>#v<N>` block (`supersedes`). Note: does **not** return `auditHmac`. Errors: `404`, `400`. |
| `GET /api/history` | Yes | Query `limit` (`1..500`, default `100`), `offset` (`>=0`), `search`, `include_pdf=false`. Ordered `id DESC`; returns `items`, `total_count`, `verification`. |
| `GET /api/ledger/verify` | Yes | Full genesis-to-tip chain scan reporting **all** invalid blocks (`valid`, `block_count`, `head_hash`, `invalid_block_id`, `invalid_blocks`, `reason`, `reasons`). |
| `WS /ws/transcribe` | Yes | Binary 16 kHz mono s16le PCM (`>4 MB` → `1009`) + JSON commands (`start`/`start_browser_mic`, `stop`/`stop_browser_mic` flushing trailing bytes, `cancel`). Emits `ready`, `partial`, `final`, `completed`. Closes `1011` (no STT) / `1013` (busy). |

- **SQLite Ledger (`edge_server/ledger.py`, `edge_server/data/ledger.db`):** `PRAGMA journal_mode=WAL`, `PRAGMA synchronous=NORMAL`, `PRAGMA user_version=1` (`SCHEMA_VERSION=1`), serialized via `threading.Lock`, `timeout=10.0s`. Table `ledger_blocks(id PK AUTOINCREMENT, encounter_id UNIQUE, timestamp, unit, clinician, title, transcript, payload_json, payload_hash, previous_hash, block_hash)`.
- **Mappers:** `edge_server/fhir_mapper.py` (156 LOC → FHIR R4 `Bundle`), `edge_server/pdf_mapper.py` (415 LOC → `ClinicalNote` + `json_to_pdf` schema with 15 `WARNING_LABELS`).
- **Dependencies:** `edge_server/requirements.txt` (`fastapi`, `uvicorn[standard]`, `python-multipart`, `av`, `httpx`, `numpy`, `onnxruntime`, `faster-whisper`, `sounddevice`, `huggingface-hub`, `pytest`); optional `requirements-ner.txt` (`torch`, `transformers`, `safetensors`).

### 5.7 Optional Reference STT Engine (`speech-to-text-engine-main/`)
- Package `stt-engine v0.1.0` (`pyproject.toml`, Python `>=3.10`, CLI entry points `stt-engine` & `stt-engine-server`; stale `egg-info/requires.txt` omits `av>=12.0`).
- `config.py`: `EngineConfig` defaults `sample_rate=16000`, `channels=1`, `frame_samples=512` (32 ms), `vad_threshold=0.50`, `vad_neg_threshold=0.35`, `pre_roll_ms=320`, `silence_hangover_ms=550` (standalone `SpeechSegmenter` defaults to `450`), `min_speech_ms=160`, `max_speech_ms=15000`, `asr_model_name="base.en"`, `compute_type="int8"`, `cpu_threads=4`, `beam_size=3` (partials use `1`), `enable_partials=True`, `partial_interval_ms=600`, `min_partial_audio_ms=350`.
- `vad.py`: `SileroVAD` auto-detects v5 (`state (2,1,128)` + context `64`@16 kHz / `32`@8 kHz) vs v4 (`h`/`c (2,1,64)`); `SpeechSegmenter`.
- `isolation.py` (574 LOC): `butterworth_highpass(85 Hz)`, `estimate_snr_db`, `denoise_spectral_gate` (`n_fft=512`, `hop=160`, `min_gain=0.18`, `oversubtraction=1.6`), `is_siren_or_tone`, `AcousticSpeakerEmbedder` (42-D CMVN mel means/stds + centroid/bandwidth/ZCR), `diarize_and_isolate` (`empty`/`no_speech`/`enrolled`/`single_speaker`/`clustered`; retains rejected turns for audit).
- `asr.py`: `OfflineASR` (`WhisperModel(device="cpu", local_files_only=True)`, `language="en"`, `temperature=0.0`, `initial_prompt`, hallucination filter, calls `normalize_transcript`). **Quirk:** `_DEFAULT_HOTWORDS` is defined but not passed to `transcribe()`.
- `audio.py`: `AudioRingBuffer`, `MicrophoneStream` (`sounddevice` + Linux `parecord`/`pw-record`/`arecord` fallback), fast `wave` + `PyAV` fallback decoder.
- `postprocess.py`: Python clinical ITN mirroring `MedAsrClinicalItn` (numbers, times, brands, abbreviations, units, BP, SpO2, ages).
- `pipeline.py`: `STTPipeline` (`_job_queue` maxsize `16`, drains stale partials to prioritize finals, synchronous `run_audio_samples`).
- `server.py`: Standalone stdlib HTTP/1.1 + RFC 6455 WS server on `127.0.0.1:8765` (`GET /api/health`, `POST /api/transcribe-wav`, `WS /ws`). Note: `stop_browser_mic` does not flush trailing partial bytes (unlike `edge_server/app.py`).
- `scripts/`: `download_models.py` (default `--model tiny.en`), `benchmark.py` (default `base.en`), `evaluate_edge_tradeoff.py` (default `base.en`).

### 5.8 Optional Reference Python Clinical NLP (`Field-to-Record-main/`)
- Entry: `main.py` CLI or `nlp.json_generator.process_transcript(source_text, model_name="d4data/biomedical-ner-all", use_ner=True)`.
- **No FHIR or PDF generation** inside `Field-to-Record-main/` (handled in `edge_server/`). `preprocessing.py` is **not** called by `json_generator.py` (preserves character offsets).
- **Pipeline stages:**
  1. `event_segmenter.py`: splits into `MEDICATION`/`PROCEDURE`/`OBSERVATION`/`OTHER`, preserving referential follow-ups (`it`/`that`/`this`) and separating confirmations/record-start clauses.
  2. Optional `ner_extractor.py` (`d4data/biomedical-ner-all`, sliding window `1600/200`, `min_score=0.45`, cached behind `_CACHE_LOCK`); on `RuntimeError`, sets `ner_used=False`, `ner_fallback=True`, continues deterministically.
  3. `rule_extractor.py` + `normalizer.py` + `entity_linker.py`: `COMMON_MEDICATIONS` (201 unique tokens), INN suffixes, `ROUTE_MAP` (57 → 16 targets), `UNIT_MAP` (35 → 25 targets), `BRAND_TO_GENERIC` (130 unique keys; `med_lexicon.json` overrides static `ventolin: albuterol` → `salbutamol`), pre-nominal dose ownership, case-sensitive uppercase `IN` route guard, `pan` cue guard, allergy/history/oxygen guards, 92-word fallback stoplist, `negation_detector.py` precedence (`_LATER_OVERRIDE_ADMINISTERED` → `ADMINISTERED`, else `UNCERTAIN` > `WITHHELD` > `NOT_ADMINISTERED` > `PLANNED` > `ADMINISTERED` > `NEEDS_REVIEW`).
  4. `json_generator.py` (1,187 LOC): procedures + details + O2 flow + confirmations; combo expansion (`COMBINATION_EXPANDED`, `VERIFY_COMBINATION_DOSE`); observations (double negation, uncertainty); alerts & structured allergies + 6 cross-class conflict groups; PMH/home meds; patient; incident (`EMERGENT`/`NON_EMERGENT`); **vitals with valid bounds & boolean `abnormal`** (`BP`, `HR`, `SpO2`, `RR`, `GCS`, `EtCO2`, `Temp °C/°F`, `Glucose mmol/L & mg/dL`, `Pain /10`); `SAMPLE`/`MIST` summary.
- **Output / Schema (`schemas/clinical_event_schema.json`, Draft `2020-12`):** 16 emitted top-level keys (8 `required`: `record_metadata`, `source_text`, `events`, `observations`, `vitals`, `alerts`, `historical_context`, `processing_status`). No `additionalProperties: false` and no runtime `jsonschema` validation. Undeclared nested keys accepted: `medication.normalization_type`, `medication.brand_name`, `medication.spoken_phrase`, `procedure.details`, and inner fields of `allergies_structured`/`allergy_medication_conflicts`/`handover_summary`.

### 5.9 Build Scripts (`scripts/`)
- `scripts/build_release_apk.ps1` (48 lines): params `-Arch <string>` (default `"arm64-v8a"`), `-AllowDebugSign`. Defaults `JAVA_HOME` to `C:\Program Files\Java\jdk-17` if unset, runs `.\gradlew.bat :pdfexport:testDebugUnitTest :app:assembleRelease --offline -PenableAbiSplits -PreactNativeArchitectures=$Arch [-PallowDebugSign]` from `field-to-record-android-main\android`, prints APK byte/MB size, SHA-256, and `adb install -r` command.

---

## 6. Cross-Module Data Contracts & Parity Matrix

### 6.1 Cryptographic & Encoding Envelopes
| Format | Definition | Where Used |
| --- | --- | --- |
| **Audit Hash Chain v2** | `payload_hash = sha256(canonical_json(core_payload))`; `block_hash = sha256(canonical_json(["v2", encounter_id, timestamp, unit, clinician, title, transcript, payload_hash, previous_hash]))`; `GENESIS_HASH = "0" * 64` | `src/localLedger.ts` & `edge_server/ledger.py` |
| **Detached HMAC** | `HMAC-SHA256(EDGE_LEDGER_HMAC_KEY, block_hash).hexdigest()` (not stored in SQLite) | `edge_server/app.py` (`POST /api/extract` only) |
| **Encrypted Storage Envelope** | `CNENC1:<12B random IV base64NoWrap>:<ciphertext+128b GCM tag base64NoWrap>` | `SecureKeystoreCrypto.kt` ↔ `src/utils/secureStorage.ts` |
| **Compressed QR Envelope** | `CNZ1:<Deflater.BEST_COMPRESSION bytes base64NoWrap>` (max decompressed `65,536 B`) | `SecureKeystoreCrypto.kt` ↔ `PdfScreen.tsx` |
| **PdfScreen QR Payload** | Compact JSON (`<= 270 B`): `{app:"CN",id,u,cc,al,cf,m[<=3],v[<=3],h:<16 hex>}` (or `CNZ1:` if shorter) | `src/utils/qrCode.ts` → `QrCodeMatrix.tsx` |
| **PDF Embedded Seal QR** | `"CORTEX_NOVA\|<hash.take(32)>\|<status.take(40)>"` | `NativePdfRenderer.kt` → `QrCodeEncoder.kt` |

### 6.2 Android (`offlineExtraction.ts`) vs. Python (`Field-to-Record-main`) Parity Differences
| Capability | Android (`offlineExtraction.ts`) | Python (`Field-to-Record-main`) |
| --- | --- | --- |
| Shared `med_lexicon.json` | Yes (identical `9,835 B`) | Yes (identical `9,835 B`) |
| Relative time resolution (`"5 mins ago (~HH:MM)"`) | **Yes** | **No** (clock times only) |
| Vital severity tiers | **4-tier** (`NORMAL`/`LOW`/`HIGH`/`CRIT`) | **Boolean** `abnormal` only |
| Biomedical NER (`d4data/biomedical-ner-all`) | No (deterministic rules only) | Optional (not currently cached) |
| `ventolin` mapping | `salbutamol` (`DYNAMIC_BRAND_RULES` first) | `salbutamol` (`med_lexicon.json` overwrites static `albuterol`) |
| `dolo650` / `pan` guards | Yes | Yes |
| 6 cross-class allergy conflict groups | Yes | Yes |
| `SAMPLE`/`MIST` handover summary | Yes | Yes |
| FHIR R4 & PDF payload mapping | Yes (`src/utils/fhirExport.ts`, `pdfPayload.ts`) | Separate (`edge_server/fhir_mapper.py`, `pdf_mapper.py`) |

---

## 7. Environment Variables Reference

| Variable | Module(s) | Default | Effect |
| --- | --- | --- | --- |
| `HF_HUB_OFFLINE` | `edge_server/app.py`, `stt_engine/asr.py`, `start_backend.*` | `"1"` | Disables Hugging Face Hub network calls |
| `TRANSFORMERS_OFFLINE` | `edge_server/app.py`, `stt_engine/asr.py`, `start_backend.*` | `"1"` | Disables Transformers network calls |
| `EDGE_LOG_LEVEL` | `edge_server/app.py` | `"INFO"` | Log level for `edge_server` |
| `STT_MODEL` | `edge_server/app.py`, `speech-to-text-engine-main/run.sh` | `"base.en"` | Whisper model suffix (`faster-whisper-<STT_MODEL>`) |
| `STT_BEAM_SIZE` | `edge_server/app.py` | `"3"` | Final ASR beam size (`>=1`) |
| `MEDICSCRIBE_USE_NER` | `edge_server/app.py` | unset (auto if cached) | Forces NER on iff `"1"` |
| `EDGE_API_KEY` | `edge_server/app.py` | `""` (auth disabled) | Protects all endpoints except `GET /api/health` |
| `EDGE_LEDGER_HMAC_KEY` | `edge_server/app.py` | `""` (disabled) | Adds `auditHmac` in `POST /api/extract` |
| `EDGE_CORS_ORIGINS` | `edge_server/app.py` | `"http://localhost,http://127.0.0.1"` | Comma-separated CORS allowlist |
| `EDGE_HOST` / `EDGE_PORT` | `start_backend.sh` only (`start_backend.ps1` hardcodes `0.0.0.0:8000`) | `"127.0.0.1"` / `"8000"` | Uvicorn bind address & `adb reverse` port |
| `STT_HOST` / `STT_PORT` / `STT_THREADS` | `speech-to-text-engine-main/run.sh` | `"127.0.0.1"` / `"8765"` / `"4"` | Standalone `stt_engine.server` config |
| `KEYSTORE_PATH` / `KEYSTORE_PASSWORD` / `KEY_ALIAS` / `KEY_PASSWORD` | `android/app/build.gradle` | unset | Production release APK signing (alternative to `android/keystore.properties`) |
| `JAVA_HOME` | `scripts/build_release_apk.ps1` | `C:\Program Files\Java\jdk-17` | JDK 17 for Gradle |
| `LOCALAPPDATA` | `start_backend.ps1` | Windows OS env | Locates `Android\Sdk\platform-tools\adb.exe` |

---

## 8. Test Suites & Exact Commands

### 8.1 Test Inventory
- **React Native Jest (`field-to-record-android-main/__tests__/`):** 4 files, 25 `test()`/`it()` cases counted on disk (`App.test.tsx`: 5, `medicalTermCorrector.test.ts`: 7, `offlineAndPdf.test.ts`: 6, `standalone.test.ts`: 7).
- **Android `:pdfexport` unit (`json_to_pdf/pdfexport/src/test/`):** 2 test classes, 8 tests (`JsonToPdfMapperTest`: 5, `QrCodeEncoderTest`: 3).
- **Android `:pdfexport` instrumented (`json_to_pdf/pdfexport/src/androidTest/`):** 1 class, 3 tests (`PdfExportInstrumentedTest`).
- **Android `:app` unit (`android/app/src/test/`):** Does not exist.
- **`edge_server/tests/test_gateway.py`:** 10 test functions (API, idempotency, tamper detection, WS PCM streaming, PyAV MP4/AAC decode, amendments, pagination, API key auth, FHIR, brand-to-generic, diarization).
- **`speech-to-text-engine-main/tests/`:** 7 files, 14 test functions (ring buffer, WAV frames, denoiser SNR, siren gate, speaker embedder, offline WAV, stream shutdown/queue drain, clinical ITN, stdlib server, VAD pre-roll/hangover/micro-clicks).
- **`Field-to-Record-main/`:** 6 test files, 45 test functions / 51 parametrized test cases (`test_event_segmenter.py`: 8, `test_status.py`: 1/7 cases, `tests/test_extraction_fixes.py`: 10, `tests/test_integration_events.py`: 14, `tests/test_negation.py`: 3, `tests/test_pipeline.py`: 9).

### 8.2 Key Commands (PowerShell on Windows)
```powershell
# Android JS checks
cd field-to-record-android-main
npx tsc --noEmit
npm run lint
npm test -- --watchAll=false

# Build & verify arm64-v8a release APK (from repo root)
.\scripts\build_release_apk.ps1 -AllowDebugSign
# Equivalent Gradle call inside field-to-record-android-main\android:
.\gradlew.bat :pdfexport:testDebugUnitTest :app:assembleRelease --offline -PenableAbiSplits -PreactNativeArchitectures=arm64-v8a -PallowDebugSign

# Debug APK (phone / emulator)
.\gradlew.bat :pdfexport:testDebugUnitTest :app:assembleDebug -PenableAbiSplits '-PreactNativeArchitectures=arm64-v8a,armeabi-v7a'
.\gradlew.bat :app:assembleDebug '-PreactNativeArchitectures=x86_64'

# Python backend setup (Python 3.12+; .venv uses 3.12.10)
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install "torch>=2.2,<3.0" --index-url https://download.pytorch.org/whl/cpu
.\.venv\Scripts\python.exe -m pip install -r edge_server\requirements.txt
.\.venv\Scripts\python.exe -m pip install --no-deps -e .\speech-to-text-engine-main
.\.venv\Scripts\python.exe speech-to-text-engine-main\scripts\download_models.py --model base.en

# Python test suites
.\.venv\Scripts\python.exe -m pytest speech-to-text-engine-main\tests -v
$env:PYTHONPATH="Field-to-Record-main"; .\.venv\Scripts\python.exe -m pytest Field-to-Record-main -v; $env:PYTHONPATH=""
.\.venv\Scripts\python.exe -m pytest edge_server\tests -v

# Optional backend launch + Android install
.\start_backend.ps1
adb install -r field-to-record-android-main\android\app\build\outputs\apk\release\app-arm64-v8a-release.apk
adb shell am start -n com.fieldtorecord/.MainActivity
```

---

## 9. Current Release APK & Benchmarks Snapshot

### 9.1 Verified Release APK (Built `2026-12-20 17:55:32 +05:30`)
- **Path:** `field-to-record-android-main/android/app/build/outputs/apk/release/app-arm64-v8a-release.apk`
- **Size:** `164,059,556 B` (**156.46 MB**, R8-minified + resource-shrunk, demo assets removed)
- **SHA-256:** `6AB4EAE08DAF13AD4F84432FC51FE42A071EA7CDD81EF79CDD4F3D2EC97BD773`
- **Key archive entries:** `assets/medasr/medasr_int8.onnx` (`101.60 MB`), `libonnxruntime.so` (`34.63 MB`, per `BENCHMARKS.md`), `libreactnative.so` (`6.72 MB`), `classes.dex` (`3.08 MB raw / 1.44 MB zip`), `libhermesvm.so` (`2.58 MB`), `assets/index.android.bundle` (`1.65 MB`).
- **Demo archive check:** `NO DEMO ENTRIES FOUND`.
- **Merged permissions (`aapt dump permissions`):** `android.permission.RECORD_AUDIO` and `com.fieldtorecord.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` only (**zero network permissions**).
- **Signing:** Local `-PallowDebugSign` (no `keystore.properties` or `KEYSTORE_PATH` configured).
- **Stale debug APK also on disk:** `app-debug.apk` (`206,068,299 B`, built `2026-12-20 17:46:10`, contains no `demo` entries).

### 9.2 Host CPU Benchmarks (from `BENCHMARKS.md`) & Pending Device Checks
- **Silero VAD v5:** `0.221 ms` per 32 ms frame (~145× real-time).
- **Spectral denoising (3.0 s):** `31.1 ms` (SNR `9.8 → 16.4 dB`, `+6.6 dB`).
- **Whisper `base.en` INT8 (prior host runs):** `RTF = 0.054–0.058` on full 22–35 s clips; `RTF = 0.317` on 3.0 s synthetic clip (`8.9 MB` peak traced RAM).
- **Python NLP (`process_transcript`, `use_ner=False`, `N=50`):** `3.36 ms / note`.
- **Pending physical `arm64-v8a` device tests (`adb devices` was empty):** on-device MedASR INT8 RTF/cold-start, `NativePdfRenderer` latency/PDF size, live `adb logcat` Airplane Mode smoke test.

---

## 10. Critical Gotchas, Known Gaps & Invariants

### 10.1 Stale Documentation Warnings
- `field-to-record-android-main/README.md` is outdated (references Vosk, `.mp4` AAC recording, optional edge server, re-prompting terms before every transcription).
- Root `README.md` still links to deleted `docs/PITCH_AND_FAQ.md` and still describes toggling off standalone mode in `PROFILE` (the Android app is strictly standalone now).
- `speech-to-text-engine-main/` model default mismatch: `EngineConfig`, `server.py`, `run.sh`, `edge_server/app.py`, `benchmark.py`, and `evaluate_edge_tradeoff.py` default to **`base.en`**, while `scripts/download_models.py` and `stt_engine/cli.py` default `--model` to **`tiny.en`**.
- `speech-to-text-engine-main/src/stt_engine.egg-info/requires.txt` omits `av>=12.0` (listed in `pyproject.toml`).

### 10.2 Runtime Gotchas
1. **Unencrypted vs encrypted Android storage:** Only `notes-index-v3`, `note-payload-v3:<id>`, and `local-ledger-blocks-v1` use `CNENC1:` AES-256-GCM encryption. Clinician profile, terms acceptance, history-lock toggle, and persisted WAV audio files (`filesDir/audio/*.wav`) are **not** encrypted at rest.
2. **Global tamper flag in `HistoryScreen`:** `getHistory()` flips *every* `'local'` record to `'unverified'` whenever *any* block fails `verifyLocalLedger()`.
3. **MedASR cancel granularity:** `cancelMedicalTranscription()` stops *between* 30 s chunks, not mid-ONNX-run.
4. **Pause behavior:** During `pauseLiveAudioCapture()`, `AudioRecord` keeps draining frames in memory and discarding them (no WAV write, no level event).
5. **QR hard cap & minor JS/Kotlin divergence:** Both `qrCode.ts` and `QrCodeEncoder.kt` cap at ISO Version 10 EC-L (`271` UTF-8 bytes) and silently truncate past 271 bytes; their Rule 4 mask penalty math differs slightly.
6. **`FLAG_SECURE` debug exception:** Screenshots/recents previews are blocked only when `!BuildConfig.DEBUG`.
7. **`confirmDeviceCredential` fallback:** Uses deprecated `KeyguardManager.createConfirmDeviceCredentialIntent` and resolves `true` silently when no device lock or active `Activity` exists.
8. **Dual audio libraries:** Android recording uses native `AudioRecord`; replay (and non-Android fallback recording) uses `react-native-nitro-sound`.
9. **Unused/dead edge details:** `_DEFAULT_HOTWORDS` in `stt_engine/asr.py` is defined but never passed to `transcribe()`. `POST /api/records/{id}/amend` does not return `auditHmac`. `Field-to-Record-main/nlp/preprocessing.py` is not called by `json_generator.py`. `stt_engine/server.py` `stop_browser_mic` drops trailing partial bytes (unlike `edge_server/app.py`).
10. **Legacy v1 `ledger.db` incompatibility:** Older v1 SQLite ledger DBs fail v2 verification because v2 hashes `title` and `transcript` inside a canonical JSON array.
11. **Windows `.venv` note:** `.venv\pyvenv.cfg` targets WindowsApps Python `3.12.10` (`include-system-site-packages = false`), which can fail to spawn in restricted shells.

### 10.3 Known Open Product / Engineering Gaps
1. **iOS unimplemented:** `field-to-record-android-main/ios/` is default RN boilerplate — no native PDF, MedASR/ONNX, crypto, or file-cleanup modules; `requestMic()` assumes granted on iOS.
2. **Production release signing & IAM:** No production keystore configured (`-PallowDebugSign` used); no user accounts/RBAC, TLS/WSS certs/pinning, SQLCipher DB, or encrypted `filesDir/audio/*.wav`.
3. **Foreground recording service & audio focus:** `AudioRecord` is not yet wrapped in a foreground service for screen-off/incoming-call/Bluetooth-SCO resilience.
4. **PDF hardening & i18n:** Exported PDFs are unencrypted (no password/redaction/PDF-A/PDF-UA/bookmarks/RTL/localized strings).
5. **Strict NLP schema & golden dataset:** `clinical_event_schema.json` omits `additionalProperties: false` and confidence scores; `sample_transcripts.json` has 6 minimal entries.
6. **Barcode/QR scanning & reminders:** Outbound handover QR exists, but inbound patient/wristband QR scanning and re-dose/re-vital reminders do not.
7. **On-device diarization & neural VAD:** Optional future work (currently pure-Kotlin single-speaker denoiser/siren gate only).
8. **Hospital sync:** `sync_outbox` store-and-forward HTTPS/mTLS sync to hospital ED boards is architectural roadmap only (`ARCHITECTURE.md` §3).

---

## 11. Recent Git History (Last 20 Commits)

```text
7121be4 feat: Remove demo functionality and related assets; update app notices for clarity
8a7883e feat: Add QR code encoding functionality and secure storage utilities
35ddf7b feat: enhance audio processing and transcription normalization
f6c6b35 feat: Introduce local seal functionality and enhance patient data handling
29ff96d feat: Enhance PDF export functionality with watermark and page size options
0c33eb4 feat: add lightweight medical term suggestion engine for ASR corrections
4c80978 feat: enhance oxygen procedure status detection and testing for non-performed statuses
0d09493 feat: enhance oxygen therapy handling and medication extraction
8d75c41 fix: Correct regex pattern for text replacement in PDF export module
cb3bfa6 Refactor code structure for improved readability and maintainability
3ea78d0 feat: Implement offline speech recognition and transcription features
96b77fb feat: Enhance Record and Transcript screens with improved UI and functionality
07e52bc feat: Implement live audio capture and transcription streaming
3768cb0 Refactor PDF export process and enhance speech-to-text engine
0eb4967 refactor: Simplify ProfileScreen by removing health status and server URL management
112c1f9 Add STT engine server and voice activity detection (VAD) functionality
e7dd143 feat: Implement PDF export functionality with JSON input
7e16fce Remove obsolete test files and model documentation
beda595 feat: Implement real-time audio transcription via WebSocket
0678b8a refactor: remove Windows and Unix launcher scripts for backend
```
