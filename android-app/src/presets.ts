export interface DispatchPreset {
  id: string;
  label: string;
  tag: string;
  unit: string;
  text: string;
}

export const DISPATCH_PRESETS: DispatchPreset[] = [
  {
    id: 'stemi',
    label: 'STEMI / Chest Pain',
    tag: 'CARDIAC',
    unit: 'Medic 4',
    text:
      'Medic 4 on scene. 65-year-old male with severe chest pain and penicillin allergy. ' +
      'Administered 324 mg aspirin orally and 0.4 sublingual nitro 5 mins ago. ' +
      'Started 18g IV in left AC, 12-lead ECG completed. Normal saline wide open. ' +
      'Vitals: BP 140/90, HR 88, SpO2 96%, RR 18, GCS 15.',
  },
  {
    id: 'overdose',
    label: 'Opioid Overdose',
    tag: 'TOX / AIRWAY',
    unit: 'Rescue 2',
    text:
      'Rescue 2 on scene. 34-year-old male unresponsive with suspected opioid overdose. ' +
      'Administered 2 mg naloxone intranasal 3 mins ago and performed BVM ventilation. ' +
      'Patient denied chest pain after arousal. ' +
      'Vitals: BP 112/74, HR 96, SpO2 94%, RR 14, GCS 13, blood sugar 104.',
  },
  {
    id: 'anaphylaxis',
    label: 'Anaphylaxis / Resp',
    tag: 'RESPIRATORY',
    unit: 'Medic 7',
    text:
      'Medic 7 on scene. 28-year-old female with anaphylaxis and shortness of breath. ' +
      'Administered 0.3 mg epinephrine IM and 2.5 mg albuterol nebulized at 10:15 AM. ' +
      'Morphine was withheld. Vitals: BP 88/54, HR 128, SpO2 89%, RR 28, GCS 15.',
  },
  {
    id: 'audit',
    label: 'Negation & Audit Demo',
    tag: 'Audit Sample',
    unit: 'Medic 9',
    text:
      'Starting the patient record at 5:10 PM. At 5:12 PM paracetamol 500 mg orally was administered for fever. ' +
      'Considered morphine 4 mg IV, but it was not administered. ' +
      'Planned to administer 4 mg ondansetron. ' +
      'At approximately 5:20 PM, wound dressing was performed. ' +
      'At 5:35 PM, the medic confirmed the wound dressing entry. ' +
      'Patient denied dizziness but reported ongoing nausea. BP 126/78, HR 84, SpO2 98%.',
  },
];
