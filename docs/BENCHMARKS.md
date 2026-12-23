# Cortex Nova — Measured Performance Benchmarks

> [!NOTE]
> Historical `2026-12-20` baseline measurements (pre-Whisper, pre-Silero VAD, pre-live HTTPS sync). Current build verification metrics are tracked in the root [README.md](../README.md).

All numbers below were measured directly in this workspace on **2026-12-20** (zero estimated or synthetic claims). Physical-device-only metrics are explicitly marked pending because `adb devices` returned no attached device during the build session.

---

## 1. Android Standalone APK Footprint & Zero-Network Audit

| Artifact / Entry | Size | Notes |
| :--- | :--- | :--- |
| Prior debug APK (`arm64-v8a`) | **162.62 MB** | Pre-R8 debug build (baseline) |
| **Final release APK (`app-arm64-v8a-release.apk`)** | **156.46 MB** (`164,059,556 B`) | R8-minified + resource-shrunk, **demo assets removed** |
| `assets/medasr/medasr_int8.onnx` | **101.60 MB** | Uncompressed (`noCompress += ["onnx"]`) for fast streaming copy |
| `lib/arm64-v8a/libonnxruntime.so` | **34.63 MB** | Standard ONNX Runtime Android `1.32.0` |
| `lib/arm64-v8a/libreactnative.so` | **6.72 MB** | React Native `0.88.2` |
| `classes.dex` | **3.08 MB raw / 1.44 MB zip** | R8-minified Kotlin/Java bytecode |
| `lib/arm64-v8a/libhermesvm.so` | **2.58 MB** | Hermes VM runtime |
| `assets/index.android.bundle` | **1.65 MB** | Embedded JS bundle (zero Metro required) |
| Added DSP / Crypto / QR ML models | **0.00 MB** | Pure Kotlin (`MedAsrDenoiser`, `SecureKeystoreCrypto`, `QrCodeEncoder`) |

- **Release APK SHA-256:** `6AB4EAE08DAF13AD4F84432FC51FE42A071EA7CDD81EF79CDD4F3D2EC97BD773`
- **Signing note:** Built with `-PallowDebugSign` for local sideload testing; supply `keystore.properties` or `KEYSTORE_*` env vars for store/production signing.
- **Merged Release Permissions (`aapt dump permissions`):**
  - `android.permission.RECORD_AUDIO`
  - `com.fieldtorecord.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` (non-exported AndroidX internal)
  - **Zero network permissions** (`INTERNET`, `ACCESS_NETWORK_STATE`, `ACCESS_WIFI_STATE` stripped via `tools:node="remove"` in `src/release/AndroidManifest.xml`).

---

## 2. Speech Recognition, Noise Isolation & VAD Latency (Reference CPU Benchmarks)

Measured historically on this Windows host using `evaluate_edge_tradeoff.py`, the prior `demo_noisy_pipeline.py` script (since removed), and direct `OfflineASR.transcribe()` (post-`asr.py` prompt/timestamp fix):

| Benchmark | Result | Details |
| :--- | :--- | :--- |
| Edge Whisper model (`faster-whisper-base.en` INT8) | **138.49 MB** | Reference backend model (`RTF` baseline) |
| Edge Silero VAD v5 (`silero_vad.onnx`) | **2.10 MB** / **0.221 ms per 32 ms frame** | ~145× faster than real-time |
| Spectral denoising (3.0 s audio) | **31.1 ms** | SNR **9.8 → 16.4 dB (+6.6 dB)** |
| `demo_noisy_siren_calpol.wav` full clip (35.25 s) | **2,041 ms (`RTF = 0.058`)** | ~17× faster than real-time; post-isolation SNR **25.08 → 33.08 dB (+8.0 dB)** |
| `demo_allergy_conflict_augmentin.wav` full clip (22.61 s) | **1,225 ms (`RTF = 0.054`)** | ~18.5× faster than real-time; post-isolation SNR **26.29 → 34.58 dB (+8.3 dB)** |
| Short 3.0 s synthetic clip (`evaluate_edge_tradeoff.py`) | **951.5 ms (`RTF = 0.317`)** | Peak Python traced RAM: **8.9 MB** |

### Historical Demo-WAV Extraction Results (prior `demo_noisy_pipeline.py`, since removed)

- **`demo_noisy_siren_calpol.wav`:**
  - Dropped narrow-band siren window (`22.35s – 22.94s`, `siren_tone_gate`), kept `29.52s` of `35.25s`.
  - Extracted: `Paracetamol 650 mg ORAL` (`spoken="Calpol 650"`, `BRAND_TO_GENERIC`), `Morphine 4 mg IV`, `Age 45 male`, `BP 168/98` (abnormal), `HR 118` (abnormal), `SpO2 91%` (abnormal).
- **`demo_allergy_conflict_augmentin.wav`:**
  - Dropped narrow-band siren window (`16.59s – 17.28s`, `siren_tone_gate`), kept `17.04s` of `22.62s`.
  - Extracted: `Amoxicillin 500 mg` + `Clavulanic Acid 125 mg` (`spoken="augmentin 625"`, `COMBINATION_EXPANDED`), `Ibuprofen 400 mg` + `Paracetamol 325 mg` (`spoken="Combiflam"`, `COMBINATION_EXPANDED`), `Epinephrine 3 mg IM` (`DOSE_OUT_OF_RANGE` 10× safety flag).
  - **Cross-class allergy conflict fired:** `CRITICAL: Possible allergy conflict — amoxicillin vs penicillin with severe rash` (`SEVERE`).
  - Prior history captured: `asthma`, `hypertension takes aspirin 75 mg daily`.

> **Note:** On the `demo_noisy_siren_calpol.wav` clip, Whisper `base.en` phonetically transcribed `"Ecosprin 150"` as `"echosprin 150"`; Android's `medicalTermCorrector.ts` flags `"eco sprin"` / `"ecosprin"` typos safely via `med_lexicon.json` for clinician review.

---

## 3. Clinical NLP & Unit Test Speed

| Suite / Benchmark | Result |
| :--- | :--- |
| Python NLP extraction (`process_transcript`, `use_ner=False`, `N=50`) | **3.36 ms / note** |
| React Native TypeScript (`npx tsc --noEmit`) | **Exit 0** |
| React Native ESLint (`npm run lint`) | **Exit 0** (0 errors, 0 warnings) |
| React Native Jest (`npm test -- --watchAll=false`) | **4/4 suites, 26/26 passed** (`8.87s`) |
| Python `pytest` (`speech-to-text-engine-main/tests` + `edge_server/tests`) | **24 passed**, 1 warning (`3.61s`) |
| Python `pytest` (`Field-to-Record-main`) | **51 passed** (`0.22s`) |
| Android `:pdfexport:testDebugUnitTest` | **8/8 passed** (`JsonToPdfMapperTest`: 5, `QrCodeEncoderTest`: 3; `0.186s` total) |

---

## 4. Cost & Privacy vs. Cloud Stacks

| Metric | Cortex Nova (Standalone Android) | Cloud Whisper + LLM API |
| :--- | :--- | :--- |
| Cost per encounter | **$0.00** | Per-minute ASR + token billing |
| Cloud bytes transmitted | **0 bytes** (OS `INTERNET` permission removed) | Full audio + PHI sent off-device |
| Works in Airplane Mode / tunnels | **Yes (100%)** | Fails without connectivity |
| Dose hallucination safety | **Deterministic rules + 10× & allergy interlocks** | Probabilistic generation |

---

## 5. Pending Physical-Device Measurements (`adb devices` was empty)

Attach a physical `arm64-v8a` Android phone to capture:
1. On-device **MedASR INT8** RTF & cold-start load time (`10s`, `30s`, `60s` clips).
2. On-device **`NativePdfRenderer`** latency (ms) and exported PDF file size (KB) for 1-page and multi-page handovers.
3. Live `adb logcat` smoke test confirming zero crashes across **Record → DSP Filter → Allergy Interlock → PDF → QR Scan → Local Ledger Check**.
