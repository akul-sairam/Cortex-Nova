from nlp.event_segmenter import segment_clinical_events


def test_medication_event():
    segments = segment_clinical_events(
        "At 5:12 PM paracetamol 500 mg orally was administered."
    )
    assert len(segments) == 1
    assert segments[0].category == "MEDICATION"


def test_procedure_event():
    segments = segment_clinical_events(
        "At approximately 5:20 PM, wound dressing was performed."
    )
    assert len(segments) == 1
    assert segments[0].category == "PROCEDURE"


def test_observation_event():
    segments = segment_clinical_events(
        "Patient reported severe pain and dizziness."
    )
    assert len(segments) == 1
    assert segments[0].category == "OBSERVATION"


def test_multiple_event_segments_do_not_leak_into_each_other():
    text = (
        "At 5:12 PM paracetamol 500 mg orally was administered. "
        "We considered morphine 4 mg IV, but it was not given. "
        "At approximately 5:20 PM, wound dressing was performed."
    )
    segments = segment_clinical_events(text)
    assert [segment.category for segment in segments] == [
        "MEDICATION",
        "MEDICATION",
        "PROCEDURE",
    ]
    assert "5:20 PM" not in segments[1].text


def test_confirmation_is_other_not_a_new_procedure():
    segments = segment_clinical_events(
        "At 5:35 PM, the medic confirmed the wound dressing entry."
    )
    assert len(segments) == 1
    assert segments[0].category == "OTHER"


def test_segment_offsets_match_the_original_text():
    text = (
        "Patient reported severe pain and dizziness. "
        "At 5:12 PM paracetamol was administered."
    )
    for segment in segment_clinical_events(text):
        assert text[segment.start:segment.end] == segment.text


def test_missing_whitespace_after_sentence_punctuation():
    segments = segment_clinical_events(
        "Medication was administered.Wound dressing was performed."
    )
    assert [segment.category for segment in segments] == [
        "MEDICATION",
        "PROCEDURE",
    ]


def test_distinct_event_clauses_in_one_sentence_are_split():
    text = "Patient reported severe pain and paracetamol was administered."
    segments = segment_clinical_events(text)
    assert [segment.category for segment in segments] == [
        "OBSERVATION",
        "MEDICATION",
    ]
    assert [segment.text for segment in segments] == [
        "Patient reported severe pain",
        "and paracetamol was administered.",
    ]
    assert all(text[segment.start:segment.end] == segment.text for segment in segments)
