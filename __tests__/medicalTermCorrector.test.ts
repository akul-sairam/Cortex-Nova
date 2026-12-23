import {
  applyAllSafeSuggestions,
  applyAutoSafeNormalizations,
  applyMedicalTermSuggestion,
  findMedicalTermSuggestions,
  isLasaTerm,
  recoverMedicationTerm,
} from '../src/features/clinical-note/nlp/medicalTermCorrector';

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
        reason: 'phonetic',
      }),
      expect.objectContaining({
        original: 'on dan sa tron',
        replacement: 'ondansetron',
        ambiguous: false,
        reason: 'phonetic',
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

test('surfaces acoustic N-best alternatives and LASA checks even on validly spelled drugs', () => {
  const input = 'Given hydralazine 10 mg IV.';
  const suggestions = findMedicalTermSuggestions(input, {
    acousticUncertainties: [
      {
        word: 'hydralazine',
        start: 6,
        end: 17,
        alternatives: ['hydroxyzine'],
        confidence: 0.58,
      },
    ],
  });
  expect(suggestions).toHaveLength(1);
  expect(suggestions[0]).toMatchObject({
    original: 'hydralazine',
    ambiguous: true,
    reason: 'lasa-check',
  });
  expect(suggestions[0].alternatives).toContain('hydroxyzine');
  expect(applyAllSafeSuggestions(input, suggestions)).toBe(input);
});

test('splits fused words, handles transpositions, and recovers medication typos', () => {
  const input = 'gaveparacetamol 500 mg and morhpnie 4 mg IV.';
  const suggestions = findMedicalTermSuggestions(input);
  expect(suggestions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        original: 'gaveparacetamol',
        replacement: 'gave paracetamol',
        reason: 'fused-word',
        ambiguous: false,
      }),
      expect.objectContaining({
        original: 'morhpnie',
        replacement: 'morphine',
        ambiguous: true,
      }),
    ]),
  );
  expect(recoverMedicationTerm('epinefrin')).toMatchObject({
    canonical: 'epinephrine',
    ambiguous: true,
  });
  expect(recoverMedicationTerm('paracetomal')).toMatchObject({
    canonical: 'paracetamol',
    ambiguous: false,
  });
});

test('auto-normalizes only unambiguous non-LASA terms and keeps LASA manual', () => {
  const input = 'Given echosprin 75 mg, call pole 650 mg, and epinefrin 0.3 mg.';
  const res = applyAutoSafeNormalizations(input);
  expect(res.text).toBe('Given Ecosprin 75 mg, Calpol 650 mg, and epinefrin 0.3 mg.');
  expect(isLasaTerm('epinephrine')).toBe(true);
  expect(isLasaTerm('ecosprin')).toBe(false);
  expect(res.applied.map(s => s.replacement)).toEqual(
    expect.arrayContaining(['Ecosprin', 'Calpol']),
  );
  // Short custom terms (e.g., 3-char local acronym) are recognized as exact terms.
  expect(
    findMedicalTermSuggestions('Patient given ARS 500 mg.', { customTerms: ['ARS'] }),
  ).toEqual([]);
});

test('resolves Phase 1 Indian brand misspellings with context gating and protects LASA drugs', () => {
  // Real errors observed in Phase 1 MedASR + Whisper diagnostic
  const phase1Errors =
    'Given Ecostrin 75 mg, Comberflum tablet, nebulized duo and, subtrate 5 mg, ustolin inhaler, and Derafillin IV.';
  const fixed = applyAutoSafeNormalizations(phase1Errors).text;
  expect(fixed).toContain('Ecosprin');
  expect(fixed).toContain('Combiflam');
  expect(fixed).toContain('Duolin');
  expect(fixed).toContain('Sorbitrate');
  expect(fixed).toContain('Asthalin');
  expect(fixed).toContain('Deriphyllin');

  // Strict LASA guard: clonidine/clonazepam and insulin variants must never auto-overwrite.
  expect(isLasaTerm('clonidine')).toBe(true);
  expect(isLasaTerm('clonazepam')).toBe(true);
  expect(isLasaTerm('insulin')).toBe(true);
  expect(applyAutoSafeNormalizations('Given clonidne 0.1 mg PO.').text).toBe(
    'Given clonidne 0.1 mg PO.',
  );
  const clonidineSuggestions = findMedicalTermSuggestions('Given clonidne 0.1 mg PO.');
  expect(clonidineSuggestions[0]).toMatchObject({
    ambiguous: true,
    alternatives: expect.arrayContaining(['clonazepam']),
  });
  // Generic single-word phonetic guesses never auto-overwrite silently (e.g. 'Ziber' != auto 'Zofer').
  expect(applyAutoSafeNormalizations('Deny Ziber Profen or Aspirin today.').text).toBe(
    'Deny Ziber Profen or Aspirin today.',
  );
});
