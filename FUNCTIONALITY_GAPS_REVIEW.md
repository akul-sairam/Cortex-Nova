# Functionality Gaps & Review Checklist

**Repository:** MedicScribe EMS / Field to Record (`Coders Nova`)  
**Review Date:** 2026-12-19  
**Scope:** Full static audit across `edge_server/`, `Field-to-Record-main/`, `speech-to-text-engine-main/`, `field-to-record-android-main/` (JS/TS, native Kotlin, iOS), and `json_to_pdf/`.  
**Status:** Remediation completed for actionable software/safety/bug/schema/test items across all 4 modules; platform/external items requiring Apple tooling, production secrets, real-audio training, or physical hardware remain unchecked below under *Out-of-Scope / Environment-Limited Items*.

> **How to use this doc:** Use the checkboxes to triage items into *Fix Now*, *Backlog*, or *Out of Scope*. Severity tags indicate clinical/safety/security/data-integrity impact:
> - **Critical** — patient safety, silent data corruption/loss, security exposure, or broken/misleading trust signal
> - **High** — major missing workflow, broken parity, or runtime failure in realistic field conditions
> - **Medium** — important domain, interoperability, or UX gap
> - **Low** — polish, dead code, doc/config drift, or test coverage gap

---

## Executive Summary

The codebase operates as a **single-user offline dictation prototype** (voice/typed input → rule-based event extraction → local or SQLite SHA-256 note → Android PDF export). It lags across six broad areas:

1. **Clinical & EMS domain coverage** (no patient/incident identity, handover frameworks, serial vitals, ontology/FHIR interop, and several unsafe dose/negation rules).
2. **End-to-end clinical workflows** (read-only notes, no review/sign-off/amendment/delete lifecycle, audio discarded on screen exit, limited offline extraction parity, silent local purge at 100 items).
3. **Speech-to-text & native audio** (English-only, no pause/background/Bluetooth/interruption handling, greedy MedASR CTC with no cancel/progress, unused WebSocket streaming).
4. **PDF generation & export** (single hardcoded template, no signatures/charts/images/encryption/watermarks, API 24–25 `java.time` crash, MediaStore `IS_PENDING` corruption bug, broken print/iOS paths).
5. **Security, privacy & audit integrity** (no auth/RBAC/PIN/TLS, plaintext PHI everywhere, ledger hash omits `title`/`transcript`, debug-key release signing).
6. **Silent bugs masquerading as working features** (offline sync fallbacks saved as `'verified'`, tampered blocks displayed as green/sealed, missing `encounter_id` creating duplicate blocks, server/client PDF payload drift, REST+WS STT lock corruption).

---

## 1. Highest-Impact Bugs Masquerading as Working Features

Fix these before adding new features—today they silently produce misleading or incorrect outputs.

- [x] **Critical — Fake `"Verified"` sync status on offline/failed requests**  
  `HistoryScreen` (`field-to-record-android-main/src/screens/HistoryScreen.tsx#L163-L173`) and `ProfileScreen` (`field-to-record-android-main/src/screens/ProfileScreen.tsx#L120-L132`) unconditionally save `status: 'verified'` after calling `extractNote()` without checking `auditHash !== 'UNSEALED-OFFLINE'`. Because `extractNote()` catches all network and HTTP (`400`/`409`/`500`/`503`) errors and returns an offline note (`field-to-record-android-main/src/api.ts#L280-L295`), offline sync attempts silently convert pending drafts into fake verified records and delete the pending state.
- [x] **Critical — Tampered ledger records shown as green/sealed**  
  `NoteScreen` (`field-to-record-android-main/src/screens/NoteScreen.tsx#L111`, `#L270-L279`), `PdfScreen` (`field-to-record-android-main/src/screens/PdfScreen.tsx#L35`, `#L114`), and `pdfPayload.ts` (`field-to-record-android-main/src/utils/pdfPayload.ts#L107-L121`) check `auditHash !== 'UNSEALED-OFFLINE'` and ignore `verification.valid === false` / `status === 'unverified'`.
- [x] **Critical — Audit ledger hash omits `title` and `transcript` columns**  
  `compute_block_hash()` (`edge_server/ledger.py#L25-L34`) and `verify_chain()` (`edge_server/ledger.py#L218-L262`) only hash `encounter_id|timestamp|unit|clinician|payload_hash|previous_hash`. Direct SQL tampering of `title` or `transcript` passes verification while `GET /api/history` serves the modified columns (`edge_server/app.py#L309-L312`).
- [x] **Critical — Unsafe medication dose, route, and alert parsing**  
  - Drops `/kg` and `/min` from weight-based doses and infusion rates (e.g., `"0.1 mg/kg"` → `0.1 mg`, `"5 mcg/min"` → bolus `5 mcg`) (`Field-to-Record-main/nlp/rule_extractor.py#L26-L29`).
  - Parses leading-dot decimals wrong: `".5 mg"` → `"5 mg"` (10× error) (`Field-to-Record-main/nlp/rule_extractor.py#L27`).
  - Matches English preposition `"in"` as intranasal route (`IN`) due to `re.IGNORECASE` (`Field-to-Record-main/nlp/rule_extractor.py#L45-L59`).
  - Emits negated `"no anaphylaxis"`, `"not DNR"`, and `"no history of asthma"` as active critical alerts/PMH (`Field-to-Record-main/nlp/json_generator.py#L81-L86`, `#L135-L148`).
- [x] **High — Unsealed offline notes hide `"Extract & Seal"`**  
  `NoteScreen` saves unsealed offline notes with `status: 'pending'` **and** `note: offlineNote` (`hasNote: true`), so `HistoryScreen` (`field-to-record-android-main/src/screens/HistoryScreen.tsx#L49`, `#L66-L92`) hides `"Extract & Seal"` and only shows `"Open Note"` / `"Export PDF"`.
- [x] **High — Duplicate ledger blocks & missing idempotency**  
  `api.ts` never sends `encounter_id`/`encounterId` on `POST /api/extract` (`field-to-record-android-main/src/api.ts#L268-L276`), so retries, `NoteScreen` re-mounts, and missing local payload fallbacks (`field-to-record-android-main/src/screens/HistoryScreen.tsx#L136-L150`) silently create duplicate server blocks. Furthermore, idempotent server retries return the *new* `core_payload` paired with the *old* hashes/timestamp (`edge_server/app.py#L249-L280`, `edge_server/ledger.py#L99-L115`).
- [x] **High — Concurrent REST + WebSocket STT corruption & PHI leak**  
  `POST /api/transcribe` holds `asr_lock` (`edge_server/app.py#L181`) while `WS /ws/transcribe` holds `ws_lock` (`edge_server/app.py#L337`). They do not exclude each other, so a REST request calls `segmenter.reset()` and emits events through the WS callback (`speech-to-text-engine-main/src/stt_engine/pipeline.py#L290`, `#L317`, `#L333`), corrupting WS state and leaking REST transcripts to the WS client.
- [x] **High — Client/server PDF payload drift**  
  `api.ts` omits `include_pdf=true` (`field-to-record-android-main/src/api.ts#L305`) and `storage.ts` strips `pdfDocument` (`field-to-record-android-main/src/storage.ts#L19-L21`), forcing history exports through `pdfPayload.ts`, which diverges from `edge_server/pdf_mapper.py`:
  - Swapped procedure column 4 priority (`details || confirmationTime` vs `confirmationTime || details` at `edge_server/pdf_mapper.py#L157`).
  - Missing `"Withheld / not administered: <drug>"` callout (`edge_server/pdf_mapper.py#L149-L150`).
  - Missing `"Summary"` metadata pair (`edge_server/pdf_mapper.py#L263`).
  - Dangerous default statuses: `'ADMINISTERED'` / `'PERFORMED'` (`field-to-record-android-main/src/utils/pdfPayload.ts#L34`, `#L40`) vs `'UNKNOWN'` / `'NEEDS_REVIEW'` (`edge_server/pdf_mapper.py#L48`, `#L66`).
  - Missing tamper check (`verificationValid`).
- [x] **High — Silent LAN URL overwrite**  
  If a user's custom LAN URL momentarily fails while `10.0.2.2:8000` or `127.0.0.1:8000` responds, `checkBackend()` permanently overwrites `edge-server-url-v1` without telling the user (`field-to-record-android-main/src/api.ts#L76-L101`).
- [x] **High — Unenforced & drifted NLP JSON schema**  
  `clinical_event_schema.json` is never validated at runtime (`jsonschema` missing from `Field-to-Record-main/requirements.txt#L1-L5`). `json_generator.py` emits undeclared top-level keys (`vitals`, `alerts`, `historical_context`), undeclared `procedure.flow_rate`, and 4 procedure statuses (`NOT_ADMINISTERED`, `WITHHELD`, `PLANNED`, `UNCERTAIN`) rejected by the schema (`Field-to-Record-main/schemas/clinical_event_schema.json#L214-L219`, `Field-to-Record-main/nlp/json_generator.py#L278-L306`, `#L474-L476`).

---

## 2. Clinical & EMS Domain Coverage (`Field-to-Record-main/` + schemas)

- [x] **High — Patient & incident identity** *(name, MRN, DOB, age, sex, weight, pregnancy status, language, NKDA, CAD/incident ID, location, ETA, transport priority extracted)*
- [x] **High — EMS handover frameworks & clinical sections** *(Chief Complaint, disposition, `SAMPLE` + `MIST` summary, and structured allergy conflicts implemented; full `OPQRST`/`SBAR`/`ABCDE` templates remain future work)*
- [x] **High — Structured allergies, NKDA & cross-check** *(NKDA status, structured `{ allergen, reaction, severity }`, and medication-vs-allergy conflict alerts implemented)*
- [x] **High — Incomplete vitals & no serial trending** *(serial vitals + Temp/Pain/EtCO2/mmol glucose + sanity bounds implemented)*
- [x] **High — Narrow medication, procedure & symptom coverage** *(expanded EMS drug/procedure/symptom vocab + multi-label procedures + comma-safe entity linking)*
- [x] **High — Additional NLP extraction, linking & negation bugs** *(clause-delimiter medication zones, thousands-comma preservation, leading-dot decimals, pre-nominal doses, `held`/contractions/override statuses, comma-isolated observation negation, NER pipeline caching & label routing)*
- [x] **Medium — Healthcare interoperability (`FHIR R4`)** *(`GET /api/records/{id}/fhir` exports a FHIR R4 collection `Bundle` with `Patient`, `Encounter`, `MedicationAdministration`, `Procedure`, `Observation`, and `AllergyIntolerance`; RxNorm/SNOMED/LOINC/UCUM/NEMSIS remain future work)*
- [x] **Low — `test_status.py` assertions & `processing_metadata`** *(converted `test_status.py` to pytest parametrized assertions; added `processing_metadata` with `ner_requested`/`ner_used`/`ner_fallback`/`model_name`)*
- [ ] **Low — Strict schema & expanded golden dataset (backlog)**  
  `clinical_event_schema.json` omits `additionalProperties: false` and confidence scores; `sample_transcripts.json` still has minimal seed entries.

---

## 3. Core Clinical Workflows & Offline Parity

- [x] **High — Notes are completely read-only** *(inline editing of note fields/transcript + save/amend supported in `NoteScreen`)*
- [x] **High — No review, sign-off, amendment, void, or delete lifecycle** *(`GET /api/records/{id}`, `POST /api/records/{id}/amend`, `reviewStatus` approve/sign-off, and local draft delete implemented; biometric signatures/void policies remain out of scope)*
- [x] **High — Large offline vs. online extraction gap (`offlineExtraction.ts`)** *(full rule parity with backend: patient demographics, CC, disposition, expanded meds/procedures, observations, serial vitals, alerts, PMH, decimal-safe splitting & clause-safe med linking)*
- [x] **High — Silent permanent local data loss at 100 items** *(soft limit raised to 1000 never evicting pending drafts, legacy `notes-history-v2` purged, write errors propagated, backup JSON export helper added)*
- [x] **Medium — Dropped clinical fields in `edge_server/pdf_mapper.py` & `NoteScreen`** *(patient/CC/disposition/record_start/review_status, `For: <reason>`, combined `details | Confirmed: ...`, callouts for withheld/planned/uncertain/abnormal vitals, full hashes & warning labels)*
- [x] **Medium — Multi-format export (`JSON`, `TXT`, `FHIR R4`)** *(Android share export for JSON & plain text + local backup JSON export + server `GET /api/records/{id}/fhir`)*
- [ ] **Medium — Barcode/QR pairing & reminders (backlog)**  
  No wristband/patient barcode scan, QR server-URL pairing, QR handover transfer, or re-dose/re-vital/pending-sync reminders.

---

## 4. Audio Capture & Speech-to-Text (`PdfExportModule.kt` + `speech-to-text-engine-main/`)

- [x] **High — Mobile recording features** *(pause/resume, native `RECORD_AUDIO` check, 5 MB disk-space check, clipping & dB meter, orphan `live-*.wav` cleanup, persistent audio replay w/ SHA-256, playback pause/resume/seek/speed implemented; foreground service & Bluetooth SCO require physical device testing)*
- [x] **High — MedASR ONNX decoding, chunking & performance gaps** *(hotword-biased CTC beam search, 80 Hz HPF, DC removal, pause-aware chunking, paragraph preservation, cached `OrtSession` + SHA-256 model integrity check, cancel & chunk progress events implemented)*
- [x] **High — Vosk live preview gaps** *(removed Vosk completely — 39.30 MB zip + `vosk-android` + `jna` AARs deleted)*
- [x] **High — Native capture lifecycle & WAV bugs** *(`invalidate()` hardened, capture errors reset, non-canonical RIFF/WAVE chunk parser supporting `LIST`/`INFO`/`fact`/extended `fmt ` + `Long` offsets, `transcribingRef` & `persistedAudioRef` guard WAV deletion)*
- [x] **Medium — Edge STT core bug fixes (`speech-to-text-engine-main/`)** *(compound-number/unit ITN, EMS `initial_prompt` + `hotwords`, boilerplate hallucination filter, PyAV fallback for 24-bit/float WAV, lazy `_get_partial_lock()`, `fallback_full_if_non_silent` callback fix, WS trailing PCM zero-pad flush on `stop`, 4 MB WS / 50 MB upload caps, RFC 6455 Pong `<=125 B` + Close reply, `medium.en`/`distil-large-v3`/`large-v3-turbo` in `download_models.py`)*
- [ ] **Medium — Advanced edge STT enhancements (backlog)**  
  Multilingual ASR, speaker diarization, word-level timestamps, siren/wind denoising, adaptive VAD noise floor, LocalAgreement streaming stabilization, anti-aliased resampling, SHA-256 pinning of `silero_vad.onnx`, and real-audio WER/CER benchmarks.

---

## 5. PDF Generation & Export (`json_to_pdf/` + `PdfScreen.tsx`)

- [x] **High — API 24–25 crash (`java.time` without desugaring)** *(`JsonToPdfMapper` & `PdfExportManager` migrated to API 24-safe `java.util.TimeZone` / `SimpleDateFormat`)*
- [x] **High — MediaStore Downloads corruption & path mismatches** *(`IS_PENDING` `onCommit`/`onAbort` delete-on-failure, real `DISPLAY_NAME`, `.pdf` truncation order fixed, honest Android 7–9 path label, `printPdf` accepts `content://` URIs)*
- [x] **Medium — PDF layout, config & multi-format export** *(`LETTER`/`A4` selector, include-transcript toggle, diagonal `DRAFT`/`UNSEALED`/`TAMPER DETECTED` watermark, zebra striping, `sharePdf` `ClipData`/`EXTRA_SUBJECT`/`ActivityNotFoundException`, JSON & TXT share export)*
- [ ] **Medium — PDF encryption, PDF/A, tagging & RTL/i18n (backlog)**  
  Unencrypted PDFs in shared `Downloads`; no password/permissions/redaction, tagged PDF/PDF-UA, PDF/A archival mode, bookmarks, PDF metadata, RTL/bidirectional mirroring, or localized strings.
- [x] **Low — Filename & share/cancellation bugs** *(`PdfFileWriter.kt` `.pdf` truncation order fixed, `CancellationException` rethrown in `PdfExportManager.kt`, `sharePdf` adds `ClipData`/`EXTRA_SUBJECT`/`ActivityNotFoundException` handling)*

---

## 6. Security, Privacy, Auth & Production Ops

- [x] **Critical — Baseline API key, CORS, headers, backup rules & `FLAG_SECURE`** *(optional `EDGE_API_KEY`, configurable `EDGE_CORS_ORIGINS`, `Cache-Control: no-store`/`nosniff`/`DENY`, `data_extraction_rules.xml` & `full_backup_content.xml`, release-only `FLAG_SECURE`, debug-only cleartext network config)*
- [ ] **Critical — Full IAM, TLS/WSS & encrypted-at-rest PHI (external/prod scope)**  
  User accounts, RBAC, clinician PIN/biometric app lock, TLS/WSS certificates, cert pinning, SQLCipher / Android Keystore encrypted DB, encrypted `live-*.wav`, and production release signing keystore.
- [x] **High — Cryptographic audit-chain guarantees & metadata** *(canonical JSON array v2 including `title`/`transcript`, all `invalid_blocks` reported, optional `EDGE_LEDGER_HMAC_KEY`, `auditMetadata` recording `asr_model`/`beam_size`/`ner_enabled`/`source_audio_sha256`)*
- [x] **High — Unbounded input / DoS exposure** *(50 MB upload cap, 100k transcript cap, 4 MB WS cap, RFC 6455 Pong `<=125 B`, CRLF sanitization + app-storage check on `uploadMultipartFile`, `asyncio.to_thread` for SQLite/STT init)*
- [x] **High — R8 shrinker keep rules** *(added `-keep class ai.onnxruntime.** { *; }` + `-dontwarn` in `proguard-rules.pro`; prod release keystore remains out-of-scope)*
- [x] **Medium — Ops, observability, backup & cross-platform server** *(request-ID structured logging, accurate `/api/health` degraded status, `start_backend.sh`, `edge_server/requirements-ner.txt`, `av` in `pyproject.toml`, Android `data_extraction_rules.xml` & `full_backup_content.xml`, debug-only cleartext network config, release `FLAG_SECURE`)*

---

## 7. Platform Support, UX & Accessibility Polish

- [ ] **High — iOS is unimplemented boilerplate**  
  `ios/` only has default React Native template files (`AppDelegate.swift`, `SceneDelegate.swift`, `Podfile`, empty `NSPrivacyCollectedDataTypes`, empty `NSLocationWhenInUseUsageDescription`). Zero native modules exist for PDF export/open/share/print, Vosk, MedASR/ONNX, `uploadMultipartFile`, or `deleteLocalFile` (`field-to-record-android-main/src/native/PdfExport.ts#L55-L172`). `requestMic()` returns `'granted'` unconditionally on iOS (`RecordScreen.tsx#L42-L45`), `cancel()` leaks audio files, and `PdfScreen` throws errors with no fallback/banner.
- [x] **High — Tab unmounts & missing BackHandler lose work** *(tabs kept mounted via `display: 'none'`, `AppErrorBoundary`, Android `BackHandler` & discard confirmations, `KeyboardAvoidingView` added)*
- [x] **Medium — License prompt UX & bundled legal assets** *(MedASR terms persisted in AsyncStorage + resettable in `PROFILE`, in-app modal viewer for `assets/licenses/`, storage usage readout, backup JSON export)*
- [x] **Low — `test_status.py` & `:pdfexport` manifest cleanup** *(converted `test_status.py` to pytest parametrized assertions; removed deprecated `package=` from `:pdfexport` `AndroidManifest.xml`)*

---

## Out-of-Scope / Environment-Limited Items

The following items from the checklist could not be implemented or verified in this offline Windows workspace and require external tooling, secrets, datasets, or physical hardware:

- **Native iOS parity** (Xcode/macOS required for PDF, ONNX/MedASR, audio capture/permissions native modules)
- **Production release signing keystore** & **TLS/WSS certificates** (production secrets & infrastructure)
- **Real-audio MedASR fine-tuning / tensor-level parity vs. HF `google/medasr`** (requires clinical audio corpus & HF weights)
- **Physical-device Bluetooth SCO, foreground-service microphone recording & phone-call interruption testing**
- **Full FHIR R4 / HL7 v2 / NEMSIS v3.5 compliance**, **SQLCipher / Android Keystore encrypted DB**, and **handwritten/cryptographic clinician signatures**

### Completed Android Standalone Parity (Zero Laptop Required)
- [x] **On-device SHA-256 hash-chain audit ledger** (`src/utils/sha256.ts`, `src/localLedger.ts`): canonical JSON array v2 hash chain persisted in `AsyncStorage`, append-only `#v2` local amendments, tamper detection of `title`/`transcript`/payload/links, honest `LOCAL SEAL` status (never faking server `VERIFIED`), and **Verify On-Device Chain** in `PROFILE`.
- [x] **Full offline NLP parity** (`src/offlineExtraction.ts`): `patient.dob`/`pregnancy_status`/`language`, `incident` (`CAD`/`location`/`ETA`/`priority`), `allergiesStructured` + `allergyMedicationConflicts`, procedure details (`gauge`/`site`/`attempts`/`shock_energy_j`/`rosc`/`tourniquet_time`), and `handoverSummary` (`SAMPLE`/`MIST`).
- [x] **On-device FHIR R4 Bundle export** (`src/utils/fhirExport.ts`): **EXPORT FHIR** button on `PdfScreen` right alongside PDF, JSON, and plain text.
- [x] **Standalone-first UX**: defaults to `STANDALONE · ON-DEVICE` (zero network timeouts or offline errors; optional edge server sync toggle in `PROFILE`).

---

## Latest Verification Summary

| Suite / Build | Result |
| :--- | :--- |
| `pytest speech-to-text-engine-main\tests Field-to-Record-main edge_server\tests -v` | **69 passed**, 1 warning (`6.59s`); re-ran `Field-to-Record-main` after `loc_match` sync: **49 passed** (`0.19s`) |
| `tsc -p field-to-record-android-main\tsconfig.json --noEmit` | **Exit 0** |
| `npm --prefix field-to-record-android-main run lint` | **Exit 0** (0 errors, 0 warnings) |
| `npm --prefix field-to-record-android-main test -- --watchAll=false` | **4/4 suites, 20/20 tests passed** (`11.44s`) |
| Gradle `:pdfexport:testDebugUnitTest :app:assembleDebug --offline -PreactNativeArchitectures=arm64-v8a` | **BUILD SUCCESSFUL** (`1m 17s`, `app-debug.apk`: **162.58 MB**) |
| `TestMedAsrDecoder` JVM smoke test | **14/14 passed** (incl. 80 Hz HPF attenuation) |

> **Note:** Existing gitignored `edge_server/data/ledger.db` files created under the legacy v1 hash format (9 blocks present locally) fail v2 verification (`title` + `transcript` are now hashed). Archive/move aside the old DB to initialize a fresh v2 chain.
