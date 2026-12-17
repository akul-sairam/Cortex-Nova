export type Dosage = {
  value: number | null;
  unit: string;
  route: string;
};

export type NoteEntry =
  | {
      resource: 'MedicationAdministration';
      drug: string;
      dosage: Dosage;
      status?: string;
      reason?: string | null;
      effectiveTime: string;
      warnings?: string[];
    }
  | {
      resource: 'Procedure';
      name: string;
      status?: string;
      performedTime: string;
      confirmationTime?: string | null;
      details?: string;
      warnings?: string[];
    };

export type ObservationEntry = {
  observation: string;
  status: string;
  time: string;
  sourceText: string;
  warnings?: string[];
};

export type VitalEntry = {
  label: string;
  value: string;
  unit: string;
  abnormal: boolean;
};

export type PdfDocumentJson = Record<string, unknown>;

export type ClinicalNote = {
  resourceType: string;
  encounterId?: string;
  timestamp?: string;
  unit?: string;
  clinician?: string;
  title?: string;
  transcript?: string;
  auditHash: string;
  payloadHash?: string;
  previousHash?: string;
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
  ledger_blocks: number;
};

export type LedgerVerifyResult = {
  valid: boolean;
  block_count: number;
  head_hash: string;
  invalid_block_id?: number | null;
  reason?: string | null;
};

export type BottomTabKey = 'Record' | 'ViewRecords' | 'Profile';

export type RootStackParamList = {
  MainTabs: { initialTab?: BottomTabKey } | undefined;
  Transcript: { audioPath: string; streamedTranscript?: string };
  Note: { transcript: string; savedNote?: ClinicalNote };
  Pdf: { note: ClinicalNote; transcript?: string };
};
