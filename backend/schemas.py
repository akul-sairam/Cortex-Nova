"""
schemas.py - Data Contracts and Pydantic Models for Offline Edge EMS AI

EDGE OPTIMIZATION NOTES:
1. Pydantic v2 Core:
   - Uses Rust-based pydantic-core underneath for near-instant serialization
     and deserialization on constrained edge hardware.
2. Field-to-Record + GBNF Unified Schema:
   - Preserves backward compatibility with existing SQLite SHA-256 ledger records
     while exposing Field-to-Record clinical event statuses (ADMINISTERED,
     NOT_ADMINISTERED, PLANNED, WITHHELD, UNCERTAIN), observations, warnings,
     character-offset traceability, and procedure confirmation timestamps.
3. FHIR-lite Compatibility:
   - Represents HL7 FHIR Release 4 resources in a compact bundle format.
"""

from typing import List, Optional, Dict, Any
from datetime import datetime, timezone
import uuid
from pydantic import BaseModel, Field, ConfigDict


# ============================================================================
# 1. CLINICAL EXTRACTION SCHEMAS (TEXT-TO-JSON & GBNF TARGETS)
# ============================================================================

class MedicationEntry(BaseModel):
    """
    Represents a medication or intravenous fluid event extracted from EMS notes.
    Captures clinical normalization, administration status, warnings, and source spans.
    """
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    name: str = Field(
        ...,
        description="Standard clinical name of medication (e.g., Epinephrine, Naloxone, Nitroglycerin, Normal Saline 0.9%)"
    )
    raw_term: Optional[str] = Field(
        None,
        description="Verbatim spoken slang or acronym from transcript (e.g., 'epi', 'narcan', 'nitro', 'mikes')"
    )
    dose: Optional[str] = Field(
        None,
        description="Numeric dosage value as a string (e.g., '1', '0.4', '100', '500')"
    )
    unit: Optional[str] = Field(
        None,
        description="Standardized unit of measurement (e.g., 'mg', 'mcg', 'mL', 'puff', 'spray', 'g')"
    )
    route: Optional[str] = Field(
        None,
        description="Administration route (e.g., 'IV Push', 'IM', 'IO', 'Sublingual', 'Intranasal', 'Nebulized', 'Oral')"
    )
    timestamp: Optional[str] = Field(
        None,
        description="Resolved ISO 8601 timestamp or explicit clock time"
    )
    relative_time_phrase: Optional[str] = Field(
        None,
        description="Raw temporal phrase if spoken (e.g., '2 minutes ago', '10:48 AM', 'on arrival')"
    )
    notes: Optional[str] = Field(
        None,
        description="Clinical indications or observations (e.g., 'given for anaphylaxis', 'cardiac arrest protocol')"
    )
    status: str = Field(
        "ADMINISTERED",
        description="Administration certainty status: ADMINISTERED, NOT_ADMINISTERED, PLANNED, WITHHELD, UNCERTAIN, NEEDS_REVIEW"
    )
    reason: Optional[str] = Field(
        None,
        description="Clinical reason/indication extracted from transcript (e.g., 'severe pain', 'fever')"
    )
    warnings: List[str] = Field(
        default_factory=list,
        description="Deterministic data-completeness warnings (e.g., MISSING_DOSE, MISSING_ROUTE, MISSING_EVENT_TIME)"
    )
    review_status: str = Field(
        "PENDING",
        description="Clinician review state (PENDING, VERIFIED)"
    )
    source_text: Optional[str] = Field(
        None,
        description="Verbatim source segment text from transcript"
    )
    source_start: Optional[int] = Field(None, description="Start character offset in source transcript")
    source_end: Optional[int] = Field(None, description="End character offset in source transcript")


class ProcedureEntry(BaseModel):
    """
    Represents an emergency medical procedure performed on scene or en route.
    """
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    name: str = Field(
        ...,
        description="Standardized clinical procedure name (e.g., 'Endotracheal Intubation', '12-Lead ECG', 'Intravenous Access')"
    )
    raw_term: Optional[str] = Field(
        None,
        description="Verbatim spoken EMS phrasing (e.g., 'tubed', 'started 18g iv', '12-lead')"
    )
    site: Optional[str] = Field(
        None,
        description="Anatomical location or device size (e.g., 'Left antecubital fossa', 'Right chest 2nd intercostal')"
    )
    success: Optional[bool] = Field(
        True,
        description="Whether procedure was successful (true) or attempted/unsuccessful (false)"
    )
    timestamp: Optional[str] = Field(
        None,
        description="Resolved ISO 8601 timestamp or clock time"
    )
    relative_time_phrase: Optional[str] = Field(
        None,
        description="Original temporal reference (e.g., 'just now', '3 mins ago', 'approximately 5:20 PM')"
    )
    details: Optional[str] = Field(
        None,
        description="Technical details and confirmation steps"
    )
    status: str = Field(
        "PERFORMED",
        description="Procedure execution status: PERFORMED or NEEDS_REVIEW"
    )
    confirmation_time: Optional[str] = Field(
        None,
        description="Separate timestamp when procedure entry was confirmed/verified"
    )
    confirmation_source_text: Optional[str] = Field(
        None,
        description="Verbatim confirmation sentence from transcript"
    )
    warnings: List[str] = Field(
        default_factory=list,
        description="Procedure completeness or ambiguity warnings"
    )
    review_status: str = Field(
        "PENDING",
        description="Clinician review state"
    )
    source_text: Optional[str] = Field(None, description="Verbatim source segment text")
    source_start: Optional[int] = Field(None, description="Start character offset in source transcript")
    source_end: Optional[int] = Field(None, description="End character offset in source transcript")


class ClinicalObservation(BaseModel):
    """
    Represents a clinical symptom or observation with negation/uncertainty scoping.
    """
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    observation_id: str = Field(..., description="Unique observation sequence ID (e.g., observation_001)")
    observation: str = Field(..., description="Observed symptom or clinical sign")
    status: str = Field("PRESENT", description="PRESENT, NEGATED, or UNCERTAIN")
    event_time: Optional[str] = Field(None, description="Observed clock or relative timestamp")
    source_text: Optional[str] = Field(None, description="Verbatim containing clause")
    observation_source_start: Optional[int] = Field(None, description="Start char offset of observation span")
    observation_source_end: Optional[int] = Field(None, description="End char offset of observation span")
    warnings: List[str] = Field(default_factory=list, description="Observation warnings")
    review_status: str = Field("PENDING", description="Clinician review state")


class VitalSigns(BaseModel):
    """
    Structured physiological measurements.
    """
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    bp_systolic: Optional[int] = Field(None, description="Systolic blood pressure (mmHg)")
    bp_diastolic: Optional[int] = Field(None, description="Diastolic blood pressure (mmHg)")
    heart_rate: Optional[int] = Field(None, description="Heart rate (beats per minute)")
    respiratory_rate: Optional[int] = Field(None, description="Respiratory rate (breaths per minute)")
    spo2: Optional[int] = Field(None, description="Oxygen saturation percentage (0-100)")
    gcs: Optional[int] = Field(None, description="Glasgow Coma Scale total score (3-15)")
    blood_glucose: Optional[int] = Field(None, description="Blood glucose level (mg/dL)")
    pain_scale: Optional[int] = Field(None, description="Pain rating (0-10)")
    timestamp: Optional[str] = Field(None, description="Timestamp of vitals acquisition")


class PatientDemographics(BaseModel):
    """
    Field-accessible patient information and incident identifiers.
    """
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    age: Optional[int] = Field(None, description="Estimated or verified patient age")
    gender: Optional[str] = Field(None, description="Patient gender (Male, Female, Unknown)")
    chief_complaint: Optional[str] = Field(None, description="Primary clinical presentation or dispatch reason")
    call_sign_or_unit: Optional[str] = Field(None, description="EMS unit callsign (e.g., Medic 12, Rescue 4)")
    incident_id: Optional[str] = Field(None, description="CAD or Incident dispatch identifier")
    transfer_status: str = Field("FIELD TRANSFERRED", description="Current patient transfer / handover status")


class ClinicalExtraction(BaseModel):
    """
    Master clinical handover record schema produced by Field-to-Record Text-to-JSON
    and optional GBNF-constrained SLM extraction.
    """
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    patient: PatientDemographics = Field(
        default_factory=PatientDemographics,
        description="Patient demographics and unit info"
    )
    vitals: List[VitalSigns] = Field(
        default_factory=list,
        description="Recorded physiological vital sign sets"
    )
    medications: List[MedicationEntry] = Field(
        default_factory=list,
        description="Medication administration and fluid events (including negated/planned)"
    )
    procedures: List[ProcedureEntry] = Field(
        default_factory=list,
        description="Medical interventions and clinical procedures"
    )
    observations: List[ClinicalObservation] = Field(
        default_factory=list,
        description="Clinical symptoms and observations with PRESENT/NEGATED/UNCERTAIN polarity"
    )
    narrative_summary: str = Field(
        "",
        description="Synthesized objective clinical narrative summarizing the emergency encounter"
    )
    flags_or_allergies: List[str] = Field(
        default_factory=list,
        description="Critical clinical alerts, allergies, or safety warnings"
    )
    record_start_time: Optional[str] = Field(
        None,
        description="Extracted record start timestamp from Field-to-Record metadata"
    )
    processing_status: str = Field(
        "COMPLETED",
        description="Field-to-Record processing completion status"
    )
    extraction_warnings: List[str] = Field(
        default_factory=list,
        description="Document-level extraction warnings (e.g., MISSING_RECORD_START_TIME)"
    )
    structured_events_json: Optional[Dict[str, Any]] = Field(
        None,
        description="Raw canonical Field-to-Record traceable event JSON output"
    )


# ============================================================================
# 2. FHIR-LITE RESOURCE MODELS (HL7 FHIR R4 COMPATIBLE)
# ============================================================================

class FHIRLiteResource(BaseModel):
    """Base generic resource wrapper for HL7 FHIR Lite resources."""
    resourceType: str
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    meta: Optional[Dict[str, Any]] = None
    status: Optional[str] = "completed"


class FHIRLiteBundle(BaseModel):
    """
    HL7 FHIR Document Bundle aggregating patient, encounter, observations,
    procedures, allergies, and medication administrations.
    """
    resourceType: str = "Bundle"
    id: str = Field(default_factory=lambda: f"bundle-{uuid.uuid4().hex[:12]}")
    type: str = "document"
    timestamp: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    total: int = 0
    entry: List[Dict[str, Any]] = Field(default_factory=list)


# ============================================================================
# 3. CRYPTOGRAPHIC AUDIT LEDGER MODELS
# ============================================================================

class AuditBlock(BaseModel):
    """
    Represents an immutable, tamper-evident block in the SHA-256 cryptographic chain.
    """
    index: int = Field(..., description="Sequential block height in the ledger (0 = Genesis)")
    timestamp: str = Field(..., description="UTC ISO-8601 timestamp when block was sealed")
    encounter_id: str = Field(..., description="Unique incident or encounter identifier")
    payload_hash: str = Field(..., description="SHA-256 hash of the canonical JSON clinical data")
    prev_hash: str = Field(..., description="SHA-256 hash of the preceding block (links chain)")
    block_hash: str = Field(..., description="SHA-256 hash of (index + timestamp + encounter + payload_hash + prev_hash)")
    payload: Dict[str, Any] = Field(..., description="The verified clinical payload")


class LedgerVerificationResult(BaseModel):
    """Cryptographic verification report for audit and legal compliance."""
    is_valid: bool
    total_blocks: int
    latest_block_hash: str
    verified_at: str
    broken_block_index: Optional[int] = None
    message: str


# ============================================================================
# 4. API REQUEST & RESPONSE MODELS
# ============================================================================

class ProcessNoteRequest(BaseModel):
    """Request model for processing raw typed or dictated text notes."""
    text: str = Field(..., description="Raw transcript or written notes from EMS personnel")
    encounter_id: Optional[str] = Field(None, description="Optional incident identifier")
    call_sign: Optional[str] = Field("Medic 1", description="Responding EMS unit callsign")


class ProcessNoteResponse(BaseModel):
    """Unified response holding raw transcript, structured data, FHIR-lite bundle, and audit seal."""
    success: bool
    encounter_id: str
    transcript: str
    clinical_data: ClinicalExtraction
    fhir_bundle: FHIRLiteBundle
    audit_block: AuditBlock
    processing_time_ms: float
    edge_metrics: Dict[str, Any] = Field(
        default_factory=dict,
        description="Edge compute statistics (ASR duration, Text-to-JSON timing, engine ids)"
    )


class GeneratePDFRequest(BaseModel):
    clinical_data: ClinicalExtraction
    audit_block: Optional[AuditBlock] = None
    encounter_id: Optional[str] = None
    call_sign: Optional[str] = None
    fhir_bundle_id: Optional[str] = None
    transcript: Optional[str] = None


class TranscribeResponse(BaseModel):
    """Response model for direct audio speech-to-text."""
    success: bool
    transcript: str
    language: str
    duration_seconds: float
    segments: List[Dict[str, Any]] = Field(default_factory=list)
    processing_time_ms: float
    metadata: Dict[str, Any] = Field(default_factory=dict)
