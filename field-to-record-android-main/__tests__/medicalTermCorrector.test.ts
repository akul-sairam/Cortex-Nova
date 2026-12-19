import {
  applyAllSafeSuggestions,
  applyMedicalTermSuggestion,
  findMedicalTermSuggestions,
} from '../src/medicalTermCorrector';

test('detects known medical ASR typos and preserves leading case', () => {
  const input = 'Given Paracetomal 650 mg and ondansatron 4 mg intraveneous.';
  const suggestions = findMedicalTermSuggestions(input);

  expect(suggestions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        original: 'Paracetomal',
        replacement: 'Paracetamol',
        ambiguous: false,
        reason: 'known-typo',
      }),
      expect.objectContaining({
        original: 'ondansatron',
        replacement: 'ondansetron',
        ambiguous: false,
        reason: 'known-typo',
      }),
      expect.objectContaining({
        original: 'intraveneous',
        replacement: 'intravenous',
        ambiguous: false,
        reason: 'known-typo',
      }),
    ]),
  );

  expect(applyAllSafeSuggestions(input, suggestions)).toBe(
    'Given Paracetamol 650 mg and ondansetron 4 mg intravenous.',
  );
});

test('detects multi-word split drug names', () => {
  const input = 'Administered para set a mall 500 mg and on dan sa tron 4 mg.';
  const suggestions = findMedicalTermSuggestions(input);

  expect(suggestions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        original: 'para set a mall',
        replacement: 'paracetamol',
        ambiguous: false,
        reason: 'split-word',
      }),
      expect.objectContaining({
        original: 'on dan sa tron',
        replacement: 'ondansetron',
        ambiguous: false,
        reason: 'split-word',
      }),
    ]),
  );

  const corrected = applyAllSafeSuggestions(input, suggestions);
  expect(corrected).toBe('Administered paracetamol 500 mg and ondansetron 4 mg.');
});

test('flags look-alike/sound-alike drugs as ambiguous and skips auto-apply', () => {
  const input = 'Administered hydralzin 10 mg IV.';
  const suggestions = findMedicalTermSuggestions(input);
  expect(suggestions.length).toBe(1);
  expect(suggestions[0].ambiguous).toBe(true);
  expect(suggestions[0].alternatives).toEqual(
    expect.arrayContaining(['hydroxyzine']),
  );

  // Safe batch apply must NOT auto-rewrite ambiguous LASA terms.
  expect(applyAllSafeSuggestions(input, suggestions)).toBe(input);

  // Explicit user selection still applies cleanly.
  expect(applyMedicalTermSuggestion(input, suggestions[0], 'hydralazine')).toBe(
    'Administered hydralazine 10 mg IV.',
  );
});

test('avoids false positives on standard EMS clinical phrasing', () => {
  const input =
    'At 10:48 AM, patient denied severe pain, nausea, or shortness of breath. Normal blood pressure, continuous cardiac monitoring, and oxygen therapy at 4 L/min. Manage transport to hospital this morning.';
  expect(findMedicalTermSuggestions(input)).toEqual([]);
});

test('does not flag already-correct medical terms', () => {
  const input =
    'Administered paracetamol 500 mg, epinephrine 0.3 mg intramuscular, and naloxone 2 mg intranasal.';
  expect(findMedicalTermSuggestions(input)).toEqual([]);
});
