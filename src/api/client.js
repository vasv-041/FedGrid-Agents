import axios from 'axios';

export const ML_API_BASE = '/api';
export const LEDGER_API_BASE = '/api/ledger';

export const mlClient = axios.create({
  baseURL: ML_API_BASE,
  timeout: 30000,
});

export const ledgerClient = axios.create({
  baseURL: LEDGER_API_BASE,
  timeout: 15000,
});

/**
 * Extract human-friendly message and optional validation details from API error responses.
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

export async function inspectDataset(file, selection = null) {
  const formData = new FormData();
  formData.append('file', file);
  if (selection) formData.append('selection', JSON.stringify(selection));
  const { data } = await mlClient.post('/dataset/inspect', formData, { timeout: 0 });
  return data;
}

export async function uploadDataset(file, columnMapping = null, selection = null) {
  const formData = new FormData();
  formData.append('file', file);
  if (columnMapping) {
    formData.append('column_mapping', JSON.stringify(columnMapping));
  }
  if (selection) formData.append('selection', JSON.stringify(selection));
  const { data } = await mlClient.post('/dataset/upload', formData, { timeout: 0 });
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
export async function runNegotiation(
  payload = { target_hour: 18, prefer_gemini: true }
) {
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

export async function recordChargingLedgerEvent(payload) {
  const { data } = await ledgerClient.post('/charging-event', payload);
  return data;
}


export async function getChargingImports() {
  return (await mlClient.get('/dataset/charging-imports')).data;
}

export async function getChargingImport(importId) {
  return (await mlClient.get('/dataset/charging-imports/' + encodeURIComponent(importId))).data;
}

export async function recordChargingSessionEvent(payload) {
  return (await mlClient.post('/charging/session-event', payload)).data;
}

export async function interruptChargingRun(datasetId, runId) {
  return (await mlClient.post('/charging/runs/' + encodeURIComponent(runId) + '/interrupt', { dataset_id: datasetId })).data;
}

export async function getSavedDatasets() {
  return (await mlClient.get('/datasets')).data;
}

export async function activateSavedDataset(id) {
  return (await mlClient.post('/datasets/' + encodeURIComponent(id) + '/activate')).data;
}
