from nlp.negation_detector import detect_status


def test_not_administered():
    assert detect_status("Morphine was not administered") == "NOT_ADMINISTERED"


def test_withheld():
    assert detect_status("Morphine was withheld") == "WITHHELD"


def test_uncertain():
    assert detect_status("Maybe administer morphine") == "UNCERTAIN"

