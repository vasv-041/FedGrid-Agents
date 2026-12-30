import axios from 'axios';

export const appClient = axios.create({
  baseURL: '/api',
  timeout: 20000,
});

// Bearer token is stored strictly in memory (never localStorage / sessionStorage).
let memoryToken = '';

export function setAuthToken(token) {
  memoryToken = token || '';
  if (memoryToken) {
    appClient.defaults.headers.common.Authorization = `Bearer ${memoryToken}`;
  } else {
    delete appClient.defaults.headers.common.Authorization;
  }
}

export function getAuthToken() {
  return memoryToken;
}

export function formatApiError(err, fallback = 'Something went wrong. Please try again.') {
  const data = err?.response?.data;
  if (typeof data?.message === 'string' && data.message.trim()) return data.message;
  if (typeof data?.detail === 'string' && data.detail.trim()) return data.detail;
  return err?.message || fallback;
}

// Auth
export async function registerAccount(payload) {
  const { data } = await appClient.post('/auth/register', payload);
  return data;
}

export async function loginAccount(payload) {
  const { data } = await appClient.post('/auth/login', payload);
  return data;
}

export async function logoutAccount() {
  const { data } = await appClient.post('/auth/logout');
  return data;
}

export async function fetchCurrentUser() {
  const { data } = await appClient.get('/auth/me');
  return data;
}

// Profile & Vehicles
export async function updateProfile(payload) {
  const { data } = await appClient.put('/profile', payload);
  return data;
}

export async function addVehicle(payload) {
  const { data } = await appClient.post('/profile/vehicles', payload);
  return data;
}

export async function updateVehicle(id, payload) {
  const { data } = await appClient.put(`/profile/vehicles/${encodeURIComponent(id)}`, payload);
  return data;
}

export async function deleteVehicle(id) {
  const { data } = await appClient.delete(`/profile/vehicles/${encodeURIComponent(id)}`);
  return data;
}

// Stations & Queues
export async function fetchStations() {
  const { data } = await appClient.get('/stations');
  return data.stations || [];
}

export async function fetchStationQueue(stationId) {
  const { data } = await appClient.get(`/stations/${encodeURIComponent(stationId)}/queue`);
  return data;
}

export async function fetchStationAvailability(stationId, params = {}) {
  const query = new URLSearchParams();
  if (params.date) query.set('date', params.date);
  if (params.start) query.set('start', params.start);
  if (params.end) query.set('end', params.end);
  const qs = query.toString();
  const { data } = await appClient.get(
    `/stations/${encodeURIComponent(stationId)}/availability${qs ? `?${qs}` : ''}`
  );
  return data;
}

export async function rebalanceStationQueue(stationId) {
  const { data } = await appClient.post(`/stations/${encodeURIComponent(stationId)}/rebalance`);
  return data;
}

// Tokens
export async function fetchMyTokens() {
  const { data } = await appClient.get('/tokens/mine');
  return data;
}

export async function lookupToken(idOrCode) {
  const { data } = await appClient.get(`/tokens/${encodeURIComponent(idOrCode)}`);
  return data.token;
}

export async function requestToken(payload) {
  const { data } = await appClient.post('/tokens', payload);
  if (data?.token && data?.contention_result) {
    return { ...data.token, contention_result: data.contention_result };
  }
  return data.token;
}

export async function updateStationPolicy(stationId, policy) {
  const { data } = await appClient.put(`/stations/${encodeURIComponent(stationId)}/policy`, { policy });
  return data;
}

export async function checkInToken(idOrCode) {
  const { data } = await appClient.post(`/tokens/${encodeURIComponent(idOrCode)}/checkin`);
  return data.token;
}

export async function startTokenCharging(idOrCode) {
  const { data } = await appClient.post(`/tokens/${encodeURIComponent(idOrCode)}/start`);
  return data.token;
}

export async function completeTokenCharging(idOrCode, deliveredKwh) {
  const { data } = await appClient.post(`/tokens/${encodeURIComponent(idOrCode)}/complete`, {
    delivered_kwh: deliveredKwh,
  });
  return data.token;
}

export async function cancelToken(idOrCode) {
  const { data } = await appClient.post(`/tokens/${encodeURIComponent(idOrCode)}/cancel`);
  return data.token;
}

// Stats
export async function fetchStatsOverview() {
  const { data } = await appClient.get('/stats/overview');
  return data;
}

// Notifications, Reminders & Extension Petitions
export async function fetchNotifications() {
  const { data } = await appClient.get('/notifications');
  return data;
}

export async function markNotificationRead(id) {
  const { data } = await appClient.post(`/notifications/${encodeURIComponent(id)}/read`);
  return data;
}

export async function markAllNotificationsRead() {
  const { data } = await appClient.post('/notifications/read-all');
  return data;
}

export async function requestSlotExtension(idOrCode, extraMinutes, reason = '') {
  const { data } = await appClient.post(`/tokens/${encodeURIComponent(idOrCode)}/extend`, {
    extra_minutes: extraMinutes,
    reason,
  });
  return data;
}

export async function respondToExtension(petitionId, decision, note = '') {
  const { data } = await appClient.post(`/extensions/${encodeURIComponent(petitionId)}/respond`, {
    decision,
    note,
  });
  return data;
}

export async function previewToken(payload) {
  const { data } = await appClient.post('/tokens/preview', payload);
  return data;
}

export async function confirmToken(idOrCode) {
  const { data } = await appClient.post(`/tokens/${encodeURIComponent(idOrCode)}/confirm`);
  return data.token;
}

export async function pauseTokenCharging(idOrCode, deliveredKwh) {
  const { data } = await appClient.post(`/tokens/${encodeURIComponent(idOrCode)}/pause`, {
    ...(deliveredKwh !== undefined ? { delivered_kwh: deliveredKwh } : {}),
  });
  return data.token;
}

export async function resumeTokenCharging(idOrCode) {
  const { data } = await appClient.post(`/tokens/${encodeURIComponent(idOrCode)}/resume`);
  return data.token;
}

export async function claimSkipDayReward(payload = {}) {
  const { data } = await appClient.post('/skip-day', payload);
  return data;
}

export async function fetchHabitProfile() {
  const { data } = await appClient.get('/profile/habits');
  return data;
}

export async function updateHabitProfile(payload) {
  const { data } = await appClient.put('/profile/habits', payload);
  return data;
}

export async function createTempPreference(payload) {
  const { data } = await appClient.post('/profile/temp-preferences', payload);
  return data;
}

export async function deleteTempPreference(id) {
  const { data } = await appClient.delete(`/profile/temp-preferences/${encodeURIComponent(id)}`);
  return data;
}

export async function respondHabitPrompt(id, decision) {
  const { data } = await appClient.post(`/profile/habit-prompts/${encodeURIComponent(id)}/respond`, {
    decision,
  });
  return data;
}

export async function fetchStatsEvaluation() {
  const { data } = await appClient.get('/stats/evaluation');
  return data;
}

export async function fetchForecastingMetrics() {
  const { data } = await appClient.get('/fl/metrics');
  return data;
}

export async function fetchLedgerIntegrity() {
  const { data } = await appClient.get('/ledger/verify');
  return data;
}

export async function fetchResearchEnvironment() {
  const { data } = await appClient.get('/environment');
  return data;
}

// Mobile App & APK Info
export async function fetchMobileInfo() {
  const { data } = await appClient.get('/mobile/info');
  return data;
}
