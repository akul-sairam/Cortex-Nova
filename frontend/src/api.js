/**
 * api.js - Client HTTP abstraction layer for Edge EMS AI Backend
 */

const API_BASE = '/api';

/**
 * Fetch edge system health and telemetry
 */
export async function fetchHealth() {
  const res = await fetch(`${API_BASE}/health`);
  if (!res.ok) throw new Error(`Health check failed: ${res.statusText}`);
  return await res.json();
}

/**
 * Process typed paramedic clinical notes end-to-end
 */
export async function processClinicalText(text, encounterId = null, callSign = 'Medic 1') {
  const res = await fetch(`${API_BASE}/process-text`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      encounter_id: encounterId,
      call_sign: callSign
    })
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || 'Failed to process clinical notes.');
  }
  return await res.json();
}

/**
 * Process recorded audio blob end-to-end (ASR -> SLM -> Normalizer -> Ledger)
 */
export async function processClinicalAudio(audioBlob, encounterId = null, callSign = 'Medic 1') {
  const formData = new FormData();
  formData.append('file', audioBlob, 'ems_audio.webm');
  if (encounterId) formData.append('encounter_id', encounterId);
  if (callSign) formData.append('call_sign', callSign);

  const res = await fetch(`${API_BASE}/process-audio`, {
    method: 'POST',
    body: formData
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || 'Audio processing pipeline failed.');
  }
  return await res.json();
}

/**
 * Open an inline PDF response for browser preview and printing.
 */
export function getHandoverPDFPreviewUrl(encounterId) {
  return `${API_BASE}/download-pdf/${encodeURIComponent(encounterId)}?inline=true`;
}

function responseErrorMessage(response, fallback) {
  return response.json()
    .then((body) => {
      const detail = body?.detail;
      return typeof detail === 'string' ? detail : detail ? JSON.stringify(detail) : fallback;
    })
    .catch(() => fallback);
}

function filenameFromResponse(response, fallback) {
  const disposition = response.headers.get('Content-Disposition') || '';
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const ordinary = disposition.match(/filename="?([^";]+)"?/i);
  let candidate = ordinary?.[1];
  if (encoded) {
    try {
      candidate = decodeURIComponent(encoded[1]);
    } catch {
      candidate = ordinary?.[1];
    }
  }
  return (candidate || fallback).replace(/[\\/:*?"<>|]/g, '_');
}

function triggerPdfDownload(blob, filename) {
  const blobUrl = window.URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.style.display = 'none';
  anchor.href = blobUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => {
    window.URL.revokeObjectURL(blobUrl);
    anchor.remove();
  }, 30000);
}

/**
 * Fetch a verified ledger PDF, falling back to a local-data POST export when needed.
 */
export async function downloadHandoverPDF(
  clinicalData,
  auditBlock,
  encounterId,
  callSign = 'Medic 1',
  metadata = {}
) {
  const encId = encounterId || auditBlock?.encounter_id;
  const blockIdx = auditBlock?.index ?? '0';
  const defaultFilename = `handover_${encId || 'incident'}_block_${blockIdx}.pdf`;
  let getFailure = null;

  if (encId) {
    try {
      const response = await fetch(`${API_BASE}/download-pdf/${encodeURIComponent(encId)}`);
      const contentType = response.headers.get('Content-Type') || '';
      if (response.ok && contentType.toLowerCase().startsWith('application/pdf')) {
        const blob = await response.blob();
        triggerPdfDownload(blob, filenameFromResponse(response, defaultFilename));
        return { success: true, method: 'get_blob' };
      }
      getFailure = await responseErrorMessage(
        response,
        response.ok ? 'The server response was not a PDF.' : `PDF download failed (${response.status}).`
      );
    } catch (error) {
      getFailure = error.message || 'Unable to retrieve the ledger PDF.';
    }
  }

  if (!clinicalData) {
    throw new Error(getFailure || 'Clinical data is unavailable for PDF export.');
  }

  const response = await fetch(`${API_BASE}/generate-pdf`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clinical_data: clinicalData,
      audit_block: auditBlock || null,
      encounter_id: encId,
      call_sign: callSign,
      fhir_bundle_id: metadata.fhir_bundle_id || metadata.fhirBundle?.id || null,
      transcript: metadata.transcript || null
    })
  });
  const contentType = response.headers.get('Content-Type') || '';
  if (!response.ok || !contentType.toLowerCase().startsWith('application/pdf')) {
    const message = await responseErrorMessage(
      response,
      response.ok ? 'The server response was not a PDF.' : `PDF generation failed (${response.status}).`
    );
    throw new Error(getFailure ? `${message} Ledger download: ${getFailure}` : message);
  }

  triggerPdfDownload(await response.blob(), filenameFromResponse(response, defaultFilename));
  return { success: true, method: 'post_blob' };
}

/**
 * Fetch local cryptographic ledger history
 */
export async function fetchLedger(limit = 20) {
  const res = await fetch(`${API_BASE}/ledger?limit=${limit}`);
  if (!res.ok) throw new Error('Failed to fetch audit ledger.');
  return await res.json();
}

/**
 * Fetch structured patient history records for triage nurses
 */
export async function fetchPatientHistory(limit = 100) {
  const res = await fetch(`${API_BASE}/patient-history?limit=${limit}`);
  if (!res.ok) throw new Error('Failed to fetch patient history.');
  return await res.json();
}

/**
 * Run full cryptographic integrity verification on the SHA-256 chain
 */
export async function verifyLedgerChain() {
  const res = await fetch(`${API_BASE}/ledger/verify`);
  if (!res.ok) throw new Error('Ledger verification failed.');
  return await res.json();
}
