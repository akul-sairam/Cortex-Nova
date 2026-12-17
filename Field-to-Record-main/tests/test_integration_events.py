from nlp.json_generator import process_transcript


def test_critical_transcript_keeps_medication_and_procedure_times_separate():
    text = (
        "At 5:12 PM paracetamol 500 mg orally was administered. "
        "We considered morphine 4 mg IV, but it was not given. "
        "At approximately 5:20 PM, wound dressing was performed."
    )
    result = process_transcript(text, use_ner=False)

    assert len(result["events"]) == 3
    paracetamol, morphine, procedure = result["events"]
    assert paracetamol["medication"]["name"].lower() == "paracetamol"
    assert paracetamol["event_time"] == "5:12 PM"
    assert paracetamol["dose"]["value"] == 500
    assert paracetamol["route"]["value"] == "oral"
    assert paracetamol["status"] == "ADMINISTERED"

    assert morphine["medication"]["name"].lower() == "morphine"
    assert morphine["event_time"] is None
    assert morphine["dose"]["value"] == 4
    assert morphine["route"]["value"] == "intravenous"
    assert morphine["status"] == "NOT_ADMINISTERED"

    assert procedure["event_type"] == "procedure"
    assert procedure["procedure"]["name"].lower() == "wound dressing"
    assert procedure["event_time"] == "approximately 5:20 PM"
    assert procedure["status"] == "PERFORMED"


def test_multiple_medications_keep_their_own_timestamps():
    result = process_transcript(
        "At 10:15 AM, administered paracetamol 500 mg orally. "
        "At 10:22 AM, administered morphine 4 mg intravenously.",
        use_ner=False,
    )
    assert [event["event_time"] for event in result["events"]] == [
        "10:15 AM",
        "10:22 AM",
    ]


def test_record_start_time_is_metadata_not_medication_time():
    result = process_transcript(
        "Starting the patient record at 5:10 PM. "
        "Paracetamol 500 mg orally was administered.",
        use_ner=False,
    )
    assert result["record_metadata"]["record_start_time"] == "5:10 PM"
    assert result["events"][0]["event_time"] is None


def test_record_start_and_medication_times_in_one_sentence_stay_separate():
    result = process_transcript(
        "Starting the patient record at 5:10 PM, "
        "paracetamol was administered at 5:12 PM.",
        use_ner=False,
    )
    assert result["record_metadata"]["record_start_time"] == "5:10 PM"
    assert result["events"][0]["event_time"] == "5:12 PM"


def test_observations_are_separate_and_keep_source_spans():
    text = "Patient reported severe pain and dizziness. Nausea was still present."
    result = process_transcript(text, use_ner=False)
    assert [item["observation"] for item in result["observations"]] == [
        "severe pain",
        "dizziness",
        "Nausea was still present",
    ]
    assert len({item["observation_id"] for item in result["observations"]}) == 3
    for item in result["observations"]:
        assert text[item["source_start"]:item["source_end"]] == item["source_text"]
        assert (
            text[item["observation_source_start"]:item["observation_source_end"]]
            == item["observation"]
        )


def test_observation_negation_and_uncertainty_are_preserved():
    result = process_transcript(
        "Patient denied dizziness. Possible nausea was reported.",
        use_ner=False,
    )
    assert [item["status"] for item in result["observations"]] == [
        "NEGATED",
        "UNCERTAIN",
    ]


def test_procedure_confirmation_time_is_not_event_time():
    result = process_transcript(
        "At approximately 5:20 PM, wound dressing was performed. "
        "At 5:35 PM, the medic confirmed the wound dressing entry.",
        use_ner=False,
    )
    assert len(result["events"]) == 1
    procedure = result["events"][0]
    assert procedure["event_time"] == "approximately 5:20 PM"
    assert procedure["confirmation_time"] == "5:35 PM"


def test_uncertain_medication_is_not_marked_not_administered():
    result = process_transcript(
        "Ondansetron 4 mg was planned, but I am not sure whether it was administered.",
        use_ner=False,
    )
    event = result["events"][0]
    assert event["status"] == "UNCERTAIN"
    assert event["event_time"] is None
    assert event["route"] is None
    assert "ADMINISTRATION_STATUS_UNCERTAIN" in event["warnings"]
    assert "MISSING_ROUTE" in event["warnings"]


def test_explicit_medication_reason_is_extracted():
    result = process_transcript(
        "Paracetamol was administered for fever.",
        use_ner=False,
    )
    assert result["events"][0]["reason"] == "fever"


def test_missing_whitespace_still_separates_medication_and_procedure():
    result = process_transcript(
        "Paracetamol was administered.Wound dressing was performed.",
        use_ner=False,
    )
    assert [event["event_type"] for event in result["events"]] == [
        "medication_administration",
        "procedure",
    ]


def test_oxygen_flow_is_an_oxygen_therapy_event_not_a_medication_dose():
    result = process_transcript(
        "Administered oxygen supply at 4L per minute.", use_ner=False,
    )

    assert len(result["events"]) == 1
    event = result["events"][0]
    assert event["event_type"] == "procedure"
    assert event["procedure"]["name"].lower() == "oxygen supply"
    assert event["procedure"]["flow_rate"]["value"] == 4
    assert event["procedure"]["flow_rate"]["unit"] == "L/min"
    assert event["status"] == "PERFORMED"


def test_oxygen_treatment_is_not_duplicated_as_a_saturation_procedure():
    result = process_transcript(
        "SpO2 92%, administered oxygen at 4 L/min.", use_ner=False,
    )

    assert len(result["events"]) == 1
    assert result["events"][0]["event_type"] == "procedure"
    assert result["events"][0]["procedure"]["name"].lower() == "oxygen"
    assert result["vitals"][0]["label"] == "SpO2"


def test_oxygen_procedure_status_preserves_negation_withholding_and_plans():
    cases = (
        ("Oxygen therapy was not administered at 4 L/min.", "NOT_ADMINISTERED"),
        ("Withheld oxygen therapy at 4 L/min.", "WITHHELD"),
        ("Plan oxygen therapy at 4 L/min.", "PLANNED"),
    )

    for transcript, expected_status in cases:
        result = process_transcript(transcript, use_ner=False)
        assert len(result["events"]) == 1
        assert result["events"][0]["event_type"] == "procedure"
        assert result["events"][0]["status"] == expected_status


def test_all_event_source_offsets_reference_the_original_transcript():
    text = (
        "At 5:12 PM paracetamol 500 mg orally was administered. "
        "At 5:20 PM wound dressing was performed."
    )
    result = process_transcript(text, use_ner=False)
    for event in result["events"]:
        assert text[event["source_start"]:event["source_end"]] == event["source_text"]
        if event["event_type"] == "medication_administration":
            assert text[
                event["medication"]["source_start"]:event["medication"]["source_end"]
            ] == event["medication"]["source_text"]
            assert text[
                event["dose"]["source_start"]:event["dose"]["source_end"]
            ] == event["dose"]["source_text"]
