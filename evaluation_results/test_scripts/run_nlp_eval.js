/* eslint-disable no-console */
/**
 * Reproducible evaluation script that executes Cortex Nova's ACTUAL TypeScript
 * clinical NLP extraction, JSON payload builder, FHIR R4 serializer, and
 * canonical SHA-256 hashing directly from src/ via @babel/core (no mock NLP).
 *
 * Usage (from repository root):
 *   node evaluation_results/test_scripts/run_nlp_eval.js
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');
const babel = require('@babel/core');
const { performance } = require('perf_hooks');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const EVAL_DIR = path.resolve(__dirname, '..');

// Register on-the-fly Babel TS transpilation strictly inside this process.
const origLoad = Module._extensions['.js'];
const cache = new Map();
function loadTs(filename) {
  const abs = path.resolve(filename);
  if (cache.has(abs)) {
    return cache.get(abs).exports;
  }
  const source = fs.readFileSync(abs, 'utf8');
  const { code } = babel.transformSync(source, {
    filename: abs,
    presets: [require.resolve('@react-native/babel-preset')],
    babelrc: false,
    configFile: false,
  });
  const mod = new Module(abs);
  mod.filename = abs;
  mod.paths = Module._nodeModulePaths(path.dirname(abs));
  const origReq = mod.require.bind(mod);
  mod.require = reqPath => {
    if (reqPath.startsWith('.')) {
      const base = path.resolve(path.dirname(abs), reqPath);
      for (const ext of ['', '.ts', '.tsx', '.js', '.json']) {
        const candidate = base + ext;
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          if (candidate.endsWith('.json')) {
            return JSON.parse(fs.readFileSync(candidate, 'utf8'));
          }
          if (candidate.endsWith('.ts') || candidate.endsWith('.tsx')) {
            return loadTs(candidate);
          }
          return origReq(candidate);
        }
      }
    }
    return origReq(reqPath);
  };
  cache.set(abs, mod);
  mod._compile(code, abs);
  return mod.exports;
}
void origLoad;

const { extractOfflineNoteData } = loadTs(
  path.join(REPO_ROOT, 'src/features/clinical-note/nlp/offlineExtraction.ts'),
);
const { buildPdfJsonFromNote } = loadTs(
  path.join(REPO_ROOT, 'src/features/export/utils/pdfPayload.ts'),
);
const { buildFhirR4Bundle } = loadTs(
  path.join(REPO_ROOT, 'src/features/export/utils/fhirExport.ts'),
);
const { canonicalJson, sha256Hex } = loadTs(
  path.join(REPO_ROOT, 'src/core/crypto/sha256.ts'),
);

function normalizeWords(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s/.-]+/g, ' ')
    .replace(/[.,]+(\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

function computeWer(refText, hypText) {
  const ref = normalizeWords(refText);
  const hyp = normalizeWords(hypText);
  const n = ref.length;
  const m = hyp.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = 0; i <= n; i++) dp[i][0] = i;
  for (let j = 0; j <= m; j++) dp[0][j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const cost = ref[i - 1] === hyp[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
    }
  }
  const edits = dp[n][m];
  return {
    refWords: n,
    hypWords: m,
    edits,
    wer: n > 0 ? edits / n : 0,
    accuracy: n > 0 ? Math.max(0, 1 - edits / n) : 0,
  };
}

function validateClinicalNoteSchema(payload) {
  const required = [
    'resourceType',
    'encounterId',
    'auditHash',
    'reviewStatus',
    'entry',
    'recordMeta',
  ];
  for (const key of required) {
    if (!(key in payload) || payload[key] === undefined) {
      return { valid: false, reason: `Missing ${key}` };
    }
  }
  if (!Array.isArray(payload.entry)) {
    return { valid: false, reason: 'entry is not an array' };
  }
  if (typeof payload.recordMeta !== 'object' || payload.recordMeta === null) {
    return { valid: false, reason: 'recordMeta invalid' };
  }
  for (const e of payload.entry) {
    if (e.resource === 'MedicationAdministration') {
      if (!e.drug || !e.dosage || typeof e.dosage !== 'object') {
        return { valid: false, reason: 'Invalid MedicationAdministration entry' };
      }
    } else if (e.resource === 'Procedure') {
      if (!e.name) {
        return { valid: false, reason: 'Invalid Procedure entry' };
      }
    }
  }
  return { valid: true };
}

function prf(tp, fp, fn) {
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return { tp, fp, fn, precision, recall, f1 };
}

function norm(v) {
  return String(v || '').trim().toLowerCase();
}

function runPipeline(transcript, id) {
  const tExtract0 = performance.now();
  const data = extractOfflineNoteData(transcript);
  const extractMs = performance.now() - tExtract0;

  const tJson0 = performance.now();
  const baseNote = {
    resourceType: 'Bundle',
    encounterId: id,
    timestamp: '2026-12-23T12:00:00Z',
    unit: 'Medic 1',
    clinician: 'Eval Paramedic',
    title: data.entry
      .map(e => (e.resource === 'MedicationAdministration' ? e.drug : e.name))
      .join(' + ') || 'Clinical handover note',
    transcript,
    reviewStatus: 'APPROVED',
    sealScope: 'local',
    auditHash: '',
    ...data,
  };
  const payloadJson = canonicalJson(baseNote);
  const payloadHash = sha256Hex(payloadJson);
  const blockHash = sha256Hex(
    JSON.stringify([
      'v2',
      baseNote.encounterId,
      baseNote.timestamp,
      baseNote.unit,
      baseNote.clinician,
      baseNote.title,
      transcript,
      payloadHash,
      '0'.repeat(64),
    ]),
  );
  const sealedNote = {
    ...baseNote,
    auditHash: blockHash,
    payloadHash,
    previousHash: '0'.repeat(64),
  };
  const pdfPayload = buildPdfJsonFromNote(sealedNote, transcript, true, {
    includeTranscript: true,
    hospital: { hospital_name: 'City General Hospital (Synthetic)' },
  });
  const fhirBundle = buildFhirR4Bundle(sealedNote);
  const jsonMs = performance.now() - tJson0;
  const schemaCheck = validateClinicalNoteSchema(pdfPayload);

  return { data, sealedNote, pdfPayload, fhirBundle, extractMs, jsonMs, schemaCheck };
}

const corpusPath = path.join(
  EVAL_DIR,
  'reference_transcripts',
  'clinical_eval_corpus.json',
);
const corpus = JSON.parse(fs.readFileSync(corpusPath, 'utf8'));

// Counters for entity-level P/R/F1 across all 10 cases.
const counts = {
  medication: { tp: 0, fp: 0, fn: 0 },
  dosage: { correct: 0, total: 0 },
  route: { correct: 0, total: 0 },
  procedure: { tp: 0, fp: 0, fn: 0 },
  vital: { tp: 0, fp: 0, fn: 0 },
  priorCondition: { tp: 0, fp: 0, fn: 0 },
  allergy: { tp: 0, fp: 0, fn: 0 },
  demographicAge: { correct: 0, total: 0 },
  demographicSex: { correct: 0, total: 0 },
  schemaValid: 0,
  totalCases: corpus.length,
};

const perCase = [];
const jsonDir = path.join(EVAL_DIR, 'clinical_json');
fs.mkdirSync(jsonDir, { recursive: true });

for (const c of corpus) {
  const res = runPipeline(c.transcript, `EVAL-${c.id.toUpperCase()}`);
  if (res.schemaCheck.valid) counts.schemaValid += 1;

  // Save sample clinical JSONs for the 15s, 30s, 60s reference cases.
  if (c.id.startsWith('case_01_') || c.id.startsWith('case_02_') || c.id.startsWith('case_03_')) {
    fs.writeFileSync(
      path.join(jsonDir, `${c.id}_clinical_note.json`),
      JSON.stringify(res.pdfPayload, null, 2),
      'utf8',
    );
    fs.writeFileSync(
      path.join(jsonDir, `${c.id}_fhir_r4.json`),
      JSON.stringify(res.fhirBundle, null, 2),
      'utf8',
    );
  }

  // Demographics
  if (c.expected.patient.age !== undefined) {
    counts.demographicAge.total += 1;
    if (res.data.patient?.age === c.expected.patient.age) {
      counts.demographicAge.correct += 1;
    }
  }
  if (c.expected.patient.sex !== undefined) {
    counts.demographicSex.total += 1;
    if (norm(res.data.patient?.sex) === norm(c.expected.patient.sex)) {
      counts.demographicSex.correct += 1;
    }
  }

  // Medications (exclude HOME_MED status when matching acute meds? Track all extracted meds!)
  const actualMeds = res.data.entry.filter(
    e => e.resource === 'MedicationAdministration' && e.status !== 'HOME_MED',
  );
  const usedActual = new Set();
  for (const exp of c.expected.medications) {
    const matchIdx = actualMeds.findIndex(
      (a, idx) => !usedActual.has(idx) && norm(a.drug) === norm(exp.drug),
    );
    if (matchIdx >= 0) {
      usedActual.add(matchIdx);
      counts.medication.tp += 1;
      const act = actualMeds[matchIdx];
      counts.dosage.total += 1;
      const expVal = exp.dose_value;
      const actVal = act.dosage?.value ?? null;
      if (expVal === actVal && norm(exp.unit) === norm(act.dosage?.unit || '')) {
        counts.dosage.correct += 1;
      }
      counts.route.total += 1;
      if (norm(exp.route) === norm(act.dosage?.route || act.route || '')) {
        counts.route.correct += 1;
      }
    } else {
      counts.medication.fn += 1;
      counts.dosage.total += 1;
      counts.route.total += 1;
    }
  }
  counts.medication.fp += actualMeds.length - usedActual.size;

  // Procedures
  const actualProcs = res.data.entry
    .filter(e => e.resource === 'Procedure')
    .map(e => norm(e.name));
  const usedProc = new Set();
  for (const expP of c.expected.procedures) {
    const idx = actualProcs.findIndex(
      (a, i) => !usedProc.has(i) && (a === norm(expP) || a.includes(norm(expP)) || norm(expP).includes(a)),
    );
    if (idx >= 0) {
      usedProc.add(idx);
      counts.procedure.tp += 1;
    } else {
      counts.procedure.fn += 1;
    }
  }
  counts.procedure.fp += actualProcs.length - usedProc.size;

  // Vitals
  const actualVitals = (res.data.vitals || []).map(v => ({
    label: norm(v.label),
    value: norm(v.value),
  }));
  const usedV = new Set();
  for (const ev of c.expected.vitals) {
    const idx = actualVitals.findIndex(
      (av, i) => !usedV.has(i) && av.label === norm(ev.label) && av.value === norm(ev.value),
    );
    if (idx >= 0) {
      usedV.add(idx);
      counts.vital.tp += 1;
    } else {
      counts.vital.fn += 1;
    }
  }
  counts.vital.fp += actualVitals.length - usedV.size;

  // Prior conditions (check substring match against historicalContext)
  const actualHist = (res.data.historicalContext || []).map(norm);
  const usedH = new Set();
  for (const eh of c.expected.prior_conditions) {
    const idx = actualHist.findIndex(ah => ah.includes(norm(eh)));
    if (idx >= 0) {
      usedH.add(idx);
      counts.priorCondition.tp += 1;
    } else {
      counts.priorCondition.fn += 1;
    }
  }
  // Allergies
  const actualAllergies = (res.data.allergiesStructured || []).map(a => norm(a.allergen));
  const usedA = new Set();
  for (const ea of c.expected.allergies) {
    const idx = actualAllergies.findIndex(
      (aa, i) => !usedA.has(i) && aa.includes(norm(ea)),
    );
    if (idx >= 0) {
      usedA.add(idx);
      counts.allergy.tp += 1;
    } else {
      counts.allergy.fn += 1;
    }
  }
  counts.allergy.fp += actualAllergies.length - usedA.size;

  perCase.push({
    id: c.id,
    extractMs: Number(res.extractMs.toFixed(3)),
    jsonMs: Number(res.jsonMs.toFixed(3)),
    schemaValid: res.schemaCheck.valid,
    actualMeds: actualMeds.map(m => `${m.drug} ${m.dosage?.value ?? ''}${m.dosage?.unit ?? ''} ${m.dosage?.route ?? ''}`.trim()),
    actualProcs,
    actualVitals: (res.data.vitals || []).map(v => `${v.label}:${v.value}`),
    actualAllergies,
    actualHist,
    conflicts: res.data.allergyMedicationConflicts || [],
    warnings: res.data.warnings || [],
  });
}

// 10 repeated timing runs on the 30s reference transcript (case_02)
const ref30 = corpus[1].transcript;
const nlp30Runs = [];
for (let i = 0; i < 10; i++) {
  const r = runPipeline(ref30, `TIMING-30S-RUN-${i + 1}`);
  nlp30Runs.push({
    run: i + 1,
    extractMs: Number(r.extractMs.toFixed(3)),
    jsonMs: Number(r.jsonMs.toFixed(3)),
    schemaValid: r.schemaCheck.valid,
  });
}

// Also compute WER & downstream NLP JSON if on-device ASR benchmark files exist
const asrResults = {};
for (const eng of ['medasr_durations', 'whisper_durations', 'medasr_30s_10runs', 'whisper_30s_10runs']) {
  const p = path.join(EVAL_DIR, `bench_${eng}.json`);
  if (!fs.existsSync(p)) continue;
  const rows = JSON.parse(fs.readFileSync(p, 'utf8'));
  const refMap = {
    handover_15s: corpus[0].transcript,
    handover_30s: corpus[1].transcript,
    handover_60s: corpus[2].transcript,
  };
  asrResults[eng] = rows.map(row => {
    const ref = refMap[row.id] || '';
    const wer = computeWer(ref, row.text || '');
    const pipe = runPipeline(row.text || '', `ASR-${eng}-${row.id}`);
    if (eng.endsWith('_durations')) {
      fs.writeFileSync(
        path.join(jsonDir, `${eng}_${row.id}_clinical_note.json`),
        JSON.stringify(pipe.pdfPayload, null, 2),
        'utf8',
      );
    }
    return {
      ...row,
      wer: Number(wer.wer.toFixed(4)),
      accuracy: Number(wer.accuracy.toFixed(4)),
      refWords: wer.refWords,
      hypWords: wer.hypWords,
      edits: wer.edits,
      extractMs: Number(pipe.extractMs.toFixed(3)),
      jsonMs: Number(pipe.jsonMs.toFixed(3)),
      schemaValid: pipe.schemaCheck.valid,
    };
  });
}

const totalTp =
  counts.medication.tp +
  counts.procedure.tp +
  counts.vital.tp +
  counts.priorCondition.tp +
  counts.allergy.tp;
const totalFp =
  counts.medication.fp +
  counts.procedure.fp +
  counts.vital.fp +
  counts.priorCondition.fp +
  counts.allergy.fp;
const totalFn =
  counts.medication.fn +
  counts.procedure.fn +
  counts.vital.fn +
  counts.priorCondition.fn +
  counts.allergy.fn;

const summary = {
  generatedAt: new Date().toISOString(),
  corpusSize: corpus.length,
  counts,
  metrics: {
    medication: prf(counts.medication.tp, counts.medication.fp, counts.medication.fn),
    procedure: prf(counts.procedure.tp, counts.procedure.fp, counts.procedure.fn),
    vital: prf(counts.vital.tp, counts.vital.fp, counts.vital.fn),
    priorCondition: prf(counts.priorCondition.tp, counts.priorCondition.fp, counts.priorCondition.fn),
    allergy: prf(counts.allergy.tp, counts.allergy.fp, counts.allergy.fn),
    overallEntities: prf(totalTp, totalFp, totalFn),
    dosageAccuracy: counts.dosage.correct / counts.dosage.total,
    routeAccuracy: counts.route.correct / counts.route.total,
    ageAccuracy: counts.demographicAge.correct / counts.demographicAge.total,
    sexAccuracy: counts.demographicSex.correct / counts.demographicSex.total,
    schemaSuccessRate: counts.schemaValid / counts.totalCases,
  },
  nlp30Runs,
  perCase,
  asrResults,
};

fs.writeFileSync(
  path.join(EVAL_DIR, 'nlp_eval_summary.json'),
  JSON.stringify(summary, null, 2),
  'utf8',
);
console.log('NLP_EVAL_DONE');
console.log(JSON.stringify(summary.metrics, null, 2));
