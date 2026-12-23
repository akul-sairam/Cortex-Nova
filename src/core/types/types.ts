export type Dosage = {
  value: number | null;
  unit: string;
  route: string;
};

export type PatientInfo = {
  name?: string | null;
  patient_id?: string | null;
  dob?: string | null;
  age?: number | null;
  age_unit?: 'years' | 'months' | 'weeks' | 'days' | null;
  sex?: string | null;
  weight?: { value: number; unit: 'kg' | 'lbs' } | null;
  pregnancy_status?: 'pregnant' | 'not_pregnant' | null;
  language?: string | null;
  allergy_status?: 'NKDA' | 'REPORTED' | 'UNKNOWN';
};

export type IncidentInfo = {
  incident_id?: string | null;
  location?: string | null;
  eta?: string | null;
  transport_priority?: 'EMERGENT' | 'NON_EMERGENT' | null;
};

export type StructuredAllergy = {
  allergen: string;
  reaction?: string | null;
  severity: 'SEVERE' | 'MODERATE' | 'UNKNOWN';
};

export type AllergyConflict = {
  medication: string;
  allergen: string;
  severity: 'SEVERE' | 'MODERATE' | 'UNKNOWN';
};

export type HandoverSummary = {
  SAMPLE: {
    symptoms: string[];
    allergies: string[];
    medications: string[];
    past_history: string[];
    last_oral_intake: string | null;
    events_leading_up: string | null;
  };
  MIST: {
    mechanism: string | null;
    injuries_or_illness: string[];
    signs_vitals: string[];
    treatments: string[];
  };
};

export type ReviewStatus = 'PENDING' | 'APPROVED' | 'EDITED' | 'REJECTED';

export type HomeMedicationEntry = {
  drug: string;
  brandName?: string | null;
  spokenPhrase?: string | null;
  dosage: Dosage;
  dose?: string | null;
  unit?: string;
  route: string;
  frequency?: string | null;
  timing?: string | null;
};

export type NoteEntry =
  | {
      resource: 'MedicationAdministration';
      drug: string;
      brandName?: string | null;
      spokenPhrase?: string | null;
      normalizationType?: 'BRAND_TO_GENERIC' | 'COMBINATION_EXPANDED' | 'EXACT_GENERIC' | null;
      dosage: Dosage;
      dose?: string | null;
      unit?: string;
      route?: string;
      frequency?: string | null;
      timing?: string | null;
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
  severity?: 'NORMAL' | 'LOW' | 'HIGH' | 'CRIT';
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
  incident?: IncidentInfo | null;
  chiefComplaint?: string | null;
  disposition?: string | null;
  recordMetadata?: RecordMetadata | null;
  sealScope?: 'local' | null;
  auditHash: string;
  payloadHash?: string;
  previousHash?: string;
  audioPath?: string;
  audioSha256?: string;
  entry: NoteEntry[];
  observations?: ObservationEntry[];
  vitals?: VitalEntry[];
  alerts?: string[];
  allergiesStructured?: StructuredAllergy[];
  allergyMedicationConflicts?: AllergyConflict[];
  historicalContext?: string[];
  homeMedications?: HomeMedicationEntry[];
  handoverSummary?: HandoverSummary | null;
  warnings?: string[];
  pdfDocument?: PdfDocumentJson;
};

export type HistoryItem = {
  id: string;
  title: string;
  time: string;
  status: 'local' | 'unverified' | 'pending';
  reviewStatus?: ReviewStatus;
  transcript?: string;
  audioPath?: string;
  audioSha256?: string;
  hasNote?: boolean;
  note?: ClinicalNote;
};

export type AudioSourceMode = 'VOICE_RECOGNITION' | 'MIC' | 'UNPROCESSED';
export type AsrEngineMode = 'AUTO' | 'WHISPER' | 'MEDASR';

export type ClinicianProfile = {
  clinicianName: string;
  unitCallSign: string;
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

export type BottomTabKey = 'Record' | 'ViewRecords' | 'Queue' | 'Profile';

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
