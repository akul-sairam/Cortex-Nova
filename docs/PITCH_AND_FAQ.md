# Cortex Nova — 3-Minute Hackathon Pitch & Judge FAQ

> **Core Headline:** *"Zero cloud. Zero Wi-Fi. Zero `INTERNET` permission. One standalone Android APK that turns chaotic emergency voice dictation into a tamper-evident clinical handover PDF and scannable QR code in Airplane Mode."*

---

## 3-Minute Stage Demo Flow (Phone Only — Airplane Mode ON)

1. **0:00–0:25 — The Problem + OS-Level Proof**
   - Pull down Android Quick Settings: show **Airplane Mode ON** (zero Wi-Fi, zero cellular).
   - Point out **Cortex Nova**'s release APK literally removes `android.permission.INTERNET`, `ACCESS_NETWORK_STATE`, and `ACCESS_WIFI_STATE` (`tools:node="remove"` in `src/release/AndroidManifest.xml`).
   - *"Ambulances drive through tunnels, basements, rural highways, and disaster zones. Sending patient audio to cloud LLMs fails offline, costs per encounter, and risks leaking PHI."*

2. **0:25–1:05 — Chaotic Field Dictation → Pure-Kotlin DSP + MedASR INT8**
   - Open **RECORD** → tap **IMPORT DEMO WAV** (or dictate live).
   - Show **Cortex Nova · DSP NOISE FILTER · 0 MB ML** banner (`SNR Before → After dB`, soft-attenuated siren/noise log — zero extra ML models, original WAV untouched for replay).
   - Show the editable **MedASR INT8** transcript + **flagged medical term suggestions** (`"call pole"` → `"Calpol"`, LASA pairs never auto-applied).

3. **1:05–1:45 — Brand-to-Generic + Patient Safety Interlock**
   - Dictate or extract: *"Patient allergic to penicillin. Administered Calpol 650 PO, Augmentin 625 PO, epinephrine 3 mg IM."*
   - Highlight:
     - **`Calpol 650` → `Paracetamol 650 mg`** (preserving `spoken: "Calpol 650"` audit trail).
     - **`Augmentin 625` → `Amoxicillin 500 mg + Clavulanic acid 125 mg`** (combo expansion).
     - **Red Allergy–Drug Conflict Banner** (`AMOXICILLIN` conflicts with `PENICILLIN` allergy!).
     - **`DOSE_OUT_OF_RANGE`** flag on `epinephrine 3 mg IM` (10× decimal error catch!).
   - Tap **`APPROVE & SIGN OFF`** → **Safety Interlock Modal** locks sign-off until the clinician explicitly checks acknowledgement, writing that acknowledgement into the immutable SHA-256 ledger (`#v2`).

4. **1:45–2:20 — Hospital-Grade PDF + Offline QR Handover**
   - Open **EXPORT HANDOVER PDF** → show the **Offline QR Handover** (scan with a second camera with zero network!).
   - Open PDF preview: top color-coded severity banner, `Cortex Nova` header/footer, **`Page 1 of N`**, serial vital trend arrows (`↑` / `↓` / `→`), `"Spoken brand: Calpol 650"`, Clinician/Triage RN signature lines, and **embedded Canvas QR verification seal**.
   - Mention **FHIR R4 Bundle**, **JSON**, and **TXT** exports run 100% locally.

5. **2:20–2:45 — 10-Second Live Tamper-Detection Demo**
   - Open **PROFILE → DEMO TOOLS · TAMPER TEST** (isolated 3-block sample chain — real records untouched).
   - Show green **`DEMO CHAIN INTACT`** → tap **`SIMULATE DOSE TAMPER`** (`morphine 4 mg` → `40 mg`) → instant red **`TAMPER DETECTED · Block #2`**.

6. **2:45–3:00 — Architecture & Numbers**
   - Show `docs/BENCHMARKS.md`: **`$0/encounter`**, **`0 bytes sent to cloud`**, **0 MB extra ML for DSP denoiser**, **`arm64-v8a` release APK size**, and clean path to optional hospital-sync (`edge_server/` kept separately in repo).

---

## Tough Judge Q&A Defense

- **"Can ASR hallucinate a drug dose?"**
  - Deterministic clinical rules extract doses (never a generative LLM). We enforce explicit decimal/unit safety (`DOSE_OUT_OF_RANGE` catches 10× `epinephrine 3 mg`), never fabricate missing doses (`MISSING_DOSE` flag), keep the original spoken brand & raw WAV audio for replay, and require explicit sign-off on high-risk flags.
- **"What about HIPAA / India DPDP / patient privacy?"**
  - Privacy by architecture: **no `INTERNET` permission in the release APK**, `allowBackup="false"`, `data_extraction_rules.xml`, `FLAG_SECURE` blocking screenshots in release builds, and immutable local SHA-256 v2 audit logging. Follow-up roadmap adds Android Keystore-backed SQLCipher / BiometricPrompt lock.
- **"What about Google MedASR licensing?"**
  - Quantized MedASR weights are subject to Google's HAI-DEF Terms & Prohibited Use Policy. Full notices are bundled under `assets/licenses/`, accepted before first transcription, and viewable anytime in **PROFILE → VIEW BUNDLED LICENSES**. Cortex Nova is an educational/hackathon prototype, not a cleared medical device.
- **"Why no `pyannote` or `whisper-large-v3`?"**
  - Those add 300 MB–3 GB + heavy PyTorch dependencies and break budget Android phones. Our pure-Kotlin DSP (`MedAsrDenoiser.kt`) adds **0 MB of ML weights**, uses exact-COLA 512-pt sqrt-Hann FFT with a consonant-preserving soft gain floor (`0.22`), and runs fast on CPU.
- **"How does it scale to a city ambulance fleet?"**
  - Today every phone is 100% autonomous (zero server cost, works on day one via APK install + offline QR/PDF/FHIR export). Future phase optionally syncs sealed v2 hash-chain bundles to hospital receiving servers (`edge_server/` already retained in repo for future sync work).

---

## Backup Video Checklist (Record Before Pitch!)

- Record a 90-second screen capture on the physical phone with **Airplane Mode icon visible**, covering:
  1. `IMPORT DEMO WAV` → DSP SNR banner → filtered siren/noise log
  2. `Calpol 650` + `Augmentin 625` + `penicillin allergy` red conflict banner + Safety Interlock sign-off
  3. PDF preview (`Cortex Nova` header, `Spoken brand`, vital trend arrows, signature lines, Canvas QR seal)
  4. `PROFILE → Demo Tools → SIMULATE DOSE TAMPER` (`INTACT` → `TAMPER DETECTED`)
