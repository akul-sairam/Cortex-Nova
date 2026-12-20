import medLexicon from './data/med_lexicon.json';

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
  reason: 'known-typo' | 'split-word' | 'fused-word' | 'phonetic' | 'fuzzy' | 'lasa-check' | 'acoustic-alternative';
};

export type AcousticUncertainty = {
  word: string;
  start: number;
  end: number;
  alternatives: string[];
  confidence: number;
};

export type MedicalTermOptions = {
  acousticUncertainties?: AcousticUncertainty[];
  customTerms?: string[];
};

type LexiconEntry = {
  term: string;
  canonical: string;
  compact: string;
  soundex: string;
  phonetic: string;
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
  ondansetrin: 'ondansetron',
  fentanil: 'fentanyl',
  fentanol: 'fentanyl',
  fentenyl: 'fentanyl',
  fentnal: 'fentanyl',
  ketamin: 'ketamine',
  ketaminne: 'ketamine',
  ketameen: 'ketamine',
  midazolm: 'midazolam',
  midazolan: 'midazolam',
  midazolum: 'midazolam',
  amiodaron: 'amiodarone',
  amioderone: 'amiodarone',
  amiodorone: 'amiodarone',
  furosemid: 'furosemide',
  frusemide: 'furosemide',
  furosimide: 'furosemide',
  lorazapam: 'lorazepam',
  lorazepan: 'lorazepam',
  diazapam: 'diazepam',
  diazepan: 'diazepam',
  salbutmol: 'salbutamol',
  salbutamal: 'salbutamol',
  albutrol: 'albuterol',
  albuteral: 'albuterol',
  lidocain: 'lidocaine',
  lidocane: 'lidocaine',
  lignocain: 'lignocaine',
  atropin: 'atropine',
  atropene: 'atropine',
  adenosin: 'adenosine',
  adenosene: 'adenosine',
  dopamin: 'dopamine',
  dopameen: 'dopamine',
  ceftriaxon: 'ceftriaxone',
  ceftriaxin: 'ceftriaxone',
  ketorolack: 'ketorolac',
  diphenhydramin: 'diphenhydramine',
  nitroglycerine: 'nitroglycerin',
  nitroglyserin: 'nitroglycerin',
  tranexemic: 'tranexamic',
  tranexmic: 'tranexamic',
  metaprolol: 'metoprolol',
  metropolol: 'metoprolol',
  metoclopramid: 'metoclopramide',
  enoxaperin: 'enoxaparin',
  azithromicin: 'azithromycin',
  hydrocortison: 'hydrocortisone',
  dexamethason: 'dexamethasone',
  succinylcholin: 'succinylcholine',
  rocuronum: 'rocuronium',
  propafol: 'propofol',
  etomidat: 'etomidate',
  haloperidal: 'haloperidol',
  ipratropum: 'ipratropium',
  clopidogral: 'clopidogrel',
  sp02: 'SpO2',
  intraveneous: 'intravenous',
  intravenus: 'intravenous',
  intramusclar: 'intramuscular',
  intraoseous: 'intraosseous',
  subcutanous: 'subcutaneous',
  sublinguel: 'sublingual',
  intranasle: 'intranasal',
  nebulised: 'nebulized',
  defibrilation: 'defibrillation',
  defibrillaton: 'defibrillation',
  intubaton: 'intubation',
  cricothyrotmy: 'cricothyrotomy',
  capnografy: 'capnography',
  anaphalaxis: 'anaphylaxis',
  anaphylaxsis: 'anaphylaxis',
  tourniket: 'tourniquet',
  torniquet: 'tourniquet',
  bradicardia: 'bradycardia',
  tachicardia: 'tachycardia',
  hipotension: 'hypotension',
  hipertension: 'hypertension',
  hypoglecemia: 'hypoglycemia',
  hyperglecemia: 'hyperglycemia',
  dyspnoea: 'dyspnea',
};

const PHONETIC_BRAND_PHRASES: Record<string, string> = {};
for (const [phrase, canonical] of Object.entries(medLexicon.phonetic_brand_phrases ?? {})) {
  PHONETIC_BRAND_PHRASES[phrase.toLowerCase()] = canonical;
}

const LEXICON_TERMS = new Set<string>();
for (const entry of medLexicon.single_brands ?? []) {
  const skipBare = Boolean((entry as { require_strength_or_cue?: boolean }).require_strength_or_cue);
  if (!skipBare) {
    LEXICON_TERMS.add(entry.brand.toLowerCase());
  }
  LEXICON_TERMS.add(entry.generic.toLowerCase());
  for (const alias of entry.aliases ?? []) {
    const clean = alias.toLowerCase().trim();
    if (!clean) continue;
    if (clean.includes(' ')) {
      PHONETIC_BRAND_PHRASES[clean] = entry.display;
    } else if (!KNOWN_TYPOS[clean] && !clean.includes('-') && !/\d/.test(clean)) {
      KNOWN_TYPOS[clean] = entry.display;
    }
  }
}
for (const entry of medLexicon.combination_brands ?? []) {
  LEXICON_TERMS.add(entry.brand.toLowerCase());
  for (const ing of entry.default_ingredients ?? []) {
    LEXICON_TERMS.add(ing.generic.toLowerCase());
  }
  for (const alias of entry.aliases ?? []) {
    const clean = alias.toLowerCase().trim();
    if (!clean) continue;
    if (clean.includes(' ')) {
      PHONETIC_BRAND_PHRASES[clean] = entry.display;
    } else if (!KNOWN_TYPOS[clean] && !clean.includes('-') && !/\d/.test(clean)) {
      KNOWN_TYPOS[clean] = entry.display;
    }
  }
}

const FUSED_PREFIXES = [
  'administered', 'administer', 'gave', 'given', 'give', 'started', 'start',
  'withheld', 'held', 'pushed', 'bolus', 'iv', 'im', 'io', 'po', 'sl', 'sc', 'in',
  'mg', 'mcg', 'ml', 'for', 'and', 'with', 'no', 'to', 'of',
];
const FUSED_SUFFIXES = [
  'iv', 'im', 'io', 'po', 'sl', 'sc', 'mg', 'mcg', 'ml', 'given', 'withheld', 'held',
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
];
const CLINICAL_CONTEXT_RE =
  /\b(?:mg|mcg|mL|ml|L\/min|IV|IM|IO|PO|SL|SC|IN|administered|administer|gave|give|given|started|pushed|bolus|infusion|withheld|held|allergic|allergy|dose|unit|units|tablet|tablets)\b/i;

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
  ['hypotension', 'hypertension'],
  ['hypoglycemia', 'hyperglycemia'],
  ['metoprolol', 'metoclopramide'],
  ['dexamethasone', 'desmopressin'],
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
  'metoclopramide', 'promethazine', 'enoxaparin', 'labetalol',
  'azithromycin', 'hydrocortisone', 'methylprednisolone', 'lactated ringers',
  'sodium bicarbonate', 'oral glucose', 'magnesium sulfate', 'calcium',
  'activated charcoal', 'duoneb',
  // Regional & common EMS brands
  'calpol', 'dolo', 'tylenol', 'crocin', 'panadol', 'advil', 'motrin', 'brufen',
  'epipen', 'narcan', 'zofran', 'ventolin', 'lasix', 'ativan', 'valium',
  // Routes & units
  'intravenous', 'intravenously', 'intraosseous', 'intraosseously',
  'intramuscular', 'intramuscularly', 'subcutaneous', 'subcutaneously',
  'intradermal', 'intranasal', 'intranasally', 'sublingual', 'sublingually',
  'nebulized', 'inhaled', 'transdermal', 'milligrams', 'micrograms', 'milliliters',
  // Procedures & conditions
  'intubation', 'intubated', 'defibrillation', 'defibrillated', 'cardioversion',
  'synchronized', 'tourniquet', 'suctioning', 'suctioned', 'catheterization',
  'cricothyrotomy', 'supraglottic', 'oropharyngeal', 'nasopharyngeal',
  'thoracostomy', 'decompression', 'immobilization', 'capnography',
  'oximetry', 'auscultation', 'resuscitation', 'transcutaneous', 'fingerstick',
  'telemetry', 'hemostatic', 'anaphylaxis', 'dyspnea', 'diaphoresis', 'syncope',
  'cyanosis', 'bradycardia', 'tachycardia', 'hypotension', 'hypertension',
  'hypoxia', 'hypoglycemia', 'hyperglycemia', 'bronchospasm', 'angioedema',
  'urticaria', 'hematemesis', 'hemoptysis', 'hemorrhage', 'epistaxis',
  'stridor', 'wheezing', 'seizure', 'dizziness', 'nausea', 'vomiting',
  'diarrhea', 'palpitations', 'numbness', 'unresponsive', 'confusion', 'headache',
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

/**
 * Clinical phoneme encoder tuned for drug stems and US/UK/Indian accent shifts
 * (ph/f, v/w, c/k/q, z/s, d/t, b/p, y/i, doubled letters, silent h).
 */
function clinicalPhonetic(word: string): string {
  let out = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!out) return '';
  out = out
    .replace(/ph/g, 'f')
    .replace(/qu/g, 'kw')
    .replace(/ck/g, 'k')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/z/g, 's')
    .replace(/w/g, 'v')
    .replace(/d/g, 't')
    .replace(/b/g, 'p')
    .replace(/y/g, 'i')
    .replace(/h/g, '')
    .replace(/([a-z])\1+/g, '$1');
  // Preserve leading vowel class lightly while collapsing internal vowels.
  const head = /^[aeiou]/.test(out) ? 'A' : out[0];
  const tail = out.slice(1).replace(/[aeiou]/g, '');
  return (head + tail).replace(/([a-z])\1+/g, '$1');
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

/** Optimal string alignment (Damerau-Levenshtein) treating transpositions as edit cost 1. */
function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
    }
  }
  return dp[m][n];
}

function buildLexiconEntry(term: string): LexiconEntry {
  const compact = term.toLowerCase().replace(/\s+/g, '');
  return {
    term,
    canonical: term,
    compact,
    soundex: soundex(compact),
    phonetic: clinicalPhonetic(compact),
    skeleton: consonantSkeleton(compact),
  };
}

const LEXICON: LexiconEntry[] = Array.from(
  new Set([...MEDICAL_TERMS, ...LEXICON_TERMS]),
).map(buildLexiconEntry);
const EXACT_TERMS = new Set([...MEDICAL_TERMS, ...LEXICON_TERMS].map(t => t.toLowerCase()));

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

export function findMedicalTermSuggestions(
  text: string,
  options?: MedicalTermOptions,
): MedicalTermSuggestion[] {
  if (!text || !text.trim()) return [];
  const tokens = tokenizeWords(text);
  if (tokens.length === 0) return [];

  const customList = (options?.customTerms ?? [])
    .map(t => t.trim().toLowerCase())
    .filter(t => t.length >= 4);
  const lexicon = customList.length > 0
    ? [...LEXICON, ...customList.filter(t => !EXACT_TERMS.has(t)).map(buildLexiconEntry)]
    : LEXICON;
  const exactTerms = customList.length > 0
    ? new Set([...EXACT_TERMS, ...customList])
    : EXACT_TERMS;

  const suggestions: MedicalTermSuggestion[] = [];
  const occupied: Array<[number, number]> = [];
  const isOccupied = (start: number, end: number) =>
    occupied.some(([s, e]) => start < e && end > s);

  // Pass 0: Acoustic N-best uncertainties from MedASR (never auto-applied; flags LASA & close ties).
  for (const item of options?.acousticUncertainties ?? []) {
    if (!item.word || item.alternatives.length === 0) continue;
    let start = item.start;
    let end = item.end;
    if (text.slice(start, end).toLowerCase() !== item.word.toLowerCase()) {
      const escaped = item.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const found = new RegExp(`\\b${escaped}\\b`, 'i').exec(text);
      if (!found) continue;
      start = found.index;
      end = start + found[0].length;
    }
    if (isOccupied(start, end)) continue;
    const origLower = text.slice(start, end).toLowerCase();
    const lasaPeers = LASA_LOOKUP.get(origLower) ?? [];
    const altMatchesMed = item.alternatives.some(a => exactTerms.has(a.toLowerCase()));
    const origIsMed = exactTerms.has(origLower);
    const shouldSurface =
      origIsMed ||
      altMatchesMed ||
      lasaPeers.length > 0 ||
      item.confidence < 0.72;
    if (!shouldSurface) continue;
    const altSet = new Set([
      ...item.alternatives.filter(a => a.toLowerCase() !== origLower),
      ...lasaPeers,
    ]);
    if (altSet.size === 0) continue;
    const primaryAlt = [...altSet][0];
    suggestions.push({
      id: `asr-${start}-${end}-${origLower}`,
      start,
      end,
      original: text.slice(start, end),
      replacement: preserveLeadCase(text.slice(start, end), primaryAlt),
      alternatives: [...altSet].slice(0, 4),
      ambiguous: true,
      reason: lasaPeers.length > 0 ? 'lasa-check' : 'acoustic-alternative',
    });
    occupied.push([start, end]);
  }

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

      const phrase = slice.map(t => t.lower).join(' ');
      if (exactTerms.has(phrase)) {
        occupied.push([start, end]);
        continue;
      }
      const mappedPhrase = PHONETIC_BRAND_PHRASES[phrase];
      if (mappedPhrase) {
        const original = text.slice(start, end);
        suggestions.push({
          id: `${start}-${end}-brand-${mappedPhrase.toLowerCase()}`,
          start,
          end,
          original,
          replacement: preserveLeadCase(original, mappedPhrase),
          ambiguous: false,
          reason: 'phonetic',
        });
        occupied.push([start, end]);
        continue;
      }
      if (slice.every(t => exactTerms.has(t.lower) || STOPWORDS.has(t.lower))) {
        continue;
      }
      if (slice.some(t => t.lower.length >= 9)) {
        continue;
      }

      const compact = slice.map(t => t.lower.replace(/-/g, '')).join('');
      if (compact.length < 7 || compact.length > 18) continue;

      const compactPhon = clinicalPhonetic(compact);
      const original = text.slice(start, end);
      const candidates = lexicon.filter(entry => {
        if (entry.compact.length < 7) return false;
        const maxDist = entry.compact.length >= 10 ? 2 : 1;
        const dist = levenshtein(compact, entry.compact);
        if (dist <= maxDist) return true;
        return (
          dist <= maxDist + 1 &&
          (soundex(compact) === entry.soundex || compactPhon === entry.phonetic) &&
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

  // Pass 2: Single-word known typos, fused words, phonetic/fuzzy matches, and LASA reminders.
  for (let idx = 0; idx < tokens.length; idx++) {
    const token = tokens[idx];
    if (isOccupied(token.start, token.end)) continue;
    const low = token.lower;
    if (low.length < 4) continue;

    if (exactTerms.has(low)) {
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

    // Fused-word split (e.g. "gaveparacetamol" -> "gave paracetamol", "ivmorphine" -> "iv morphine").
    let fusedMatched = false;
    if (low.length >= 9) {
      for (const prefix of FUSED_PREFIXES) {
        if (low.startsWith(prefix)) {
          const rest = low.slice(prefix.length);
          if (exactTerms.has(rest)) {
            const replacement = preserveLeadCase(token.raw, `${prefix} ${rest}`);
            suggestions.push({
              id: `${token.start}-${token.end}-fused-${rest}`,
              start: token.start,
              end: token.end,
              original: token.raw,
              replacement,
              ambiguous: Boolean(LASA_LOOKUP.get(rest)?.length),
              alternatives: LASA_LOOKUP.get(rest),
              reason: 'fused-word',
            });
            occupied.push([token.start, token.end]);
            fusedMatched = true;
            break;
          }
        }
      }
      if (!fusedMatched) {
        for (const suffix of FUSED_SUFFIXES) {
          if (low.endsWith(suffix)) {
            const head = low.slice(0, low.length - suffix.length);
            if (exactTerms.has(head)) {
              const replacement = preserveLeadCase(token.raw, `${head} ${suffix}`);
              suggestions.push({
                id: `${token.start}-${token.end}-fused-${head}`,
                start: token.start,
                end: token.end,
                original: token.raw,
                replacement,
                ambiguous: Boolean(LASA_LOOKUP.get(head)?.length),
                alternatives: LASA_LOOKUP.get(head),
                reason: 'fused-word',
              });
              occupied.push([token.start, token.end]);
              fusedMatched = true;
              break;
            }
          }
        }
      }
      if (fusedMatched) continue;
    }

    if (low.length < 5 || STOPWORDS.has(low)) continue;

    // Context check: slightly higher phonetic sensitivity when adjacent to dose/route/action.
    const neighborText = text.slice(Math.max(0, token.start - 28), Math.min(text.length, token.end + 28));
    const inClinicalContext = CLINICAL_CONTEXT_RE.test(neighborText);

    const tokSoundex = soundex(low);
    const tokPhonetic = clinicalPhonetic(low);
    const tokSkeleton = consonantSkeleton(low);
    const matches: Array<{ entry: LexiconEntry; dist: number; phonetic: boolean }> = [];
    for (const entry of lexicon) {
      if (entry.term.includes(' ') || entry.compact.length < 6) continue;
      if (Math.abs(low.length - entry.compact.length) > 3) continue;
      const dist = levenshtein(low, entry.compact);
      if (dist === 0) continue;
      const similarity = 1 - dist / Math.max(low.length, entry.compact.length);
      const minPhonSim = inClinicalContext ? 0.56 : 0.62;
      const phoneticMatch =
        (tokSoundex === entry.soundex || tokPhonetic === entry.phonetic) &&
        levenshtein(tokSkeleton, entry.skeleton) <= 1 &&
        similarity >= minPhonSim;
      const fuzzyMatch =
        (entry.compact.length >= 9 && dist <= 2 && similarity >= 0.78) ||
        (entry.compact.length >= 6 && dist <= 1 && similarity >= 0.8) ||
        (inClinicalContext && entry.compact.length >= 7 && dist <= 2 && similarity >= 0.72);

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
 * Lightweight recovery lookup used directly by offlineExtraction when a spoken
 * medication typo/phonetic variant was not manually applied before extraction.
 */
export function recoverMedicationTerm(raw: string): {
  canonical: string;
  ambiguous: boolean;
  alternatives: string[];
} | null {
  const clean = raw.trim().toLowerCase();
  if (clean.length < 5 || STOPWORDS.has(clean) || EXACT_TERMS.has(clean)) {
    return null;
  }
  const known = KNOWN_TYPOS[clean];
  if (known) {
    const lasa = LASA_LOOKUP.get(known) ?? [];
    return { canonical: known, ambiguous: lasa.length > 0, alternatives: lasa };
  }
  const compact = clean.replace(/[\s-]+/g, '');
  if (compact.length < 6) return null;
  const tokPhon = clinicalPhonetic(compact);
  const tokSkel = consonantSkeleton(compact);
  let best: { term: string; dist: number } | null = null;
  for (const entry of LEXICON) {
    if (entry.term.includes(' ') || entry.compact.length < 6) continue;
    if (Math.abs(compact.length - entry.compact.length) > 2) continue;
    const dist = levenshtein(compact, entry.compact);
    const sim = 1 - dist / Math.max(compact.length, entry.compact.length);
    const ok =
      (entry.compact.length >= 9 && dist <= 2 && sim >= 0.78) ||
      (entry.compact.length >= 6 && dist <= 1 && sim >= 0.8) ||
      (tokPhon === entry.phonetic && levenshtein(tokSkel, entry.skeleton) <= 1 && sim >= 0.65);
    if (ok && (!best || dist < best.dist)) {
      best = { term: entry.term, dist };
    }
  }
  if (!best) return null;
  const lasa = LASA_LOOKUP.get(best.term) ?? [];
  return { canonical: best.term, ambiguous: lasa.length > 0, alternatives: lasa };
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
