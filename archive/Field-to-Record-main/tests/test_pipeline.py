from nlp.json_generator import process_transcript


def test_administered_event():
    result = process_transcript(
        "At 10:48 AM, administered morphine 4 mg IV for severe pain.",
        use_ner=False,
    )
    event = result["events"][0]
    assert event["event_time"] == "10:48 AM"
    assert event["medication"]["name"].lower() == "morphine"
    assert event["dose"]["value"] == 4
    assert event["dose"]["unit"] == "mg"
    assert event["route"]["value"] == "intravenous"
    assert event["status"] == "ADMINISTERED"


def test_negated_event():
    result = process_transcript("Morphine was not administered.", use_ner=False)
    assert result["events"][0]["status"] == "NOT_ADMINISTERED"


def test_planned_event():
    result = process_transcript("Plan to administer 2 mg morphine.", use_ner=False)
    event = result["events"][0]
    assert event["status"] == "PLANNED"
    assert event["dose"]["value"] == 2


def test_missing_fields_are_explicit():
    event = process_transcript("Administered morphine.", use_ner=False)["events"][0]
    assert event["dose"] is None
    assert event["route"] is None
    assert "MISSING_DOSE" in event["warnings"]
    assert "MISSING_ROUTE" in event["warnings"]


def test_common_asr_misspelling_of_paracetamol_keeps_strength():
    event = process_transcript(
        "Given paracetomal 650.", use_ner=False,
    )["events"][0]

    assert event["event_type"] == "medication_administration"
    assert event["medication"]["name"] == "paracetamol"
    assert event["dose"]["value"] == 650
    assert event["dose"]["unit"] == "mg"
    assert event["status"] == "ADMINISTERED"


def test_multiple_medication_events():
    result = process_transcript(
        "Administered morphine 4 mg IV and paracetamol 500 mg orally.",
        use_ner=False,
    )
    assert len(result["events"]) == 2
    assert result["events"][0]["medication"]["name"].lower() == "morphine"
    assert result["events"][1]["medication"]["name"].lower() == "paracetamol"
    assert result["events"][1]["dose"]["value"] == 500
    assert result["events"][1]["route"]["value"] == "oral"


def test_brand_to_generic_normalization_and_decimal_preservation():
    from nlp.preprocessing import preprocess

    assert preprocess("Administered epinephrine 1.5 mg IV.") == "Administered epinephrine 1.5 mg IV."
    result = process_transcript(
        "Given Calpol 650 PO for fever and Dolo 500 orally. "
        "BP 148/92, HR 112, SpO2 92%. Allergic to penicillin. History of asthma.",
        use_ner=False,
    )
    assert "source_start" in result["record_metadata"]
    assert "source_end" in result["record_metadata"]
    meds = [e for e in result["events"] if e["event_type"] == "medication_administration"]
    assert len(meds) == 2
    assert meds[0]["medication"]["name"] == "paracetamol"
    assert meds[0]["medication"]["source_text"] == "Calpol"
    assert meds[0]["dose"]["value"] == 650
    assert meds[0]["dose"]["unit"] == "mg"
    assert meds[1]["medication"]["name"] == "paracetamol"
    assert meds[1]["medication"]["source_text"] == "Dolo"
    assert meds[1]["dose"]["value"] == 500
    assert any(a == "Allergy: penicillin" for a in result["alerts"])
    assert any("asthma" in h.lower() for h in result["historical_context"])
    assert any(v["label"] == "SpO2" and v["abnormal"] is True for v in result["vitals"])


def test_sample_ems_note_extracts_cardiac_procedures():
    sample = (
        "At 10:48 AM, administered morphine 4 mg IV for severe chest pain. "
        "Started continuous cardiac monitoring and obtained 12-lead ECG. "
        "Patient denies shortness of breath."
    )
    result = process_transcript(sample, use_ner=False)
    procs = [e["procedure"]["name"].lower() for e in result["events"] if e["event_type"] == "procedure"]
    assert "cardiac monitoring" in procs
    assert "12-lead ecg" in procs
    assert any(obs["status"] == "NEGATED" for obs in result["observations"])


def test_comma_separated_allergy_does_not_swallow_administered_medications():
    result = process_transcript(
        "45-year-old male with chest pain, HR 128, BP 90/60, SpO2 88%, "
        "allergic to penicillin, given aspirin 325 mg oral and Calpol 650 mg oral.",
        use_ner=False,
    )
    assert result["alerts"] == ["Allergy: penicillin"]
    meds = [e for e in result["events"] if e["event_type"] == "medication_administration"]
    assert [(m["medication"]["name"], m["dose"]["value"]) for m in meds] == [
        ("aspirin", 325),
        ("paracetamol", 650),
    ]

