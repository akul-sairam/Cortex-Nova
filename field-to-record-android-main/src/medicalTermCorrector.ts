/**
 * Lightweight, safe post-ASR medical term suggestion engine (< 15 KB, zero deps).
 *
 * Detects misspelled, split (e.g. "para set a mall"), or phonetically garbled EMS
 * medications, routes, procedures, and clinical terms. Never silently overwrites text:
 * surfaces suggestions so a clinician can apply or dismiss each one. Look-alike /
 * sound-alike (LASA) medications are always marked ambiguous.
 */

export type MedicalTermSuggestion = {
  id: string;
  start: number;
  end: number;
  original: string;
  replacement: string;
  alternatives?: string[];
  ambiguous: boolean;
  reason: 'known-typo' | 'split-word' | 'phonetic' | 'fuzzy' | 'lasa-check';
};

type LexiconEntry = {
  term: string;
  canonical: string;
  compact: string;
  soundex: string;
  skeleton: string;
};

// Known recurring ASR misspellings / UK-US variants kept explicitly clear.
const KNOWN_TYPOS: Record<string, string> = {
  paracetomal: 'paracetamol',
  paracetomol: 'paracetamol',
  paracetamole: 'paracetamol',
  parasetamol: 'paracetamol',
  parasetamole: 'paracetamol',
  acetaminofen: 'acetaminophen',
  ibuprofin: 'ibuprofen',
  ibuproffen: 'ibuprofen',
  epinphrine: 'epinephrine',
  epinephrin: 'epinephrine',
  epinefrin: 'epinephrine',
  epineferine: 'epinephrine',
  adrenalin: 'adrenaline',
  naloxon: 'naloxone',
  naloxene: 'naloxone',
  ondansatron: 'ondansetron',
  ondansetran: 'ondansetron',
  ondansetrom: 'ondansetron',
  ondensetron: 'ondansetron',
  fentanil: 'fentanyl',
  fentanol: 'fentanyl',
  fentenyl: 'fentanyl',
  ketamin: 'ketamine',
  ketaminne: 'ketamine',
  midazolm: 'midazolam',
  midazolan: 'midazolam',
  amiodaron: 'amiodarone',
  amioderone: 'amiodarone',
  amiodorone: 'amiodarone',
  furosemid: 'furosemide',
  frusemide: 'furosemide',
  lorazapam: 'lorazepam',
  diazapam: 'diazepam',
  salbutmol: 'salbutamol',
  albutrol: 'albuterol',
  lidocain: 'lidocaine',
  lidocane: 'lidocaine',
  atropin: 'atropine',
  adenosin: 'adenosine',
  dopamin: 'dopamine',
  ceftriaxon: 'ceftriaxone',
  ketorolack: 'ketorolac',
  diphenhydramin: 'diphenhydramine',
  nitroglycerine: 'nitroglycerin',
  tranexemic: 'tranexamic',
  intraveneous: 'intravenous',
  intravenus: 'intravenous',
  intramusclar: 'intramuscular',
  subcutanous: 'subcutaneous',
  sublinguel: 'sublingual',
  intranasle: 'intranasal',
  nebulised: 'nebulized',
  defibrilation: 'defibrillation',
  defibrillaton: 'defibrillation',
  intubaton: 'intubation',
  anaphalaxis: 'anaphylaxis',
  anaphylaxsis: 'anaphylaxis',
  tourniket: 'tourniquet',
};

// Pairs where silent replacement is clinically dangerous.
const LASA_GROUPS: string[][] = [
  ['hydralazine', 'hydroxyzine'],
  ['morphine', 'hydromorphone'],
  ['epinephrine', 'ephedrine'],
  ['dopamine', 'dobutamine'],
  ['lorazepam', 'diazepam'],
  ['lidocaine', 'bupivacaine'],
  ['fentanyl', 'sufentanil', 'alfentanil'],
  ['ceftriaxone', 'cefepime'],
  ['atropine', 'adenosine'],
  ['heparin', 'aspirin'],
  ['epinephrine', 'norepinephrine'],
];

const LASA_LOOKUP = new Map<string, string[]>();
for (const group of LASA_GROUPS) {
  for (const drug of group) {
    const existing = new Set(LASA_LOOKUP.get(drug) ?? []);
    for (const peer of group) {
      if (peer !== drug) {
        existing.add(peer);
      }
    }
    LASA_LOOKUP.set(drug, [...existing]);
  }
}

const MEDICAL_TERMS: string[] = [
  // Medications
  'morphine', 'hydromorphone', 'paracetamol', 'acetaminophen', 'aspirin',
  'ibuprofen', 'adrenaline', 'epinephrine', 'ephedrine', 'noradrenaline',
  'norepinephrine', 'naloxone', 'nitroglycerin', 'fentanyl', 'sufentanil',
  'alfentanil', 'ketamine', 'midazolam', 'ondansetron', 'metoprolol',
  'amiodarone', 'albuterol', 'salbutamol', 'insulin', 'heparin',
  'furosemide', 'dextrose', 'lorazepam', 'diazepam', 'tranexamic acid',
  'ketorolac', 'ceftriaxone', 'cefepime', 'diphenhydramine', 'normal saline',
  'adenosine', 'atropine', 'lidocaine', 'lignocaine', 'bupivacaine',
  'dopamine', 'dobutamine', 'glucagon', 'hydralazine', 'hydroxyzine',
  'magnesium', 'bicarbonate', 'dexamethasone', 'etomidate', 'propofol',
  'rocuronium', 'succinylcholine', 'haloperidol', 'ipratropium',
  'clopidogrel', 'warfarin', 'pantoprazole', 'omeprazole',
  // Regional & common EMS brands
  'calpol', 'tylenol', 'crocin', 'panadol', 'motrin', 'brufen',
  'epipen', 'narcan', 'zofran', 'ventolin', 'lasix', 'ativan', 'valium',
  // Routes & units
  'intravenous', 'intravenously', 'intraosseous', 'intraosseously',
  'intramuscular', 'intramuscularly', 'subcutaneous', 'subcutaneously',
  'intradermal', 'intranasal', 'intranasally', 'sublingual', 'sublingually',
  'nebulized', 'inhaled', 'milligrams', 'micrograms', 'milliliters',
  // Procedures & conditions
  'intubation', 'defibrillation', 'cardioversion', 'tourniquet',
  'suctioning', 'catheterization', 'cricothyrotomy', 'capnography',
  'resuscitation', 'anaphylaxis', 'dyspnea', 'diaphoresis', 'syncope',
  'cyanosis', 'bradycardia', 'tachycardia', 'hypotension', 'hypertension',
  'hypoxia', 'hypoglycemia', 'hyperglycemia', 'bronchospasm', 'angioedema',
  'urticaria', 'hematemesis', 'hemoptysis', 'epistaxis', 'stridor',
  'wheezing', 'seizure', 'dizziness', 'nausea', 'vomiting',
];

// High-frequency everyday words we must never flag as medical typos.
const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'were', 'was',
  'have', 'has', 'had', 'been', 'will', 'would', 'could', 'should',
  'not', 'but', 'are', 'his', 'her', 'they', 'them', 'she', 'him',
  'patient', 'history', 'report', 'reported', 'reports', 'denies', 'denied',
  'normal', 'severe', 'mild', 'moderate', 'acute', 'chronic', 'stable',
  'given', 'gave', 'give', 'started', 'start', 'stopped', 'held',
  'minutes', 'minute', 'hours', 'hour', 'second', 'seconds', 'today',
  'morning', 'evening', 'night', 'afternoon', 'midnight', 'noon',
  'pressure', 'heart', 'rate', 'blood', 'breath', 'breathing', 'chest',
  'pain', 'fever', 'weakness', 'alert', 'oriented', 'monitor', 'monitoring',
  'oxygen', 'therapy', 'supply', 'support', 'wound', 'dressing', 'collar',
  'saline', 'tablet', 'tablets', 'units', 'unit', 'dose', 'doses', 'route',
  'administered', 'administration', 'withheld', 'planned', 'confirmed',
  'allergy', 'allergic', 'allergies', 'medicine', 'medication', 'medications',
  'manage', 'managed', 'mother', 'father', 'brother', 'sister', 'paramedic',
  'medical', 'record', 'handover', 'clinical', 'scene', 'unit', 'ambulance',
  'transport', 'hospital', 'arrival', 'pending', 'review', 'verify',
  'after', 'before', 'about', 'around', 'approximately', 'into', 'over',
  'under', 'through', 'because', 'continue', 'continued', 'continuous',
  'clear', 'bilateral', 'left', 'right', 'upper', 'lower', 'pulse',
]);

function soundex(word: string): string {
  const clean = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!clean) return '';
  const map: Record<string, string> = {
    b: '1', f: '1', p: '1', v: '1',
    c: '2', g: '2', j: '2', k: '2', q: '2', s: '2', x: '2', z: '2',
    d: '3', t: '3',
    l: '4',
    m: '5', n: '5',
    r: '6',
  };
  let out = clean[0].toUpperCase();
  let prev = map[clean[0]] ?? '';
  for (let i = 1; i < clean.length && out.length < 4; i++) {
    const code = map[clean[i]] ?? '';
    if (code && code !== prev) {
      out += code;
    }
    prev = code;
  }
  return out.padEnd(4, '0');
}

/** Consonant skeleton strips vowels and doubles for phonetic proximity across accents. */
function consonantSkeleton(word: string): string {
  return word
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .replace(/ph/g, 'f')
    .replace(/[aeiouyh]/g, '')
    .replace(/([a-z])\1+/g, '$1');
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

const LEXICON: LexiconEntry[] = MEDICAL_TERMS.map(term => {
  const compact = term.toLowerCase().replace(/\s+/g, '');
  return {
    term,
    canonical: term,
    compact,
    soundex: soundex(compact),
    skeleton: consonantSkeleton(compact),
  };
});

const EXACT_TERMS = new Set(MEDICAL_TERMS.map(t => t.toLowerCase()));

type WordToken = {
  raw: string;
  lower: string;
  start: number;
  end: number;
};

function tokenizeWords(text: string): WordToken[] {
  const tokens: WordToken[] = [];
  const regex = /[A-Za-z]+(?:-[A-Za-z]+)*/g;
  let match = regex.exec(text);
  while (match !== null) {
    tokens.push({
      raw: match[0],
      lower: match[0].toLowerCase(),
      start: match.index,
      end: match.index + match[0].length,
    });
    match = regex.exec(text);
  }
  return tokens;
}

function areAdjacentWords(text: string, prev: WordToken, next: WordToken): boolean {
  const gap = text.slice(prev.end, next.start);
  return /^[ \t-]+$/.test(gap);
}

function preserveLeadCase(original: string, replacement: string): string {
  if (!original || !replacement) return replacement;
  const first = original[0];
  if (first === first.toUpperCase() && first !== first.toLowerCase()) {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

export function findMedicalTermSuggestions(text: string): MedicalTermSuggestion[] {
  if (!text || !text.trim()) return [];
  const tokens = tokenizeWords(text);
  if (tokens.length === 0) return [];

  const suggestions: MedicalTermSuggestion[] = [];
  const occupied: Array<[number, number]> = [];
  const isOccupied = (start: number, end: number) =>
    occupied.some(([s, e]) => start < e && end > s);

  // Pass 1: Multi-word split ASR errors (2..4 consecutive short tokens), e.g. "para set a mall".
  for (let window = 4; window >= 2; window--) {
    for (let i = 0; i <= tokens.length - window; i++) {
      const slice = tokens.slice(i, i + window);
      const start = slice[0].start;
      const end = slice[slice.length - 1].end;
      if (isOccupied(start, end)) continue;

      let contiguous = true;
      for (let k = 1; k < slice.length; k++) {
        if (!areAdjacentWords(text, slice[k - 1], slice[k])) {
          contiguous = false;
          break;
        }
      }
      if (!contiguous) continue;

      // Avoid merging phrases containing real multi-word medical terms or long unrelated words.
      const phrase = slice.map(t => t.lower).join(' ');
      if (EXACT_TERMS.has(phrase)) {
        occupied.push([start, end]);
        continue;
      }
      if (slice.every(t => EXACT_TERMS.has(t.lower) || STOPWORDS.has(t.lower))) {
        continue;
      }
      if (slice.some(t => t.lower.length >= 9)) {
        continue;
      }

      const compact = slice.map(t => t.lower.replace(/-/g, '')).join('');
      if (compact.length < 7 || compact.length > 18) continue;

      const original = text.slice(start, end);
      const candidates = LEXICON.filter(entry => {
        if (entry.compact.length < 7) return false;
        const maxDist = entry.compact.length >= 10 ? 2 : 1;
        const dist = levenshtein(compact, entry.compact);
        if (dist <= maxDist) return true;
        return (
          dist <= maxDist + 1 &&
          soundex(compact) === entry.soundex &&
          levenshtein(consonantSkeleton(compact), entry.skeleton) <= 1
        );
      })
        .map(entry => ({
          entry,
          dist: levenshtein(compact, entry.compact),
        }))
        .sort((a, b) => a.dist - b.dist);

      if (candidates.length === 0) continue;
      const best = candidates[0];
      const peers = candidates
        .filter(c => c.dist <= best.dist + 1 && c.entry.term !== best.entry.term)
        .map(c => c.entry.term);
      const lasaPeers = LASA_LOOKUP.get(best.entry.term) ?? [];
      const ambiguous = peers.length > 0 || lasaPeers.length > 0;
      const replacement = preserveLeadCase(original, best.entry.canonical);

      suggestions.push({
        id: `${start}-${end}-${best.entry.term}`,
        start,
        end,
        original,
        replacement,
        alternatives: ambiguous ? [...new Set([...peers, ...lasaPeers])] : undefined,
        ambiguous,
        reason: 'split-word',
      });
      occupied.push([start, end]);
    }
  }

  // Pass 2: Single-word known typos, phonetic/fuzzy matches, and LASA reminders.
  for (const token of tokens) {
    if (isOccupied(token.start, token.end)) continue;
    const low = token.lower;
    if (low.length < 5) continue;

    if (EXACT_TERMS.has(low)) {
      continue;
    }

    const known = KNOWN_TYPOS[low];
    if (known) {
      const replacement = preserveLeadCase(token.raw, known);
      const lasa = LASA_LOOKUP.get(known);
      suggestions.push({
        id: `${token.start}-${token.end}-${known}`,
        start: token.start,
        end: token.end,
        original: token.raw,
        replacement,
        alternatives: lasa,
        ambiguous: Boolean(lasa && lasa.length > 0),
        reason: 'known-typo',
      });
      occupied.push([token.start, token.end]);
      continue;
    }

    if (STOPWORDS.has(low)) continue;

    const tokSoundex = soundex(low);
    const tokSkeleton = consonantSkeleton(low);
    const matches: Array<{ entry: LexiconEntry; dist: number; phonetic: boolean }> = [];
    for (const entry of LEXICON) {
      if (entry.term.includes(' ') || entry.compact.length < 6) continue;
      if (Math.abs(low.length - entry.compact.length) > 3) continue;
      const dist = levenshtein(low, entry.compact);
      if (dist === 0) continue;
      const similarity = 1 - dist / Math.max(low.length, entry.compact.length);
      const phoneticMatch =
        tokSoundex === entry.soundex &&
        levenshtein(tokSkeleton, entry.skeleton) <= 1 &&
        similarity >= 0.62;
      const fuzzyMatch =
        (entry.compact.length >= 9 && dist <= 2 && similarity >= 0.78) ||
        (entry.compact.length >= 6 && dist <= 1 && similarity >= 0.8);

      if (fuzzyMatch || phoneticMatch) {
        matches.push({ entry, dist, phonetic: phoneticMatch });
      }
    }

    if (matches.length === 0) continue;
    matches.sort((a, b) => a.dist - b.dist || Number(b.phonetic) - Number(a.phonetic));
    const best = matches[0];
    const closeAlternatives = matches
      .filter(m => m.entry.term !== best.entry.term && m.dist <= best.dist + 1)
      .map(m => m.entry.term);
    const lasaPeers = LASA_LOOKUP.get(best.entry.term) ?? [];
    const alternatives = [...new Set([...closeAlternatives, ...lasaPeers])];
    const ambiguous = alternatives.length > 0;
    const replacement = preserveLeadCase(token.raw, best.entry.canonical);

    suggestions.push({
      id: `${token.start}-${token.end}-${best.entry.term}`,
      start: token.start,
      end: token.end,
      original: token.raw,
      replacement,
      alternatives: ambiguous ? alternatives : undefined,
      ambiguous,
      reason: ambiguous
        ? 'lasa-check'
        : best.phonetic && best.dist > 1
        ? 'phonetic'
        : 'fuzzy',
    });
    occupied.push([token.start, token.end]);
  }

  return suggestions.sort((a, b) => a.start - b.start);
}

/**
 * Applies a single suggestion safely by verifying the slice still matches `original`.
 */
export function applyMedicalTermSuggestion(
  text: string,
  suggestion: MedicalTermSuggestion,
  replacement = suggestion.replacement,
): string {
  if (text.slice(suggestion.start, suggestion.end) !== suggestion.original) {
    return text;
  }
  return text.slice(0, suggestion.start) + replacement + text.slice(suggestion.end);
}

/**
 * Applies all non-ambiguous suggestions in reverse offset order so spans remain valid.
 */
export function applyAllSafeSuggestions(
  text: string,
  suggestions: MedicalTermSuggestion[],
): string {
  const safe = suggestions
    .filter(s => !s.ambiguous)
    .sort((a, b) => b.start - a.start);
  let out = text;
  for (const s of safe) {
    out = applyMedicalTermSuggestion(out, s);
  }
  return out;
}
