from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class DosageSchema(BaseModel):
    model_config = ConfigDict(extra="allow")
    value: float | None = None
    unit: str = ""
    route: str = "UNSPECIFIED"


class PatientInfoSchema(BaseModel):
    model_config = ConfigDict(extra="allow")
    name: str | None = None
    patient_id: str | None = None
    dob: str | None = None
    age: float | None = None
    age_unit: Literal["years", "months", "weeks", "days"] | None = None
    sex: str | None = None
    weight: dict[str, Any] | None = None
    pregnancy_status: Literal["pregnant", "not_pregnant"] | None = None
    language: str | None = None
    allergy_status: Literal["NKDA", "REPORTED", "UNKNOWN"] | None = None


class IncidentInfoSchema(BaseModel):
    model_config = ConfigDict(extra="allow")
    incident_id: str | None = None
    location: str | None = None
    eta: str | None = None
    transport_priority: Literal["EMERGENT", "NON_EMERGENT"] | None = None


class VitalEntrySchema(BaseModel):
    model_config = ConfigDict(extra="allow")
    label: str
    value: str
    unit: str = ""
    abnormal: bool = False
    severity: Literal["NORMAL", "LOW", "HIGH", "CRIT"] | None = None
    time: str | None = None


class ObservationEntrySchema(BaseModel):
    model_config = ConfigDict(extra="allow")
    observation: str
    status: str
    time: str
    sourceText: str = ""
    reviewStatus: str | None = None
    warnings: list[str] | None = None


class StructuredAllergySchema(BaseModel):
    model_config = ConfigDict(extra="allow")
    allergen: str
    reaction: str | None = None
    severity: Literal["SEVERE", "MODERATE", "UNKNOWN"] = "UNKNOWN"


class AllergyConflictSchema(BaseModel):
    model_config = ConfigDict(extra="allow")
    medication: str
    allergen: str
    severity: Literal["SEVERE", "MODERATE", "UNKNOWN"] = "UNKNOWN"


class ClinicalNoteIngest(BaseModel):
    """Pydantic contract matching field-to-record-android-main/src/types.ts ClinicalNote."""

    model_config = ConfigDict(extra="allow")

    resourceType: str = Field(..., min_length=1)
    encounterId: str = Field(..., min_length=1, max_length=128)
    supersedes: str | None = None
    timestamp: str | None = None
    unit: str | None = None
    clinician: str | None = None
    title: str | None = None
    transcript: str | None = None
    reviewStatus: Literal["PENDING", "APPROVED", "EDITED", "REJECTED"] | None = "PENDING"
    amendmentNote: str | None = None
    patient: PatientInfoSchema | None = None
    incident: IncidentInfoSchema | None = None
    chiefComplaint: str | None = None
    disposition: str | None = None
    recordMetadata: dict[str, Any] | None = None
    sealScope: Literal["local"] | None = None
    auditHash: str = Field(..., min_length=1)
    payloadHash: str | None = None
    previousHash: str | None = None
    audioPath: str | None = None
    audioSha256: str | None = None
    entry: list[dict[str, Any]] = Field(default_factory=list)
    observations: list[ObservationEntrySchema] | None = None
    vitals: list[VitalEntrySchema] | None = None
    alerts: list[str] | None = None
    allergiesStructured: list[StructuredAllergySchema] | None = None
    allergyMedicationConflicts: list[AllergyConflictSchema] | None = None
    historicalContext: list[str] | None = None
    handoverSummary: dict[str, Any] | None = None
    warnings: list[str] | None = None
