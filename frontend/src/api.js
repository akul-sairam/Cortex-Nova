/**
 * api.js - Client HTTP abstraction layer for MedicScribe EMS Offline Edge Backend
 */

const API_BASE = '/api';

export async function fetchHealth() {
  const res = await fetch(`${API_BASE}/health`);
  if (!res.ok) throw new Error(`Health check failed: ${res.statusText}`);
  return await res.json();
}

export async function processClinicalText(text, encounterId = null, callSign = 'Medic 1') {
  const res = await fetch(`${API_BASE}/process-text`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      encounter_id: encounterId?.trim() || null,
      call_sign: callSign?.trim() || 'Medic 1',
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || 'Failed to process clinical notes.');
  }
  return await res.json();
}

export async function processClinicalAudio(audioBlob, encounterId = null, callSign = 'Medic 1') {
  const formData = new FormData();
  formData.append('file', audioBlob, 'ems_audio.webm');
  if (encounterId?.trim()) formData.append('encounter_id', encounterId.trim());
  if (callSign?.trim()) formData.append('call_sign', callSign.trim());

  const res = await fetch(`${API_BASE}/process-audio`, {
    method: 'POST',
    body: formData,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || 'Audio processing pipeline failed.');
  }
  return await res.json();
}

function triggerBlobDownload(blob, filename) {
  const pdfBlob = new Blob([blob], { type: 'application/pdf' });
  const downloadUrl = window.URL.createObjectURL(pdfBlob);
  const a = document.createElement('a');
  a.style.display = 'none';
  a.href = downloadUrl;
  a.download = filename;
  a.target = '_blank';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    try {
      window.URL.revokeObjectURL(downloadUrl);
      a.remove();
    } catch {
      // Ignore cleanup race
    }
  }, 30000);
}

/**
 * Resilient handover PDF download:
 * 1. Tries GET /api/download-pdf/{encounter_id} and verifies application/pdf
 * 2. Falls back automatically to POST /api/generate-pdf if 404 or missing
 */
export async function downloadHandoverPDF(clinicalData, auditBlock, encounterId, callSign = 'Medic 1') {
  const encId = encounterId || auditBlock?.encounter_id;
  const blockIdx = auditBlock?.index ?? '0';
  const defaultFilename = `handover_${encId || 'incident'}_block_${blockIdx}.pdf`;

  if (encId) {
    try {
      const getRes = await fetch(`${API_BASE}/download-pdf/${encodeURIComponent(encId)}`);
      const ctype = (getRes.headers.get('content-type') || '').toLowerCase();
      if (getRes.ok && ctype.includes('application/pdf')) {
        const blob = await getRes.blob();
        triggerBlobDownload(blob, defaultFilename);
        return { success: true, method: 'direct_get' };
      }
    } catch (e) {
      console.warn('Direct GET PDF download failed, falling back to POST:', e);
    }
  }

  const res = await fetch(`${API_BASE}/generate-pdf`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clinical_data: clinicalData,
      audit_block: auditBlock,
      encounter_id: encId,
      call_sign: callSign,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || 'Failed to generate PDF.');
  }

  const blob = await res.blob();
  triggerBlobDownload(blob, defaultFilename);
  return { success: true, method: 'post_blob' };
}

export async function fetchLedger(limit = 30) {
  const res = await fetch(`${API_BASE}/ledger?limit=${limit}`);
  if (!res.ok) throw new Error('Failed to fetch audit ledger.');
  return await res.json();
}

export async function fetchPatientHistory(limit = 100) {
  const res = await fetch(`${API_BASE}/patient-history?limit=${limit}`);
  if (!res.ok) throw new Error('Failed to fetch patient history.');
  return await res.json();
}

export async function verifyLedgerChain() {
  const res = await fetch(`${API_BASE}/ledger/verify`);
  if (!res.ok) throw new Error('Ledger verification failed.');
  return await res.json();
}
