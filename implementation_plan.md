# Implementation Plan: Lightweight Edge Models, Noise Isolation / Diarization & Brand-to-Generic Normalization

This plan addresses all three evaluator requirements while building directly on the existing architecture in `Coders Nova`—keeping the Android app standalone-first, minimal in size, and safe for clinical handovers.

---

## Current Baseline (Measured in This Repo)

| Component | Current Asset / Implementation | Measured Size | Status |
| :--- | :--- | :--- | :--- |
| Android debug APK (`arm64-v8a`) | [app-debug.apk](file:///C:/Users/akult/Downloads/Coders%20Nova/field-to-record-android-main/android/app/build/outputs/apk/debug/app-debug.apk) | **162.61 MB** (`170,507,712 B`) | R8 + `shrinkResources` currently enabled on `release` only |
| Android ASR model | [medasr_int8.onnx](file:///C:/Users/akult/Downloads/Coders%20Nova/field-to-record-android-main/android/app/src/main/assets/medasr/medasr_int8.onnx) | **101.60 MB** (`106,530,816 B`) | Copied to `filesDir/medasr/` on first run (~203 MB installed disk) |
| Android ONNX Runtime | `lib/arm64-v8a/libonnxruntime.so` | **34.63 MB** | Full default op set (prime shrink target) |
| Edge Whisper ASR | `faster-whisper-base.en/model.bin` (INT8) | **138.49 MB** (`145,216,508 B`) | Optional backend only; `tiny.en` / `small.en` configurable |
| Edge VAD | `silero_vad.onnx` (Silero VAD v5) | **2.10 MB** (`2,204,103 B`) | Used on Python edge server; not yet bundled on Android |
| Audio cleanup | [MedAsrDecoder.kt](file:///C:/Users/akult/Downloads/Coders%20Nova/field-to-record-android-main/android/app/src/main/java/com/fieldtorecord/pdf/MedAsrDecoder.kt) & [pipeline.py](file:///C:/Users/akult/Downloads/Coders%20Nova/speech-to-text-engine-main/src/stt_engine/pipeline.py) | **~0 KB** | 2nd-order Butterworth HPF (`85 Hz`) + per-chunk leveling done; no spectral denoiser or speaker isolation yet |
| Brand → Generic NLP | [normalizer.py](file:///C:/Users/akult/Downloads/Coders%20Nova/Field-to-Record-main/nlp/normalizer.py), [rule_extractor.py](file:///C:/Users/akult/Downloads/Coders%20Nova/Field-to-Record-main/nlp/rule_extractor.py), [offlineExtraction.ts](file:///C:/Users/akult/Downloads/Coders%20Nova/field-to-record-android-main/src/offlineExtraction.ts) | **< 10 KB** | `Calpol 650` / `Dolo 650` already map to `paracetamol 650 mg` in JSON; PDF drops original spoken brand name and lacks combination brands & expanded catalog |

> [!NOTE]
> The three tracks below can be shipped independently or in order. **Track 3** and the **demo harness from Track 2** give the fastest, most reliable visible improvement for a live presentation, while **Track 1** gives concrete size-vs-accuracy numbers to defend the architecture.

---

## Target Architecture

```mermaid
flowchart LR
  A["Noisy Field Mic or Demo WAV"] --> B["HPF 85 Hz + Adaptive Spectral Denoise"]
  B --> C["VAD Speech Gate (Silero v5 / Energy)"]
  C --> D["Target Voice Isolation (Voiceprint Cosine Gate)"]
  D -->|"Kept: Paramedic"| E["INT8 ASR (MedASR Android / Whisper Edge)"]
  D -->|"Logged: Bystander"| F["Filtered Speech Audit Panel"]
  E --> G["Clinical ITN + N-Best + Brand Lexicon"]
  G --> H["Generic Drug + Dose Extraction"]
  H --> I["Structured JSON, PDF Report & FHIR R4"]
```

---

## Track 1: Lightweight Edge Models & Accuracy–Size Trade-off

**Goal:** Prove with measured data that the app and models stay lightweight on low-spec edge hardware while keeping clinical term and dosage accuracy high.

### 1.1 Measure & publish a real Size–Latency–Accuracy trade-off matrix
- **Extend** [benchmark.py](file:///C:/Users/akult/Downloads/Coders%20Nova/speech-to-text-engine-main/scripts/benchmark.py) into a full eval runner (`scripts/evaluate_edge_tradeoff.py`) that runs on real or pre-recorded EMS WAV fixtures + ground-truth JSON annotations and reports:
  - **Model / APK size (MB)** and **installed disk footprint (MB)**
  - **Peak RAM (MB)** (`psutil` / RSS) and **RTF** (real-time factor on CPU)
  - **Overall WER**, **Medical-term recall**, **Brand → Generic exact-match**, and **Dose exact-match (`mg`)**
  - **Noisy vs. clean degradation** at SNR `clean`, `10 dB`, `5 dB`, `0 dB`
- **Compare tiers** side by side:
  - **Edge server:** `tiny.en` INT8 vs. `base.en` INT8 (default, `138.49 MB`) vs. `small.en` INT8 (and optional FP32/NER off vs. on)
  - **Android standalone:** `medasr_int8.onnx` (`101.60 MB`) + pure-rule NLP (`0 MB`) vs. optional `silero_vad.onnx` (`2.10 MB`) + optional lightweight speaker embedder (`~6–12 MB`)
  - **Explicitly justify rejected heavy stacks:** `whisper-large-v3` (~1.5–3 GB), `pyannote.audio` diarization pipelines (~150–500 MB + PyTorch), and keeping `d4data/biomedical-ner-all` backend-only.

### 1.2 Reduce Android APK & on-device disk footprint without hurting accuracy
1. **Ship release APK with R8 + resource shrinking + ABI split:**
   - [build.gradle](file:///C:/Users/akult/Downloads/Coders%20Nova/field-to-record-android-main/android/app/build.gradle) already has `enableProguardInReleaseBuilds = true`, `shrinkResources`, and `-PenableAbiSplits`. Add a documented build script/command and record the measured `arm64-v8a` **release** APK size (expected to drop significantly vs. the unshrunk debug APK).
2. **Eliminate the `101.60 MB` model double-copy in [PdfExportModule.kt](file:///C:/Users/akult/Downloads/Coders%20Nova/field-to-record-android-main/android/app/src/main/java/com/fieldtorecord/pdf/PdfExportModule.kt):**
   - Currently `copyMedAsrModel()` duplicates `medasr_int8.onnx` from APK assets into `filesDir/medasr/` (**~203 MB** total on disk).
   - Store `medasr_int8.onnx` **uncompressed** in APK (`androidResources { noCompress += ["onnx"] }`) and open it directly via `AssetFileDescriptor` / memory-mapped byte access when supported by ORT, or move the model to **on-demand / Play Asset Delivery / local import** if ultra-small initial APK install size is required.
   - Measure actual **APK download size** vs. **installed disk usage** before and after.
3. **Optional custom-ops `libonnxruntime.so` build:**
   - Current `lib/arm64-v8a/libonnxruntime.so` is **34.63 MB**.
   - Use ORT's `reduce_op_config_from_model.py` against `medasr_int8.onnx` (and `silero_vad.onnx` + optional speaker embedder if bundled) to produce a minimal ORT AAR containing **only required operators**, freeing ~15–25 MB of headroom—making total app size **smaller** even after adding VAD/diarization.
4. **Add a low-spec device mode in `ProfileScreen`:**
   - Expose lightweight runtime knobs: `beamWidth` (`8` fast low-RAM vs. `16` accurate), `CPU threads` (`2` vs. `4`), and `Noise/Voice Isolation` mode (`Off` / `Fast Spectral` / `Full Voiceprint`).

### 1.3 Single-model accuracy verification
- Write an offline parity script comparing `PdfExportModule.computeMelFeatures()` numerically against Hugging Face `LasrFeatureExtractor` and comparing INT8 vs. FP32 MedASR logits on 10–20 reference EMS clips so we confirm quantization didn't degrade drug names or numbers.

---

## Track 2: Noise Filtering & Target Voice Isolation ("Speaker Diarization")

**Goal:** In chaotic emergency audio with sirens, crowds, and shouting bystanders, isolate the paramedic's voice and discard background noise/voices **using lightweight edge-safe components**—plus a bulletproof pre-recorded demo workflow for a quiet presentation room.

> [!IMPORTANT]
> **Clinical safety rule for diarization:** Never silently discard speech without an audit trail. Any rejected background segment (e.g., a bystander shouting *"he is allergic to penicillin!"*) must be preserved in a collapsible **"Filtered Background Speech"** section with timestamps and similarity scores so the clinician can inspect or restore it.

### 2.1 Stage 1 — Lightweight Noise Removal (0 KB to < 1 MB)
Implement a modular denoiser stage right after DC removal + 2nd-order Butterworth HPF (`85 Hz`) on **both** Python (`speech-to-text-engine-main/src/stt_engine/denoise.py`) and Kotlin (`MedAsrDecoder.kt` / `MedAsrDenoiser.kt`):
1. **Default — Adaptive Spectral Gating / Wiener-lite Suppression (0 KB, pure NumPy/Kotlin):**
   - Estimate noise power spectrum per mel/FFT bin (`512`-pt STFT, `160` hop—reuses the FFT tables already in [PdfExportModule.kt](file:///C:/Users/akult/Downloads/Coders%20Nova/field-to-record-android-main/android/app/src/main/java/com/fieldtorecord/pdf/PdfExportModule.kt)!).
   - Update noise profile continuously on non-speech frames (`VAD < 0.25` or bottom-15% energy frames).
   - Apply soft gain floor (`min_gain ≈ 0.15–0.20`, **never zero**, to avoid musical noise and clipped unvoiced drug consonants `p`/`t`/`k`/`f`/`s`) + temporal smoothing across frames.
2. **Optional — Hardware `NoiseSuppressor` A/B flag (0 KB, Android OS):**
   - Check `NoiseSuppressor.isAvailable()` in `PdfExportModule.kt`, attach only when user enables the toggle in `ProfileScreen`, and benchmark against the spectral denoiser on real clips before recommending it as default.
3. **Optional — Tiny neural denoiser (`~0.5–1.5 MB`, only if eval shows large gain over spectral gating):**
   - Benchmark a tiny streaming model (e.g., RNNoise-class or compact ONNX enhancer) at SNR `0–5 dB` against Stage 1 spectral gating; bundle only if it yields a clear WER win on drug names within the size budget.

### 2.2 Stage 2 — Speech & Siren/Crowd Rejection (2.10 MB max)
- **Band & tonality gate (0 KB):** Reject non-voice sirens/beeps/alarms by checking **vocal-band energy ratio (`300–3400 Hz`)** and **spectral peakiness / tonality** (sustained narrow-band siren tones fail the speech gate).
- **Foreground proximity / SNR gate (0 KB):** The paramedic speaks close to the mic (`10–30 cm`); distant crowd shouting sits significantly lower in energy relative to the rolling peak. Gate frames/segments using adaptive SNR margin against the tracked background floor.
- **Bundling `silero_vad.onnx` (`2.10 MB`, optional on Android; already active on Edge):** Replace RMS-only silence trimming and pause detection on Android with Silero VAD v5 hysteresis (`onset=0.50`, `release=0.35`, `pre_roll=320 ms`, `hangover=550 ms`), eliminating coughs, thuds, wind gusts, and engine bursts *before* MedASR runs.

### 2.3 Stage 3 — Target Paramedic Voice Isolation / Lightweight Speaker Diarization
Use a **two-mode lightweight pipeline** (zero `pyannote`, zero heavy PyTorch on Android):

1. **Primary (Enrolled Voiceprint — Paramedic Mode, ~6–12 MB quantized ONNX embedder):**
   - **5-second enrollment in `PROFILE`:** Paramedic reads a short calibration sentence (*"Medic 12 recording handover, paracetamol 650 mg, BP 120 over 80"*). Extract one L2-normalized speaker embedding (~1 KB) and store it locally in `AsyncStorage` (never uploaded).
   - **Candidate compact model options to benchmark on CPU:**
     - `3D-Speaker` / `CAM++` INT8 or `ECAPA-TDNN` tiny INT8 or `WeSpeaker ResNet34-LM` INT8 (pick the smallest ONNX model achieving clean target-vs-bystander separation on real demo clips—verify license compatibility alongside HAI-DEF notices).
   - **Runtime scoring:**
     - Segment audio with Silero VAD into speech islands; window long islands (`1.5–2.0 s` window, `0.5 s` hop).
     - Compute cosine similarity `s = dot(embed(window), paramedic_voiceprint)`.
     - Apply **hysteresis** (keep onset `s >= 0.55`, hold `s >= 0.42`, pad `±180 ms`) so brief words, drug syllables, or pitch shifts aren't clipped.
     - Route kept segments → ASR (`"PARAMEDIC"`), rejected segments → collapsible audit log (`"FILTERED · Bystander / Crowd"`, with score and timestamp).
     - Add a **short-utterance safeguard:** if an entire utterance is `< 0.8 s`, fall back to proximity/SNR gate rather than dropping it on noisy embedding variance.
2. **Fallback / Unenrolled Mode (Edge Server & Demo Clustering, 0 KB extra):**
   - If no voiceprint is enrolled, run **energy-weighted + agglomerative cosine clustering** over VAD speech embeddings on the edge server (or lightweight Kotlin helper):
     - Auto-assign the **dominant closest/loudest cluster** as `SPEAKER_1 (Paramedic)` and label other clusters `SPEAKER_2 (Background)` / `SPEAKER_3`.
     - Return structured diarized turns: `[{ speaker, role, start_s, end_s, similarity, kept, text }]`.
   - Expose **before/after metrics** in the API/UI: `raw_duration_s`, `kept_speech_s`, `discarded_speech_s`, `noise_reduction_db`, `snr_estimate_db`.

### 2.4 Quiet-Room Demo Workflow (Noisy Pre-Recorded Audio)
Make proving noise removal + diarization effortless during a live demo:
1. **In-app Android Demo Import:**
   - Add an `"IMPORT DEMO WAV"` action on `RecordScreen` (uses Android `ACTION_OPEN_DOCUMENT` restricted to `audio/wav` via a small helper in `PdfExportModule.kt`—0 new RN libraries needed!).
   - Copies the chosen pre-recorded chaotic WAV into private app cache, runs the exact same **Denoise → VAD → Speaker Isolation → MedASR → Brand Normalization → PDF** pipeline, and shows a **side-by-side summary banner** on `TranscriptScreen` (`Raw vs. Isolated` + kept/filtered speaker turns).
2. **CLI Demo & Comparison Script (`edge_server/scripts/demo_noisy_pipeline.py`):**
   - Input: `--input chaotic_scene.wav [--enroll paramedic_ref.wav]`
   - Outputs:
     - Cleaned WAV (`*_isolated.wav`) so judges can *listen* to the before/after audio
     - Side-by-side transcript: **Baseline (No Filter)** vs. **Denoised + Diarized**
     - Diarization timeline (ASCII bars + `[PARAMEDIC]` vs. `[FILTERED]` turns + cosine scores)
     - Extracted Brand → Generic table + generated JSON & PDF path
3. **Synthetic Stress Mixer (`edge_server/scripts/mix_demo_audio.py`):**
   - Lets you test reproducibly before recording real clips: mixes a clean paramedic dictation WAV with crowd babble, siren sweep, and a competing shouting bystander at configurable SNR (`10 dB`, `5 dB`, `0 dB`) so you can verify and tune thresholds safely.
4. **Demo Recording Checklist (for presentation day):**
   - Pre-record 3 clips in a real noisy spot (cafeteria/street/speaker-played crowd + siren):
     1. *Clean control* (baseline accuracy)
     2. *Chaotic crowd + shouting bystander* (while speaking brand names: `"Calpol 650"`, `"Dolo 650"`, `"Augmentin 625"`, `"Ecosprin 150"`)
     3. *Siren / wind background* with quiet drug dose (`"epinephrine 0.3 mg IM"`)
   - Keep `paramedic_ref.wav` (5–8 s quiet sample of your own voice) ready for enrollment.

---

## Track 3: Brand-to-Generic Medicine Normalization & Accurate Reports

**Goal:** Reliably capture commercial/brand names spoken in the field (e.g., `"Calpol 650"`, `"Dolo 650"`), resolve them to **standardized generic names + exact dosages (`mg`, etc.)**, handle **combination brands**, preserve the **original spoken brand** for audit safety, and render everything accurately across JSON, Android UI, PDF, and FHIR R4 reports.

### 3.1 Single Shared Brand-to-Generic Lexicon (`shared/med_lexicon.json`)
Eliminate drift across Python, TypeScript, and Kotlin by creating one compact JSON source of truth (~10–15 KB) with a small generator/sync test:
- **Single-ingredient entries:**
  ```json
  {
    "brand": "calpol",
    "aliases": ["calpal", "call pole", "cal pol"],
    "ingredients": [{ "generic": "paracetamol", "default_unit": "mg" }],
    "common_strengths_mg": [120, 250, 500, 650],
    "region": "IN/UK"
  }
  ```
- **Expanded high-frequency EMS / India / UK / US brand catalog:**
  - *Analgesics/Antipyretics:* `Calpol`, `Dolo` (`Dolo-650`), `Crocin`, `Panadol`, `Tylenol`, `Metacin`, `Sumo L` → `paracetamol`; `Brufen`, `Advil`, `Motrin` → `ibuprofen`; `Voveran` → `diclofenac`; `Ecosprin`, `Disprin` → `aspirin`; `Meftal` → `mefenamic acid`.
  - *Combination brands (multi-ingredient expansion):* `Combiflam` → `ibuprofen 400 mg + paracetamol 325 mg` (when standard tablet strength stated/confirmed); `Augmentin 625` → `amoxicillin 500 mg + clavulanic acid 125 mg`; `Duolin` → `ipratropium + salbutamol`. Mark unstated component strengths with `VERIFY_COMBINATION_DOSE`—never fabricate dosages!
  - *Cardiac / Emergency / Respiratory:* `Sorbitrate` → `isosorbide dinitrate`; `Clopitab` / `Plavix` → `clopidogrel`; `Asthalin` / `Ventolin` → `salbutamol` (`albuterol` alias noted); `Budecort` → `budesonide`; `Deriphyllin` → `etofylline + theophylline`; `Adrenor` → `norepinephrine`; `EpiPen` → `epinephrine`; `Narcan` → `naloxone`; `Loxicard` → `lidocaine`; `Lasix` → `furosemide`.
  - *GI / Antiemetic / Allergy / Steroids / Sedatives:* `Zofran` / `Emeset` / `Zofer` → `ondansetron`; `Avil` → `pheniramine`; `Atarax` → `hydroxyzine`; `Allegra` → `fexofenadine`; `Pan` / `Pantocid` → `pantoprazole`; `Rantac` / `Aciloc` → `ranitidine`; `Dexona` → `dexamethasone`; `Primacort` → `hydrocortisone`; `Ativan` → `lorazepam`; `Valium` → `diazepam`; `Midaz` → `midazolam`; `Ketanest` → `ketamine`.
- **Auto-feed** this single JSON into:
  - `MedAsrCtcBeamDecoder` hotword trie + clinical bigrams (`"calpol 650"`, `"dolo 650"`, `"ecosprin 150"`)
  - `speech-to-text-engine-main/src/stt_engine/asr.py` prompt/hotwords
  - `Field-to-Record-main/nlp/normalizer.py` & `rule_extractor.py`
  - `field-to-record-android-main/src/medicalTermCorrector.ts` & `offlineExtraction.ts`

### 3.2 Accurate Brand + Strength Dosage Extraction
1. **Expand `BRAND_STRENGTH_PATTERN`** in both [rule_extractor.py](file:///C:/Users/akult/Downloads/Coders%20Nova/Field-to-Record-main/nlp/rule_extractor.py#L31-L35) and [offlineExtraction.ts](file:///C:/Users/akult/Downloads/Coders%20Nova/field-to-record-android-main/src/offlineExtraction.ts#L78-L79) to cover the full brand lexicon (not just 10 names) **and** handle:
   - Hyphenated/joined ASR forms: `"Dolo-650"`, `"Dolo650"`, `"Calpol650"`, `"Ecosprin-150"`, `"Pan40"`, `"Augmentin-625"`
   - Spoken split forms: `"Calpol six fifty"` → `Calpol 650` → `paracetamol 650 mg`, `"Dolo six fifty"` → `paracetamol 650 mg`, `"Ecosprin one fifty"` → `aspirin 150 mg` (add `"six fifty"` / `"five hundred"` / `"three twenty five"` / `"one fifty"` brand-paired ITN in `MedAsrClinicalItn` and `postprocess.py`!)
   - **Never fabricate doses:** `"Calpol"` with no strength emits `name: "paracetamol"`, `dose: null`, warning `MISSING_DOSE`.
   - **Explicit unit wins over bare strength:** `"Calpol 500 250 mg"` or `"Dolo 650 1 tablet"` keeps explicit `mg`/`tablet` cleanly without duplication.
   - **Split-word recovery inside extraction:** Catch `"call pole 650"` / `"dolo six fifty"` inside `offlineExtraction.ts` and Python extraction with `ASR_FUZZY_MATCH` review flag.
2. **Strength & 10× decimal safety validator (~2 KB):**
   - Check extracted `(generic, dose, unit, route)` against a compact EMS plausibility table:
     - Flag `DOSE_OUT_OF_RANGE` (e.g., `epinephrine 3 mg IM` — likely dropped decimal `0.3 mg`; `morphine 40 mg IV` — likely `4 mg`; `paracetamol 6500 mg`).
     - Flag `UNUSUAL_ROUTE` (e.g., `aspirin IV`, `paracetamol` wrong route check).
     - Flag `STRENGTH_MISMATCH` if a bare brand strength doesn't match common manufactured strengths (e.g., `"Dolo 600"` → flag possible mishear of `Dolo 650`).

### 3.3 Full Spoken-Brand Audit Trail in JSON, Android UI, PDF & FHIR Reports
Currently [pdf_mapper.py](file:///C:/Users/akult/Downloads/Coders%20Nova/edge_server/pdf_mapper.py#L42-L60) drops `ev["medication"]["source_text"]` (e.g., `"Calpol"`) and drops `procedure["details"]`. Update every layer consistently:
1. **Extraction JSON (`json_generator.py` & `offlineExtraction.ts`):**
   - Emit `medication.name` = standardized generic (`"paracetamol"`), `medication.source_text` = spoken phrase (`"Calpol"`), plus `medication.brand_name` (`"Calpol"` when mapped from a brand) and `medication.normalization_type` (`"BRAND_TO_GENERIC"` / `"COMBINATION_EXPANDED"` / `"EXACT_GENERIC"`).
   - For combination brands (e.g., `Augmentin 625`), emit separate linked entries (or ingredient array + individual rows) with `source_text: "Augmentin 625"` so the PDF/FHIR shows exact active ingredients and `mg` doses.
2. **Edge PDF Mapper ([pdf_mapper.py](file:///C:/Users/akult/Downloads/Coders%20Nova/edge_server/pdf_mapper.py)) & Android PDF Mapper ([pdfPayload.ts](file:///C:/Users/akult/Downloads/Coders%20Nova/field-to-record-android-main/src/utils/pdfPayload.ts)):**
   - Medication table cell renders:
     - **Generic Name (title-cased)** + exact dose/unit: **`Paracetamol`** | **`650 mg / ORAL`**
     - Sub-line when brand-mapped: **`Spoken brand: "Calpol 650"`**
     - Sub-line for reason (existing): `For: fever`
   - Sync `WARNING_LABELS` in `pdf_mapper.py` to include `ASR_FUZZY_MATCH`, `ASR_TERM_NORMALIZED`, `DOSE_OUT_OF_RANGE`, `UNUSUAL_ROUTE`, `STRENGTH_MISMATCH`, and `VERIFY_COMBINATION_DOSE`.
   - Also forward `procedure["details"]` (`gauge`, `site`, `attempts`, `shock_energy_j`, `tube_size_mm`, `tube_depth_cm`, `bolus_ml`, `rosc`) into `pdf_mapper.py` so server PDFs match Android offline PDFs!
3. **NoteScreen & FHIR R4:**
   - Display `Paracetamol (spoken: "Calpol 650")` clearly in [NoteScreen.tsx](file:///C:/Users/akult/Downloads/Coders%20Nova/field-to-record-android-main/src/screens/NoteScreen.tsx) with a compact `BRAND → GENERIC` badge.
   - Include spoken brand text in `MedicationAdministration.medicationCodeableConcept.text` (generic + brand note) in `edge_server/fhir_mapper.py` and `src/utils/fhirExport.ts`.

---

## Phased Rollout Order

| Phase | Scope | Est. APK Impact | Key Deliverable |
| :--- | :--- | :--- | :--- |
| **Phase 1** | Track 3: Shared brand lexicon, expanded brand+strength (`"six fifty"`, `"Dolo-650"`, combos), safety checks, PDF/UI/FHIR `"spoken brand"` audit trail + `pdf_mapper.py` parity | **~+10–15 KB** | `"Calpol 650"` / `"Dolo 650"` → `Paracetamol 650 mg (spoken: "Calpol 650")` verified end-to-end |
| **Phase 2** | Track 2.1 + 2.4: Adaptive spectral denoiser (Kotlin + Python), siren/tonality gate, `IMPORT DEMO WAV` on Android, `mix_demo_audio.py`, and `demo_noisy_pipeline.py` | **~+5–10 KB** | Playable before/after noisy demo WAVs working both in-app and via CLI |
| **Phase 3** | Track 2.2 + 2.3: Silero VAD v5 on Android + compact INT8 speaker embedder + 5 s `PROFILE` voiceprint enrollment + collapsible `"Filtered Background Speech"` log (plus edge clustering fallback) | **~+8–14 MB** (before ORT shrink) | Real target-speaker isolation / diarization separating paramedic vs. crowd |
| **Phase 4** | Track 1: Release R8/ABI build, eliminate `101.60 MB` double-copy, custom-ops `libonnxruntime.so` shrink, `evaluate_edge_tradeoff.py` benchmark table & MedASR FP32/INT8 parity test | **Net −15 to −25 MB** vs. today | Measured size–RAM–RTF–WER–dose report proving edge efficiency |

---

## Verification Plan

- **Unit & Integration Tests:**
  - `pytest` covering `Calpol 650`, `Dolo 650`, `Dolo-650`, `"Calpol six fifty"`, `Ecosprin 150`, `Augmentin 625` (combo split), `Combiflam`, dose-missing brand (`"Calpol"` → `dose: null` + `MISSING_DOSE`), `DOSE_OUT_OF_RANGE` (`epinephrine 3 mg IM`), spectral denoiser SNR improvement, siren/tonality rejection, and diarization hysteresis/audit-log retention.
  - `tsc --noEmit`, `eslint .`, Jest (`medicalTermCorrector`, `offlineAndPdf`, `standalone`), and JVM tests for Kotlin denoiser/ITN/VAD/cosine gate.
- **Demo Acceptance Tests (Real Pre-Recorded Audio):**
  1. Clean vs. `5 dB` crowd-babble vs. `0 dB` siren + competing bystander WAVs through `demo_noisy_pipeline.py` **and** Android `IMPORT DEMO WAV`.
  2. Confirm kept segments retain the paramedic's `"Calpol 650"` / `"Dolo 650"` commands and reject bystander shouting (while listing rejected turns in the collapsible audit panel).
  3. Confirm generated PDF shows `Paracetamol | 650 mg` with `(spoken: "Calpol 650")` and zero fabricated doses.
- **Size & Performance Report:**
  - Record exact APK size (`debug` vs. `release` `arm64-v8a` vs. custom-ops ORT), installed disk usage (before vs. after removing double-copy), peak RAM, RTF, and accuracy metrics.

---

## Open Decisions Before Starting

1. **Android speaker diarization budget:** Should we bundle the optional **~6–12 MB** INT8 speaker embedder + `2.10 MB` Silero VAD directly in the APK (offset by custom-ops ORT shrinking `libonnxruntime.so`), or keep **0 KB** extra models on Android (spectral denoise + proximity gate on phone, full embedding diarization on the edge server)?
2. **Combination brands (`Augmentin 625`, `Combiflam`, `Duolin`):** Emit **separate medication rows** per generic ingredient (best for clinical safety & allergy cross-checking) or **one row** reading `"amoxicillin + clavulanic acid"`?
3. **Brand catalog region:** Focus primarily on **India + US/UK** emergency brands (matching `Calpol`/`Dolo` + existing `Tylenol`/`Narcan`/`Ventolin`), or add another regional formulary?
4. **Demo delivery:** Do you want **both** the Android `IMPORT DEMO WAV` button and the laptop `demo_noisy_pipeline.py` CLI script?
