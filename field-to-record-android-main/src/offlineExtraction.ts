import type { NoteEntry } from './types';

type MedicationRule = {
  pattern: RegExp;
  normalizedName: string;
};

const MEDICATION_RULES: MedicationRule[] = [
  { pattern: /\bparacetamol\b/gi, normalizedName: 'paracetamol' },
  { pattern: /\bparacetomal\b/gi, normalizedName: 'paracetamol' },
  { pattern: /\bparacetomol\b/gi, normalizedName: 'paracetamol' },
  { pattern: /\bacetaminophen\b/gi, normalizedName: 'paracetamol' },
  { pattern: /\b(?:calpol|dolo|tylenol|crocin|panadol)\b/gi, normalizedName: 'paracetamol' },
  { pattern: /\b(?:ibuprofen|advil|motrin|brufen)\b/gi, normalizedName: 'ibuprofen' },
  { pattern: /\bmorphine\b/gi, normalizedName: 'morphine' },
  { pattern: /\baspirin\b/gi, normalizedName: 'aspirin' },
  { pattern: /\b(?:adrenaline|epinephrine|epipen)\b/gi, normalizedName: 'epinephrine' },
  { pattern: /\b(?:naloxone|narcan)\b/gi, normalizedName: 'naloxone' },
  { pattern: /\b(?:ondansetron|zofran)\b/gi, normalizedName: 'ondansetron' },
  { pattern: /\b(?:albuterol|salbutamol|ventolin)\b/gi, normalizedName: 'albuterol' },
  { pattern: /\bfentanyl\b/gi, normalizedName: 'fentanyl' },
  { pattern: /\bketamine\b/gi, normalizedName: 'ketamine' },
  { pattern: /\bmidazolam\b/gi, normalizedName: 'midazolam' },
  { pattern: /\b(?:nitroglycerin|nitroglycerine)\b/gi, normalizedName: 'nitroglycerin' },
];

const DOSE_PATTERN =
  /\b(?<value>\d+(?:\.\d+)?)\s*(?<unit>mg|mcg|µg|ug|g|mL|ml|cc|units?|tablets?|tabs?)\b/gi;
const BARE_STRENGTH_PATTERN =
  /\b(?<value>\d{2,4})(?!\s*(?:%|\/|mmHg|bpm|:|L\s*(?:\/|per)|LPM))\b/gi;
const ROUTE_PATTERN =
  /\b(?<route>intravenously|intravenous|IVPB|IV|intraosseously|intraosseous|IO|intramuscularly|intramuscular|IM|subcutaneously|subcutaneous|SC|orally|oral|PO|sublingually|sublingual|SL|inhaled|nebulized|topical|rectal)\b/gi;
const TIME_PATTERN = /\b\d{1,2}:\d{2}(?:\s*(?:AM|PM))?\b|\b(?:noon|midnight)\b/i;
const OXYGEN_EVENT_PATTERN =
  /\b(?:supplemental\s+oxygen|oxygen\s+(?:therapy|supply|support|administration)|(?:administer(?:ed|ing)?|gave|give|given|start(?:ed|ing)?|provided|supplied)\s+(?:the\s+)?oxygen)\b/i;
const OXYGEN_FLOW_PATTERN =
  /\b(?<value>\d+(?:\.\d+)?)\s*(?:L\s*(?:\/\s*(?:min|minute)|per\s+minute)|LPM|lit(?:er|re)s?\s+(?:per\s+)?minute)\b/i;

const ACTION_PATTERNS: Array<[RegExp, string]> = [
  [/\b(?:uncertain|possibly|maybe|not sure whether|unable to confirm)\b/i, 'UNCERTAIN'],
  [/\b(?:withheld|withhold|held)\b/i, 'WITHHELD'],
  [/\b(?:not given|not administered|was not given|was not administered)\b/i, 'NOT_ADMINISTERED'],
  [/\b(?:planned|plan(?:ned)?(?:\s+to)?|will administer|will give)\b/i, 'PLANNED'],
  [/\b(?:administered|gave|given|received)\b/i, 'ADMINISTERED'],
];

const normalizeRoute = (route: string | undefined) => {
  const normalized = route?.toLowerCase();
  if (!normalized) {
    return '';
  }
  if (/^(?:iv|ivpb|intravenous(?:ly)?)$/.test(normalized)) {
    return 'intravenous';
  }
  if (/^(?:po|oral(?:ly)?)$/.test(normalized)) {
    return 'oral';
  }
  if (/^(?:im|intramuscular(?:ly)?)$/.test(normalized)) {
    return 'intramuscular';
  }
  if (/^(?:io|intraosseous(?:ly)?)$/.test(normalized)) {
    return 'intraosseous';
  }
  if (/^(?:sc|subcutaneous(?:ly)?)$/.test(normalized)) {
    return 'subcutaneous';
  }
  if (/^(?:sl|sublingual(?:ly)?)$/.test(normalized)) {
    return 'sublingual';
  }
  if (normalized === 'nebulized') {
    return 'inhaled';
  }
  return normalized;
};

const getStatus = (text: string) =>
  ACTION_PATTERNS.find(([pattern]) => pattern.test(text))?.[1] ?? 'NEEDS_REVIEW';

const getTime = (text: string) => text.match(TIME_PATTERN)?.[0] ?? 'Unspecified';

const medicationMatches = (text: string) => {
  const matches: Array<{ name: string; start: number; end: number }> = [];
  for (const rule of MEDICATION_RULES) {
    rule.pattern.lastIndex = 0;
    for (const match of text.matchAll(rule.pattern)) {
      if (match.index === undefined) {
        continue;
      }
      matches.push({
        name: rule.normalizedName,
        start: match.index,
        end: match.index + match[0].length,
      });
    }
  }
  return matches.sort((left, right) => left.start - right.start);
};

const medicationEvents = (
  transcript: string,
): Array<{ position: number; entry: NoteEntry }> => {
  const entries: Array<{ position: number; entry: NoteEntry }> = [];
  const sentencePattern = /[^.!?;\n]+/g;
  for (const sentenceMatch of transcript.matchAll(sentencePattern)) {
    if (sentenceMatch.index === undefined) {
      continue;
    }
    const sentence = sentenceMatch[0];
    const matches = medicationMatches(sentence);
    for (let index = 0; index < matches.length; index += 1) {
      const medication = matches[index];
      const zoneStart =
        index === 0 ? 0 : Math.floor((matches[index - 1].end + medication.start) / 2);
      const zoneEnd =
        index + 1 === matches.length
          ? sentence.length
          : Math.floor((medication.end + matches[index + 1].start) / 2);
      const zone = sentence.slice(zoneStart, zoneEnd);
      if (/\b(?:allergic to|allergy to|history of|home meds?|takes)\b/i.test(
        sentence.slice(Math.max(0, medication.start - 40), medication.start),
      )) {
        continue;
      }
      const doseMatches = Array.from(zone.matchAll(DOSE_PATTERN));
      const bareStrength = Array.from(zone.matchAll(BARE_STRENGTH_PATTERN)).find(match => {
        const strengthStart = match.index ?? 0;
        return !doseMatches.some(dose => {
          const doseStart = dose.index ?? 0;
          return strengthStart >= doseStart && strengthStart < doseStart + dose[0].length;
        });
      });
      const dose = doseMatches[0] ?? bareStrength;
      const route = Array.from(zone.matchAll(ROUTE_PATTERN))[0]?.groups?.route;
      const status = getStatus(sentence);
      const warnings: string[] = [];
      if (!dose) {
        warnings.push('MISSING_DOSE');
      }
      if (!route) {
        warnings.push('MISSING_ROUTE');
      }
      if (getTime(zone) === 'Unspecified') {
        warnings.push('MISSING_EVENT_TIME');
      }
      if (status === 'NEEDS_REVIEW' || status === 'UNCERTAIN') {
        warnings.push('ADMINISTRATION_STATUS_UNCERTAIN');
      }
      const doseValue = dose?.groups?.value;
      const doseUnit = dose?.groups?.unit ?? (dose ? 'mg' : '');
      entries.push({
        position: sentenceMatch.index + medication.start,
        entry: {
          resource: 'MedicationAdministration',
          drug: medication.name,
          dosage: {
            value: doseValue ? Number(doseValue) : null,
            unit: doseUnit,
            route: normalizeRoute(route),
          },
          status,
          effectiveTime: getTime(zone),
          warnings,
        },
      });
    }
  }
  return entries;
};

const oxygenEvents = (
  transcript: string,
): Array<{ position: number; entry: NoteEntry }> => {
  const entries: Array<{ position: number; entry: NoteEntry }> = [];
  for (const sentenceMatch of transcript.matchAll(/[^.!?;\n]+/g)) {
    const sentence = sentenceMatch[0];
    const oxygenMatch = OXYGEN_EVENT_PATTERN.exec(sentence);
    if (!oxygenMatch) {
      continue;
    }
    const flowRate = sentence.match(OXYGEN_FLOW_PATTERN)?.groups?.value;
    const warnings = flowRate ? [] : ['MISSING_OXYGEN_FLOW_RATE'];
    const detectedStatus = getStatus(sentence);
    entries.push({
      position: (sentenceMatch.index ?? 0) + oxygenMatch.index,
      entry: {
        resource: 'Procedure',
        name: /oxygen\s+supply/i.test(sentence) ? 'Oxygen supply' : 'Oxygen therapy',
        details: flowRate ? `Flow rate: ${flowRate} L/min` : undefined,
        status: detectedStatus === 'ADMINISTERED' ? 'PERFORMED' : detectedStatus,
        performedTime: getTime(sentence),
        warnings,
      },
    });
  }
  return entries;
};

export function extractOfflineEntries(transcript: string): NoteEntry[] {
  return [...medicationEvents(transcript), ...oxygenEvents(transcript)]
    .sort((left, right) => left.position - right.position)
    .map(({ entry }) => entry);
}
