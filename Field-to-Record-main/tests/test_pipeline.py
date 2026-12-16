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

