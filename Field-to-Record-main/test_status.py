
from nlp.negation_detector import detect_status


test_cases = [
    ("Paracetamol was administered.", "ADMINISTERED"),

    ("Morphine was not given.", "NOT_ADMINISTERED"),

    ("The medication was withheld.", "WITHHELD"),

    (
        "Ondansetron was planned, but I am not sure whether it was administered.",
        "UNCERTAIN"
    ),

    (
        "Unable to confirm whether the medication was administered.",
        "UNCERTAIN"
    ),

    ("The medication is planned.", "PLANNED"),

    ("Medication administration status is unknown.", "UNCERTAIN"),
]


for text, expected in test_cases:
    actual = detect_status(text)

    result = "PASS" if actual == expected else "FAIL"

    print(f"{result}: {text}")
    print(f"Expected: {expected} | Actual: {actual}")
    print()
