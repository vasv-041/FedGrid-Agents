import axios from 'axios';

export const ML_API_BASE =
  import.meta.env.VITE_ML_API_URL || 'http://localhost:8000';

export const LEDGER_API_BASE =
  import.meta.env.VITE_LEDGER_API_URL || 'http://localhost:8080';

export const mlClient = axios.create({
  baseURL: ML_API_BASE,
  timeout: 30000,
});

export const ledgerClient = axios.create({
  baseURL: LEDGER_API_BASE,
  timeout: 15000,
});

/**
 * Extract human-friendly message and optional validation details from FastAPI / Spring Boot errors.
 */
export function extractApiError(err, fallback = 'Request failed') {
  const data = err?.response?.data;
  if (!data) {
    return {
      message: err?.message || fallback,
      details: [],
      detectedHeaders: [],
      missingColumns: [],
    };
  }

  const detail = data.detail || data;
  if (typeof detail === 'string') {
    return {
      message: detail,
      details: [],
      detectedHeaders: [],
      missingColumns: [],
    };
  }

  return {
    message: detail.message || data.message || fallback,
    details: Array.isArray(detail.details) ? detail.details : [],
    detectedHeaders: Array.isArray(detail.detected_headers)
      ? detail.detected_headers
      : [],
    missingColumns: Array.isArray(detail.missing_columns)
      ? detail.missing_columns
      : [],
  };
}

// Dataset & Environment
export function getSampleCsvUrl() {
  return `${ML_API_BASE}/dataset/sample`;
}

export async function fetchSampleCsvFile() {
  const resp = await mlClient.get('/dataset/sample', { responseType: 'blob' });
  return new File([resp.data], 'sample_energy.csv', { type: 'text/csv' });
}

export async function inspectDataset(file) {
  const formData = new FormData();
  formData.append('file', file);
  const { data } = await mlClient.post('/dataset/inspect', formData);
  return data;
}

export async function uploadDataset(file, columnMapping = null) {
  const formData = new FormData();
  formData.append('file', file);
  if (columnMapping) {
    formData.append('column_mapping', JSON.stringify(columnMapping));
  }
  const { data } = await mlClient.post('/dataset/upload', formData);
  return data;
}

export async function getEnvironment() {
  const { data } = await mlClient.get('/environment');
  return data;
}

export async function getNodeDetail(nodeId) {
  const { data } = await mlClient.get(
    `/environment/nodes/${encodeURIComponent(nodeId)}`
  );
  return data;
}

// Federated Learning
export async function runFlRound(payload = {}) {
  const { data } = await mlClient.post('/fl/round', payload);
  return data;
}

export async function runFlRounds(payload = { rounds: 5 }) {
  const { data } = await mlClient.post('/fl/run', payload);
  return data;
}

export async function getFlMetrics() {
  const { data } = await mlClient.get('/fl/metrics');
  return data;
}

export async function getFlModel() {
  const { data } = await mlClient.get('/fl/model');
  return data;
}

export async function resetFlRounds() {
  const { data } = await mlClient.post('/fl/reset');
  return data;
}

// Multi-Agent Negotiation & Policies
export async function runNegotiation(payload = { target_hour: 18, prefer_gemini: true }) {
  const { data } = await mlClient.post('/negotiate', payload);
  return data;
}

export async function getNegotiations() {
  const { data } = await mlClient.get('/negotiations');
  return data;
}

export async function updateNodePolicy(nodeId, policy) {
  const { data } = await mlClient.put(
    `/nodes/${encodeURIComponent(nodeId)}/policy`,
    { policy }
  );
  return data;
}

// Blockchain Ledger Service
export async function getLedgerChain() {
  const { data } = await ledgerClient.get('/chain');
  return data;
}

export async function getLedgerBlock(index) {
  const { data } = await ledgerClient.get(`/blocks/${index}`);
  return data;
}

export async function verifyLedgerChain() {
  const { data } = await ledgerClient.get('/verify');
  return data;
}

export async function tamperLedgerBlock(index) {
  const { data } = await ledgerClient.post(`/admin/tamper/${index}`);
  return data;
}

export async function resetLedgerChain() {
  const { data } = await ledgerClient.post('/admin/reset');
  return data;
}
