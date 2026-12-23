import medLexicon from '../data/med_lexicon.json';
import { recoverMedicationTerm } from './medicalTermCorrector';
import type {
  AllergyConflict,
  HandoverSummary,
  HomeMedicationEntry,
  IncidentInfo,
  NoteEntry,
  ObservationEntry,
  PatientInfo,
  RecordMetadata,
  StructuredAllergy,
  VitalEntry,
} from '../../../core/types/types';

type MedicationRule = {
  pattern: RegExp;
  normalizedName: string;
};

const MEDICATION_RULES: MedicationRule[] = [
  { pattern: /\b(?:paracetamol|paracetomal|paracetomol|parasetamol|acetaminophen|calpol|dolo|tylenol|crocin|panadol)\b/gi, normalizedName: 'paracetamol' },
  { pattern: /\b(?:ibuprofen|ibuprofin|advil|motrin|brufen)\b/gi, normalizedName: 'ibuprofen' },
  { pattern: /\bmorphine\b/gi, normalizedName: 'morphine' },
  { pattern: /\bhydromorphone\b/gi, normalizedName: 'hydromorphone' },
  { pattern: /\baspirin\b/gi, normalizedName: 'aspirin' },
  { pattern: /\b(?:adrenaline|epinephrine|epipen)\b/gi, normalizedName: 'epinephrine' },
  { pattern: /\bephedrine\b/gi, normalizedName: 'ephedrine' },
  { pattern: /\b(?:noradrenaline|norepinephrine)\b/gi, normalizedName: 'norepinephrine' },
  { pattern: /\b(?:naloxone|narcan)\b/gi, normalizedName: 'naloxone' },
  { pattern: /\b(?:ondansetron|ondansatron|zofran)\b/gi, normalizedName: 'ondansetron' },
  { pattern: /\b(?:albuterol|salbutamol|ventolin)\b/gi, normalizedName: 'albuterol' },
  { pattern: /\b(?:fentanyl|fentanil)\b/gi, normalizedName: 'fentanyl' },
  { pattern: /\bsufentanil\b/gi, normalizedName: 'sufentanil' },
  { pattern: /\balfentanil\b/gi, normalizedName: 'alfentanil' },
  { pattern: /\bketamine\b/gi, normalizedName: 'ketamine' },
  { pattern: /\bmidazolam\b/gi, normalizedName: 'midazolam' },
  { pattern: /\b(?:nitroglycerin|nitroglycerine)\b/gi, normalizedName: 'nitroglycerin' },
  { pattern: /\bmetoprolol\b/gi, normalizedName: 'metoprolol' },
  { pattern: /\bamiodarone\b/gi, normalizedName: 'amiodarone' },
  { pattern: /\binsulin\b/gi, normalizedName: 'insulin' },
  { pattern: /\bheparin\b/gi, normalizedName: 'heparin' },
  { pattern: /\b(?:furosemide|frusemide|lasix)\b/gi, normalizedName: 'furosemide' },
  { pattern: /\b(?:dextrose|oral glucose)\b/gi, normalizedName: 'dextrose' },
  { pattern: /\b(?:lorazepam|ativan)\b/gi, normalizedName: 'lorazepam' },
  { pattern: /\b(?:diazepam|valium)\b/gi, normalizedName: 'diazepam' },
  { pattern: /\b(?:tranexamic acid|txa)\b/gi, normalizedName: 'tranexamic acid' },
  { pattern: /\bketorolac\b/gi, normalizedName: 'ketorolac' },
  { pattern: /\bceftriaxone\b/gi, normalizedName: 'ceftriaxone' },
  { pattern: /\bcefepime\b/gi, normalizedName: 'cefepime' },
  { pattern: /\bdiphenhydramine\b/gi, normalizedName: 'diphenhydramine' },
  { pattern: /\bnormal saline\b/gi, normalizedName: 'normal saline' },
  { pattern: /\blactated ringer'?s\b/gi, normalizedName: "lactated ringer's" },
  { pattern: /\badenosine\b/gi, normalizedName: 'adenosine' },
  { pattern: /\batropine\b/gi, normalizedName: 'atropine' },
  { pattern: /\b(?:lidocaine|lignocaine)\b/gi, normalizedName: 'lidocaine' },
  { pattern: /\bbupivacaine\b/gi, normalizedName: 'bupivacaine' },
  { pattern: /\bdopamine\b/gi, normalizedName: 'dopamine' },
  { pattern: /\bdobutamine\b/gi, normalizedName: 'dobutamine' },
  { pattern: /\bglucagon\b/gi, normalizedName: 'glucagon' },
  { pattern: /\b(?:magnesium sulfate|magnesium)\b/gi, normalizedName: 'magnesium' },
  { pattern: /\bcalcium\b/gi, normalizedName: 'calcium' },
  { pattern: /\bsodium bicarbonate\b/gi, normalizedName: 'sodium bicarbonate' },
  { pattern: /\bdexamethasone\b/gi, normalizedName: 'dexamethasone' },
  { pattern: /\betomidate\b/gi, normalizedName: 'etomidate' },
  { pattern: /\bpropofol\b/gi, normalizedName: 'propofol' },
  { pattern: /\brocuronium\b/gi, normalizedName: 'rocuronium' },
  { pattern: /\bsuccinylcholine\b/gi, normalizedName: 'succinylcholine' },
  { pattern: /\bhaloperidol\b/gi, normalizedName: 'haloperidol' },
  { pattern: /\bipratropium\b/gi, normalizedName: 'ipratropium' },
  { pattern: /\bclopidogrel\b/gi, normalizedName: 'clopidogrel' },
  { pattern: /\bwarfarin\b/gi, normalizedName: 'warfarin' },
  { pattern: /\bhydralazine\b/gi, normalizedName: 'hydralazine' },
  { pattern: /\bhydroxyzine\b/gi, normalizedName: 'hydroxyzine' },
  { pattern: /\bpantoprazole\b/gi, normalizedName: 'pantoprazole' },
  { pattern: /\bomeprazole\b/gi, normalizedName: 'omeprazole' },
  { pattern: /\bmetoclopramide\b/gi, normalizedName: 'metoclopramide' },
  { pattern: /\bpromethazine\b/gi, normalizedName: 'promethazine' },
  { pattern: /\benoxaparin\b/gi, normalizedName: 'enoxaparin' },
  { pattern: /\blabetalol\b/gi, normalizedName: 'labetalol' },
  { pattern: /\bazithromycin\b/gi, normalizedName: 'azithromycin' },
  { pattern: /\bhydrocortisone\b/gi, normalizedName: 'hydrocortisone' },
  { pattern: /\bmethylprednisolone\b/gi, normalizedName: 'methylprednisolone' },
  { pattern: /\b(?:activated charcoal)\b/gi, normalizedName: 'activated charcoal' },
  { pattern: /\bduoneb\b/gi, normalizedName: 'duoneb' },
  { pattern: /\b(?:levothyroxine|thyroxine)\b/gi, normalizedName: 'levothyroxine' },
  { pattern: /\bmetformin\b/gi, normalizedName: 'metformin' },
];

const MED_ACTION_PATTERN =
  /\b(?:administer(?:ed|ing)?|gave|give|given|plan(?:ned)?\s+to\s+administer|withh(?:e|o)ld(?:ing)?|held|received|ordered|started|pushed|bolused|infusing|applied|took|taken)\b/gi;
const DRUG_SUFFIX_PATTERN =
  /\b([A-Za-z]{4,}(?:caine|[oi]lol|pam|lam|pril|sartan|mycin|cillin|cycline|zole|tidine|setron|parin|terol|profen|statin|mab|vaptan|gliptin))\b/gi;
const CLINICAL_SLOT_PATTERN =
  /\b(?:mg\/kg|mcg\/kg|mcg\/min|mg|mcg|µg|ug|mL|ml|units?|tablets?|tabs?|IV|IO|IM|SC|SQ|PO|SL|IN|administered|gave|given|pushed|infusing|withheld|held)\b/i;
const FALLBACK_STOPLIST = new Set([
  'a', 'an', 'the', 'dose', 'no', 'not', 'patient', 'him', 'her', 'them',
  'to', 'oxygen', 'supplemental', 'at', 'on', 'in', 'of', 'for', 'with',
  'by', 'via', 'after', 'before', 'iv', 'io', 'im', 'sc', 'po', 'sl',
  'fluid', 'fluids', 'pressure', 'cpr', 'care', 'support', 'therapy',
  'supply', 'dressing', 'monitoring', 'ecg', 'ekg', 'intubation', 'splint',
  'tourniquet', 'suctioning', 'collar', 'catheter', 'cardiac', 'continuous',
  'direct', 'wound', 'spinal', 'cervical', 'oral', 'nasal', 'non',
  'bag', 'bvm', 'aed', 'needle', 'chest', 'pelvic', 'blood', 'pulse',
  'active', 'high', 'low', 'slow', 'rapid', 'normal', 'severe', 'mild',
  'moderate', 'another', 'additional', 'repeat', 'same', 'first', 'second',
  'approximately', 'approx', 'stat', 'slowly', 'rapidly', 'bolus',
  'immediately', 'now', 'again', 'cooling', 'ice', 'verbal', 'line',
]);

type SingleBrandEntry = {
  brand: string;
  display: string;
  generic: string;
  aliases?: string[];
  common_strengths_mg?: number[];
  require_strength_or_cue?: boolean;
};

type ComboIngredient = {
  generic: string;
  value: number | null;
  unit: string;
};

type ComboBrandEntry = {
  brand: string;
  display: string;
  aliases?: string[];
  default_ingredients: ComboIngredient[];
  strength_variants?: Record<string, ComboIngredient[]>;
};

type SafetyRule = {
  max_single_mg?: number;
  max_single_mcg?: number;
  disallow_mg?: boolean;
  unusual_routes?: string[];
};

const SINGLE_BRAND_MAP = new Map<string, SingleBrandEntry>();
const COMBO_BRAND_MAP = new Map<string, ComboBrandEntry>();
const SAFETY_RULES = (medLexicon.safety_rules ?? {}) as Record<string, SafetyRule>;

for (const entry of (medLexicon.single_brands ?? []) as SingleBrandEntry[]) {
  SINGLE_BRAND_MAP.set(entry.brand.toLowerCase(), entry);
  for (const alias of entry.aliases ?? []) {
    if (!/\d/.test(alias)) {
      SINGLE_BRAND_MAP.set(alias.toLowerCase(), entry);
    }
  }
}
for (const entry of (medLexicon.combination_brands ?? []) as ComboBrandEntry[]) {
  COMBO_BRAND_MAP.set(entry.brand.toLowerCase(), entry);
  for (const alias of entry.aliases ?? []) {
    if (!/\d/.test(alias)) {
      COMBO_BRAND_MAP.set(alias.toLowerCase(), entry);
    }
  }
}

const escapeRegex = (raw: string): string =>
  raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const ALL_BRAND_KEYS = Array.from(
  new Set([...SINGLE_BRAND_MAP.keys(), ...COMBO_BRAND_MAP.keys()]),
).sort((a, b) => b.length - a.length);

const DYNAMIC_BRAND_RULES: MedicationRule[] = [
  ...Array.from(SINGLE_BRAND_MAP.entries()).map(([key, entry]) => ({
    pattern: new RegExp(`\\b${escapeRegex(key).replace(/\\ /g, '\\s+')}\\b`, 'gi'),
    normalizedName: entry.generic,
  })),
  ...Array.from(COMBO_BRAND_MAP.entries()).map(([key, entry]) => ({
    pattern: new RegExp(`\\b${escapeRegex(key).replace(/\\ /g, '\\s+')}\\b`, 'gi'),
    normalizedName: entry.brand,
  })),
];

const ALL_MEDICATION_RULES: MedicationRule[] = [...DYNAMIC_BRAND_RULES, ...MEDICATION_RULES];

const BRAND_STRENGTH_ALT = Array.from(
  new Set([
    ...ALL_BRAND_KEYS,
    'aspirin', 'paracetamol', 'paracetomal', 'paracetomol', 'parasetamol', 'ibuprofen',
  ]),
)
  .sort((a, b) => b.length - a.length)
  .map(t => escapeRegex(t).replace(/\\ /g, '\\s+'))
  .join('|');

const ROUTE_CANONICAL_ALIASES: Record<string, string[]> = {
  iv: ['iv', 'intravenous'],
  im: ['im', 'intramuscular'],
  po: ['po', 'oral'],
  sl: ['sl', 'sublingual'],
  in: ['in', 'intranasal'],
  sc: ['sc', 'subcutaneous'],
  io: ['io', 'intraosseous'],
  pr: ['pr', 'rectal'],
  nebulized: ['nebulized', 'inhaled'],
  inhaled: ['inhaled'],
  topical: ['topical'],
};

const checkMedicationSafety = (
  generic: string,
  doseValue: number | null,
  doseUnit: string,
  route: string,
  brandEntry?: SingleBrandEntry,
  bareStrength?: number | null,
): string[] => {
  const warnings: string[] = [];
  const rule = SAFETY_RULES[generic.trim().toLowerCase()];
  const unitLow = (doseUnit || '').trim().toLowerCase();
  const routeLow = (route || '').trim().toLowerCase();
  const routeCandidates = ROUTE_CANONICAL_ALIASES[routeLow] ?? (routeLow ? [routeLow] : []);
  if (rule) {
    if (doseValue !== null) {
      if (rule.disallow_mg && unitLow === 'mg') {
        warnings.push('DOSE_OUT_OF_RANGE');
      } else if (rule.max_single_mg !== undefined && unitLow === 'mg' && doseValue > rule.max_single_mg) {
        warnings.push('DOSE_OUT_OF_RANGE');
      } else if (rule.max_single_mcg !== undefined && unitLow === 'mcg' && doseValue > rule.max_single_mcg) {
        warnings.push('DOSE_OUT_OF_RANGE');
      }
    }
    if (
      routeCandidates.length > 0 &&
      (rule.unusual_routes ?? []).some(r => routeCandidates.includes(r.toLowerCase()))
    ) {
      warnings.push('UNUSUAL_ROUTE');
    }
  }
  if (brandEntry && bareStrength !== null && bareStrength !== undefined) {
    const common = brandEntry.common_strengths_mg ?? [];
    if (common.length > 0 && !common.some(v => Number(v) === Number(bareStrength))) {
      warnings.push('STRENGTH_MISMATCH');
    }
  }
  return warnings;
};

const execAll = (pattern: RegExp, text: string): RegExpExecArray[] => {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  const results: RegExpExecArray[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    results.push(match);
    if (match[0].length === 0) {
      re.lastIndex += 1;
    }
  }
  return results;
};

const isWordOrDotChar = (ch: string): boolean => /[\w.]/.test(ch);
const isRouteLeftBoundary = (ch: string): boolean => /[\s,.;:(/-]/.test(ch);

// Positional capture groups only (no named capture groups / _wrapRegExp) so Hermes and V8 behave identically.
const DOSE_PATTERN =
  /((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:\s*|,\s*)(mcg\/kg\/min|mg\/kg|mcg\/kg|mL\/kg|ml\/kg|units\/kg|mcg\/min|mg\/hr|mL\/hr|ml\/hr|units\/hr|gtt\/min|mg|mcg|µg|ug|g|mL|ml|L|cc|IU|mEq|mmol|units?|tablets?|tabs?|puffs?|sprays?|drops?|patch(?:es)?)(?![\w])/gi;
const BRAND_STRENGTH_PATTERN = new RegExp(
  `\\b(?:${BRAND_STRENGTH_ALT})[-\\s]?(\\d{1,4}(?:\\.\\d+)?)(?!\\s*(?:%|\\/|mmHg|bpm|:|min(?:ute)?s?|hrs?|hours?|sec(?:ond)?s?|days?|wk|weeks?|mo|months?|y\\/?o|years?|attempts?|L\\s*(?:\\/|per)|LPM))(?=\\s|$|[,.;!?])`,
  'gi',
);
const JOINED_BRAND_PATTERN = new RegExp(`\\b(${BRAND_STRENGTH_ALT})(\\d{2,4})\\b`, 'gi');
const ROUTE_PATTERN =
  /(IVPB|IVP|IV\s+push|IV|I\.V\.?|i\s+v|IO|I\.O\.?|IM|I\.M\.?|i\s+m|SC|SQ|sub-?q|sub\s+q|S\.C\.?|ID|PO|P\.O\.?|p\s+o|SL|S\.L\.?|s\s+l|NG|OG|PR|ETT|ET|MDI|via\s+nebuli[sz]er|via\s+neb|nebuli[sz]ed|nebuli[sz]er|neb|inhaled|inhaler|puffs?|nasal\s+spray|I\.N\.?|intranasally|intranasal|intravenously|intravenous|intra\s+venous|intraosseously|intraosseous|intramuscularly|intramuscular|intra\s+muscular|subcutaneously|subcutaneous|intradermally|intradermal|by\s+mouth|orally|oral|sublingually|sublingual|sub\s+lingual|under\s+the\s+tongue|topically|topical|transdermal|rectally|rectal|buccal)(?=$|[\s,.;:!?/)-])/gi;
const FREQUENCY_PATTERN =
  /\b(?:once\s+(?:a\s+)?daily|twice\s+(?:a\s+)?daily|three\s+times\s+(?:a\s+)?daily|four\s+times\s+(?:a\s+)?daily|every\s+morning|every\s+night|at\s+bedtime|daily|BID|TID|TDS|QID|PRN)\b|\b(?:BD|OD|HS)\b/i;
const OXYGEN_DELIVERY_ROUTE_PATTERN =
  /\b(?:via\s+|on\s+|with\s+)?(non[-\s]?rebreather(?:\s+mask)?|face\s+mask|nasal\s+cannula)\b/i;
const TIME_PATTERN =
  /(?:(?:approximately|approx\.?)\s+)?(?:(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*(?:a\.m\.|p\.m\.|AM|PM)(?!\w))?|(?:1[0-2]|0?[1-9])\s*(?:a\.m\.|p\.m\.|AM|PM)\b|(?:[01]\d|2[0-3])[0-5]\d\s*(?:hrs?|hours?)\b|\b(?:midnight|noon)\b)/i;

const findDoseMatches = (
  text: string,
): Array<{ match: RegExpExecArray; value: string; unit: string; start: number; end: number }> => {
  const out: Array<{ match: RegExpExecArray; value: string; unit: string; start: number; end: number }> = [];
  for (const m of execAll(DOSE_PATTERN, text)) {
    const start = m.index;
    if (start > 0 && isWordOrDotChar(text[start - 1])) {
      continue;
    }
    const rawVal = m[1];
    const rawUnit = m[2];
    if (!rawVal || !rawUnit) {
      continue;
    }
    out.push({ match: m, value: rawVal, unit: rawUnit, start, end: start + m[0].length });
  }
  return out;
};

const findBareStrengthMatches = (
  text: string,
): Array<{ value: string; start: number; end: number }> => {
  const out: Array<{ value: string; start: number; end: number }> = [];
  for (const m of execAll(BRAND_STRENGTH_PATTERN, text)) {
    if (m[1]) {
      out.push({ value: m[1], start: m.index, end: m.index + m[0].length });
    }
  }
  return out;
};

const findRouteMatches = (text: string): string[] => {
  const out: string[] = [];
  for (const m of execAll(ROUTE_PATTERN, text)) {
    const start = m.index;
    if (start > 0 && !isRouteLeftBoundary(text[start - 1])) {
      continue;
    }
    if (m[1]) {
      out.push(m[1]);
    }
  }
  return out;
};

const PROCEDURE_PATTERN =
  /\b(?:wound\s+dressing|dressing\s+change|pressure\s+(?:dressing|bandage)|wound\s+packing|wound\s+care|hemostatic\s+gauze|combat\s+gauze|ace\s+wrap|ice\s+pack|cold\s+compress|active\s+warming|warming\s+blanket|sutur(?:e|es|ed|ing)|foley(?:\s+catheter)?|urinary\s+catheter|catheter(?:ization|\s+insertion)?|cricothyrotomy|surgical\s+airway|supraglottic\s+airway|king\s+airway|i[-\s]?gel|LMA|rapid\s+sequence\s+intubation|RSI|endotracheal\s+tube|ET\s+tube|intubat(?:ion|e|ed|ing)|synchronized\s+cardioversion|cardioversion|transcutaneous\s+pacing|pacing|defibrillat(?:ion|e|ed|ing)|shock\s+delivered|shocked|bandag(?:e|ing)|traction\s+splint|splint(?:ed|ing)?|incision\s+and\s+drainage|12[-\s]?lead\s+ECG|12[-\s]?lead\s+EKG|[345][-\s]?lead\s+(?:ECG|EKG|monitor)|ECG|EKG|telemetry|cardiac\s+monitoring|waveform\s+capnography|capnography|EtCO2\s+monitoring|pulse\s+oximetry|peripheral\s+IV|central\s+line|arterial\s+line|IV\s+access|IV\s+insertion|IO\s+access|IO\s+insertion|(?:started|placed|established)\s+(?:a\s+|an\s+)?(?:\d{2}G\s+)?(?:IV\s+)?line|NG\s+tube|OG\s+tube|oxygen\s+(?:therapy|supply|support|administration)|supplemental\s+oxygen|nasal\s+cannula|non[-\s]?rebreather(?:\s+mask)?|bag[-\s]?valve[-\s]?mask|assisted\s+ventilations?|ventilated|bagged|BVM|OPA|NPA|oropharyngeal\s+airway|nasopharyngeal\s+airway|jaw\s+thrust|head[-\s]?tilt\s+chin[-\s]?lift|recovery\s+position|log\s+roll|finger\s+thoracostomy|chest\s+tube|needle\s+decompression|chest\s+seal|pelvic\s+binder|c[-\s]?spine(?:\s+immobilization)?|spinal\s+immobilization|backboard|blood\s+glucose\s+check|glucose\s+checked|blood\s+sugar\s+check|fingerstick|direct\s+pressure|bleeding\s+control|nebulizer(?:\s+treatment)?|airway\s+suction|suction(?:ing|ed)|tourniquet|cervical\s+collar|manual\s+compressions?|mechanical\s+compressions?|LUCAS|chest\s+compressions?|lung\s+sounds?\s+(?:checked|auscultated)|auscultat(?:ion|ed)|manual\s+BP|AED(?:\s+shock)?|CPR)\b/gi;
const OXYGEN_ACTION_PATTERN =
  /\b(?:administer(?:ed|ing)?|give|gave|given|start(?:ed|ing)?|provid(?:e|ed|ing)|suppl(?:y|ied|ying))\s+(?:the\s+)?(?:supplemental\s+)?(oxygen)\b/i;
const OXYGEN_FLOW_PATTERN =
  /(\d+(?:\.\d+)?)\s*(?:L\s*(?:\/\s*(?:min|minute)|per\s+minute)|LPM|lit(?:er|re)s?\s+(?:per\s+)?minute)\b/gi;
const OXYGEN_BARE_L_PATTERN = /(\d+(?:\.\d+)?)\s*L(?![\w/])/gi;
const OXYGEN_DIRECT_L_PATTERN = /\b(?:oxygen|o2)\s+(?:at\s+)?\d+(?:\.\d+)?\s*L(?![\w/])/i;

const findOxygenFlowRate = (text: string, allowBareLiters = false): string | undefined => {
  for (const m of execAll(OXYGEN_FLOW_PATTERN, text)) {
    if (m.index > 0 && isWordOrDotChar(text[m.index - 1])) {
      continue;
    }
    if (m[1]) {
      return m[1];
    }
  }
  if (allowBareLiters) {
    for (const m of execAll(OXYGEN_BARE_L_PATTERN, text)) {
      if (m.index > 0 && isWordOrDotChar(text[m.index - 1])) {
        continue;
      }
      if (m[1]) {
        return m[1];
      }
    }
  }
  return undefined;
};
const PROCEDURE_PERFORMED_PATTERN =
  /\b(?:administer(?:ed|ing)?|give|gave|given|received|performed|completed|done|carried\s+out|started|obtained|established|applied|placed|initiated|provided|supplied|inserted)\b/i;
const CONFIRMATION_PATTERN =
  /\b(?:confirm(?:ed|s|ing)|verif(?:y|ied|ies|ying)|validat(?:e|ed|es|ing))\b/i;
const RECORD_START_PATTERN =
  /\b(?:record|patient\s+record)\b.{0,40}\b(?:start(?:ed|ing)?|begin(?:ning|began)?)\b|\b(?:start(?:ed|ing)?|begin(?:ning|began)?)\b.{0,40}\b(?:record|patient\s+record)\b/i;

const OBSERVATION_PATTERN =
  /\b(?:(?:severe|mild|moderate|persistent|intermittent|ongoing)\s+)?(?:shortness\s+of\s+breath|difficulty\s+breathing|dyspnea|dyspnoea|chest\s+pain|abdominal\s+pain|back\s+pain|flank\s+pain|dizziness|weakness|nausea|vomiting|diarrhea|pain|fever|headache|diaphoresis|syncope|confusion|unresponsive|seizure|cough|wheezing|stridor|rash|hives|angioedema|edema|bleeding|hemorrhage|cyanosis|apnea|cardiac\s+arrest|palpitations|numbness)(?:(?:\s+(?:is|was)\s+(?:still\s+)?present)|(?:\s+still\s+present)|(?:\s+(?:is|was)\s+not\s+present))?\b/gi;

const ACTION_PATTERNS: Array<[RegExp, string]> = [
  [/\b(?:uncertain|possibly|maybe|probably|unsure|might|may\s+have|not\s+sure\s+(?:whether|if)|unable\s+to\s+confirm|unclear\s+(?:whether|if))\b/i, 'UNCERTAIN'],
  [/(?<!not\s)\b(?:withheld|withhold(?:ing)?|held|deferred)\b/i, 'WITHHELD'],
  [/\b(?:did\s+not|didn['’]t|was\s+not|wasn['’]t|were\s+not|weren['’]t|do\s+not|don['’]t)\s+(?:administer(?:ed)?|give|given|receive|perform(?:ed)?|start(?:ed)?|apply|applied|place|placed)\b|\bnot\s+(?:given|administered|performed|indicated|started)\b|\b(?:refused|declined|discontinued|stopped|cancell?ed|omitted|aborted|failed|unsuccessful|contraindicated)\b/i, 'NOT_ADMINISTERED'],
  [/\b(?:planned|plan(?:s|ning)?|to\s+be\s+(?:administered|given|performed)|will\s+(?:administer|give|perform))\b/i, 'PLANNED'],
  [/\b(?:administered|gave|given|received|performed|completed)\b/i, 'ADMINISTERED'],
];

const OVERRIDE_ADMINISTERED_PATTERN =
  /\b(?:then|subsequently|actually|later)\b[^,.;!?]{0,24}\b(?:administered|gave|given|received|performed)\b/i;

const UNIT_MAP: Record<string, string> = {
  'µg': 'mcg',
  ug: 'mcg',
  mcg: 'mcg',
  mg: 'mg',
  g: 'g',
  ml: 'mL',
  cc: 'mL',
  l: 'L',
  unit: 'units',
  units: 'units',
  iu: 'IU',
  meq: 'mEq',
  mmol: 'mmol',
  tab: 'tablets',
  tabs: 'tablets',
  tablet: 'tablets',
  tablets: 'tablets',
  puff: 'puffs',
  puffs: 'puffs',
  spray: 'sprays',
  sprays: 'sprays',
  drop: 'drops',
  drops: 'drops',
  patch: 'patch',
  patches: 'patches',
  'mg/kg': 'mg/kg',
  'mcg/kg': 'mcg/kg',
  'mcg/kg/min': 'mcg/kg/min',
  'mcg/min': 'mcg/min',
  'mg/hr': 'mg/hr',
  'ml/hr': 'mL/hr',
  'ml/kg': 'mL/kg',
  'units/hr': 'units/hr',
  'units/kg': 'units/kg',
  'gtt/min': 'gtt/min',
};

const normalizeUnit = (raw: string | undefined): string => {
  if (!raw) {
    return '';
  }
  return UNIT_MAP[raw.toLowerCase().replace(/\s+/g, '')] ?? raw;
};

const formatDoseString = (value: number | null, unit: string): string | null => {
  if (value === null || Number.isNaN(value)) {
    return null;
  }
  return unit ? `${value} ${unit}`.trim() : String(value);
};

const extractFrequency = (text: string): string | null => {
  const match = text.match(FREQUENCY_PATTERN);
  return match ? match[0].trim() : null;
};

const normalizeRoute = (route: string | undefined): string => {
  const key = route?.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!key) {
    return 'UNSPECIFIED';
  }
  if (/^(?:iv|ivpb|ivp|iv push|i\.v\.?|i v|intravenous(?:ly)?|intra venous)$/.test(key)) {
    return 'IV';
  }
  if (/^(?:po|p\.o\.?|p o|oral(?:ly)?|by mouth)$/.test(key)) {
    return 'PO';
  }
  if (/^(?:im|i\.m\.?|i m|intramuscular(?:ly)?|intra muscular)$/.test(key)) {
    return 'IM';
  }
  if (/^(?:io|i\.o\.?|intraosseous(?:ly)?)$/.test(key)) {
    return 'IO';
  }
  if (/^(?:sc|sq|sub-?q|sub q|s\.c\.?|subcutaneous(?:ly)?)$/.test(key)) {
    return 'SC';
  }
  if (/^(?:id|intradermal(?:ly)?)$/.test(key)) {
    return 'ID';
  }
  if (/^(?:i\.n\.?|intranasal(?:ly)?|in|nasal spray)$/.test(key)) {
    return 'IN';
  }
  if (/^(?:sl|s\.l\.?|s l|sublingual(?:ly)?|sub lingual|under the tongue)$/.test(key)) {
    return 'SL';
  }
  if (/^(?:via nebuli[sz]er|via neb|nebuli[sz]ed|nebuli[sz]er|neb)$/.test(key)) {
    return 'Nebulized';
  }
  if (/^(?:inhaled|inhaler|puffs?|mdi)$/.test(key)) {
    return 'Inhaled';
  }
  if (key === 'pr' || key === 'rectal' || key === 'rectally') {
    return 'PR';
  }
  if (key === 'topical' || key === 'topically') {
    return 'Topical';
  }
  if (key === 'buccal') {
    return 'Buccal';
  }
  if (key === 'transdermal') {
    return 'Transdermal';
  }
  if (key === 'ng') {
    return 'NG';
  }
  if (key === 'og') {
    return 'OG';
  }
  if (key === 'et' || key === 'ett') {
    return 'ETT';
  }
  return key.toUpperCase();
};

const getStatus = (text: string): string => {
  if (
    OVERRIDE_ADMINISTERED_PATTERN.test(text) &&
    !ACTION_PATTERNS[0][0].test(text)
  ) {
    return 'ADMINISTERED';
  }
  return ACTION_PATTERNS.find(([pattern]) => pattern.test(text))?.[1] ?? 'NEEDS_REVIEW';
};

const RELATIVE_TIME_RE =
  /\b(?:just\s+now|half\s+an\s+hour\s+ago|(\d{1,3})\s*(min(?:ute)?s?|hrs?|hours?)\s+ago)\b/i;

const formatClockHm = (date: Date): string => {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
};

const getTime = (text: string, referenceNow: Date = new Date()): string => {
  const abs = text.match(TIME_PATTERN)?.[0]?.trim();
  if (abs) {
    return abs;
  }
  const rel = text.match(RELATIVE_TIME_RE);
  if (rel) {
    const phrase = rel[0].trim();
    const resolved = new Date(referenceNow.getTime());
    if (/just\s+now/i.test(phrase)) {
      return `Just now (~${formatClockHm(resolved)})`;
    }
    if (/half\s+an\s+hour/i.test(phrase)) {
      resolved.setMinutes(resolved.getMinutes() - 30);
      return `${phrase} (~${formatClockHm(resolved)})`;
    }
    const amt = Number(rel[1]);
    const unit = (rel[2] || '').toLowerCase();
    if (Number.isFinite(amt) && amt >= 0 && amt <= 720) {
      if (unit.startsWith('h')) {
        resolved.setHours(resolved.getHours() - amt);
      } else {
        resolved.setMinutes(resolved.getMinutes() - amt);
      }
      return `${phrase} (~${formatClockHm(resolved)})`;
    }
    return phrase;
  }
  return 'Unspecified';
};

const extractReason = (text: string): string | null => {
  const m = text.match(/\b(?:due\s+to|because\s+of|for)\s+([^,.;!?]+)/i);
  if (!m) {
    return null;
  }
  const val = m[1].trim();
  if (/^\d+\s*(?:min|sec|hr|hour|day)/i.test(val)) {
    return null;
  }
  return val || null;
};

const sentenceMatchesOf = (transcript: string) =>
  Array.from(transcript.matchAll(/(?:[^.!?;\n]|\.(?=\d))+/g));

const extractPatient = (text: string, alerts: string[]): PatientInfo => {
  let age: number | null = null;
  let ageUnit: PatientInfo['age_unit'] = null;
  let sex: string | null = null;
  let weight: PatientInfo['weight'] = null;
  let name: string | null = null;
  let patientId: string | null = null;

  const ageUnitMatch = text.match(
    /\b(\d{1,3})\s*[-\s]?\s*(years?|yrs?|yo|y\/o|months?|mos?|days?|weeks?|wks?)(?:\s*[-\s]?old)?\b/i,
  );
  if (ageUnitMatch && ageUnitMatch[1] && ageUnitMatch[2]) {
    const val = Number(ageUnitMatch[1]);
    if (val >= 0 && val <= 125) {
      age = val;
      const u = ageUnitMatch[2].toLowerCase();
      ageUnit = u.startsWith('m')
        ? 'months'
        : u.startsWith('d')
        ? 'days'
        : u.startsWith('w')
        ? 'weeks'
        : 'years';
    }
  }
  if (age === null) {
    const ageLabel = text.match(/\bage(?:d)?\s*(?:is|of|:)?\s*(\d{1,3})\b/i);
    if (ageLabel) {
      const val = Number(ageLabel[1]);
      if (val >= 0 && val <= 125) {
        age = val;
        ageUnit = 'years';
      }
    }
  }
  if (age === null) {
    const compact = text.match(/\b(\d{1,3})([MF])\b/);
    if (compact) {
      const val = Number(compact[1]);
      if (val >= 0 && val <= 125) {
        age = val;
        ageUnit = 'years';
        sex = compact[2] === 'M' ? 'male' : 'female';
      }
    }
  }
  if (!sex) {
    const s = text.match(/\b(male|female|man|woman|boy|girl|gentleman|lady)\b/i);
    if (s) {
      const low = s[1].toLowerCase();
      sex = /^(?:male|man|boy|gentleman)$/.test(low) ? 'male' : 'female';
    }
  }

  const wt = text.match(
    /\b(?:weight|wt\.?)?\s*(?:is|of|:)?\s*(\d{1,3}(?:\.\d+)?)\s*(kg|kilograms?|lbs?|pounds?)\b/i,
  );
  if (wt && wt.index !== undefined) {
    const unitStart = wt.index + wt[0].lastIndexOf(wt[2]);
    if (text[unitStart - 1] !== '/') {
      const val = Number(wt[1]);
      const unit: 'kg' | 'lbs' = wt[2].toLowerCase().startsWith('k') ? 'kg' : 'lbs';
      if ((unit === 'kg' && val >= 0.3 && val <= 400) || (unit === 'lbs' && val >= 1 && val <= 900)) {
        weight = { value: val, unit };
      }
    }
  }

  const nm = text.match(/\b(?:patient\s+name|name)\s*(?:is|:)\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})/);
  if (nm) {
    name = nm[1].trim();
  }
  const pid = text.match(/\b(?:MRN|patient\s+ID|chart\s+ID)\s*(?:is|#|no\.?|:)?\s*([A-Za-z0-9-]{3,24})\b/i);
  if (pid) {
    patientId = pid[1].trim();
  }

  const hasAllergyAlert = alerts.some(a => a.toLowerCase().startsWith('allergy:'));
  const allergyStatus: PatientInfo['allergy_status'] = hasAllergyAlert
    ? 'REPORTED'
    : /\b(?:NKDA|NKA|no\s+known\s+(?:drug\s+|medication\s+)?allergies)\b/i.test(text)
    ? 'NKDA'
    : 'UNKNOWN';

  const dobMatch = text.match(/\b(?:DOB|date\s+of\s+birth)\s*[:=]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/i);
  const langMatch = text.match(/\b(?:language\s*[:=]\s*|speaks\s+)([A-Za-z]{3,20})\b/i);
  let pregnancyStatus: PatientInfo['pregnancy_status'] = null;
  if (/\b(?:not\s+pregnant|negative\s+pregnancy|non[-\s]?pregnant)\b/i.test(text)) {
    pregnancyStatus = 'not_pregnant';
  } else if (/\b(?:pregnant|gravida|\bG\d+P\d+\b|\d+\s+weeks?\s+gestation)\b/i.test(text)) {
    pregnancyStatus = 'pregnant';
  }

  return {
    name,
    patient_id: patientId,
    dob: dobMatch ? dobMatch[1] : null,
    age,
    age_unit: ageUnit,
    sex,
    weight,
    pregnancy_status: pregnancyStatus,
    language: langMatch ? langMatch[1] : null,
    allergy_status: allergyStatus,
  };
};

const extractIncident = (text: string): IncidentInfo => {
  const incMatch = text.match(/\b(?:CAD|incident|dispatch|run)\s*(?:#|number|id|no\.?)?\s*[:=]?\s*([A-Z0-9-]{3,24})\b/i);
  const locMatch = text.match(/\b(?:scene(?:\s+location)?|location)\s*[:=]\s*([^,.;!?\n]+)/i);
  const etaMatch = text.match(/\bETA\s*(?:is|of|:)?\s*(\d{1,3}\s*(?:min(?:ute)?s?|hrs?|hours?)|[01]?\d:[0-5]\d(?:\s*(?:AM|PM))?)\b/i);
  let priority: IncidentInfo['transport_priority'] = null;
  if (/\b(?:lights\s+and\s+sirens|code\s*3|priority\s*1|emergent\s+transport)\b/i.test(text)) {
    priority = 'EMERGENT';
  } else if (/\b(?:code\s*2|priority\s*[23]|non[-\s]?emergent|routine\s+transport)\b/i.test(text)) {
    priority = 'NON_EMERGENT';
  }
  return {
    incident_id: incMatch ? incMatch[1].trim() : null,
    location: locMatch ? locMatch[1].trim().replace(/^[ ,]+|[ ,]+$/g, '') : null,
    eta: etaMatch ? etaMatch[1].trim() : null,
    transport_priority: priority,
  };
};

const ALLERGY_CLASS_MAP: Array<{ allergyKeywords: string[]; drugs: string[] }> = [
  {
    allergyKeywords: ['penicillin', 'penicillins', 'beta-lactam', 'beta lactam', 'amox'],
    drugs: ['amoxicillin', 'ampicillin', 'piperacillin', 'penicillin', 'augmentin'],
  },
  {
    allergyKeywords: ['nsaid', 'nsaids', 'nonsteroidal', 'anti-inflammatory'],
    drugs: ['ibuprofen', 'aspirin', 'diclofenac', 'ketorolac', 'mefenamic acid', 'naproxen'],
  },
  {
    allergyKeywords: ['salicylate', 'salicylates'],
    drugs: ['aspirin'],
  },
  {
    allergyKeywords: ['opioid', 'opioids', 'opiate', 'opiates', 'narcotic'],
    drugs: ['morphine', 'fentanyl', 'hydromorphone', 'codeine', 'tramadol', 'sufentanil', 'alfentanil'],
  },
  {
    allergyKeywords: ['cephalosporin', 'cephalosporins'],
    drugs: ['ceftriaxone', 'cefepime', 'cefazolin'],
  },
  {
    allergyKeywords: ['sulfa', 'sulfonamide', 'sulfonamides'],
    drugs: ['furosemide', 'sulfamethoxazole'],
  },
];

const checkAllergyDrugConflict = (allergenRaw: string, medRaw: string): boolean => {
  const algName = allergenRaw.toLowerCase();
  const medName = medRaw.toLowerCase();
  if (!algName || !medName) {
    return false;
  }
  if (algName === medName || algName.includes(medName) || medName.includes(algName)) {
    return true;
  }
  for (const group of ALLERGY_CLASS_MAP) {
    const algHits = group.allergyKeywords.some(k => algName.includes(k));
    const medHits = group.drugs.some(d => medName.includes(d));
    if (algHits && medHits) {
      return true;
    }
  }
  return false;
};

const extractStructuredAllergies = (
  alerts: string[],
  entry: NoteEntry[],
): { structured: StructuredAllergy[]; conflicts: AllergyConflict[] } => {
  const structured: StructuredAllergy[] = [];
  for (const alert of alerts) {
    if (!alert.toLowerCase().startsWith('allergy:')) {
      continue;
    }
    const raw = alert.slice(alert.indexOf(':') + 1).trim();
    const rxMatch = raw.match(/\(([^)]+)\)|\b(?:causes?|reaction[:\s]+)\s*([^,;]+)/i);
    const reaction = rxMatch ? (rxMatch[1] || rxMatch[2]).trim() : null;
    const allergen = raw
      .split(/\(|causes?|reaction/i)[0]
      .trim()
      .replace(/^[ ,]+|[ ,]+$/g, '');
    const severity: StructuredAllergy['severity'] = /\b(?:anaphyla|severe|airway|angioedema)\b/i.test(raw)
      ? 'SEVERE'
      : /\b(?:hives|rash|urticaria|moderate)\b/i.test(raw)
      ? 'MODERATE'
      : 'UNKNOWN';
    if (allergen) {
      structured.push({ allergen, reaction, severity });
    }
  }
  const conflicts: AllergyConflict[] = [];
  for (const e of entry) {
    if (e.resource !== 'MedicationAdministration') {
      continue;
    }
    if (e.status === 'NOT_ADMINISTERED' || e.status === 'WITHHELD') {
      continue;
    }
    for (const alg of structured) {
      if (checkAllergyDrugConflict(alg.allergen, e.drug)) {
        const dup = conflicts.some(
          c => c.medication.toLowerCase() === e.drug.toLowerCase() && c.allergen.toLowerCase() === alg.allergen.toLowerCase(),
        );
        if (!dup) {
          conflicts.push({ medication: e.drug, allergen: alg.allergen, severity: alg.severity });
        }
      }
    }
  }
  return { structured, conflicts };
};

const ORDINAL_ATTEMPT_MAP: Record<string, number> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
};
const PROC_PAST_HISTORY_RE =
  /\b(?:history\s+of|prior|previous|pmh\b|last\s+(?:week|month|year))\s*(?:(?!\b(?:and|but|then|however)\b)[^,.;!?]){0,24}$/i;
const ALLERGY_OR_HISTORY_PREFIX_RE =
  /\b(?:allergic\s+to|allergy\s*(?:to|:)|history\s+of|pmh\b|home\s+med(?:ication)?s?[:\s]|daily\s+med(?:ication)?s?[:\s]|known\s+(?:diabetic|hypertensive)\s+on|takes|regularly\s+takes)\s*(?:(?!\b(?:and|but|then|however)\b)[^,.;!?])*$/i;

const extractProcedureDetailsText = (sentence: string): string | null => {
  const parts: string[] = [];
  const gauge = sentence.match(/\b(\d{2}\s*(?:G|gauge))\b/i);
  if (gauge) {
    parts.push(gauge[1].replace(/\s+/g, '').toUpperCase().replace('GAUGE', 'G'));
  }
  const site = sentence.match(/\b((?:left|right|bilateral)\s+(?:A\s+C|AC|antecubital|EJ|IJ|external\s+jugular|internal\s+jugular|hand|forearm|wrist|tibia|humerus|chest|arm|leg))\b/i);
  if (site) {
    parts.push(site[1].replace(/\bA\s+C\b/i, 'AC'));
  }
  const attempts = sentence.match(/\b(\d+)\s+attempts?\b/i);
  if (attempts) {
    parts.push(`${attempts[1]} attempt${attempts[1] === '1' ? '' : 's'}`);
  } else {
    const ordAttempt = sentence.match(/\b(first|second|third|fourth|fifth)\s+attempt\b/i);
    if (ordAttempt) {
      const count = ORDINAL_ATTEMPT_MAP[ordAttempt[1].toLowerCase()];
      parts.push(`${count} attempt${count === 1 ? '' : 's'}`);
    }
  }
  const shock = sentence.match(/\b(\d{2,3})\s*(?:J|joules?)\b/i);
  if (shock) {
    parts.push(`${shock[1]} J`);
  }
  const ettSize = sentence.match(/\b(\d(?:\.\d)?)\s*(?:mm\s*)?(?:cuffed\s+)?(?:ETT|ET\s+tube|tube)\b/i);
  if (ettSize) {
    parts.push(`ETT ${ettSize[1]} mm`);
  }
  const ettDepth = sentence.match(/\b(?:depth|at\s+the\s+lip)\s*(?:of|:)?\s*(\d{2})\s*(?:cm)?\b/i);
  if (ettDepth) {
    parts.push(`Depth ${ettDepth[1]} cm`);
  }
  if (/\bROSC\b/i.test(sentence)) {
    parts.push(/\bno\s+ROSC\b/i.test(sentence) ? 'No ROSC' : 'ROSC');
  }
  const tq = sentence.match(/\btourniquet\s+(?:time\s*[:=]?\s*|applied\s+(?:at\s+)?)([01]?\d:[0-5]\d(?:\s*(?:AM|PM))?|\d{4}\s*hrs?)\b/i);
  if (tq) {
    parts.push(`TQ time: ${tq[1]}`);
  }
  const bolus = sentence.match(/\b(\d{2,4})\s*(?:mL|ml)\s+bolus\b/i);
  if (bolus) {
    parts.push(`${bolus[1]} mL bolus`);
  }
  return parts.length > 0 ? parts.join(', ') : null;
};

const buildHandoverSummary = (
  text: string,
  entry: NoteEntry[],
  observations: ObservationEntry[],
  vitals: VitalEntry[],
  alerts: string[],
  historicalContext: string[],
): HandoverSummary => {
  const lpo = text.match(/\b(?:last\s+(?:oral\s+intake|meal|ate|drank)|LPO)\s*(?:is|was|at|:)?\s*([^.;!?\n]+)/i);
  const eventsLead = text.match(/\b(?:events?\s+leading(?:\s+up)?|mechanism(?:\s+of\s+injury)?|MOI)\s*(?:is|was|:)?\s*([^.;!?\n]+)/i);
  const meds = entry
    .filter(e => e.resource === 'MedicationAdministration')
    .map(e => (e.resource === 'MedicationAdministration' ? e.drug : ''));
  const procs = entry
    .filter(e => e.resource === 'Procedure')
    .map(e => (e.resource === 'Procedure' ? e.name : ''));
  const presentObs = observations.filter(o => o.status === 'PRESENT').map(o => o.observation);
  const vitalStrs = vitals.map(v => `${v.label} ${v.value} ${v.unit}`.trim());
  const mechanism = eventsLead ? eventsLead[1].trim().replace(/^[ ,]+|[ ,]+$/g, '') : null;

  return {
    SAMPLE: {
      symptoms: presentObs,
      allergies: alerts,
      medications: meds,
      past_history: historicalContext,
      last_oral_intake: lpo ? lpo[1].trim().replace(/^[ ,]+|[ ,]+$/g, '') : null,
      events_leading_up: mechanism,
    },
    MIST: {
      mechanism,
      injuries_or_illness: presentObs,
      signs_vitals: vitalStrs,
      treatments: [...meds, ...procs],
    },
  };
};

const extractVitals = (transcript: string): VitalEntry[] => {
  const found: Array<{ pos: number; entry: VitalEntry }> = [];
  for (const bp of transcript.matchAll(/\b(?:B\/?P|blood\s+pressure)\s*(?:is|of|:)?\s*(\d{2,3})\s*(?:\/|over)\s*(\d{2,3})\b/gi)) {
    const sys = Number(bp[1]);
    const dia = Number(bp[2]);
    if (sys >= 30 && sys <= 300 && dia >= 20 && dia <= 200 && sys > dia) {
      const severity: VitalEntry['severity'] =
        sys >= 180 || dia >= 120 || sys < 80
          ? 'CRIT'
          : sys >= 140 || dia >= 90
          ? 'HIGH'
          : sys <= 90 || dia <= 60
          ? 'LOW'
          : 'NORMAL';
      found.push({
        pos: bp.index ?? 0,
        entry: {
          label: 'BP',
          value: `${sys}/${dia}`,
          unit: 'mmHg',
          abnormal: severity !== 'NORMAL',
          severity,
        },
      });
    }
  }
  const rules: Array<{ label: string; unit: string; re: RegExp; valid: (v: number) => boolean; classify: (v: number) => NonNullable<VitalEntry['severity']> }> = [
    { label: 'HR', unit: 'bpm', re: /\b(?:HR|heart\s*rate|pulse)\s*(?:is|of|:)?\s*(\d{2,3})\b/gi, valid: v => v >= 20 && v <= 300, classify: v => v >= 140 || v < 40 ? 'CRIT' : v >= 100 ? 'HIGH' : v <= 50 ? 'LOW' : 'NORMAL' },
    { label: 'SpO2', unit: '%', re: /\b(?:SpO2|sp02|oxygen\s+saturation|O2\s+sats?|sats?)\s*(?:is|of|:)?\s*(\d{2,3})\s*%?/gi, valid: v => v >= 30 && v <= 100, classify: v => v < 90 ? 'CRIT' : v < 94 ? 'LOW' : 'NORMAL' },
    { label: 'RR', unit: '/min', re: /\b(?:RR|respiratory\s+rate|respirations)\s*(?:is|of|:)?\s*(\d{1,2})\b/gi, valid: v => v >= 4 && v <= 80, classify: v => v >= 30 || v <= 8 ? 'CRIT' : v >= 22 ? 'HIGH' : v <= 10 ? 'LOW' : 'NORMAL' },
    { label: 'GCS', unit: '/15', re: /\b(?:GCS|Glasgow(?:\s+Coma\s+Scale)?)\s*(?:is|of|:)?\s*(\d{1,2})\b/gi, valid: v => v >= 3 && v <= 15, classify: v => v <= 8 ? 'CRIT' : v < 15 ? 'LOW' : 'NORMAL' },
    { label: 'EtCO2', unit: 'mmHg', re: /\b(?:EtCO2|end[-\s]?tidal\s+CO2)\s*(?:is|of|:)?\s*(\d{1,3})\b/gi, valid: v => v >= 5 && v <= 120, classify: v => v > 55 || v < 25 ? 'CRIT' : v > 45 ? 'HIGH' : v < 35 ? 'LOW' : 'NORMAL' },
  ];
  for (const r of rules) {
    for (const m of transcript.matchAll(r.re)) {
      const val = Number(m[1]);
      if (r.valid(val)) {
        const severity = r.classify(val);
        found.push({
          pos: m.index ?? 0,
          entry: { label: r.label, value: String(val), unit: r.unit, abnormal: severity !== 'NORMAL', severity },
        });
      }
    }
  }
  for (const m of transcript.matchAll(/\b(?:temp(?:erature)?|T)\s*(?:is|of|:)?\s*(\d{2,3}(?:\.\d+)?)\s*(?:°|deg(?:rees?)?)?\s*([CF])\b/gi)) {
    const val = Number(m[1]);
    const scale = m[2].toUpperCase();
    if ((scale === 'C' && val >= 25 && val <= 45) || (scale === 'F' && val >= 77 && val <= 113)) {
      const cVal = scale === 'C' ? val : (val - 32) * (5 / 9);
      const severity: VitalEntry['severity'] =
        cVal >= 40 || cVal < 35 ? 'CRIT' : cVal >= 38 ? 'HIGH' : cVal < 36 ? 'LOW' : 'NORMAL';
      found.push({
        pos: m.index ?? 0,
        entry: {
          label: 'Temp',
          value: String(val),
          unit: `°${scale}`,
          abnormal: severity !== 'NORMAL',
          severity,
        },
      });
    }
  }
  for (const m of transcript.matchAll(/\b(?:BG|BGL|CBG|blood\s+glucose|glucose|sugar)\s*(?:is|of|:)?\s*(\d{1,3}(?:\.\d+)?)\s*(mmol\/L|mmol|mg\/dL|mg\/dl)?\b/gi)) {
    const val = Number(m[1]);
    const rawUnit = (m[2] || '').toLowerCase();
    const isMmol = rawUnit.startsWith('mmol') || (m[1].includes('.') && val < 40 && !rawUnit);
    if (isMmol ? val >= 0.5 && val <= 55 : val >= 10 && val <= 1000) {
      const severity: VitalEntry['severity'] = isMmol
        ? val < 3.0 || val > 22.0 ? 'CRIT' : val < 3.9 ? 'LOW' : val > 11.1 ? 'HIGH' : 'NORMAL'
        : val < 54 || val > 400 ? 'CRIT' : val < 70 ? 'LOW' : val > 200 ? 'HIGH' : 'NORMAL';
      found.push({
        pos: m.index ?? 0,
        entry: {
          label: 'Glucose',
          value: String(val),
          unit: isMmol ? 'mmol/L' : 'mg/dL',
          abnormal: severity !== 'NORMAL',
          severity,
        },
      });
    }
  }
  for (const m of transcript.matchAll(/\bpain(?:\s+score|\s+level)?\s*(?:is|of|:)?\s*(\d{1,2})\s*(?:\/|out\s+of)\s*10\b/gi)) {
    const score = Number(m[1]);
    if (score >= 0 && score <= 10) {
      const severity: VitalEntry['severity'] = score >= 9 ? 'CRIT' : score >= 7 ? 'HIGH' : 'NORMAL';
      found.push({
        pos: m.index ?? 0,
        entry: { label: 'Pain', value: `${score}/10`, unit: 'NRS', abnormal: severity !== 'NORMAL', severity },
      });
    }
  }
  return found.sort((a, b) => a.pos - b.pos).map(x => x.entry);
};

const extractAlerts = (transcript: string): string[] => {
  const alerts: string[] = [];
  const negRe = /\b(?:no\s+known(?:\s+drug)?|no|not|den(?:y|ies|ied)|negative(?:\s+for)?|without|full\s+code)\s*$/i;
  for (const m of transcript.matchAll(/\b(?:allergic\s+to|allerg(?:y|ies)\s*(?:to|:))\s*([^,.;!?\n]+)/gi)) {
    const prefix = transcript.slice(Math.max(0, (m.index ?? 0) - 28), m.index ?? 0);
    if (negRe.test(prefix)) {
      continue;
    }
    const item = m[1].trim().replace(/^[ ,]+|[ ,]+$/g, '');
    if (item && !alerts.includes(`Allergy: ${item}`)) {
      alerts.push(`Allergy: ${item}`);
    }
  }
  const stoplist = new Set([
    'no', 'known', 'drug', 'medication', 'food', 'severe', 'mild', 'moderate',
    'possible', 'suspected', 'confirmed', 'reported', 'active', 'history', 'prior',
  ]);
  for (const m of transcript.matchAll(/\b([A-Za-z][A-Za-z0-9-]{2,24})\s+allergy\b/gi)) {
    const prefix = transcript.slice(Math.max(0, (m.index ?? 0) - 28), m.index ?? 0);
    const item = m[1].trim();
    if (stoplist.has(item.toLowerCase()) || negRe.test(prefix)) {
      continue;
    }
    const label = `Allergy: ${item}`;
    if (!alerts.includes(label)) {
      alerts.push(label);
    }
  }
  for (const m of transcript.matchAll(/\b(anaphylaxis|DNR|DNI|do\s+not\s+resuscitate|latex\s+allergy)\b/gi)) {
    const prefix = transcript.slice(Math.max(0, (m.index ?? 0) - 28), m.index ?? 0);
    if (/\b(?:no|not|den(?:y|ies|ied)|negative\s+for|without|rules?\s+out|ruled\s+out|full\s+code)\b[^,.;!?]{0,16}$/i.test(prefix)) {
      continue;
    }
    const flag = m[0].trim();
    if (!alerts.includes(flag)) {
      alerts.push(flag);
    }
  }
  return alerts;
};

const extractHistoricalContext = (transcript: string): string[] => {
  const items: string[] = [];
  const stopRe = /\b(?:given|administered|gave|allergic|allergy|started|performed|bp|hr|spo2|rr|gcs|temp)\b/i;
  const pushClean = (val: string) => {
    const cleaned = val.trim().replace(/^[ ,]+|[ ,]+$/g, '');
    if (cleaned && !items.some(existing => existing.toLowerCase() === cleaned.toLowerCase())) {
      items.push(cleaned);
    }
  };
  for (const m of transcript.matchAll(/\b(?:past\s+medical\s+history\s*(?:of|:)?|history\s+of|PMH\s*:?|home\s+med(?:ication)?s?\s*:?|daily\s+med(?:ication)?s?\s*:?|regularly\s+takes|takes|known\s+(?:case\s+of|diabetic|hypertensive|asthmatic|cardiac))\s*([^.;!?\n]*)/gi)) {
    const prefix = transcript.slice(Math.max(0, (m.index ?? 0) - 28), m.index ?? 0);
    if (/\b(?:no|not|den(?:y|ies|ied)|negative\s+for|without)\s*$/i.test(prefix)) {
      continue;
    }
    const lead = m[0].trim();
    const raw = (m[1] || '').trim();
    if (/^takes/i.test(lead) && /^\d+\s*(?:min|sec|hr|hour|day)|^(?:effect|place|care|time)\b/i.test(raw)) {
      continue;
    }
    if (/^known\s+diabetic/i.test(lead)) {
      pushClean('Diabetes');
      const onMed = raw.match(/^\s*on\s+([^,.;!?\n]+)/i);
      if (onMed && !stopRe.test(onMed[1])) {
        pushClean(`Home med: ${onMed[1].trim()}`);
      }
      continue;
    }
    if (/^known\s+hypertensive/i.test(lead)) {
      pushClean('Hypertension');
      const onMed = raw.match(/^\s*on\s+([^,.;!?\n]+)/i);
      if (onMed && !stopRe.test(onMed[1])) {
        pushClean(`Home med: ${onMed[1].trim()}`);
      }
      continue;
    }
    if (/^known\s+asthmatic/i.test(lead)) {
      pushClean('Asthma');
      continue;
    }
    if (/^known\s+cardiac/i.test(lead)) {
      pushClean('Cardiac history');
      continue;
    }
    for (const part of raw.split(/,\s*|\band\b\s+/i)) {
      const cleaned = part.trim().replace(/^[ ,]+|[ ,]+$/g, '');
      if (!cleaned || stopRe.test(cleaned)) {
        break;
      }
      pushClean(cleaned);
    }
  }
  return items;
};

const SPOKEN_ONES: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
};
const SPOKEN_TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

const normalizeSpokenDoseText = (text: string): string => {
  const tensKeys = Object.keys(SPOKEN_TENS).join('|');
  const onesKeys = Object.keys(SPOKEN_ONES).join('|');
  const digitKeys = Object.entries(SPOKEN_ONES).filter(([, v]) => v >= 1 && v <= 9).map(([k]) => k).join('|');
  return text
    .replace(/\bI\.V\.?(?=\s|$|[,.;!?])/gi, 'IV')
    .replace(/\bP\.O\.?(?=\s|$|[,.;!?])/gi, 'PO')
    .replace(/\bI\.M\.?(?=\s|$|[,.;!?])/gi, 'IM')
    .replace(/\bS\.L\.?(?=\s|$|[,.;!?])/gi, 'SL')
    .replace(/\bS\.C\.?(?=\s|$|[,.;!?])/gi, 'SC')
    .replace(/\bI\.O\.?(?=\s|$|[,.;!?])/gi, 'IO')
    .replace(/\bI\.N\.?(?=\s|$|[,.;!?])/gi, 'IN')
    .replace(/\bcall\s+pole\b|\bcal\s+pol\b/gi, 'Calpol')
    .replace(/\beco\s+sprin\b/gi, 'Ecosprin')
    .replace(/\bcombi\s+flam\b/gi, 'Combiflam')
    .replace(/\bduo\s+lin\b/gi, 'Duolin')
    .replace(/\bpan\s+d\b/gi, 'Pan-D')
    .replace(/\bnitro\s+stat\b/gi, 'Nitrostat')
    .replace(/\bdolo[-]?650\b/gi, 'Dolo 650')
    .replace(/\bcalpol[-]?650\b/gi, 'Calpol 650')
    .replace(/\bcalpol[-]?500\b/gi, 'Calpol 500')
    .replace(new RegExp(`\\b(${tensKeys})[-\\s]+(${digitKeys})\\b`, 'gi'), (_, t, o) =>
      String(SPOKEN_TENS[t.toLowerCase()] + SPOKEN_ONES[o.toLowerCase()]),
    )
    .replace(new RegExp(`\\b(${digitKeys})\\s+hundred(?:\\s+and)?\\s+([1-9][0-9]?)\\b`, 'gi'), (_, h, rest) =>
      String(SPOKEN_ONES[h.toLowerCase()] * 100 + Number(rest)),
    )
    .replace(new RegExp(`\\b(${digitKeys})\\s+hundred\\b`, 'gi'), (_, h) =>
      String(SPOKEN_ONES[h.toLowerCase()] * 100),
    )
    .replace(
      /\b(calpol|dolo|crocin|tylenol|panadol|ecosprin|disprin|augmentin|brufen|advil|motrin|voveran|sorbitrate|clopitab|plavix|pan|pantocid|lasix|zofran|emeset)\s+(one|two|three|four|five|six|seven|eight|nine)\s+(2[0-9]|3[0-9]|4[0-9]|5[0-9]|6[0-9]|7[0-9]|8[0-9]|9[0-9]|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/gi,
      (_, brand, h, tail) => {
        const hv = SPOKEN_ONES[h.toLowerCase()] * 100;
        const tl = tail.toLowerCase();
        const tv = /^\d+$/.test(tl) ? Number(tl) : (SPOKEN_TENS[tl] ?? SPOKEN_ONES[tl] ?? 0);
        return `${brand} ${hv + tv}`;
      },
    )
    .replace(new RegExp(`\\b(\\d+|${onesKeys})\\s+point\\s+(\\d+|${onesKeys})\\b`, 'gi'), (_, a, b) => {
      const av = SPOKEN_ONES[a.toLowerCase()] ?? Number(a);
      const bv = SPOKEN_ONES[b.toLowerCase()] ?? Number(b);
      return `${av}.${bv}`;
    })
    .replace(new RegExp(`(?<!\\w)point\\s+(\\d+|${onesKeys})\\b`, 'gi'), (_, a) => {
      const av = SPOKEN_ONES[a.toLowerCase()] ?? Number(a);
      return `0.${av}`;
    })
    .replace(new RegExp(`\\b(${onesKeys}|${tensKeys})\\s+(milligrams?|micrograms?|millilit(?:er|re)s?|lit(?:er|re)s?|mg|mcg|mL|ml|units?|joules?|gauge)\\b`, 'gi'), (_, n, u) =>
      `${SPOKEN_ONES[n.toLowerCase()] ?? SPOKEN_TENS[n.toLowerCase()]} ${u}`,
    )
    .replace(/\bmicrograms?\s+(?:per\s+|\/\s*)kilograms?\s+(?:per\s+|\/\s*)minute\b/gi, 'mcg/kg/min')
    .replace(/\bmilligrams?\s+(?:per\s+|\/\s*)kilograms?\b/gi, 'mg/kg')
    .replace(/\bmicrograms?\s+(?:per\s+|\/\s*)kilograms?\b/gi, 'mcg/kg')
    .replace(/\bmicrograms?\s+(?:per\s+|\/\s*)minute\b/gi, 'mcg/min')
    .replace(/\bmilligrams?\b/gi, 'mg')
    .replace(/\bmicrograms?\b/gi, 'mcg')
    .replace(/\bgrams?\b/gi, 'g')
    .replace(/\bmillilit(?:er|re)s?\b/gi, 'mL')
    .replace(/\blit(?:er|re)s?\s+(?:per\s+|\/\s*)minute\b/gi, 'L/min')
    .replace(/\blit(?:er|re)s?\b/gi, 'L');
};

type MedicationMatch = {
  name: string;
  spoken: string;
  start: number;
  end: number;
  fuzzyRecovered?: boolean;
};

const medicationMatches = (
  text: string,
  procSpans: Array<{ start: number; end: number }> = [],
): MedicationMatch[] => {
  const raw: MedicationMatch[] = [];
  const overlapsProc = (s: number, e: number) =>
    procSpans.some(p => s < p.end && e > p.start);
  const overlapsAny = (s: number, e: number) =>
    raw.some(k => s < k.end && e > k.start);

  for (const rule of ALL_MEDICATION_RULES) {
    rule.pattern.lastIndex = 0;
    for (const match of text.matchAll(rule.pattern)) {
      if (match.index === undefined) {
        continue;
      }
      const spoken = match[0];
      const brandEntry = SINGLE_BRAND_MAP.get(spoken.toLowerCase());
      if (brandEntry?.require_strength_or_cue) {
        const after = text.slice(match.index + spoken.length, match.index + spoken.length + 18).split(/[.!?;,]/)[0] ?? '';
        const beforeParts = text.slice(Math.max(0, match.index - 24), match.index).split(/[.!?;,]/);
        const before = beforeParts[beforeParts.length - 1] ?? '';
        const hasStrength = /^[-\s]?\d{1,4}\b/.test(after);
        const hasCue = /\b(?:mg|mcg|mL|IV|PO|tab|tablet|given|gave|administered)\b/i.test(`${before} ${after}`);
        if (!hasStrength && !hasCue) {
          continue;
        }
      }
      raw.push({
        name: rule.normalizedName,
        spoken,
        start: match.index,
        end: match.index + spoken.length,
      });
    }
  }

  JOINED_BRAND_PATTERN.lastIndex = 0;
  for (const jm of text.matchAll(JOINED_BRAND_PATTERN)) {
    if (jm.index === undefined) continue;
    const brandRaw = jm[1];
    const start = jm.index;
    const end = start + brandRaw.length;
    const low = brandRaw.toLowerCase();
    const mapped = SINGLE_BRAND_MAP.get(low)?.generic ?? (COMBO_BRAND_MAP.has(low) ? low : low);
    raw.push({ name: mapped, spoken: brandRaw, start, end });
  }

  // Keep longest exact match per span before running recovery/fallbacks.
  raw.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const kept: MedicationMatch[] = [];
  for (const cand of raw) {
    if (!kept.some(k => cand.start < k.end && cand.end > k.start)) {
      kept.push(cand);
    }
  }
  const hasKeptOverlap = (s: number, e: number) =>
    kept.some(k => s < k.end && e > k.start);

  // ASR typo/phonetic recovery inside extraction (always flagged for review).
  const wordTokens = Array.from(text.matchAll(/[A-Za-z][A-Za-z-]*/g));
  for (const tok of wordTokens) {
    const start = tok.index ?? 0;
    const end = start + tok[0].length;
    if (tok[0].length < 5 || overlapsProc(start, end) || hasKeptOverlap(start, end)) {
      continue;
    }
    const recovered = recoverMedicationTerm(tok[0]);
    if (recovered && !recovered.ambiguous) {
      const slot = text.slice(Math.max(0, start - 28), Math.min(text.length, end + 28));
      if (CLINICAL_SLOT_PATTERN.test(slot)) {
        kept.push({ name: recovered.canonical, spoken: tok[0], start, end, fuzzyRecovered: true });
      }
    }
  }

  // INN pharmaceutical stem fallback paired with clinical dose/route/action context.
  DRUG_SUFFIX_PATTERN.lastIndex = 0;
  for (const m of text.matchAll(DRUG_SUFFIX_PATTERN)) {
    const word = m[1];
    const start = m.index ?? 0;
    const end = start + word.length;
    if (FALLBACK_STOPLIST.has(word.toLowerCase()) || overlapsProc(start, end) || hasKeptOverlap(start, end)) {
      continue;
    }
    const slot = text.slice(Math.max(0, start - 28), Math.min(text.length, end + 28));
    if (CLINICAL_SLOT_PATTERN.test(slot)) {
      kept.push({ name: word, spoken: word, start, end, fuzzyRecovered: true });
    }
  }

  // Action-verb fallback (supports pre-nominal doses like "administered 4 mg of <drug>").
  MED_ACTION_PATTERN.lastIndex = 0;
  for (const action of text.matchAll(MED_ACTION_PATTERN)) {
    const actionEnd = (action.index ?? 0) + action[0].length;
    const tail = text.slice(actionEnd);
    const m = tail.match(
      /^\s*(?:the\s+)?(?:(?:\d+(?:\.\d+)?|\.\d+)\s*(?:mg|mcg|mL|ml|g|units?|tablets?|tabs?)\s+(?:of\s+)?)?([A-Za-z][A-Za-z-]*)/i,
    );
    if (!m) {
      continue;
    }
    const word = m[1];
    const start = actionEnd + m[0].lastIndexOf(word);
    const end = start + word.length;
    if (FALLBACK_STOPLIST.has(word.toLowerCase()) || overlapsProc(start, end) || hasKeptOverlap(start, end) || overlapsAny(start, end)) {
      continue;
    }
    // Require a trailing dose/route cue or "of" preposition to limit false positives.
    const trail = text.slice(end, Math.min(text.length, end + 24));
    if (word.length >= 4 && (findDoseMatches(trail).length > 0 || findRouteMatches(trail).length > 0 || /^\s+of\b/i.test(text.slice(Math.max(0, start - 4), start)))) {
      kept.push({ name: word, spoken: word, start, end, fuzzyRecovered: true });
    }
  }

  return kept.sort((left, right) => left.start - right.start);
};

const medicationEvents = (
  transcript: string,
): Array<{ position: number; entry: NoteEntry }> => {
  const normalized = normalizeSpokenDoseText(transcript);
  const entries: Array<{ position: number; entry: NoteEntry }> = [];
  for (const sentenceMatch of sentenceMatchesOf(normalized)) {
    const sentenceStart = sentenceMatch.index ?? 0;
    const sentence = sentenceMatch[0];
    const procSpans: Array<{ start: number; end: number }> = [];
    PROCEDURE_PATTERN.lastIndex = 0;
    for (const pm of sentence.matchAll(PROCEDURE_PATTERN)) {
      procSpans.push({ start: pm.index ?? 0, end: (pm.index ?? 0) + pm[0].length });
    }
    const matches = medicationMatches(sentence, procSpans);
    const sentenceTime = RECORD_START_PATTERN.test(sentence) ? 'Unspecified' : getTime(sentence);

    // Pre-nominal dose-owner matching ("Gave 4 mg morphine and 500 mg paracetamol").
    const allDoses = findDoseMatches(sentence);
    const ownedDose = new Map<number, (typeof allDoses)[number]>();
    const assignedDoseIdx = new Set<number>();
    for (let i = 0; i < matches.length; i += 1) {
      const prevEnd = i > 0 ? matches[i - 1].end : 0;
      const medStart = matches[i].start;
      for (let d = allDoses.length - 1; d >= 0; d -= 1) {
        if (assignedDoseIdx.has(d)) continue;
        if (allDoses[d].start >= prevEnd && allDoses[d].end <= medStart) {
          const gap = sentence.slice(allDoses[d].end, medStart);
          if (/^\s*(?:of\s+)?$/i.test(gap)) {
            ownedDose.set(i, allDoses[d]);
            assignedDoseIdx.add(d);
            break;
          }
        }
      }
    }

    for (let index = 0; index < matches.length; index += 1) {
      const medication = matches[index];
      const medBoundaryRe = /;|,(?!\d)|\b(?:and|but|then)\b/gi;
      let zoneStart = 0;
      if (index > 0) {
        const prevEnd = matches[index - 1].end;
        const gap = sentence.slice(prevEnd, medication.start);
        const delims = Array.from(gap.matchAll(medBoundaryRe));
        zoneStart =
          delims.length > 0
            ? prevEnd + (delims[delims.length - 1].index ?? 0) + delims[delims.length - 1][0].length
            : Math.floor((prevEnd + medication.start) / 2);
      }
      let zoneEnd = sentence.length;
      if (index + 1 < matches.length) {
        const nextStart = matches[index + 1].start;
        const gap = sentence.slice(medication.end, nextStart);
        medBoundaryRe.lastIndex = 0;
        const firstDelim = medBoundaryRe.exec(gap);
        zoneEnd = firstDelim
          ? medication.end + firstDelim.index
          : Math.floor((medication.end + nextStart) / 2);
      }
      const zone = sentence.slice(zoneStart, zoneEnd);
      const prefix = sentence.slice(Math.max(0, medication.start - 64), medication.start);
      const suffix = sentence.slice(medication.end, Math.min(sentence.length, medication.end + 16));
      if (
        ALLERGY_OR_HISTORY_PREFIX_RE.test(prefix) ||
        /^\s+allergy\b/i.test(suffix)
      ) {
        continue;
      }

      const preNominal = ownedDose.get(index);
      const doseMatches = findDoseMatches(zone);
      const bareStrength = findBareStrengthMatches(zone).find(strength =>
        !doseMatches.some(d => strength.start >= d.start && strength.start < d.end),
      );
      const selectedDose = preNominal
        ? { value: preNominal.value, unit: preNominal.unit, isBare: false }
        : doseMatches[0]
        ? { value: doseMatches[0].value, unit: doseMatches[0].unit, isBare: false }
        : bareStrength
        ? { value: bareStrength.value, unit: '', isBare: true }
        : null;

      let route = findRouteMatches(zone)[0];
      if (!route) {
        const inMatch = zone.match(/\b(?:mg|mcg|mL|ml|units?|g|dose|naloxone|narcan|midazolam|fentanyl|ketamine)\s+(IN)\b(?!\s+(?:the|a|an|left|right|chest|abdomen|back|arm|leg|ambulance)\b)/);
        if (inMatch) {
          route = 'IN';
        }
      }

      const status = getStatus(ACTION_PATTERNS.some(([p]) => p.test(zone)) ? zone : sentence);
      const time = getTime(zone) !== 'Unspecified' ? getTime(zone) : sentenceTime;
      const frequency = extractFrequency(zone);
      const effectiveStatus =
        status === 'NEEDS_REVIEW' && frequency ? 'HOME_MED' : status;
      const effectiveTime =
        time !== 'Unspecified' ? time : frequency || 'Unspecified';

      const rawDoseValue = selectedDose?.value?.replace(/,/g, '');
      const doseValue = rawDoseValue !== undefined ? Number(rawDoseValue) : null;
      const doseUnit = selectedDose?.unit
        ? normalizeUnit(selectedDose.unit)
        : selectedDose
        ? 'mg'
        : '';
      const isBareStrength = Boolean(selectedDose?.isBare);
      const spokenPhrase = isBareStrength && rawDoseValue
        ? `${medication.spoken} ${rawDoseValue}`
        : medication.spoken;
      const routeNorm = normalizeRoute(route);

      const warnings: string[] = [];
      if (medication.fuzzyRecovered) {
        warnings.push('ASR_FUZZY_MATCH');
      }
      if (!selectedDose || doseValue === null || Number.isNaN(doseValue)) {
        warnings.push('MISSING_DOSE');
      }
      if (!route && effectiveStatus !== 'HOME_MED') {
        warnings.push('MISSING_ROUTE');
      }
      if (effectiveTime === 'Unspecified') {
        warnings.push('MISSING_EVENT_TIME');
      }
      if (effectiveStatus === 'UNCERTAIN') {
        warnings.push('ADMINISTRATION_STATUS_UNCERTAIN');
      }
      const comboEntry = COMBO_BRAND_MAP.get(medication.spoken.toLowerCase());

      if (comboEntry) {
        const strengthKey = doseValue !== null && Number.isInteger(doseValue) ? String(doseValue) : undefined;
        const ingredients =
          (strengthKey && comboEntry.strength_variants?.[strengthKey]) ||
          comboEntry.default_ingredients;
        for (let ci = 0; ci < ingredients.length; ci += 1) {
          const ing = ingredients[ci];
          const ingDose = formatDoseString(ing.value, ing.unit);
          const ingWarnings = [
            ...(medication.fuzzyRecovered ? ['ASR_FUZZY_MATCH'] : []),
            'VERIFY_COMBINATION_DOSE',
            ...(ing.value === null ? ['MISSING_DOSE'] : []),
            ...(!route && effectiveStatus !== 'HOME_MED' ? ['MISSING_ROUTE'] : []),
            ...(effectiveTime === 'Unspecified' ? ['MISSING_EVENT_TIME'] : []),
            ...(effectiveStatus === 'UNCERTAIN' ? ['ADMINISTRATION_STATUS_UNCERTAIN'] : []),
            ...checkMedicationSafety(ing.generic, ing.value, ing.unit, routeNorm),
          ];
          entries.push({
            position: sentenceStart + medication.start + ci * 0.01,
            entry: {
              resource: 'MedicationAdministration',
              drug: ing.generic,
              brandName: comboEntry.display,
              spokenPhrase,
              normalizationType: 'COMBINATION_EXPANDED',
              dosage: {
                value: ing.value,
                unit: ing.unit,
                route: routeNorm,
              },
              dose: ingDose,
              unit: ing.unit,
              route: routeNorm,
              frequency,
              timing: effectiveTime !== 'Unspecified' ? effectiveTime : null,
              status: effectiveStatus,
              reason: extractReason(zone),
              effectiveTime,
              reviewStatus: 'PENDING',
              warnings: Array.from(new Set(ingWarnings)),
            },
          });
        }
        continue;
      }

      const brandEntry = SINGLE_BRAND_MAP.get(medication.spoken.toLowerCase());
      const isBrand = Boolean(brandEntry && brandEntry.generic.toLowerCase() !== medication.spoken.toLowerCase());
      const validDoseValue = doseValue !== null && !Number.isNaN(doseValue) ? doseValue : null;
      const formattedDose = formatDoseString(validDoseValue, doseUnit);
      warnings.push(
        ...checkMedicationSafety(
          medication.name,
          validDoseValue,
          doseUnit,
          routeNorm,
          brandEntry,
          isBareStrength ? validDoseValue : null,
        ),
      );
      if (effectiveTime !== 'Unspecified') {
        const idxTimeWarn = warnings.indexOf('MISSING_EVENT_TIME');
        if (idxTimeWarn >= 0) {
          warnings.splice(idxTimeWarn, 1);
        }
      }
      entries.push({
        position: sentenceStart + medication.start,
        entry: {
          resource: 'MedicationAdministration',
          drug: medication.name,
          ...(isBrand && brandEntry
            ? {
                brandName: brandEntry.display,
                spokenPhrase,
                normalizationType: 'BRAND_TO_GENERIC' as const,
              }
            : { normalizationType: 'EXACT_GENERIC' as const }),
          dosage: {
            value: validDoseValue,
            unit: doseUnit,
            route: routeNorm,
          },
          dose: formattedDose,
          unit: doseUnit,
          route: routeNorm,
          frequency,
          timing: effectiveTime !== 'Unspecified' ? effectiveTime : null,
          status: effectiveStatus,
          reason: extractReason(zone),
          effectiveTime,
          reviewStatus: 'PENDING',
          warnings: Array.from(new Set(warnings)),
        },
      });
    }
  }
  return entries;
};

const procedureEvents = (
  transcript: string,
): Array<{ position: number; entry: NoteEntry }> => {
  const normalized = normalizeSpokenDoseText(transcript);
  const entries: Array<{ position: number; entry: NoteEntry }> = [];
  const sentences = sentenceMatchesOf(normalized);
  for (const sentenceMatch of sentences) {
    const sentenceStart = sentenceMatch.index ?? 0;
    const sentence = sentenceMatch[0];
    // Skip pure confirmation sentences (they link confirmationTime below).
    if (CONFIRMATION_PATTERN.test(sentence) && !PROCEDURE_PERFORMED_PATTERN.test(sentence)) {
      continue;
    }

    const foundRaw: Array<{ name: string; start: number; end: number }> = [];
    PROCEDURE_PATTERN.lastIndex = 0;
    for (const m of sentence.matchAll(PROCEDURE_PATTERN)) {
      foundRaw.push({ name: m[0], start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
    }
    const oxyAction = OXYGEN_ACTION_PATTERN.exec(sentence);
    if (oxyAction?.[1]) {
      const oStart = oxyAction.index + oxyAction[0].lastIndexOf(oxyAction[1]);
      const oEnd = oStart + oxyAction[1].length;
      if (!foundRaw.some(f => f.start <= oStart && oEnd <= f.end)) {
        foundRaw.push({ name: 'oxygen', start: oStart, end: oEnd });
      }
    } else if (
      findOxygenFlowRate(sentence, false) !== undefined ||
      OXYGEN_DIRECT_L_PATTERN.test(sentence) ||
      OXYGEN_DELIVERY_ROUTE_PATTERN.test(sentence)
    ) {
      const oxyDirect = /\b(?:supplemental\s+)?(oxygen|o2)\b/i.exec(sentence);
      if (oxyDirect && oxyDirect.index !== undefined) {
        const oStart = oxyDirect.index;
        const oEnd = oStart + oxyDirect[0].length;
        if (!foundRaw.some(f => f.start <= oStart && oEnd <= f.end)) {
          foundRaw.push({ name: 'oxygen', start: oStart, end: oEnd });
        }
      }
    }
    foundRaw.sort((a, b) => a.start - b.start);
    const hasOxygenInSentence = foundRaw.some(f => f.name.toLowerCase().includes('oxygen'));
    // Strip delivery-device tokens attached to oxygen/nebulizer BEFORE slicing procedure zones,
    // otherwise midpoint slicing cuts "2 L/min" in half between "oxygen" and "nasal cannula".
    const found = foundRaw.filter(proc => {
      const pre = sentence.slice(Math.max(0, proc.start - 12), proc.start);
      if (/^nebuli[sz]er(?:\s+treatment)?$/i.test(proc.name) && /\b(?:via|by)\s*$/i.test(pre)) {
        return false;
      }
      if (
        hasOxygenInSentence &&
        /^(?:face\s+mask|nasal\s+cannula|non[-\s]?rebreather(?:\s+mask)?)$/i.test(proc.name) &&
        /\b(?:via|on|with)\s*$/i.test(pre)
      ) {
        return false;
      }
      return true;
    });
    const sentenceStatus = getStatus(sentence);
    const sentenceTime = getTime(sentence);
    const procBoundaryRe = /;|,(?!\d)|\b(?:and|but|then)\b/gi;

    for (let idx = 0; idx < found.length; idx += 1) {
      const proc = found[idx];
      let zoneStart = 0;
      if (idx > 0) {
        const prevEnd = found[idx - 1].end;
        const gap = sentence.slice(prevEnd, proc.start);
        const delims = Array.from(gap.matchAll(procBoundaryRe));
        zoneStart =
          delims.length > 0
            ? prevEnd + (delims[delims.length - 1].index ?? 0) + delims[delims.length - 1][0].length
            : Math.floor((prevEnd + proc.start) / 2);
      }
      let zoneEnd = sentence.length;
      if (idx + 1 < found.length) {
        const nextStart = found[idx + 1].start;
        const gap = sentence.slice(proc.end, nextStart);
        procBoundaryRe.lastIndex = 0;
        const firstDelim = procBoundaryRe.exec(gap);
        zoneEnd = firstDelim
          ? proc.end + firstDelim.index
          : Math.floor((proc.end + nextStart) / 2);
      }
      const zone = sentence.slice(zoneStart, zoneEnd);
      const prefix = sentence.slice(Math.max(0, proc.start - 40), proc.start);
      if (PROC_PAST_HISTORY_RE.test(prefix)) {
        continue;
      }

      const zoneDetected = getStatus(zone);
      const effectiveDetected =
        zoneDetected !== 'NEEDS_REVIEW'
          ? zoneDetected
          : found.length === 1 || sentenceStatus === 'ADMINISTERED'
          ? sentenceStatus
          : 'NEEDS_REVIEW';
      let status =
        effectiveDetected === 'ADMINISTERED'
          ? 'PERFORMED'
          : ['NOT_ADMINISTERED', 'WITHHELD', 'PLANNED', 'UNCERTAIN'].includes(effectiveDetected)
          ? effectiveDetected
          : PROCEDURE_PERFORMED_PATTERN.test(zone) ||
            (found.length === 1 && PROCEDURE_PERFORMED_PATTERN.test(sentence)) ||
            (found.length > 1 && PROCEDURE_PERFORMED_PATTERN.test(sentence.slice(0, found[0].start)))
          ? 'PERFORMED'
          : 'NEEDS_REVIEW';
      if (proc.name.toLowerCase() === 'cpr' && /\b(?:DNR|do\s+not\s+resuscitate)\b/i.test(zone)) {
        status = 'NOT_ADMINISTERED';
      }

      const zoneTime = getTime(zone);
      const time = zoneTime !== 'Unspecified' ? zoneTime : sentenceTime;
      const isOxygen = proc.name.toLowerCase().includes('oxygen');
      const flowRate = isOxygen
        ? findOxygenFlowRate(zone, true) ??
          (found.length === 1 ? findOxygenFlowRate(sentence, true) : undefined)
        : undefined;
      const oxygenDeliveryMatch = isOxygen
        ? sentence.match(OXYGEN_DELIVERY_ROUTE_PATTERN)?.[1]
        : undefined;
      const oxygenDeliveryLabel = oxygenDeliveryMatch
        ? /non/i.test(oxygenDeliveryMatch)
          ? 'Non-Rebreather Mask'
          : /cannula/i.test(oxygenDeliveryMatch)
          ? 'Nasal Cannula'
          : 'Face Mask'
        : null;
      const warnings: string[] = [];
      if (isOxygen && !flowRate) {
        warnings.push('MISSING_OXYGEN_FLOW_RATE');
      }
      if (time === 'Unspecified') {
        warnings.push('MISSING_EVENT_TIME');
      }
      const detailParts = [
        flowRate ? `Flow rate: ${flowRate} L/min` : null,
        oxygenDeliveryLabel ? `Route: ${oxygenDeliveryLabel}` : null,
        extractProcedureDetailsText(zone),
      ].filter(Boolean);
      entries.push({
        position: sentenceStart + proc.start,
        entry: {
          resource: 'Procedure',
          name: proc.name.charAt(0).toUpperCase() + proc.name.slice(1),
          details: detailParts.length > 0 ? detailParts.join(' · ') : null,
          status,
          performedTime: time,
          confirmationTime: null,
          reviewStatus: 'PENDING',
          warnings,
        },
      });
    }
  }

  // Link confirmation timestamps from confirmation sentences.
  for (const sentenceMatch of sentences) {
    const sentence = sentenceMatch[0];
    if (!CONFIRMATION_PATTERN.test(sentence)) {
      continue;
    }
    const confTime = getTime(sentence);
    if (confTime === 'Unspecified') {
      continue;
    }
    const low = sentence.toLowerCase();
    const matched = entries.filter(({ entry }) => {
      if (entry.resource !== 'Procedure') {
        return false;
      }
      if (entry.name.toLowerCase() === 'oxygen' && low.includes('oxygen saturation')) {
        return false;
      }
      return entry.name
        .split(/\s+/)
        .every(tok => new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(sentence));
    });
    if (matched.length === 1 && matched[0].entry.resource === 'Procedure') {
      matched[0].entry.confirmationTime = confTime;
    }
  }
  return entries;
};

const extractObservations = (transcript: string): ObservationEntry[] => {
  const out: ObservationEntry[] = [];
  for (const sentenceMatch of sentenceMatchesOf(transcript)) {
    const sentence = sentenceMatch[0].trim();
    if (!sentence) {
      continue;
    }
    if (CONFIRMATION_PATTERN.test(sentence) && !new RegExp(OBSERVATION_PATTERN.source, 'i').test(sentence)) {
      continue;
    }
    const time = getTime(sentence);
    OBSERVATION_PATTERN.lastIndex = 0;
    for (const m of sentence.matchAll(OBSERVATION_PATTERN)) {
      const mStart = m.index ?? 0;
      const mEnd = mStart + m[0].length;
      const clauseParts = sentence.slice(0, mStart).split(/\b(?:but|however|although|reports?|reported|reporting|complains?|complained)\b|[,;]/i);
      const localPrefix = clauseParts[clauseParts.length - 1] ?? '';
      const wideParts = sentence.slice(0, mStart).split(/\b(?:but|however|although)\b|[,;]/i);
      const widePrefix = wideParts[wideParts.length - 1] ?? '';
      const suffix = sentence.slice(mEnd, mEnd + 30);
      const nearReport = /\b(?:reports?|reported|reporting|complains?|complained)\b/i.test(
        sentence.slice(Math.max(0, mStart - 20), mStart),
      );
      const prefix = nearReport ? localPrefix : widePrefix;

      let status = 'PRESENT';
      if (/\b(?:does|did|do)\s+not\s+deny\b/i.test(prefix)) {
        status = 'PRESENT';
      } else if (/\b(?:maybe|possible|possibly|might|may|uncertain|unsure|not\s+sure|unclear|suspected)\b/i.test(prefix) || suffix.trimStart().startsWith('?')) {
        status = 'UNCERTAIN';
      } else if (/\b(?:no|not|den(?:y|ies|ied)|without|negative\s+for|no\s+longer\s+present|resolved)\b/i.test(prefix) || /\b(?:is|was)\s+not\s+present\b/i.test(suffix)) {
        status = 'NEGATED';
      }

      out.push({
        observation: m[0],
        status,
        time,
        sourceText: sentence,
        reviewStatus: 'PENDING',
        warnings: [],
      });
    }
  }
  return out;
};

const extractRecordMetadata = (transcript: string): RecordMetadata => {
  for (const s of sentenceMatchesOf(transcript)) {
    if (RECORD_START_PATTERN.test(s[0])) {
      const t = getTime(s[0]);
      return {
        record_start_time: t === 'Unspecified' ? null : t,
        warnings: t === 'Unspecified' ? ['MISSING_RECORD_START_TIME'] : [],
      };
    }
  }
  return { record_start_time: null, warnings: [] };
};

export function extractOfflineEntries(transcript: string): NoteEntry[] {
  return [...medicationEvents(transcript), ...procedureEvents(transcript)]
    .sort((left, right) => left.position - right.position)
    .map(({ entry }) => entry);
}

const extractHomeMedications = (
  entry: NoteEntry[],
  historicalContext: string[],
): HomeMedicationEntry[] => {
  const results: HomeMedicationEntry[] = [];
  const pushUnique = (item: HomeMedicationEntry) => {
    const freqKey = (item.frequency || '').toLowerCase();
    const drugKey = item.drug.toLowerCase();
    const key = `${drugKey}|${item.dose || ''}|${item.route}|${freqKey}`;
    if (
      results.some(
        r => `${r.drug.toLowerCase()}|${r.dose || ''}|${r.route}|${(r.frequency || '').toLowerCase()}` === key,
      )
    ) {
      return;
    }
    if (
      !item.dose &&
      results.some(
        r =>
          r.drug.toLowerCase() === drugKey &&
          Boolean(r.dose) &&
          (r.frequency || '').toLowerCase() === freqKey,
      )
    ) {
      return;
    }
    results.push(item);
  };

  for (const e of entry) {
    if (e.resource === 'MedicationAdministration' && e.status === 'HOME_MED') {
      pushUnique({
        drug: e.drug,
        brandName: e.brandName ?? null,
        spokenPhrase: e.spokenPhrase ?? null,
        dosage: e.dosage,
        dose: e.dose ?? formatDoseString(e.dosage.value, e.dosage.unit),
        unit: e.unit ?? e.dosage.unit,
        route: e.route ?? e.dosage.route,
        frequency: e.frequency ?? null,
        timing: e.timing ?? e.frequency ?? null,
      });
    }
  }

  for (const ctx of historicalContext) {
    const normalizedCtx = normalizeSpokenDoseText(ctx.replace(/^home\s+med:\s*/i, ''));
    const meds = medicationMatches(normalizedCtx, []);
    for (const m of meds) {
      const doseMatches = findDoseMatches(normalizedCtx);
      const bareMatch = findBareStrengthMatches(normalizedCtx).find(b =>
        !doseMatches.some(d => b.start >= d.start && b.start < d.end),
      );
      const val = doseMatches[0]
        ? Number(doseMatches[0].value.replace(/,/g, ''))
        : bareMatch
        ? Number(bareMatch.value.replace(/,/g, ''))
        : null;
      const unit = doseMatches[0]
        ? normalizeUnit(doseMatches[0].unit)
        : bareMatch
        ? 'mg'
        : '';
      const validVal = val !== null && Number.isFinite(val) ? val : null;
      const routeRaw = findRouteMatches(normalizedCtx)[0];
      const routeNorm = normalizeRoute(routeRaw);
      const frequency = extractFrequency(normalizedCtx);
      pushUnique({
        drug: m.name,
        spokenPhrase: m.spoken,
        dosage: { value: validVal, unit, route: routeNorm },
        dose: formatDoseString(validVal, unit),
        unit,
        route: routeNorm,
        frequency,
        timing: frequency,
      });
    }
  }

  return results;
};

const MANAGED_ENTRY_WARNING_CODES = new Set([
  'MISSING_DOSE',
  'MISSING_ROUTE',
  'MISSING_EVENT_TIME',
  'MISSING_OXYGEN_FLOW_RATE',
]);

const OXYGEN_DETAIL_FLOW_RE = /\b\d+(?:\.\d+)?\s*(?:L\s*\/\s*min|LPM|L(?![\w/]))/i;

export function syncNoteWarnings(note: {
  entry: NoteEntry[];
  recordMetadata?: RecordMetadata | null;
  warnings?: string[];
}): { entry: NoteEntry[]; warnings: string[] } {
  const updatedEntries: NoteEntry[] = note.entry.map(item => {
    const kept = (item.warnings ?? []).filter(w => !MANAGED_ENTRY_WARNING_CODES.has(w));
    if (item.resource === 'MedicationAdministration') {
      const hasDose =
        (item.dosage.value !== null &&
          item.dosage.value !== undefined &&
          Number.isFinite(item.dosage.value) &&
          item.dosage.value > 0) ||
        Boolean((item.dose || '').trim());
      if (!hasDose) {
        kept.push('MISSING_DOSE');
      }
      const route = (item.dosage.route || item.route || '').trim();
      const hasRoute = Boolean(route) && route.toUpperCase() !== 'UNSPECIFIED';
      if (!hasRoute && item.status !== 'HOME_MED') {
        kept.push('MISSING_ROUTE');
      }
      const time = (item.effectiveTime || '').trim();
      if (!time || time.toLowerCase() === 'unspecified') {
        kept.push('MISSING_EVENT_TIME');
      }
      return { ...item, warnings: Array.from(new Set(kept)) };
    }
    const isOxygen = item.name.toLowerCase().includes('oxygen');
    if (isOxygen && !OXYGEN_DETAIL_FLOW_RE.test(item.details || '')) {
      kept.push('MISSING_OXYGEN_FLOW_RATE');
    }
    const perfTime = (item.performedTime || '').trim();
    if (!perfTime || perfTime.toLowerCase() === 'unspecified') {
      kept.push('MISSING_EVENT_TIME');
    }
    return { ...item, warnings: Array.from(new Set(kept)) };
  });

  const baseWarnings = (note.warnings ?? []).filter(w => !MANAGED_ENTRY_WARNING_CODES.has(w));
  const eventWarnings = updatedEntries.flatMap(e => e.warnings ?? []);
  const combinedWarnings = Array.from(
    new Set([
      ...baseWarnings,
      ...(note.recordMetadata?.warnings ?? []),
      ...eventWarnings,
    ]),
  );
  return { entry: updatedEntries, warnings: combinedWarnings };
}

export function extractOfflineNoteData(transcript: string) {
  const entry = extractOfflineEntries(transcript);
  const observations = extractObservations(transcript);
  const vitals = extractVitals(transcript);
  const alerts = extractAlerts(transcript);
  const { structured: allergiesStructured, conflicts: allergyMedicationConflicts } =
    extractStructuredAllergies(alerts, entry);
  for (const conflict of allergyMedicationConflicts) {
    alerts.push(
      `CRITICAL: Possible allergy conflict — ${conflict.medication} vs ${conflict.allergen}`,
    );
  }
  const historicalContext = extractHistoricalContext(transcript);
  const homeMedications = extractHomeMedications(entry, historicalContext);
  const patient = extractPatient(transcript, alerts);
  const incident = extractIncident(transcript);
  const recordMetadata = extractRecordMetadata(transcript);
  const handoverSummary = buildHandoverSummary(
    transcript,
    entry,
    observations,
    vitals,
    alerts,
    historicalContext,
  );
  const ccMatch =
    transcript.match(/\b(?:chief\s+complaint|CC|presenting\s+with)\s*(?:is|:)?\s*([^,.;!?\n]+)/i) ||
    transcript.match(/\b(?:\d{1,3}\s*[-\s]?\s*(?:years?|yrs?|yo|y\/o|months?|days?)(?:\s*[-\s]?old)?\s+)?(?:male|female|man|woman|boy|girl)(?:,\s*[^,.;!?]+){0,3},?\s+with\s+([^,.;!?\n]+)/i);
  const dispMatch = transcript.match(
    /\b(?:transport(?:ed|ing)?\s+to|transfer(?:red|ring)?\s+to|en\s+route\s+to|handover\s+to|destination\s*:)\s*([^,.;!?\n]+)/i,
  );

  const eventWarnings = entry.flatMap(e => e.warnings ?? []);
  const warnings = Array.from(
    new Set([
      'OFFLINE RULE-BASED EXTRACTION: Verify all extracted events, vitals, allergies, and patient details before clinical handover.',
      ...(recordMetadata.warnings ?? []),
      ...eventWarnings,
      ...(entry.length === 0 ? ['No supported medication or procedure events matched; review the transcript and add any missing events.'] : []),
    ]),
  );

  return {
    entry,
    observations,
    vitals,
    alerts,
    allergiesStructured,
    allergyMedicationConflicts,
    historicalContext,
    homeMedications,
    patient,
    incident,
    handoverSummary,
    chiefComplaint: ccMatch ? ccMatch[1].trim() : null,
    disposition: dispMatch ? dispMatch[1].trim() : null,
    recordMetadata,
    warnings,
  };
}
