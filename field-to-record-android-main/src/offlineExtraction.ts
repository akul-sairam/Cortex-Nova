import type {
  AllergyConflict,
  HandoverSummary,
  IncidentInfo,
  NoteEntry,
  ObservationEntry,
  PatientInfo,
  RecordMetadata,
  StructuredAllergy,
  VitalEntry,
} from './types';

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
];

const DOSE_PATTERN =
  /(?<![\w.])(?<value>(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)\s*(?<unit>mcg\/kg\/min|mg\/kg|mcg\/kg|mL\/kg|ml\/kg|units\/kg|mcg\/min|mg\/hr|mL\/hr|ml\/hr|units\/hr|gtt\/min|mg|mcg|µg|ug|g|mL|ml|L|cc|IU|mEq|mmol|units?|tablets?|tabs?|puffs?|sprays?|drops?|patch(?:es)?)(?![\w])/gi;
const BRAND_STRENGTH_PATTERN =
  /\b(?:calpol|dolo|tylenol|crocin|panadol|aspirin|paracetamol|paracetomal|paracetomol|parasetamol|ibuprofen)[-\s]+(?<value>\d{2,4})(?!\s*(?:%|\/|mmHg|bpm|:|min(?:ute)?s?|hrs?|hours?|sec(?:ond)?s?|days?|wk|weeks?|mo|months?|y\/?o|years?|L\s*(?:\/|per)|LPM))(?=\s|$|[,.;!?])/gi;
const ROUTE_PATTERN =
  /\b(?<route>IVPB|IVP|IV\s+push|IV|IO|IM|SC|SQ|subQ|ID|PO|SL|NG|OG|PR|ETT|ET|MDI|neb|p\.o\.?|i\.v\.?|i\.m\.?|s\.c\.?|s\.l\.?|i\.o\.?|i\.n\.?|intravenously|intravenous|intraosseously|intraosseous|intramuscularly|intramuscular|subcutaneously|subcutaneous|intradermally|intradermal|intranasally|intranasal|orally|oral|sublingually|sublingual|nebulized|nebulised|inhaled|topical|transdermal|rectal|buccal)\b/gi;
const TIME_PATTERN =
  /(?:(?:approximately|approx\.?)\s+)?(?:(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*(?:a\.m\.|p\.m\.|AM|PM)(?!\w))?|(?:1[0-2]|0?[1-9])\s*(?:a\.m\.|p\.m\.|AM|PM)\b|(?:[01]\d|2[0-3])[0-5]\d\s*(?:hrs?|hours?)\b|\b(?:midnight|noon)\b)/i;

const PROCEDURE_PATTERN =
  /\b(?:wound\s+dressing|dressing\s+change|pressure\s+dressing|wound\s+care|sutur(?:e|es|ed|ing)|catheter(?:ization|\s+insertion)?|intubat(?:ion|e|ed|ing)|defibrillat(?:ion|e|ed|ing)|cardioversion|bandag(?:e|ing)|traction\s+splint|splint(?:ed|ing)?|incision\s+and\s+drainage|12[-\s]?lead\s+ECG|ECG|EKG|cardiac\s+monitoring|pulse\s+oximetry|IV\s+access|IV\s+insertion|IO\s+access|IO\s+insertion|oxygen\s+(?:therapy|supply|support|administration)|supplemental\s+oxygen|nasal\s+cannula|non[-\s]?rebreather(?:\s+mask)?|bag[-\s]?valve[-\s]?mask|BVM|OPA|NPA|oropharyngeal\s+airway|nasopharyngeal\s+airway|needle\s+decompression|chest\s+seal|pelvic\s+binder|spinal\s+immobilization|backboard|blood\s+glucose\s+check|direct\s+pressure|bleeding\s+control|nebulizer(?:\s+treatment)?|suctioning|tourniquet|cervical\s+collar|chest\s+compressions?|AED(?:\s+shock)?|CPR)\b/gi;
const OXYGEN_ACTION_PATTERN =
  /\b(?:administer(?:ed|ing)?|give|gave|given|start(?:ed|ing)?|provid(?:e|ed|ing)|suppl(?:y|ied|ying))\s+(?:the\s+)?(?:supplemental\s+)?(?<oxygen>oxygen)\b/i;
const OXYGEN_FLOW_PATTERN =
  /(?<![\w.])(?<value>\d+(?:\.\d+)?)\s*(?:L\s*(?:\/\s*(?:min|minute)|per\s+minute)|LPM|lit(?:er|re)s?\s+(?:per\s+)?minute)\b/i;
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

const normalizeRoute = (route: string | undefined): string => {
  const key = route?.trim().toLowerCase();
  if (!key) {
    return 'UNSPECIFIED';
  }
  if (/^(?:iv|ivpb|ivp|iv\s+push|i\.v\.?|intravenous(?:ly)?)$/.test(key)) {
    return 'INTRAVENOUS';
  }
  if (/^(?:po|p\.o\.?|oral(?:ly)?)$/.test(key)) {
    return 'ORAL';
  }
  if (/^(?:im|i\.m\.?|intramuscular(?:ly)?)$/.test(key)) {
    return 'INTRAMUSCULAR';
  }
  if (/^(?:io|i\.o\.?|intraosseous(?:ly)?)$/.test(key)) {
    return 'INTRAOSSEOUS';
  }
  if (/^(?:sc|sq|subq|s\.c\.?|subcutaneous(?:ly)?)$/.test(key)) {
    return 'SUBCUTANEOUS';
  }
  if (/^(?:id|intradermal(?:ly)?)$/.test(key)) {
    return 'INTRADERMAL';
  }
  if (/^(?:i\.n\.?|intranasal(?:ly)?|in)$/.test(key)) {
    return 'INTRANASAL';
  }
  if (/^(?:sl|s\.l\.?|sublingual(?:ly)?)$/.test(key)) {
    return 'SUBLINGUAL';
  }
  if (/^(?:inhaled|nebulized|nebulised|neb|mdi)$/.test(key)) {
    return 'INHALED';
  }
  if (key === 'pr' || key === 'rectal') {
    return 'RECTAL';
  }
  if (key === 'ng') {
    return 'NASOGASTRIC';
  }
  if (key === 'og') {
    return 'OROGASTRIC';
  }
  if (key === 'et' || key === 'ett') {
    return 'ENDOTRACHEAL';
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

const getTime = (text: string): string => text.match(TIME_PATTERN)?.[0]?.trim() ?? 'Unspecified';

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
    /\b(?<value>\d{1,3})\s*[-\s]?\s*(?<unit>years?|yrs?|yo|y\/o|months?|mos?|days?|weeks?|wks?)(?:\s*[-\s]?old)?\b/i,
  );
  if (ageUnitMatch?.groups) {
    const val = Number(ageUnitMatch.groups.value);
    if (val >= 0 && val <= 125) {
      age = val;
      const u = ageUnitMatch.groups.unit.toLowerCase();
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
    const medName = e.drug.toLowerCase();
    for (const alg of structured) {
      const algName = alg.allergen.toLowerCase();
      if (algName && (algName === medName || algName.includes(medName) || medName.includes(algName))) {
        conflicts.push({ medication: e.drug, allergen: alg.allergen, severity: alg.severity });
      }
    }
  }
  return { structured, conflicts };
};

const extractProcedureDetailsText = (sentence: string): string | null => {
  const parts: string[] = [];
  const gauge = sentence.match(/\b(\d{2}\s*(?:G|gauge))\b/i);
  if (gauge) {
    parts.push(gauge[1].replace(/\s+/g, '').toUpperCase().replace('GAUGE', 'G'));
  }
  const site = sentence.match(/\b((?:left|right|bilateral)\s+(?:AC|antecubital|EJ|external\s+jugular|hand|forearm|wrist|tibia|humerus|chest|arm|leg))\b/i);
  if (site) {
    parts.push(site[1]);
  }
  const attempts = sentence.match(/\b(\d+)\s+attempts?\b/i);
  if (attempts) {
    parts.push(`${attempts[1]} attempt${attempts[1] === '1' ? '' : 's'}`);
  }
  const shock = sentence.match(/\b(\d{2,3})\s*(?:J|joules?)\b/i);
  if (shock) {
    parts.push(`${shock[1]} J`);
  }
  if (/\bROSC\b/i.test(sentence)) {
    parts.push(/\bno\s+ROSC\b/i.test(sentence) ? 'No ROSC' : 'ROSC');
  }
  const tq = sentence.match(/\btourniquet\s+(?:time\s*[:=]?\s*|applied\s+(?:at\s+)?)([01]?\d:[0-5]\d(?:\s*(?:AM|PM))?|\d{4}\s*hrs?)\b/i);
  if (tq) {
    parts.push(`TQ time: ${tq[1]}`);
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
      found.push({
        pos: bp.index ?? 0,
        entry: {
          label: 'BP',
          value: `${sys}/${dia}`,
          unit: 'mmHg',
          abnormal: sys >= 140 || sys <= 90 || dia >= 90 || dia <= 60,
        },
      });
    }
  }
  const rules: Array<{ label: string; unit: string; re: RegExp; valid: (v: number) => boolean; abnormal: (v: number) => boolean }> = [
    { label: 'HR', unit: 'bpm', re: /\b(?:HR|heart\s*rate|pulse)\s*(?:is|of|:)?\s*(\d{2,3})\b/gi, valid: v => v >= 20 && v <= 300, abnormal: v => v >= 100 || v <= 50 },
    { label: 'SpO2', unit: '%', re: /\b(?:SpO2|sp02|oxygen\s+saturation|O2\s+sats?|sats?)\s*(?:is|of|:)?\s*(\d{2,3})\s*%?/gi, valid: v => v >= 30 && v <= 100, abnormal: v => v < 94 },
    { label: 'RR', unit: '/min', re: /\b(?:RR|respiratory\s+rate|respirations)\s*(?:is|of|:)?\s*(\d{1,2})\b/gi, valid: v => v >= 4 && v <= 80, abnormal: v => v >= 22 || v <= 10 },
    { label: 'GCS', unit: '/15', re: /\b(?:GCS|Glasgow(?:\s+Coma\s+Scale)?)\s*(?:is|of|:)?\s*(\d{1,2})\b/gi, valid: v => v >= 3 && v <= 15, abnormal: v => v < 15 },
    { label: 'EtCO2', unit: 'mmHg', re: /\b(?:EtCO2|end[-\s]?tidal\s+CO2)\s*(?:is|of|:)?\s*(\d{1,3})\b/gi, valid: v => v >= 5 && v <= 120, abnormal: v => v < 35 || v > 45 },
  ];
  for (const r of rules) {
    for (const m of transcript.matchAll(r.re)) {
      const val = Number(m[1]);
      if (r.valid(val)) {
        found.push({
          pos: m.index ?? 0,
          entry: { label: r.label, value: String(val), unit: r.unit, abnormal: r.abnormal(val) },
        });
      }
    }
  }
  for (const m of transcript.matchAll(/\b(?:temp(?:erature)?|T)\s*(?:is|of|:)?\s*(\d{2,3}(?:\.\d+)?)\s*(?:°|deg(?:rees?)?)?\s*([CF])\b/gi)) {
    const val = Number(m[1]);
    const scale = m[2].toUpperCase();
    if ((scale === 'C' && val >= 25 && val <= 45) || (scale === 'F' && val >= 77 && val <= 113)) {
      found.push({
        pos: m.index ?? 0,
        entry: {
          label: 'Temp',
          value: String(val),
          unit: `°${scale}`,
          abnormal: scale === 'C' ? val >= 38 || val < 36 : val >= 100.4 || val < 96.8,
        },
      });
    }
  }
  for (const m of transcript.matchAll(/\b(?:BG|BGL|CBG|blood\s+glucose|glucose|sugar)\s*(?:is|of|:)?\s*(\d{1,3}(?:\.\d+)?)\s*(mmol\/L|mmol|mg\/dL|mg\/dl)?\b/gi)) {
    const val = Number(m[1]);
    const rawUnit = (m[2] || '').toLowerCase();
    const isMmol = rawUnit.startsWith('mmol') || (m[1].includes('.') && val < 40 && !rawUnit);
    if (isMmol ? val >= 0.5 && val <= 55 : val >= 10 && val <= 1000) {
      found.push({
        pos: m.index ?? 0,
        entry: {
          label: 'Glucose',
          value: String(val),
          unit: isMmol ? 'mmol/L' : 'mg/dL',
          abnormal: isMmol ? val < 3.9 || val > 11.1 : val < 70 || val > 200,
        },
      });
    }
  }
  for (const m of transcript.matchAll(/\bpain(?:\s+score|\s+level)?\s*(?:is|of|:)?\s*(\d{1,2})\s*(?:\/|out\s+of)\s*10\b/gi)) {
    const score = Number(m[1]);
    if (score >= 0 && score <= 10) {
      found.push({
        pos: m.index ?? 0,
        entry: { label: 'Pain', value: `${score}/10`, unit: 'NRS', abnormal: score >= 7 },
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
  for (const m of transcript.matchAll(/\b(?:past\s+medical\s+history\s*(?:of|:)?|history\s+of|PMH\s*:?|home\s+med(?:ication)?s?\s*:?|takes)\s*([^.;!?\n]+)/gi)) {
    const prefix = transcript.slice(Math.max(0, (m.index ?? 0) - 28), m.index ?? 0);
    if (/\b(?:no|not|den(?:y|ies|ied)|negative\s+for|without)\s*$/i.test(prefix)) {
      continue;
    }
    const raw = m[1].trim();
    if (/^takes/i.test(m[0]) && /^\d+\s*(?:min|sec|hr|hour|day)|^(?:effect|place|care|time)\b/i.test(raw)) {
      continue;
    }
    for (const part of raw.split(/,\s*|\band\b\s+/i)) {
      const cleaned = part.trim().replace(/^[ ,]+|[ ,]+$/g, '');
      if (!cleaned || stopRe.test(cleaned)) {
        break;
      }
      if (!items.includes(cleaned)) {
        items.push(cleaned);
      }
    }
  }
  return items;
};

const medicationMatches = (text: string) => {
  const raw: Array<{ name: string; start: number; end: number }> = [];
  for (const rule of MEDICATION_RULES) {
    rule.pattern.lastIndex = 0;
    for (const match of text.matchAll(rule.pattern)) {
      if (match.index === undefined) {
        continue;
      }
      raw.push({
        name: rule.normalizedName,
        start: match.index,
        end: match.index + match[0].length,
      });
    }
  }
  // Keep longest non-overlapping match per span.
  raw.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const kept: typeof raw = [];
  for (const cand of raw) {
    if (!kept.some(k => cand.start < k.end && cand.end > k.start)) {
      kept.push(cand);
    }
  }
  return kept.sort((left, right) => left.start - right.start);
};

const medicationEvents = (
  transcript: string,
): Array<{ position: number; entry: NoteEntry }> => {
  const entries: Array<{ position: number; entry: NoteEntry }> = [];
  for (const sentenceMatch of sentenceMatchesOf(transcript)) {
    const sentenceStart = sentenceMatch.index ?? 0;
    const sentence = sentenceMatch[0];
    const matches = medicationMatches(sentence);
    const sentenceTime = RECORD_START_PATTERN.test(sentence) ? 'Unspecified' : getTime(sentence);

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
        /\b(?:allergic\s+to|allergy\s*(?:to|:)|history\s+of|pmh\b|home\s+med(?:ication)?s?[:\s]|takes)\s*[^,.;!?]*$/i.test(prefix) ||
        /^\s+allergy\b/i.test(suffix)
      ) {
        continue;
      }

      const doseMatches = Array.from(zone.matchAll(DOSE_PATTERN));
      const bareStrength = Array.from(zone.matchAll(BRAND_STRENGTH_PATTERN)).find(match => {
        const strengthStart = match.index ?? 0;
        return !doseMatches.some(dose => {
          const doseStart = dose.index ?? 0;
          return strengthStart >= doseStart && strengthStart < doseStart + dose[0].length;
        });
      });
      const dose = doseMatches[0] ?? bareStrength;

      let route = Array.from(zone.matchAll(ROUTE_PATTERN))[0]?.groups?.route;
      if (!route) {
        const inMatch = zone.match(/\b(?:mg|mcg|mL|ml|units?|g|dose|naloxone|narcan|midazolam|fentanyl|ketamine)\s+(IN)\b(?!\s+(?:the|a|an|left|right|chest|abdomen|back|arm|leg|ambulance)\b)/);
        if (inMatch) {
          route = 'IN';
        }
      }

      const status = getStatus(zone.length > 24 && ACTION_PATTERNS.some(([p]) => p.test(zone)) ? zone : sentence);
      const time = getTime(zone) !== 'Unspecified' ? getTime(zone) : sentenceTime;
      const warnings: string[] = [];
      if (!dose) {
        warnings.push('MISSING_DOSE');
      }
      if (!route) {
        warnings.push('MISSING_ROUTE');
      }
      if (time === 'Unspecified') {
        warnings.push('MISSING_EVENT_TIME');
      }
      if (status === 'UNCERTAIN') {
        warnings.push('ADMINISTRATION_STATUS_UNCERTAIN');
      }

      const rawDoseValue = dose?.groups?.value?.replace(/,/g, '');
      const doseValue = rawDoseValue !== undefined ? Number(rawDoseValue) : null;
      const doseUnit = dose?.groups?.unit ? normalizeUnit(dose.groups.unit) : dose ? 'mg' : '';
      entries.push({
        position: sentenceStart + medication.start,
        entry: {
          resource: 'MedicationAdministration',
          drug: medication.name,
          dosage: {
            value: doseValue !== null && !Number.isNaN(doseValue) ? doseValue : null,
            unit: doseUnit,
            route: normalizeRoute(route),
          },
          status,
          reason: extractReason(zone),
          effectiveTime: time,
          reviewStatus: 'PENDING',
          warnings,
        },
      });
    }
  }
  return entries;
};

const procedureEvents = (
  transcript: string,
): Array<{ position: number; entry: NoteEntry }> => {
  const entries: Array<{ position: number; entry: NoteEntry }> = [];
  const sentences = sentenceMatchesOf(transcript);
  for (const sentenceMatch of sentences) {
    const sentenceStart = sentenceMatch.index ?? 0;
    const sentence = sentenceMatch[0];
    // Skip pure confirmation sentences (they link confirmationTime below).
    if (CONFIRMATION_PATTERN.test(sentence) && !PROCEDURE_PERFORMED_PATTERN.test(sentence)) {
      continue;
    }

    const found: Array<{ name: string; start: number; end: number }> = [];
    PROCEDURE_PATTERN.lastIndex = 0;
    for (const m of sentence.matchAll(PROCEDURE_PATTERN)) {
      found.push({ name: m[0], start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
    }
    const oxyAction = OXYGEN_ACTION_PATTERN.exec(sentence);
    if (oxyAction?.groups?.oxygen) {
      const oStart = oxyAction.index + oxyAction[0].lastIndexOf(oxyAction.groups.oxygen);
      const oEnd = oStart + oxyAction.groups.oxygen.length;
      if (!found.some(f => f.start <= oStart && oEnd <= f.end)) {
        found.push({ name: 'oxygen', start: oStart, end: oEnd });
      }
    }
    found.sort((a, b) => a.start - b.start);

    const detectedStatus = getStatus(sentence);
    const status =
      detectedStatus === 'ADMINISTERED'
        ? 'PERFORMED'
        : ['NOT_ADMINISTERED', 'WITHHELD', 'PLANNED', 'UNCERTAIN'].includes(detectedStatus)
        ? detectedStatus
        : PROCEDURE_PERFORMED_PATTERN.test(sentence)
        ? 'PERFORMED'
        : 'NEEDS_REVIEW';
    const time = getTime(sentence);

    for (const proc of found) {
      const isOxygen = proc.name.toLowerCase().includes('oxygen');
      const flowRate = isOxygen ? sentence.match(OXYGEN_FLOW_PATTERN)?.groups?.value : undefined;
      const warnings: string[] = [];
      if (isOxygen && !flowRate) {
        warnings.push('MISSING_OXYGEN_FLOW_RATE');
      }
      if (time === 'Unspecified') {
        warnings.push('MISSING_EVENT_TIME');
      }
      const detailParts = [
        flowRate ? `Flow rate: ${flowRate} L/min` : null,
        extractProcedureDetailsText(sentence),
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
    patient,
    incident,
    handoverSummary,
    chiefComplaint: ccMatch ? ccMatch[1].trim() : null,
    disposition: dispMatch ? dispMatch[1].trim() : null,
    recordMetadata,
    warnings,
  };
}
