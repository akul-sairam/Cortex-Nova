export type MedicationStatus =
  | 'ADMINISTERED'
  | 'NOT_ADMINISTERED'
  | 'PLANNED'
  | 'WITHHELD'
  | 'UNCERTAIN'
  | 'NEEDS_REVIEW'
  | string;

export interface MedicationEntry {
  name: string;
  raw_term?: string | null;
  dose?: string | null;
  unit?: string | null;
  route?: string | null;
  timestamp?: string | null;
  relative_time_phrase?: string | null;
  notes?: string | null;
  status?: MedicationStatus;
  reason?: string | null;
  warnings?: string[];
  review_status?: string;
  source_text?: string | null;
}

export interface ProcedureEntry {
  name: string;
  raw_term?: string | null;
  site?: string | null;
  success?: boolean | null;
  timestamp?: string | null;
  relative_time_phrase?: string | null;
  details?: string | null;
  status?: string;
  confirmation_time?: string | null;
  confirmation_source_text?: string | null;
  warnings?: string[];
  review_status?: string;
  source_text?: string | null;
}

export interface ClinicalObservation {
  observation_id: string;
  observation: string;
  status: 'PRESENT' | 'NEGATED' | 'UNCERTAIN' | string;
  event_time?: string | null;
  source_text?: string | null;
  warnings?: string[];
}

export interface VitalSigns {
  bp_systolic?: number | null;
  bp_diastolic?: number | null;
  heart_rate?: number | null;
  respiratory_rate?: number | null;
  spo2?: number | null;
  gcs?: number | null;
  blood_glucose?: number | null;
  pain_scale?: number | null;
  timestamp?: string | null;
}

export interface PatientDemographics {
  age?: number | null;
  gender?: string | null;
  chief_complaint?: string | null;
  call_sign_or_unit?: string | null;
  incident_id?: string | null;
  transfer_status?: string;
}

export interface ClinicalExtraction {
  patient: PatientDemographics;
  vitals: VitalSigns[];
  medications: MedicationEntry[];
  procedures: ProcedureEntry[];
  observations?: ClinicalObservation[];
  narrative_summary: string;
  flags_or_allergies: string[];
  record_start_time?: string | null;
  processing_status?: string;
  extraction_warnings?: string[];
  structured_events_json?: Record<string, unknown> | null;
}

export interface FHIRLiteBundle {
  resourceType: string;
  id: string;
  type: string;
  timestamp: string;
  total: number;
  entry: Array<Record<string, unknown>>;
}

export interface AuditBlock {
  index: number;
  timestamp: string;
  encounter_id: string;
  payload_hash: string;
  prev_hash: string;
  block_hash: string;
  payload: Record<string, unknown>;
}

export interface LedgerVerificationResult {
  is_valid: boolean;
  total_blocks: number;
  latest_block_hash: string;
  verified_at: string;
  broken_block_index?: number | null;
  message: string;
}

export interface ProcessNoteResponse {
  success: boolean;
  encounter_id: string;
  transcript: string;
  clinical_data: ClinicalExtraction;
  fhir_bundle?: FHIRLiteBundle | null;
  audit_block?: AuditBlock | null;
  processing_time_ms: number;
  edge_metrics?: Record<string, unknown>;
}

export interface TranscribeResponse {
  success: boolean;
  transcript: string;
  language: string;
  duration_seconds: number;
  segments: Array<Record<string, unknown>>;
  processing_time_ms: number;
  metadata?: Record<string, unknown>;
}

export interface PatientHistorySummary {
  encounter_id: string;
  block_index: number;
  timestamp: string;
  patient: PatientDemographics;
  vitals_summary?: string | null;
  medications_count: number;
  medications: string[];
  procedures_count: number;
  procedures: string[];
  observations_count?: number;
  alerts_count?: number;
  narrative_summary?: string | null;
  transcript?: string | null;
  fhir_bundle_id?: string | null;
  download_url: string;
  clinical_data: ClinicalExtraction;
  audit_block: AuditBlock;
}

export interface HealthTelemetry {
  status: string;
  mode: string;
  cpu_threads: number;
  whisper_model: string;
  whisper_compute_type: string;
  asr_engine?: string;
  asr_ready?: boolean;
  vad_available?: boolean;
  vad_backend?: string;
  text_to_json_engine?: string;
  slm_engine?: string;
  llm_configured: boolean;
  ner_enabled?: boolean;
  realtime_streaming?: boolean;
  ws_endpoint?: string;
  ledger_block_height: number;
  latest_block_hash: string;
  offline_ready?: boolean;
  timestamp: string;
}

export interface RealtimeTranscriptEvent {
  type: 'partial' | 'final';
  segment_id: number;
  utterance_id?: number;
  text: string;
  is_speech?: boolean;
  latency_ms: number;
  audio_duration_s: number;
  rtf: number;
}

export interface RealtimeCompletedResult {
  transcript: string;
  clinical_response?: ProcessNoteResponse | null;
}

export type RealtimeTranscriptMessage =
  | {
      type: 'ready';
      session_id: string;
      sample_rate: number;
      frame_samples: number;
      encoding: string;
    }
  | (RealtimeTranscriptEvent & { type: 'partial' })
  | (RealtimeTranscriptEvent & { type: 'final' })
  | {
      type: 'completed';
      session_id?: string;
      transcript: string;
      clinical_response?: ProcessNoteResponse | null;
    }
  | {
      type: 'cancelled';
      session_id?: string;
    }
  | {
      type: 'error';
      message: string;
    };

export interface PdfPagePreview {
  page: number;
  uri: string;
  width: number;
  height: number;
}

export type MainTabKey = 'record' | 'handover' | 'patients' | 'audit';

export type RootStackParamList = {
  Workspace: undefined;
  PdfViewer: {
    encounterId: string;
    clinicalData: ClinicalExtraction;
    auditBlock?: AuditBlock | null;
    callSign?: string;
    fhirBundleId?: string | null;
    transcript?: string | null;
    serverUrl?: string;
  };
};
