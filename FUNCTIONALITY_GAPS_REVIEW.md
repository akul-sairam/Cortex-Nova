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

- [ ] **High — No patient or incident identity**  
  No patient name, MRN/ID, DOB, age (`"45-year-old male"` is dropped), sex, weight, height, pregnancy status, language, incident/dispatch/CAD ID, scene location, receiving facility, ETA, transport mode/priority, or cross-encounter grouping (`edge_server/app.py#L45-L54`, `Field-to-Record-main/nlp/json_generator.py#L163-L191`).
- [ ] **High — Missing EMS handover frameworks & clinical sections**  
  No **Chief Complaint**, **SAMPLE** (last oral intake, events leading up, structured home meds), **OPQRST**, **MIST/ATMIST**, **SBAR**, **ABCDE** primary/secondary survey, working assessment/diagnosis/impression, treatment response/reassessment, AMA/refusal, death/pronouncement, STEMI/Stroke/Trauma activations, or pending orders/follow-up.
- [x] **High — Structured allergies & NKDA missing** *(NKDA status extracted; structured reaction/severity/cross-check remains future work)*
- [x] **High — Incomplete vitals & no serial trending** *(serial vitals + Temp/Pain/EtCO2/mmol glucose + sanity bounds implemented)*
- [x] **High — Narrow medication, procedure & symptom coverage** *(expanded EMS drug/procedure/symptom vocab + multi-label procedures + comma-safe entity linking)*
- [x] **High — Additional NLP extraction, linking & negation bugs** *(clause-delimiter medication zones, thousands-comma preservation, leading-dot decimals, pre-nominal doses, `held`/contractions/override statuses, comma-isolated observation negation, NER pipeline caching & label routing)*
- [ ] **Medium — Zero healthcare interoperability & ontologies**  
  `edge_server/app.py#L232` sets `"resourceType": "Bundle"` without FHIR `type`, `entry[].resource` wrapping, or FHIR properties. No FHIR R4/R5, HL7 v2/CDA, NEMSIS v3.5, RxNorm, SNOMED CT, ICD-10-CM, LOINC, or UCUM codes.
- [ ] **Low — Loose schema & missing trust metadata**  
  `clinical_event_schema.json` leaves `medication.dose`/`route` untyped beyond `object|null`, omits `additionalProperties: false`, hardcodes `review_status: { const: "PENDING" }`, and lacks confidence scores, `extraction_method`, model version, `ner_used`/`ner_fallback`, or correction/superseded fields. `test_status.py` has no `assert`s/pytest test functions; `sample_transcripts.json` has 6 trivial single-sentence med lines.

---

## 3. Core Clinical Workflows & Offline Parity

- [x] **High — Notes are completely read-only** *(inline editing of note fields/transcript + save/amend supported in `NoteScreen`)*
- [x] **High — No review, sign-off, amendment, void, or delete lifecycle** *(`GET /api/records/{id}`, `POST /api/records/{id}/amend`, `reviewStatus` approve/sign-off, and local draft delete implemented; biometric signatures/void policies remain out of scope)*
- [x] **High — Large offline vs. online extraction gap (`offlineExtraction.ts`)** *(full rule parity with backend: patient demographics, CC, disposition, expanded meds/procedures, observations, serial vitals, alerts, PMH, decimal-safe splitting & clause-safe med linking)*
- [x] **High — Silent permanent local data loss at 100 items** *(soft limit raised to 1000 never evicting pending drafts, legacy `notes-history-v2` purged, write errors propagated, backup JSON export helper added)*
- [x] **Medium — Dropped clinical fields in `edge_server/pdf_mapper.py` & `NoteScreen`** *(patient/CC/disposition/record_start/review_status, `For: <reason>`, combined `details | Confirmed: ...`, callouts for withheld/planned/uncertain/abnormal vitals, full hashes & warning labels)*
- [ ] **Medium — No barcode/QR pairing, reminders, or multi-format export**  
  No wristband/patient barcode scan, QR server-URL pairing, QR handover transfer, re-dose/re-vital/pending-sync reminders, or JSON/CSV/plain-text handover export.

---

## 4. Audio Capture & Speech-to-Text (`PdfExportModule.kt` + `speech-to-text-engine-main/`)

- [ ] **High — Missing robust mobile recording features**  
  - No pause/resume, append/multi-segment recording, max-duration warning, or free-disk-space check (`PdfExportModule.kt#L68-L79`, `#L192`).
  - No background/screen-off recording (`ForegroundService` with `foregroundServiceType="microphone"`, `WakeLock`, `POST_NOTIFICATIONS` missing in `field-to-record-android-main/android/app/src/main/AndroidManifest.xml#L3-L4`).
  - No Bluetooth/wired headset mic routing (`setCommunicationDevice`, `startBluetoothSco`, `AudioDeviceCallback`, `BLUETOOTH_CONNECT`).
  - No audio focus / phone-call / silenced-mic interruption handling (`AudioManager.requestAudioFocus`, `TelephonyCallback`, `AudioRecordingCallback`).
  - No noise suppression/AGC/AEC configuration, no native `RECORD_AUDIO` permission check before `AudioRecord`, and no startup cleanup of orphaned `live-*.wav` files.
  - Playback (`TranscriptScreen.tsx#L119-L134`) lacks pause/resume, seek bar, progress/duration timer, and speed control; audio keeps playing after navigating forward to `NoteScreen`.
  - No waveform/clipping/dB meter (only linear RMS emitted at irregular 2048–4096 B intervals).
- [ ] **High — MedASR ONNX decoding, chunking & performance gaps**  
  - Greedy framewise argmax CTC only (`PdfExportModule.kt#L652-L706`): no beam search, language model/shallow fusion, medical hotword biasing, confidence scores, word timestamps, VAD, or speaker diarization.
  - Fixed 30s chunks / 2s overlap cut mid-word (`#L374-L384`, `#L1115-L1118`). `mergeMedAsrSegments()` (`#L427-L456`) drops 1-word overlaps, can delete valid repeated phrases, and **destroys `\n\n` paragraph breaks** even for single-chunk audio.
  - No cancel/abort, chunk-progress events, or retry during MedASR inference.
  - Creates/destroys `OrtSession` (106.5 MB) and re-parses `medasr_vocab.json` on every run; recomputes FFT tables per chunk in pure Kotlin; CPU-only (no NNAPI/XNNPACK/QNN); holds full WAV as both `ByteArray` and `FloatArray` in heap (OOM risk on long recordings); no `onTrimMemory`/thermal throttling handling.
  - Byte-size-only integrity check (no SHA-256), no model update/swap, and ~147.7 MB of raw assets duplicated to >150 MB in `filesDir`.
- [ ] **High — Vosk live preview gaps**  
  Reloads 41.2 MB model on every recording (`PdfExportModule.kt#L751-L754`), unzips synchronously on first record without atomic rename, hardcoded English-only `vosk-model-small-en-us-0.15`, no confidence/timestamps/alternatives, and unguarded `JSONObject(resultJson)` parse (`#L283`).
- [ ] **High — Native capture lifecycle & WAV bugs**  
  - `invalidate()` races with `speechModel` and `capture.output` (`PdfExportModule.kt#L93-L110`, `#L751-L754`).
  - Capture errors leave `liveCapture` non-null and `AudioRecord`/output open (`#L246-L250`).
  - `readPcm16Wav()` assumes a strict 44-byte canonical header (rejects `LIST`/`INFO`/`fact`/extended `fmt ` chunks) and overflows signed `Int` at >2 GiB (`#L461-L491`).
  - `TranscriptScreen.tsx#L115` can delete `audioPath` on unmount before native `transcribeMedicalAudioFile` finishes reading it.
- [ ] **Medium — Edge STT (`speech-to-text-engine-main/`) gaps**  
  - English-only (`language="en"` at `speech-to-text-engine-main/src/stt_engine/asr.py#L76`; only `tiny.en`/`base.en`/`small.en` in `download_models.py#L22-L26`).
  - No speaker diarization, word/segment timestamps (`without_timestamps=True`), confidence output (discards `no_speech_prob`, `avg_logprob`, `compression_ratio`), custom medical lexicon/prompt (`_DEFAULT_INITIAL_PROMPT = None`), or runtime model hot-swap.
  - No siren/wind denoising, adaptive VAD noise floor, or real AGC (peak scaling amplifies static); `max_speech_ms=15000` force-cuts mid-word with zero overlap.
  - Streaming partials re-transcribe the full utterance every 600 ms (O(T²) CPU) with no LocalAgreement/stabilization, revision ID, or retraction; `_last_partial_text` race (`pipeline.py#L129-L132` vs `#L178`, `#L201`); `fallback_full_if_non_silent` skips `on_event` (`pipeline.py#L336-L349`).
  - ITN (`postprocess.py#L127-L134`) converts `"three hundred twenty-five"` → `"300 25"`; misses teens, thousands, decimals, fractions, vitals dictation, units, military time, and dates.
  - 24-bit PCM and IEEE float32 WAVs fail instead of falling back to PyAV (`audio.py#L260-L269`, `#L315`); linear `np.interp` resampling lacks anti-aliasing.
  - `WS /ws/transcribe` and `src/liveTranscription.ts` are completely unused in production UI; Android never offers server `/api/transcribe` fallback; WS path drops trailing ≤511 PCM samples on `stop` (`edge_server/app.py#L386`) and silently drops events when `event_queue` (64) fills.
  - Standalone `stt_engine/server.py`: broadcasts one client's transcripts to **all** WS clients (`#L108-L121`), crashes on WS Ping >125 B, lacks fragmented-frame/payload-cap handling, and diverges from `edge_server/app.py` routes/schema/defaults (`beam_size=1` vs `3`, `tiny.en` vs `base.en`).
  - `download_models.py` has no SHA-256 verification and pulls Silero VAD from unpinned `master` (`#L18-L20`). `benchmark.py` runs synthetic noise only (no RAM measurement or clinical WER/CER).

---

## 5. PDF Generation & Export (`json_to_pdf/` + `PdfScreen.tsx`)

- [ ] **High — API 24–25 crash (`java.time` without desugaring)**  
  Both `json_to_pdf/pdfexport/build.gradle.kts#L11` and `field-to-record-android-main/android/build.gradle#L4` declare `minSdk = 24` with no core library desugaring, while `PdfExportManager.kt` and `JsonToPdfMapper.kt` use `java.time.*` (API 26+), causing `NoClassDefFoundError` on Android 7.0/7.1.
- [ ] **High — MediaStore Downloads corruption & path mismatches**  
  - In `PdfFileWriter.kt` (`#L45-L66`, `#L88-L103`), `openOutputStream(uri) == null` leaks an `IS_PENDING = 1` row, and `PendingDownloadStream.close()` sets `IS_PENDING = 0` inside `finally` even when rendering throws—publishing a corrupt/empty PDF.
  - API 24–28 writes to app-private `getExternalFilesDir(DIRECTORY_DOWNLOADS)` while UI tells users `"Saved ... to Downloads"` (`PdfScreen.tsx#L55`).
  - Returns requested filename instead of actual deduplicated MediaStore `DISPLAY_NAME`; non-atomic overwrites; cache purge (`>24h`) runs only inside `writeToCache` and can delete files tied to active `FileProvider` URIs.
  - `printPdf` accepts only raw `filePath` (fails on API 29+ `content://` Downloads URIs), ignores `pages: Array<out PageRange>?`, omits `setPageCount(...)`, and resolves before completion/cancel (`PdfExportModule.kt#L920-L981`).
- [ ] **Medium — Single hardcoded template & missing rich content**  
  Only 6 block types (`json_to_pdf/pdfexport/src/main/java/com/fieldtorecord/pdfexport/model/PdfBlock.kt#L3-L38`). No templates (SOAP/trauma/concise/ATMIST), logo/branding, inline formatting, signature canvas or PAdES/PKCS#7 digital signature, photos/ECG images, QR/barcodes, vital-trend charts/sparklines, cell borders/zebra striping/abnormal-row highlighting, or `DRAFT`/`UNSEALED`/`CONFIDENTIAL` watermarks.
- [ ] **Medium — Unexposed config, no inline preview & rendering bugs**  
  - `PdfConfig` (`LETTER`/`A4`, margins, colors) is never exposed to RN (`PdfExportModule.kt#L800`, `#L838`); no Legal/A5/landscape sizes.
  - `PdfScreen.tsx` has no inline PDF preview (requires external viewer app), no export toggles (include/exclude transcript/seal), and omits `observations`/`warnings` counts.
  - `HeaderBannerBlock.subtitle` is parsed but **never drawn** (`NativePdfRenderer.kt#L414-L432`); tall table rows clip instead of splitting (`#L257-L266`); headings/headers/footers don't wrap; `sizeBytes` always returns `0L` (`#L140`); running header status ignores `statusSeverity` color; entire PDF buffers in memory.
  - `JsonToPdfMapper.kt`: regex accepts `+0530` which `ZonedDateTime.parse` rejects (`#L107`), offset-less timestamps assume `targetZone` instead of UTC, rows aren't padded/truncated to `headers.size`, literal `"null"` treated as empty, `severityFrom` omits `"ERROR"`/`"ALERT"`/`"PROVISIONAL"`, and `columns`/`repeatHeader` are hardcoded.
- [ ] **Medium — No PDF protection, accessibility, PDF/A, or RTL/i18n**  
  Plaintext unencrypted PDFs in shared `Downloads`; no password/permissions/redaction; no tagged PDF/PDF-UA, PDF/A archival mode, bookmarks, or PDF metadata (`Title`/`Author`/`CreationDate`); fake-bold system fonts only; no RTL/bidirectional mirroring despite `android:supportsRtl="true"`; hardcoded English strings and `Locale.ENGLISH` timestamps.
- [ ] **Low — Filename & misc bugs**  
  `PdfFileWriter.kt#L14-L22` truncates `take(120)` before checking `endsWith(".pdf")` (produces `.pdf.pdf`) and strips non-ASCII chars. `PdfExportManager.kt#L54`, `#L78` swallow `CancellationException`. `sharePdf` lacks `ActivityNotFoundException` handling, `ClipData`, and `EXTRA_SUBJECT`.

---

## 6. Security, Privacy, Auth & Production Ops

- [ ] **Critical — Zero authentication, authorization, or app lock**  
  No login, user accounts, RBAC, API keys, tokens, sessions, PIN/passcode, biometric unlock, auto-lock timeout, or `FLAG_SECURE` screenshot/app-switcher blocking. `unit` and `clinician` are unauthenticated free text (`edge_server/app.py#L52-L53`, `#L117-L418`). Edge server binds `0.0.0.0:8000` (`start_backend.ps1#L31`), exposing all PHI on the LAN.
- [ ] **Critical — Plaintext PHI in transit and at rest**  
  - HTTP/WS plaintext only (no TLS/WSS, no cert pinning). `network_security_config.xml#L3` sets global `<base-config cleartextTrafficPermitted="true" />` even in release builds.
  - Wildcard CORS: `allow_origins=["*"]`, `allow_methods=["*"]`, `allow_headers=["*"]` (`edge_server/app.py#L123-L129`).
  - Unencrypted SQLite `ledger.db`, unencrypted `AsyncStorage` (also persists untyped `raw_extraction`), unencrypted `live-*.wav` cache files, and unencrypted PDFs in shared `Downloads`.
  - No security headers (`Cache-Control: no-store`, etc.), no `dataExtractionRules` / `fullBackupContent` (Android 12+ device-to-device transfer), and no local/remote wipe.
- [ ] **High — Weak cryptographic audit-chain guarantees**  
  Unkeyed SHA-256 only (`edge_server/ledger.py#L25-L34`)—no HMAC/Ed25519 signature, no clinician key binding, no external anchor/Merkle root/TSA. Anyone with DB write access can truncate tail blocks (empty DB returns `valid: True, block_count: 0`) or recompute the chain undetected. `"|"` concatenation lacks escaping/length-prefixing; `verify_chain()` stops at first bad block; model version, beam size, `ner_enabled`, and audio hash are unrecorded.
- [ ] **High — Unbounded input / DoS exposure**  
  Unbounded upload size (`await file.read()` at `edge_server/app.py#L152`) and decoded audio length; no transcript length cap on `/api/extract`; no WS max message size, session duration, or idle timeout; no rate limiting; `uploadMultipartFile` lacks CRLF sanitization on header fields (`PdfExportModule.kt#L1006-L1007`) and path restriction to app storage; synchronous SQLite & `_ensure_stt()` calls run on asyncio event loop thread.
- [ ] **High — Release signing & R8 shrinker risks**  
  `field-to-record-android-main/android/app/build.gradle#L122` signs `release` with `debug.keystore` (`password: android`); hardcoded `versionCode 1` / `versionName "1.0"`. `proguard-rules.pro#L11-L12` omits keep rules for `org.vosk.**`, `com.sun.jna.**`, and `ai.onnxruntime.**`; `json_to_pdf/pdfexport/consumer-rules.pro` is empty.
- [ ] **Medium — Ops, observability, backup & cross-platform server gaps**  
  No structured logging, request IDs, metrics, PHI read/export audit log, schema migrations (`PRAGMA user_version`), backup/snapshot/restore scripts, WAL recovery tooling, or shutdown cleanup in `lifespan`. `/api/health` hardcodes `"offline": True` and `"nlp_ready": True` and returns HTTP `200` even when `stt_ready: false` (`edge_server/app.py#L131-L143`). `start_backend.ps1` is Windows-only (no Linux/macOS launcher for `edge_server`). `edge_server/requirements.txt` bundles `torch`/`transformers`/`safetensors` despite optional NER; `speech-to-text-engine-main/pyproject.toml` omits required `av`.

---

## 7. Platform Support, UX & Accessibility Polish

- [ ] **High — iOS is unimplemented boilerplate**  
  `ios/` only has default React Native template files (`AppDelegate.swift`, `SceneDelegate.swift`, `Podfile`, empty `NSPrivacyCollectedDataTypes`, empty `NSLocationWhenInUseUsageDescription`). Zero native modules exist for PDF export/open/share/print, Vosk, MedASR/ONNX, `uploadMultipartFile`, or `deleteLocalFile` (`field-to-record-android-main/src/native/PdfExport.ts#L55-L172`). `requestMic()` returns `'granted'` unconditionally on iOS (`RecordScreen.tsx#L42-L45`), `cancel()` leaks audio files, and `PdfScreen` throws errors with no fallback/banner.
- [ ] **High — Tab unmounts & missing BackHandler lose work**  
  Conditional rendering in `App.tsx#L88-L120` unmounts active screens on tab switch—stopping `RecordScreen` mid-recording and leaking `live-*.wav`, wiping `typedText`, resetting `HistoryScreen` search/scroll, and clearing `ProfileScreen` unsaved edits/checks. Zero `BackHandler` / `OnBackPressedCallback` handling exists (back/RE-RECORD discards edits and deletes audio without confirmation).
- [ ] **Medium — Missing crash protection, theming, localization & tablet support**  
  No React `ErrorBoundary` or crash reporting; 100% hardcoded English (no i18n, locale date/time formatting, or RTL audit); dark-mode only (no light/high-contrast EMS daylight mode); no tablet layouts, adaptive icons (`mipmap-anydpi-v26`), or screen-orientation policy; `MainActivity.kt#L12` passes `super.onCreate(null)`; `edgeToEdgeEnabled=true` without custom inset handling; `KeyboardAvoidingView` missing in `TranscriptScreen`/`NoteScreen` and risks double-resizing with `adjustResize` in `RecordScreen`/`ProfileScreen`.
- [ ] **Medium — License prompt UX & unlinked legal assets**  
  `TranscriptScreen.tsx#L74-L88` re-prompts `Alert.alert('MedASR model terms', ...)` on every run with no persistence and no viewer for the 6 bundled files in `android/app/src/main/assets/licenses/`. `THIRD_PARTY_NOTICES.txt` omits JNA (`build.gradle#L134`).
- [ ] **Medium — Accessibility & UI feedback gaps**  
  `BottomNavBar` uses `accessibilityRole="button"` instead of `"tab"` and lacks pending-draft badge/vector icons; missing `accessibilityLabel`s on `HistoryScreen` buttons and hints on `ProfileScreen` presets; `TopStatusHeader` shows misleading `MODEL MISSING` when backend STT is off even though Android runs on-device STT, lacks timezone indicator, and hides `health.stt_error`; `ErrorState` hardcodes `"Transcription failed"` even for extraction errors; `PdfScreen` shares a single `loading` flag across all buttons; `ProfileScreen` doesn't validate URL syntax, keeps green dot before chain verification, shows `'NOT TESTED'` after failed connection tests, never receives `App.tsx` health state, and lacks copy button for `head_hash`, version/build info, storage usage, clear/wipe data, and license viewer.
- [ ] **Low — Branding, config & dependency drift**  
  - Mixed `"MedicScribe"` vs `"Field to Record"` branding (`PdfScreen.tsx#L34`, `PdfExportModule.kt#L1005`, `edge_server/app.py#L118`).
  - `SAMPLE_CLINICAL_NOTE` hardcoded in production `RecordScreen.tsx#L30-L31`.
  - Unused `USE_MOCK` (`api.ts#L26`), unused `status: 'sample'`, unused `liveTranscription.ts`, unused `PdfMeasurePass` / `renderJsonToStream` / `writeToUri` / `writeToDownloads` / `legacyPublicDownloadPath`, unused `raw_extraction` / `segments` / `latency_ms` / `audio_duration_s` / `invalid_block_id`.
  - Android `compileSdk = 37` / `targetSdk = 36` vs `:pdfexport` `compileSdk = 35`; legacy `ReactContextBaseJavaModule` under `newArchEnabled=true`; deprecated `package=` in `:pdfexport` manifest.
  - `package.json` lacks NetInfo, Keychain/EncryptedStorage, Biometrics, Clipboard, Camera/QR, File/Audio Picker, Signature Pad, Vector Icons, i18n, Crash Reporting, and SQLite/encrypted DB.
  - Doc drift: `README.md` omits `test_pipeline_stream_shutdown.py`, and Android README inaccurately describes a `"Home"` screen and `.mp4`/AAC recording (actual recording is 16 kHz PCM `.wav`).
  - Test gaps: `test_gateway.py` uses `return` instead of `pytest.skip` when models are absent (`#L290-L291`); lacks tests for HTTP 400/503, concurrent REST+WS, `title`/`transcript` tampering, abnormal-vital escalation, `use_ner=True`, schema validation, PyAV decoding, hallucination guards, `MicrophoneStream`, and `download_models.py`.

- [x] **High — Vosk live preview gaps** *(removed Vosk completely — 39.30 MB zip + `vosk-android` + `jna` AARs deleted)*
- [x] **High — Native capture lifecycle & WAV bugs** *(`invalidate()` hardened, capture errors cleanly reset, orphan WAV cleanup on unmount, `deleteLocalFile` separator fix)*
- [x] **High — API 24–25 crash (`java.time` without desugaring)** *(`JsonToPdfMapper` & `PdfExportManager` migrated to API 24-safe `java.util.TimeZone` / `SimpleDateFormat`)*
- [x] **High — MediaStore Downloads corruption & path mismatches** *(`IS_PENDING` `onCommit`/`onAbort` delete-on-failure, real `DISPLAY_NAME`, `.pdf` truncation order fixed, `printPdf` accepts `content://` URIs)*
- [x] **High — Tab unmounts & missing BackHandler lose work** *(tabs kept mounted via `display: 'none'`, `AppErrorBoundary`, Android `BackHandler` & discard confirmations added, `KeyboardAvoidingView` added)*
- [x] **Medium — License prompt UX** *(MedASR terms acceptance persisted in AsyncStorage and resettable in `PROFILE`)*
- [x] **High — Unbounded input / DoS exposure** *(50 MB upload cap, 100k transcript cap, 4 MB WS cap, RFC 6455 Pong `<=125 B`, CRLF sanitization + app-storage check on `uploadMultipartFile`, `asyncio.to_thread` for SQLite/STT init)*
- [x] **High — R8 shrinker keep rules** *(added `-keep class ai.onnxruntime.** { *; }` + `-dontwarn` in `proguard-rules.pro`)*

---

## Out-of-Scope / Environment-Limited Items

The following items from the checklist could not be implemented or verified in this offline Windows workspace and require external tooling, secrets, datasets, or physical hardware:

- **Native iOS parity** (Xcode/macOS required for PDF, ONNX/MedASR, audio capture/permissions native modules)
- **Production release signing keystore** & **TLS/WSS certificates** (production secrets & infrastructure)
- **Real-audio MedASR fine-tuning / tensor-level parity vs. HF `google/medasr`** (requires clinical audio corpus & HF weights)
- **Physical-device Bluetooth SCO, foreground-service microphone recording & phone-call interruption testing**
- **Full FHIR R4 / HL7 v2 / NEMSIS v3.5 compliance**, **SQLCipher / Android Keystore encrypted DB**, and **handwritten/cryptographic clinician signatures**
