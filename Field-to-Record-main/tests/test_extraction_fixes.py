import json
from pathlib import Path
from unittest.mock import patch

from nlp.json_generator import process_transcript
from nlp.negation_detector import detect_status
from nlp.ner_extractor import Entity


def _load_schema() -> dict:
    path = Path(__file__).resolve().parent.parent / "schemas" / "clinical_event_schema.json"
    return json.loads(path.read_text(encoding="utf-8"))


def test_patient_demographics_chief_complaint_disposition_and_nkda():
    text = (
        "Patient name: John Doe, MRN 44512, 45-year-old male, 72 kg, NKDA, "
        "with chest pain. Transporting to City General ED."
    )
    res = process_transcript(text, use_ner=False)
    patient = res["patient"]
    assert patient["name"] == "John Doe"
    assert patient["patient_id"] == "44512"
    assert patient["age"] == 45
    assert patient["age_unit"] == "years"
    assert patient["sex"] == "male"
    assert patient["weight"] == {"value": 72, "unit": "kg"}
    assert patient["allergy_status"] == "NKDA"
    assert res["chief_complaint"] == "chest pain"
    assert res["disposition"] == "City General ED"


def test_multilabel_procedures_confirmed_and_expanded_ems_vocab():
    text = (
        "Intubation was performed and confirmed. Applied tourniquet and BVM. "
        "Performed needle decompression and chest compressions."
    )
    res = process_transcript(text, use_ner=False)
    names = [e["procedure"]["name"].lower() for e in res["events"] if e["event_type"] == "procedure"]
    assert "intubation" in names
    assert "tourniquet" in names
    assert "bvm" in names
    assert "needle decompression" in names
    assert "chest compressions" in names


def test_unsafe_dose_route_and_negation_bugs_are_fixed():
    # Leading-dot decimal, weight-based, infusion rate, thousands comma
    res = process_transcript(
        "Administered epinephrine .5 mg IM, ketamine 0.1 mg/kg IV, "
        "dopamine 5 mcg/min IV, paracetamol 1,000 mg orally for pain in chest.",
        use_ner=False,
    )
    meds = {
        e["medication"]["name"]: e
        for e in res["events"]
        if e["event_type"] == "medication_administration"
    }
    assert meds["epinephrine"]["dose"]["value"] == 0.5
    assert meds["epinephrine"]["dose"]["unit"] == "mg"
    assert meds["ketamine"]["dose"]["unit"] == "mg/kg"
    assert meds["dopamine"]["dose"]["unit"] == "mcg/min"
    assert meds["paracetamol"]["dose"]["value"] == 1000
    assert meds["paracetamol"]["route"]["value"] == "oral"  # NOT intranasal from "in chest"

    # Case-sensitive IN after naloxone still parses as intranasal
    narcan = process_transcript("Given naloxone 2 mg IN.", use_ner=False)["events"][0]
    assert narcan["route"]["value"] == "intranasal"

    # Pre-nominal dose linking
    prenum = process_transcript("Gave 4 mg morphine and 500 mg paracetamol.", use_ner=False)["events"]
    assert [(e["medication"]["name"], e["dose"]["value"]) for e in prenum] == [
        ("morphine", 4),
        ("paracetamol", 500),
    ]

    # Status fixes
    assert detect_status("Morphine was held") == "WITHHELD"
    assert detect_status("Morphine was planned, then administered") == "ADMINISTERED"
    split = process_transcript(
        "Administered morphine 4 mg IV, paracetamol 500 mg withheld.",
        use_ner=False,
    )["events"]
    assert [(e["medication"]["name"], e["status"]) for e in split] == [
        ("morphine", "ADMINISTERED"),
        ("paracetamol", "WITHHELD"),
    ]


def test_negated_alerts_pmh_serial_vitals_and_observation_comma_isolation():
    text = (
        "No anaphylaxis, not DNR. No history of asthma. PMH: HTN, DM2, CKD. "
        "BP 90/60, HR 120, SpO2 90%, Temp 38.5 C, Glucose 4.2 mmol/L, Pain 8/10, EtCO2 52. "
        "Repeat BP 118/76. GCS 18. SpO2 150%. "
        "Patient denies pain, reports dizziness."
    )
    res = process_transcript(text, use_ner=False)
    assert res["alerts"] == []
    assert res["historical_context"] == ["HTN", "DM2", "CKD"]

    bp_values = [v["value"] for v in res["vitals"] if v["label"] == "BP"]
    assert bp_values == ["90/60", "118/76"]
    assert any(v["label"] == "Temp" and v["value"] == "38.5" and v["abnormal"] for v in res["vitals"])
    assert any(v["label"] == "Glucose" and v["unit"] == "mmol/L" for v in res["vitals"])
    assert any(v["label"] == "Pain" and v["value"] == "8/10" for v in res["vitals"])
    assert any(v["label"] == "EtCO2" and v["value"] == "52" for v in res["vitals"])
    # Sanity bounds exclude impossible readings
    assert not any(v["label"] == "GCS" for v in res["vitals"])
    assert not any(v["label"] == "SpO2" and v["value"] == "150" for v in res["vitals"])

    obs_map = {o["observation"].lower(): o["status"] for o in res["observations"]}
    assert obs_map["pain"] == "NEGATED"
    assert obs_map["dizziness"] == "PRESENT"


def test_multiword_med_dedup_and_whitespace_status():
    res = process_transcript("Administered normal saline 500 mL IV.", use_ner=False)
    meds = [e["medication"]["name"] for e in res["events"] if e["event_type"] == "medication_administration"]
    assert meds == ["normal saline"]

    empty = process_transcript("   \n\t  ", use_ner=False)
    assert empty["processing_status"] == "NO_SOURCE_TEXT"


def test_ner_label_routing_uses_age_sex_procedure_symptom_and_history():
    text = "52 year old woman with history of diabetes, underwent pericardiocentesis, reported syncope."
    fake_entities = [
        Entity("52 year old", "Age", 0, 11, 0.99),
        Entity("woman", "Sex", 12, 17, 0.98),
        Entity("diabetes", "Disease_disorder", 34, 42, 0.96),
        Entity("pericardiocentesis", "Therapeutic_procedure", 54, 72, 0.95),
        Entity("syncope", "Sign_symptom", 83, 90, 0.97),
    ]
    with patch("nlp.json_generator.NERExtractor.extract", return_value=fake_entities):
        res = process_transcript(text, use_ner=True)

    assert res["processing_metadata"]["ner_used"] is True
    assert res["patient"]["age"] == 52
    assert res["patient"]["sex"] == "female"
    assert any("pericardiocentesis" in e["procedure"]["name"].lower() for e in res["events"] if e["event_type"] == "procedure")
    assert any("syncope" in o["observation"].lower() for o in res["observations"])
    assert any("diabetes" in h.lower() for h in res["historical_context"])


def test_output_matches_clinical_event_schema():
    schema = _load_schema()
    res = process_transcript(
        "45-year-old male with chest pain. Administered morphine 4 mg IV and oxygen therapy at 4 L/min. "
        "Withheld aspirin 325 mg PO.",
        use_ner=False,
    )
    for key in schema["required"]:
        assert key in res, f"Missing required key {key}"
    proc_enum = schema["properties"]["events"]["items"]["oneOf"][1]["properties"]["status"]["enum"]
    med_enum = schema["properties"]["events"]["items"]["oneOf"][0]["properties"]["status"]["enum"]
    for ev in res["events"]:
        if ev["event_type"] == "procedure":
            assert ev["status"] in proc_enum
        else:
            assert ev["status"] in med_enum
    assert res["processing_status"] in schema["properties"]["processing_status"]["enum"]


def test_incident_allergy_conflict_procedure_details_and_handover_summary():
    text = (
        "CAD #INC-902, scene location: 42 Oak St, ETA 8 min, code 3. "
        "Patient DOB 1981-04-12, speaks Spanish, not pregnant. "
        "Allergy to morphine (hives). Administered morphine 4 mg IV. "
        "Established IV access 18G left AC, 1 attempt. Defibrillation 200 J, ROSC achieved. "
        "Last oral intake 08:00 AM. Events leading up: witnessed collapse."
    )
    res = process_transcript(text, use_ner=False)
    assert res["patient"]["dob"] == "1981-04-12"
    assert res["patient"]["language"] == "Spanish"
    assert res["patient"]["pregnancy_status"] == "not_pregnant"
    assert res["incident"]["incident_id"] == "INC-902"
    assert res["incident"]["eta"] == "8 min"
    assert res["incident"]["transport_priority"] == "EMERGENT"
    assert any(a["allergen"].lower() == "morphine" and a["reaction"] == "hives" for a in res["allergies_structured"])
    assert any(c["medication"] == "morphine" for c in res["allergy_medication_conflicts"])
    assert any("allergy conflict" in a.lower() for a in res["alerts"])
    proc_details = [e["procedure"].get("details") for e in res["events"] if e["event_type"] == "procedure" and e["procedure"].get("details")]
    assert any(d.get("gauge") == "18G" and "left AC" in d.get("site", "") for d in proc_details)
    assert any(d.get("shock_energy_j") == 200 and d.get("rosc") is True for d in proc_details)
    assert res["handover_summary"]["SAMPLE"]["last_oral_intake"] == "08:00 AM"
    assert "witnessed collapse" in (res["handover_summary"]["MIST"]["mechanism"] or "")
