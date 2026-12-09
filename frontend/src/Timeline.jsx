import React, { useState } from 'react';
import {
  Heart,
  Activity,
  Pill,
  Syringe,
  Clock,
  AlertTriangle,
  FileCheck,
  CheckCircle2,
  FileText,
  FileDown,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  Stethoscope,
  Code2,
  Cpu
} from 'lucide-react';

const formatLocalTime = (ts, includeSeconds = false) => {
  if (!ts) return '';
  if (/^\d{2}:\d{2}(:\d{2})?$/.test(ts.trim())) return ts.trim();
  try {
    const d = new Date(ts);
    if (isNaN(d.getTime())) return ts;
    return d.toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      second: includeSeconds ? '2-digit' : undefined,
      hour12: false
    });
  } catch {
    return ts;
  }
};

function getVitalSeverity(type, value, secondary) {
  if (value == null) return null;
  if (type === 'bp') {
    if (value < 90) return { label: 'CRIT', cls: 'bg-[#ff4d4d] text-white' };
    if (value >= 160 || (secondary ?? 0) >= 100) return { label: 'HIGH', cls: 'bg-[#ffe600] text-black' };
    return { label: 'NORM', cls: 'bg-[#00e599] text-black' };
  }
  if (type === 'hr') {
    if (value < 50 || value > 130) return { label: 'CRIT', cls: 'bg-[#ff4d4d] text-white' };
    if (value > 100) return { label: 'HIGH', cls: 'bg-[#ffe600] text-black' };
    if (value < 60) return { label: 'LOW', cls: 'bg-[#ff914d] text-black' };
    return { label: 'NORM', cls: 'bg-[#00e599] text-black' };
  }
  if (type === 'spo2') {
    if (value < 90) return { label: 'CRIT', cls: 'bg-[#ff4d4d] text-white' };
    if (value < 94) return { label: 'LOW', cls: 'bg-[#ff914d] text-black' };
    return { label: 'NORM', cls: 'bg-[#00e599] text-black' };
  }
  if (type === 'rr') {
    if (value < 10 || value > 28) return { label: 'CRIT', cls: 'bg-[#ff4d4d] text-white' };
    if (value > 20) return { label: 'HIGH', cls: 'bg-[#ffe600] text-black' };
    if (value < 12) return { label: 'LOW', cls: 'bg-[#ff914d] text-black' };
    return { label: 'NORM', cls: 'bg-[#00e599] text-black' };
  }
  if (type === 'gcs') {
    if (value <= 8) return { label: 'CRIT', cls: 'bg-[#ff4d4d] text-white' };
    if (value < 15) return { label: 'LOW', cls: 'bg-[#ffe600] text-black' };
    return { label: 'NORM', cls: 'bg-[#00e599] text-black' };
  }
  if (type === 'bgl') {
    if (value < 60 || value > 300) return { label: 'CRIT', cls: 'bg-[#ff4d4d] text-white' };
    if (value < 70) return { label: 'LOW', cls: 'bg-[#ff914d] text-black' };
    if (value > 180) return { label: 'HIGH', cls: 'bg-[#ffe600] text-black' };
    return { label: 'NORM', cls: 'bg-[#00e599] text-black' };
  }
  return null;
}

function getMedStatusStyle(status) {
  switch (status) {
    case 'NOT_ADMINISTERED':
    case 'WITHHELD':
      return 'bg-[#ff4d4d] text-white';
    case 'PLANNED':
      return 'bg-[#00d2ff] text-black';
    case 'UNCERTAIN':
    case 'NEEDS_REVIEW':
      return 'bg-[#ffe600] text-black';
    default:
      return 'bg-[#00e599] text-black';
  }
}

function getObsStatusStyle(status) {
  if (status === 'NEGATED') return 'bg-[#00d2ff] text-black';
  if (status === 'UNCERTAIN') return 'bg-[#cc88ff] text-black';
  return 'bg-[#ffe600] text-black';
}

export default function Timeline({
  data,
  transcript,
  fhirBundle,
  edgeMetrics,
  processingTimeMs,
  onDownloadPDF,
  downloadingPDF,
  pdfDownloaded
}) {
  const [showTranscript, setShowTranscript] = useState(false);
  const [showFhir, setShowFhir] = useState(false);

  if (!data) {
    return (
      <div className="neo-box p-8 text-center bg-white dark:bg-[#111723] border-2.5 border-[#121826] dark:border-[#2d3a50] transition-colors duration-200">
        <div className="w-16 h-16 rounded-2xl bg-[#ffe600] border-2.5 border-[#121826] shadow-neo flex items-center justify-center mx-auto mb-4">
          <Activity className="w-8 h-8 text-[#121826] stroke-[2.5]" />
        </div>
        <h3 className="text-xl font-extrabold text-[#121826] dark:text-white tracking-tight">
          No Patient Record Processed Yet
        </h3>
        <p className="text-sm font-medium text-slate-600 dark:text-slate-400 mt-1.5 max-w-md mx-auto">
          Press <b className="text-black bg-[#ffe600] px-1.5 py-0.5 rounded border border-black">RECORD</b> above to dictate notes, choose a dispatch preset, or type into the clinical notes editor.
        </p>
      </div>
    );
  }

  const {
    patient,
    vitals,
    medications,
    procedures,
    observations,
    narrative_summary,
    flags_or_allergies,
    record_start_time
  } = data;

  const v0 = vitals && vitals.length > 0 ? vitals[0] : null;
  const vitalCards = v0
    ? [
        {
          label: 'BLOOD PRESSURE',
          val: v0.bp_systolic && v0.bp_diastolic ? `${v0.bp_systolic}/${v0.bp_diastolic}` : '—',
          unit: 'mmHg',
          sev: getVitalSeverity('bp', v0.bp_systolic, v0.bp_diastolic),
          bg: 'bg-[#ffe600]/25 dark:bg-[#ffe600]/15'
        },
        {
          label: 'HEART RATE',
          val: v0.heart_rate ?? '—',
          unit: 'BPM',
          sev: getVitalSeverity('hr', v0.heart_rate),
          bg: 'bg-[#ff4d4d]/20 dark:bg-[#ff4d4d]/20'
        },
        {
          label: 'SPO2 OXYGEN',
          val: v0.spo2 ? `${v0.spo2}%` : '—',
          unit: 'PULSE OX',
          sev: getVitalSeverity('spo2', v0.spo2),
          bg: 'bg-[#00e599]/25 dark:bg-[#00e599]/15'
        },
        {
          label: 'RESPIRATIONS',
          val: v0.respiratory_rate ?? '—',
          unit: 'BREATHS/MIN',
          sev: getVitalSeverity('rr', v0.respiratory_rate),
          bg: 'bg-[#ff914d]/20 dark:bg-[#ff914d]/20'
        },
        {
          label: 'GLASGOW GCS',
          val: v0.gcs ? `${v0.gcs}/15` : '—',
          unit: 'COMA SCORE',
          sev: getVitalSeverity('gcs', v0.gcs),
          bg: 'bg-[#cc88ff]/25 dark:bg-[#cc88ff]/15'
        },
        {
          label: 'BLOOD GLUCOSE',
          val: v0.blood_glucose ?? '—',
          unit: 'mg/dL',
          sev: getVitalSeverity('bgl', v0.blood_glucose),
          bg: 'bg-[#00d2ff]/20 dark:bg-[#00d2ff]/20'
        }
      ]
    : [];

  return (
    <div className="neo-box bg-white dark:bg-[#111723] border-2.5 border-[#121826] dark:border-[#2d3a50] p-6 transition-colors duration-200">
      {/* TOP HEADER */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b-[2.5px] border-[#121826] dark:border-[#2d3a50]">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#00e599] border-2 border-[#121826] shadow-neo-sm flex items-center justify-center text-[#121826]">
            <FileCheck className="w-5 h-5 stroke-[2.5]" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-extrabold text-[#121826] dark:text-white tracking-tight">
                Patient Handover Report
              </h2>
              <span className="neo-badge bg-[#00e599] text-black px-2 py-0.5">
                {patient?.transfer_status || 'FIELD TRANSFERRED'}
              </span>
            </div>
            <p className="text-xs font-semibold text-slate-600 dark:text-slate-400 mt-0.5">
              Standardized Clinical Handover • Sealed Prehospital ePCR-Lite Record
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="neo-badge bg-[#ffe600] text-black px-3.5 py-1.5 text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow-neo-sm">
            <FileText className="w-3.5 h-3.5" />
            Clinical Sheet
          </span>
          {onDownloadPDF && (
            <button
              onClick={onDownloadPDF}
              disabled={downloadingPDF}
              className="neo-btn bg-[#00e599] hover:bg-[#05d58f] text-black px-3.5 py-1.5 text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow-neo-sm cursor-pointer disabled:opacity-60 transition-all"
              title="Download verified clinical handover PDF"
            >
              {downloadingPDF ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin stroke-[2.5]" />
                  <span>Preparing...</span>
                </>
              ) : pdfDownloaded ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 stroke-[3]" />
                  <span>Downloaded!</span>
                </>
              ) : (
                <>
                  <FileDown className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>Download PDF</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* CLINICAL HANDOVER BODY */}
      <div className="space-y-6 pt-5">
        {/* Critical Clinical Alerts & Allergies */}
        {flags_or_allergies && flags_or_allergies.length > 0 && (
          <div className="p-4 rounded-xl bg-[#ff4d4d]/10 dark:bg-[#ff4d4d]/20 border-2.5 border-[#ff4d4d] shadow-neo-sm flex items-start gap-3">
            <div className="p-2 rounded-lg bg-[#ff4d4d] text-white border-2 border-black shrink-0">
              <AlertTriangle className="w-5 h-5 stroke-[2.5]" />
            </div>
            <div>
              <h4 className="text-xs font-black text-[#121826] dark:text-white uppercase tracking-wider">
                CRITICAL ALERTS & ALLERGIES
              </h4>
              <div className="flex flex-wrap gap-2 mt-1.5">
                {flags_or_allergies.map((flag, idx) => (
                  <span key={idx} className="neo-badge bg-[#ff4d4d] text-white px-2.5 py-1">
                    {flag}
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Demographics & Dispatch Banner */}
        <div className="p-4 rounded-xl bg-[#faf8f2] dark:bg-[#0b0f17] border-2 border-[#121826] dark:border-[#2d3a50] shadow-neo-sm space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div>
              <span className="text-[10px] font-extrabold text-slate-500 dark:text-slate-400 uppercase tracking-widest block font-mono">
                PATIENT DEMOGRAPHICS
              </span>
              <p className="text-base font-extrabold text-[#121826] dark:text-white mt-0.5">
                {patient?.age ? `${patient.age} Y/O` : 'Adult'} • {patient?.gender || 'Unknown'}
              </p>
            </div>
            <div>
              <span className="text-[10px] font-extrabold text-slate-500 dark:text-slate-400 uppercase tracking-widest block font-mono">
                CHIEF COMPLAINT
              </span>
              <span className="inline-block mt-0.5 text-xs font-extrabold px-2 py-0.5 bg-[#ffe600] border border-[#121826] rounded text-black truncate max-w-full">
                {patient?.chief_complaint || 'Acute Presentation'}
              </span>
            </div>
            <div>
              <span className="text-[10px] font-extrabold text-slate-500 dark:text-slate-400 uppercase tracking-widest block font-mono">
                RESPONDING UNIT
              </span>
              <span className="inline-block mt-0.5 text-xs font-extrabold px-2 py-0.5 bg-[#00d2ff] border border-[#121826] rounded text-black font-mono">
                {patient?.call_sign_or_unit || 'Medic 1'}
              </span>
            </div>
            <div>
              <span className="text-[10px] font-extrabold text-slate-500 dark:text-slate-400 uppercase tracking-widest block font-mono">
                ENCOUNTER REF
              </span>
              <p className="text-xs font-mono font-bold text-slate-800 dark:text-slate-200 mt-1 truncate">
                {patient?.incident_id || 'ENC-PENDING'}
              </p>
            </div>
          </div>

          {(record_start_time || edgeMetrics) && (
            <div className="pt-2.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2 text-[10px] font-mono font-bold">
              {record_start_time && (
                <span className="px-2 py-0.5 rounded bg-[#ffe600]/20 border border-[#ffe600] text-slate-900 dark:text-[#ffe600]">
                  RECORD START: {record_start_time}
                </span>
              )}
              {edgeMetrics?.asr_engine && (
                <span className="px-2 py-0.5 rounded bg-slate-200 dark:bg-[#172030] text-slate-800 dark:text-[#00d2ff] flex items-center gap-1">
                  <Cpu className="w-3 h-3" /> ASR: {edgeMetrics.asr_engine} ({edgeMetrics.asr_duration_ms}ms)
                </span>
              )}
              {(edgeMetrics?.text_to_json_engine || edgeMetrics?.slm_engine) && (
                <span className="px-2 py-0.5 rounded bg-slate-200 dark:bg-[#172030] text-slate-800 dark:text-[#00e599]">
                  JSON: {edgeMetrics.text_to_json_engine || edgeMetrics.slm_engine} ({edgeMetrics.slm_duration_ms}ms)
                </span>
              )}
              {processingTimeMs ? (
                <span className="px-2 py-0.5 rounded bg-slate-200 dark:bg-[#172030] text-slate-700 dark:text-slate-300">
                  TOTAL: {Math.round(processingTimeMs)}ms
                </span>
              ) : null}
            </div>
          )}
        </div>

        {/* Physiological Vital Signs HUD */}
        {vitalCards.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-2.5">
              <h3 className="text-xs font-black text-[#121826] dark:text-white uppercase tracking-wider flex items-center gap-1.5">
                <Heart className="w-4 h-4 text-[#ff4d4d] stroke-[2.5]" />
                PHYSIOLOGICAL VITAL SIGNS
              </h3>
              <span className="text-[10px] font-mono font-bold text-slate-500 dark:text-slate-400 uppercase">
                RECORDED: {v0.timestamp ? formatLocalTime(v0.timestamp) : 'ON SCENE'}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3">
              {vitalCards.map(vc => (
                <div
                  key={vc.label}
                  className={`p-3 rounded-xl ${vc.bg} border-2 border-[#121826] dark:border-[#2d3a50] shadow-neo-sm text-center flex flex-col justify-between`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[9px] font-extrabold text-slate-600 dark:text-slate-300 uppercase font-mono truncate">
                      {vc.label}
                    </span>
                    {vc.sev && (
                      <span className={`px-1.5 py-0.5 rounded text-[9px] font-black font-mono border border-black ${vc.sev.cls}`}>
                        {vc.sev.label}
                      </span>
                    )}
                  </div>
                  <p className="text-xl font-black text-[#121826] dark:text-white mt-1 font-mono">
                    {vc.val}
                  </p>
                  <span className="text-[9px] font-bold text-slate-500 dark:text-slate-400 uppercase">
                    {vc.unit}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Medications */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-xs font-black text-[#121826] dark:text-white uppercase tracking-wider flex items-center gap-1.5">
              <Pill className="w-4 h-4 text-[#00d2ff] stroke-[2.5]" />
              MEDICATIONS & FLUIDS ({medications?.length || 0})
            </h3>
          </div>

          {medications && medications.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {medications.map((m, idx) => (
                <div
                  key={idx}
                  className="p-4 rounded-xl bg-white dark:bg-[#172030] border-2 border-[#121826] dark:border-[#2d3a50] shadow-neo-sm flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <h4 className="text-base font-extrabold text-[#121826] dark:text-white tracking-tight">
                        {m.name}
                      </h4>
                      <span className={`neo-badge px-2 py-0.5 text-[10px] ${getMedStatusStyle(m.status)}`}>
                        {(m.status || 'ADMINISTERED').replace(/_/g, ' ')}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 my-2">
                      <span className="neo-badge bg-[#ffe600] text-black px-2 py-0.5 font-mono">
                        {m.dose ? `${m.dose} ${m.unit || ''}`.trim() : 'Dose Unspecified'}
                      </span>
                      <span className="neo-badge bg-slate-100 dark:bg-[#0b0f17] text-slate-800 dark:text-slate-200 px-2 py-0.5 font-mono">
                        {m.route || 'Route Unspecified'}
                      </span>
                    </div>

                    {m.reason && (
                      <p className="text-xs font-bold text-slate-700 dark:text-slate-300 mt-1">
                        Indication: {m.reason}
                      </p>
                    )}

                    {m.raw_term && (
                      <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300 bg-[#faf8f2] dark:bg-[#0b0f17] px-2 py-1 rounded border border-slate-300 dark:border-slate-700 mt-2">
                        <b className="text-black dark:text-white">Spoken:</b> "{m.raw_term}"
                      </div>
                    )}

                    {m.warnings && m.warnings.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mt-2">
                        {m.warnings.map((w, wi) => (
                          <span
                            key={wi}
                            className="text-[9px] font-mono font-black px-1.5 py-0.5 rounded bg-[#ff4d4d]/15 border border-[#ff4d4d] text-[#ff4d4d]"
                          >
                            {w}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="mt-3 pt-2.5 border-t-2 border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs font-mono font-bold text-slate-600 dark:text-slate-400">
                    <span className="flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-black dark:text-white stroke-[2.5]" />
                      {m.relative_time_phrase || (m.timestamp ? formatLocalTime(m.timestamp) : 'On scene')}
                    </span>
                    {m.timestamp && (
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">
                        {formatLocalTime(m.timestamp, true)}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs font-bold text-slate-500 dark:text-slate-400 italic p-3.5 rounded-xl bg-[#faf8f2] dark:bg-[#0b0f17] border-2 border-dashed border-slate-300 dark:border-slate-700">
              No medications documented during this encounter.
            </p>
          )}
        </div>

        {/* Procedures */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-xs font-black text-[#121826] dark:text-white uppercase tracking-wider flex items-center gap-1.5">
              <Syringe className="w-4 h-4 text-[#00e599] stroke-[2.5]" />
              PROCEDURES & INTERVENTIONS ({procedures?.length || 0})
            </h3>
          </div>

          {procedures && procedures.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {procedures.map((p, idx) => (
                <div
                  key={idx}
                  className="p-4 rounded-xl bg-white dark:bg-[#172030] border-2 border-[#121826] dark:border-[#2d3a50] shadow-neo-sm flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2 mb-1.5">
                      <h4 className="text-base font-extrabold text-[#121826] dark:text-white tracking-tight flex items-center gap-1.5">
                        {p.name}
                        <CheckCircle2 className="w-4 h-4 text-[#00e599] stroke-[3]" />
                      </h4>
                      <span className="neo-badge bg-[#00e599] text-black px-1.5 py-0.5 text-[10px]">
                        {p.status || (p.success ? 'PERFORMED' : 'ATTEMPTED')}
                      </span>
                    </div>

                    <div className="space-y-1 text-xs text-slate-700 dark:text-slate-300 my-2">
                      <p>
                        <b className="text-black dark:text-white">Site:</b> {p.site || 'Standard anatomic site'}
                      </p>
                      {p.details && <p className="text-slate-600 dark:text-slate-400">{p.details}</p>}
                      {p.confirmation_time && (
                        <p className="text-[#00d2ff] font-mono font-bold">
                          Confirmed: {p.confirmation_time}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="mt-3 pt-2.5 border-t-2 border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs font-mono font-bold text-slate-600 dark:text-slate-400">
                    <span className="flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-black dark:text-white stroke-[2.5]" />
                      {p.relative_time_phrase || (p.timestamp ? formatLocalTime(p.timestamp) : 'En route / Scene')}
                    </span>
                    {p.timestamp && (
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">
                        {formatLocalTime(p.timestamp, true)}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs font-bold text-slate-500 dark:text-slate-400 italic p-3.5 rounded-xl bg-[#faf8f2] dark:bg-[#0b0f17] border-2 border-dashed border-slate-300 dark:border-slate-700">
              No invasive procedures logged.
            </p>
          )}
        </div>

        {/* Clinical Observations (Field-to-Record Polarity) */}
        {observations && observations.length > 0 && (
          <div>
            <h3 className="text-xs font-black text-[#121826] dark:text-white uppercase tracking-wider mb-2.5 flex items-center gap-1.5">
              <Stethoscope className="w-4 h-4 text-[#cc88ff] stroke-[2.5]" />
              CLINICAL OBSERVATIONS & PERTINENT NEGATIVES ({observations.length})
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
              {observations.map((obs) => (
                <div
                  key={obs.observation_id}
                  className="p-3 rounded-xl bg-[#faf8f2] dark:bg-[#0b0f17] border-2 border-[#121826] dark:border-[#2d3a50] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-extrabold text-[#121826] dark:text-white truncate">
                      {obs.observation}
                    </p>
                    {obs.event_time && (
                      <span className="text-[10px] font-mono text-slate-500">{obs.event_time}</span>
                    )}
                  </div>
                  <span className={`neo-badge px-2 py-0.5 text-[10px] shrink-0 ${getObsStatusStyle(obs.status)}`}>
                    {obs.status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Objective Clinical Narrative */}
        {narrative_summary && (
          <div>
            <h3 className="text-xs font-black text-[#121826] dark:text-white uppercase tracking-wider mb-2">
              OBJECTIVE CLINICAL NARRATIVE
            </h3>
            <div className="p-4 rounded-xl bg-[#faf8f2] dark:bg-[#0b0f17] border-2 border-[#121826] dark:border-[#2d3a50] shadow-neo-sm text-xs font-medium text-slate-800 dark:text-slate-200 leading-relaxed font-sans">
              {narrative_summary}
            </div>
          </div>
        )}

        {/* Collapsible Raw Transcript & FHIR Bundle Inspectors */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-xl border-2 border-[#121826] dark:border-[#2d3a50] bg-[#faf8f2] dark:bg-[#0b0f17] p-3">
            <button
              type="button"
              onClick={() => setShowTranscript(v => !v)}
              className="w-full flex items-center justify-between text-xs font-black uppercase tracking-wider text-[#121826] dark:text-white cursor-pointer"
            >
              <span className="flex items-center gap-1.5">
                <FileText className="w-4 h-4 text-[#ffe600]" />
                Raw Transcript
              </span>
              {showTranscript ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {showTranscript && (
              <pre className="mt-2.5 text-[11px] font-mono text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words">
                {transcript || 'No raw transcript available.'}
              </pre>
            )}
          </div>

          <div className="rounded-xl border-2 border-[#121826] dark:border-[#2d3a50] bg-[#faf8f2] dark:bg-[#0b0f17] p-3">
            <button
              type="button"
              onClick={() => setShowFhir(v => !v)}
              className="w-full flex items-center justify-between text-xs font-black uppercase tracking-wider text-[#121826] dark:text-white cursor-pointer"
            >
              <span className="flex items-center gap-1.5">
                <Code2 className="w-4 h-4 text-[#00d2ff]" />
                FHIR-lite Bundle {fhirBundle?.id ? `(${fhirBundle.total} resources)` : ''}
              </span>
              {showFhir ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {showFhir && (
              <pre className="mt-2.5 max-h-60 overflow-auto text-[10px] font-mono text-slate-700 dark:text-[#00d2ff] whitespace-pre-wrap break-words">
                {JSON.stringify(fhirBundle || data.structured_events_json || data, null, 2)}
              </pre>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
