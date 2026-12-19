export type Dosage = {
  value: number | null;
  unit: string;
  route: string;
};

export type PatientInfo = {
  name?: string | null;
  patient_id?: string | null;
  age?: number | null;
  age_unit?: 'years' | 'months' | 'weeks' | 'days' | null;
  sex?: string | null;
  weight?: { value: number; unit: 'kg' | 'lbs' } | null;
  allergy_status?: 'NKDA' | 'REPORTED' | 'UNKNOWN';
};

export type ReviewStatus = 'PENDING' | 'APPROVED' | 'EDITED' | 'REJECTED';

export type NoteEntry =
  | {
      resource: 'MedicationAdministration';
      drug: string;
      dosage: Dosage;
      status?: string;
      reason?: string | null;
      effectiveTime: string;
      reviewStatus?: ReviewStatus;
      warnings?: string[];
    }
  | {
      resource: 'Procedure';
      name: string;
      status?: string;
      performedTime: string;
      confirmationTime?: string | null;
      details?: string | null;
      reviewStatus?: ReviewStatus;
      warnings?: string[];
    };

export type ObservationEntry = {
  observation: string;
  status: string;
  time: string;
  sourceText: string;
  reviewStatus?: ReviewStatus;
  warnings?: string[];
};

export type VitalEntry = {
  label: string;
  value: string;
  unit: string;
  abnormal: boolean;
  time?: string | null;
};

export type PdfDocumentJson = Record<string, unknown>;

export type RecordMetadata = {
  record_start_time?: string | null;
  warnings?: string[];
};

export type ClinicalNote = {
  resourceType: string;
  encounterId?: string;
  supersedes?: string;
  timestamp?: string;
  unit?: string;
  clinician?: string;
  title?: string;
  transcript?: string;
  reviewStatus?: ReviewStatus;
  amendmentNote?: string | null;
  patient?: PatientInfo | null;
  chiefComplaint?: string | null;
  disposition?: string | null;
  recordMetadata?: RecordMetadata | null;
  auditHash: string;
  payloadHash?: string;
  previousHash?: string;
  audioPath?: string;
  audioSha256?: string;
  entry: NoteEntry[];
  observations?: ObservationEntry[];
  vitals?: VitalEntry[];
  alerts?: string[];
  historicalContext?: string[];
  warnings?: string[];
  pdfDocument?: PdfDocumentJson;
};

export type HistoryItem = {
  id: string;
  title: string;
  time: string;
  status: 'sample' | 'verified' | 'unverified' | 'pending';
  transcript?: string;
  audioPath?: string;
  audioSha256?: string;
  hasNote?: boolean;
  note?: ClinicalNote;
};

export type ClinicianProfile = {
  clinicianName: string;
  unitCallSign: string;
};

export type HealthStatus = {
  status: string;
  offline: boolean;
  asr_model: string;
  stt_ready: boolean;
  stt_error?: string | null;
  nlp_ready: boolean;
  ner_enabled: boolean;
  auth_required?: boolean;
  ledger_blocks: number;
};

export type LedgerVerifyResult = {
  valid: boolean;
  block_count: number;
  head_hash: string;
  invalid_block_id?: number | null;
  invalid_blocks?: number[];
  reason?: string | null;
  reasons?: string[];
};

export type BottomTabKey = 'Record' | 'ViewRecords' | 'Profile';

export type RootStackParamList = {
  MainTabs: { initialTab?: BottomTabKey } | undefined;
  Transcript: { audioPath: string };
  Note: {
    transcript: string;
    savedNote?: ClinicalNote;
    draftId?: string;
    audioPath?: string;
    audioSha256?: string;
    verificationValid?: boolean | null;
  };
  Pdf: {
    note: ClinicalNote;
    transcript?: string;
    verificationValid?: boolean | null;
  };
};
