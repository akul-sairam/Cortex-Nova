"""Unit tests for transcript time and number normalization."""

from stt_engine.postprocess import normalize_transcript


def test_normalize_time_variants() -> None:
    assert normalize_transcript("at 10.24 AM") == "at 10:24 AM"
    assert normalize_transcript("At 1024 AM, the patient arrived.") == "At 10:24 AM, the patient arrived."
    assert normalize_transcript("10-24 am check") == "10:24 AM check"
    assert normalize_transcript("At 4 p.m., monitored until 5 pm.") == "At 4:00 PM, monitored until 5:00 PM."
    assert normalize_transcript("at eight forty-five pm") == "at 8:45 PM"
    assert normalize_transcript("at ten oh four a. m.") == "at 10:04 AM"
    assert normalize_transcript("at 10 20 4 am") == "at 10:24 AM"
    assert normalize_transcript("at four pm") == "at 4:00 PM"
    assert normalize_transcript("at 5 o'clock in the evening") == "at 5:00 PM"
    assert normalize_transcript("at 7 in the morning") == "at 7:00 AM"


def test_normalize_compound_numbers() -> None:
    assert normalize_transcript("under thirty-five percent") == "under 35 percent"
    assert normalize_transcript("around three hundred milliseconds") == "around 300 milliseconds"
    assert normalize_transcript("sixty six ships") == "66 ships"
    assert normalize_transcript("three hundred twenty-five milligrams") == "325 mg"


def test_normalize_medical_itn() -> None:
    assert normalize_transcript("[Music] forty five years old BP 140 over 90") == "45-year-old BP 140/90"
    assert normalize_transcript("given two point five milligrams") == "given 2.5 mg"
    assert normalize_transcript("SpO2 ninety two") == "SpO2 92%"
    assert normalize_transcript("oxygen at four liters per minute") == "oxygen at 4 L/min"
    assert normalize_transcript("dopamine five micrograms per kilogram per minute") == "dopamine 5 mcg/kg/min"
    assert normalize_transcript("BP one twenty over eighty and S P O 2 94") == "BP 120/80 and SpO2 94%"
    assert normalize_transcript("18 gauge left A C, shocked two hundred joules, 12 lead E C G") == "18G left AC, shocked 200 J, 12-lead ECG"
    assert normalize_transcript("given Calpol six fifty, Dolo-650, Augmentin six twenty five, pan d, nitro stat") == "given Calpol 650, Dolo 650, Augmentin 625, Pan-D, Nitrostat"
