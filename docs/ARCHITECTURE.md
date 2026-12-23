# Cortex Nova — System Architecture

> [!NOTE]
> Historical architecture baseline (`2026-12-20`, pre-Whisper/Silero/live-sync). See the root [README.md](../README.md) and [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) for the current feature-first layout (`android/`, `src/`, `tools/pdf-reference/`, `docs/`), and Git tag `legacy-python-backend` for the removed Python reference stack.

**Cortex Nova** is an offline, edge-deployed clinical voice-to-handover system designed for ambulances, basements, tunnels, rural responses, and disaster zones where cloud connectivity fails or PHI must never leave the device.

---

## 1. End-to-End Offline Edge Pipeline

```mermaid
flowchart TD
  subgraph Capture["Audio Capture (16 kHz Mono PCM)"]
    MIC["Live Microphone (AudioRecord)"]
  end

  subgraph DSP["Pure-Kotlin Audio Conditioning (0 MB Extra ML)"]
    HPF["DC Removal + 2nd-Order Butterworth HPF (85 Hz)"]
    DEN["MedAsrDenoiser (512-pt sqrt-Hann FFT, 50% Overlap)\nSoft Gain Floor 0.22 + Narrow-Band Siren Gate"]
    PRX["Proximity Expander + Pause-Aware 30s Chunking"]
  end

  subgraph ASR["On-Device Medical Speech Recognition"]
    ORT["MedASR Conformer CTC INT8 ONNX (101.60 MB)\n+ Hotword-Biased CTC Prefix Beam Search"]
    ITN["Clinical ITN + Flagged Medical Term Suggestions\n(LASA Drugs Never Auto-Applied)"]
  end

  subgraph NLP["Deterministic Clinical NLP (shared med_lexicon.json)"]
    EXT["Rule Extraction + Negation + Relative Time Resolution\n+ Prior Conditions / Historical Home Meds"]
    NORM["Brand -> Generic & Combination Expansion\n(Calpol/Dolo -> Paracetamol, Augmentin 625 -> Amox + Clav)"]
    SAFE["Cross-Class Allergy Conflict Check + 10x Dose Validator\n(Penicillin <-> Amoxicillin, Epinephrine 3 mg Flag)"]
  end

  subgraph Vault["Security & Immutable Audit Layer"]
    ENC["AES-256-GCM Encryption (Android Keystore)"]
    LED["SHA-256 Hash Chain v2 (LOCAL SEAL + #v2 Amendments)"]
  end

  subgraph Handoff["Zero-Network Clinical Handoff"]
    PDF["Native Kotlin :pdfexport PDF\n(Severity Banner, Trend Arrows, Canvas QR Seal, Page X of Y)"]
    QR["Air-Gapped Handover QR (zlib Deflate CNZ1:...)"]
    EXP["FHIR R4 Bundle / JSON / Plain Text / Print / Share"]
  end

  MIC --> HPF
  HPF --> DEN
  DEN --> PRX
  PRX --> ORT
  ORT --> ITN
  ITN --> EXT
  EXT --> NORM
  NORM --> SAFE
  SAFE --> LED
  LED --> ENC
  LED --> PDF
  LED --> QR
  LED --> EXP
```

> **Note:** An optional Python station-side reference stack (`edge_server/`, `speech-to-text-engine-main/` with Silero VAD v5 + `faster-whisper` + `isolation.py` speaker diarization, and `Field-to-Record-main/`) remains intact in the repository for benchmarking and future hospital sync, but the Android app executes **100% locally with zero calls to `:8000`**.

---

## 2. Security, Privacy & Cryptographic Audit Layer

```mermaid
flowchart LR
  subgraph OS["Android OS Enforcement"]
    NET["Release Manifest:\nINTERNET, ACCESS_NETWORK_STATE,\nACCESS_WIFI_STATE Removed\n(tools:node='remove')"]
    SCR["FLAG_SECURE (Release)\nBlocks Screenshots / Recents Preview"]
    BKP["allowBackup='false'\ndata_extraction_rules.xml\nBlocks Cloud Backups"]
    LOCK["Optional Device Lock\n(KeyguardManager PIN/Biometric)\nGates History & Audit Only\n(Record Stays Instant)"]
  end

  subgraph Crypto["Hardware-Bound Storage Crypto"]
    KS["Android Keystore\n(StrongBox if Available, else TEE)\nAlias: cortex_nova_pii_key_v1"]
    AES["AES-256-GCM (NoPadding)\nRandom 12B IV + 128-bit Auth Tag\nEnvelope: CNENC1:<iv>:<ciphertext>"]
  end

  subgraph Audit["Tamper-Evident Audit Ledger"]
    BLK["Canonical JSON Array v2\n['v2', id, ts, unit, clinician,\ntitle, transcript, payloadHash, prevHash]"]
    VER["Genesis-to-Tip Verification\nRuns Before Every PDF Render\nStamps VERIFIED / UNVERIFIED / TAMPER ALERT"]
    TMP["Isolated Temp Cache\nAudio Deleted on Exit / Discard\nPrivate filesDir/audio/ for Replay"]
  end

  KS --> AES
  AES --> BLK
  BLK --> VER
  OS --> Crypto
```

### Security Highlights
- **Release Zero-Network Guarantee:** Verified via `aapt dump permissions` — the release APK requests only `RECORD_AUDIO` (plus AndroidX's non-exported dynamic receiver permission).
- **At-Rest Local Encryption:** `src/utils/secureStorage.ts` encrypts `notes-index-v3`, `note-payload-v3:*`, and `local-ledger-blocks-v1` through `SecureKeystoreCrypto.kt` before writing to `AsyncStorage`.
- **Append-Only Amendments:** Sign-off, safety-interlock acknowledgements, and clinician-added prior history/home meds create immutable `#v2`, `#v3`, ... blocks chained to the prior SHA-256 hash.

---

## 3. Future Centralized Hospital Sync Architecture (Out of Scope for v1 Standalone)

When an ambulance agency later opts to connect standalone phones to a central receiving hospital server, sync uses a **store-and-forward outbox** that preserves offline autonomy and full cryptographic verifiability:

```mermaid
flowchart LR
  subgraph Field["Ambulance Android Device (Offline-First)"]
    LOCAL["Encrypted Local Ledger\n(AES-256-GCM + SHA-256 v2)"]
    OUTBOX["sync_outbox Queue\n(Idempotent encounter_id + #vN Version)"]
    QR_FB["Fallback: Air-Gapped QR\n+ Printed/Shared PDF"]
  end

  subgraph Transit["Zero-Trust Transport (When Online)"]
    TLS["HTTPS / TLS 1.3 + mTLS\nClient Cert Pinned in Keystore"]
  end

  subgraph Hospital["Hospital Edge / Receiving Core"]
    GW["Sync API Gateway\n(Idempotency + Chain Verification)"]
    FHIR["HL7 FHIR R4 Bundle Store\n(Patient, Encounter, MedAdmin,\nProcedure, Observation, AllergyIntolerance)"]
    AUDIT["Immutable Central Audit Ledger\n(Verifies Device v2 Hash Chain + HMAC)"]
    ED["ED Triage Board & EHR\n(Shows Verified Badge + Allergy Conflicts)"]
  end

  LOCAL --> OUTBOX
  LOCAL --> QR_FB
  OUTBOX -->|"Connectivity Restored"| TLS
  TLS --> GW
  GW --> AUDIT
  GW --> FHIR
  AUDIT --> ED
  FHIR --> ED
```

---

## Module Layout

| Module | Role | Standalone APK? |
| :--- | :--- | :--- |
| `field-to-record-android-main/` | React Native `0.88.2` UI + Kotlin native bridge (`MedAsrDecoder`, `MedAsrDenoiser`, `SecureKeystoreCrypto`, `PdfExportModule`) | **Yes (primary)** |
| `json_to_pdf/pdfexport/` | Native Kotlin Android `:pdfexport` library (`JsonToPdfMapper`, `NativePdfRenderer`, `QrCodeEncoder`, `PdfExportManager`, `PdfFileWriter`) | **Yes (linked Gradle module)** |
| `field-to-record-android-main/src/data/med_lexicon.json` | Single shared India + US/UK brand/combo/safety catalog (byte-identical to `shared/med_lexicon.json`) | **Yes (bundled)** |
| `edge_server/` | Optional Python FastAPI gateway and SQLite WAL ledger | Reference / future sync only |
| `speech-to-text-engine-main/` | Optional Python `faster-whisper` + Silero VAD v5 + `isolation.py` evaluation engine | Reference / benchmark only |
| `Field-to-Record-main/` | Optional Python clinical NLP engine + schema & `pytest` regression suite | Reference / parity suite only |
