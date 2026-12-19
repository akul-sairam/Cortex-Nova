import pytest

from nlp.negation_detector import detect_status

STATUS_CASES = [
    ("Paracetamol was administered.", "ADMINISTERED"),
    ("Morphine was not given.", "NOT_ADMINISTERED"),
    ("The medication was withheld.", "WITHHELD"),
    (
        "Ondansetron was planned, but I am not sure whether it was administered.",
        "UNCERTAIN",
    ),
    (
        "Unable to confirm whether the medication was administered.",
        "UNCERTAIN",
    ),
    ("The medication is planned.", "PLANNED"),
    ("Medication administration status is unknown.", "UNCERTAIN"),
]


@pytest.mark.parametrize("text,expected", STATUS_CASES)
def test_detect_status_cases(text: str, expected: str) -> None:
    assert detect_status(text) == expected
