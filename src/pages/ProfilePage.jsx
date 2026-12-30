import React, { useCallback, useEffect, useState } from 'react';
import { Moon, Plus, Sun, Trash2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useApp } from '../context/AppContext';
import { fetchMyTokens, formatApiError, lookupToken } from '../api/appClient';
import { CATEGORY_TEXT, STATUS_META, formatDateTimeShort } from '../components/TokenPassCard';
import CloudDatabasePanel from '../components/CloudDatabasePanel';
import HabitPreferencesPanel from '../components/HabitPreferencesPanel';

export default function ProfilePage() {
  const {
    user,
    vehicles,
    isAuthenticated,
    theme,
    toggleTheme,
    signIn,
    signUp,
    signOut,
    saveProfile,
    createVehicle,
    editVehicle,
    removeVehicle,
  } = useAuth();
  const { addToast, reducedMotion, setReducedMotion } = useApp();

  // Auth form state
  const [authMode, setAuthMode] = useState('login');
  const [authName, setAuthName] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authPhone, setAuthPhone] = useState('');
  const [authStationPref, setAuthStationPref] = useState('mall');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');

  // Profile form state
  const [profName, setProfName] = useState('');
  const [profPhone, setProfPhone] = useState('');
  const [profPref, setProfPref] = useState('mall');
  const [profBusy, setProfBusy] = useState(false);

  // Add vehicle toggle & state
  const [showAddVehicle, setShowAddVehicle] = useState(false);
  const [vehLabel, setVehLabel] = useState('');
  const [vehPlate, setVehPlate] = useState('');
  const [vehConnector, setVehConnector] = useState('CCS2');
  const [vehBattery, setVehBattery] = useState(50);
  const [vehMaxKw, setVehMaxKw] = useState(60);
  const [vehTarget, setVehTarget] = useState(100);
  const [vehMin, setVehMin] = useState(40);
  const [vehBusy, setVehBusy] = useState(false);

  // History & booking check
  const [history, setHistory] = useState([]);
  const [lookupCode, setLookupCode] = useState('');
  const [lookupResult, setLookupResult] = useState(null);
  const [lookupError, setLookupError] = useState('');

  useEffect(() => {
    if (user) {
      setProfName(user.name);
      setProfPhone(user.phone || '');
      setProfPref(user.default_station_category || 'mall');
    }
  }, [user]);

  const loadHistory = useCallback(async () => {
    if (!isAuthenticated) {
      setHistory([]);
      return;
    }
    try {
      const data = await fetchMyTokens();
      setHistory([...(data.active || []), ...(data.history || [])]);
    } catch {
      setHistory([]);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthError('');
    setAuthBusy(true);
    try {
      if (authMode === 'login') {
        await signIn(authEmail, authPassword);
        addToast('success', 'Signed in', 'Welcome back to FedGrid.');
      } else {
        await signUp({
          name: authName,
          email: authEmail,
          password: authPassword,
          phone: authPhone,
          default_station_category: authStationPref,
        });
        addToast('success', 'Account created', 'You can now book exclusive EV slots.');
      }
      setAuthPassword('');
    } catch (err) {
      setAuthError(formatApiError(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleProfileSave = async (e) => {
    e.preventDefault();
    setProfBusy(true);
    try {
      await saveProfile({
        name: profName,
        phone: profPhone,
        default_station_category: profPref,
      });
      addToast('success', 'Account saved');
    } catch (err) {
      addToast('error', 'Could not save account', formatApiError(err));
    } finally {
      setProfBusy(false);
    }
  };

  const handleAddVehicle = async (e) => {
    e.preventDefault();
    setVehBusy(true);
    try {
      await createVehicle({
        label: vehLabel,
        plate_number: vehPlate,
        connector_type: vehConnector,
        battery_capacity_kwh: Number(vehBattery),
        max_accept_kw: Number(vehMaxKw),
        default_target_soc: Number(vehTarget),
        default_min_soc: Number(vehMin),
      });
      setVehLabel('');
      setVehPlate('');
      setShowAddVehicle(false);
      addToast('success', 'Vehicle saved');
    } catch (err) {
      addToast('error', 'Could not save vehicle', formatApiError(err));
    } finally {
      setVehBusy(false);
    }
  };

  const handleLookup = async (e) => {
    e.preventDefault();
    setLookupError('');
    setLookupResult(null);
    const cleaned = lookupCode.trim();
    if (!cleaned) return;
    try {
      const token = await lookupToken(cleaned);
      setLookupResult(token);
    } catch (err) {
      setLookupError(formatApiError(err, 'Booking not found.'));
    }
  };

  return (
    <div className="real-stack">
      <section className="real-hero-row">
        <div>
          <h1 className="real-page-title">{isAuthenticated ? 'Your account' : 'Sign in to book'}</h1>
          <p className="real-page-lead">
            {isAuthenticated
              ? 'Manage your saved cars, view booking history, and update your preferences.'
              : 'Save your EV once to reserve charging slots quickly and view all your passes.'}
          </p>
        </div>
        {isAuthenticated && (
          <button type="button" className="btn btn-secondary" onClick={signOut}>
            Sign Out
          </button>
        )}
      </section>

      {!isAuthenticated ? (
        <section className="profile-auth-grid">
          <div className="glass-panel">
            <div className="segmented-bar" style={{ marginBottom: 18 }}>
              <button
                type="button"
                className={`segmented-btn ${authMode === 'login' ? 'active' : ''}`}
                onClick={() => {
                  setAuthMode('login');
                  setAuthError('');
                }}
              >
                Sign In
              </button>
              <button
                type="button"
                className={`segmented-btn ${authMode === 'register' ? 'active' : ''}`}
                onClick={() => {
                  setAuthMode('register');
                  setAuthError('');
                }}
              >
                Create Account
              </button>
            </div>

            <form onSubmit={handleAuthSubmit} className="stack-md">
              {authMode === 'register' && (
                <div>
                  <label htmlFor="auth-name" className="field-label">
                    Full name
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    className="text-input"
                    value={authName}
                    onChange={(e) => setAuthName(e.target.value)}
                    placeholder="Priya Nair"
                    required
                  />
                </div>
              )}

              <div>
                <label htmlFor="auth-email" className="field-label">
                  Email
                </label>
                <input
                  id="auth-email"
                  type="email"
                  className="text-input"
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  placeholder="you@example.com"
                  required
                />
              </div>

              <div>
                <label htmlFor="auth-password" className="field-label">
                  Password
                </label>
                <input
                  id="auth-password"
                  type="password"
                  className="text-input"
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  minLength={6}
                  required
                />
              </div>

              {authMode === 'register' && (
                <div className="form-grid-2">
                  <div>
                    <label htmlFor="auth-phone" className="field-label">
                      Phone (optional)
                    </label>
                    <input
                      id="auth-phone"
                      type="tel"
                      className="text-input"
                      value={authPhone}
                      onChange={(e) => setAuthPhone(e.target.value)}
                      placeholder="+91 98765 43210"
                    />
                  </div>
                  <div>
                    <label htmlFor="auth-pref" className="field-label">
                      Favorite place type
                    </label>
                    <select
                      id="auth-pref"
                      className="select-input"
                      value={authStationPref}
                      onChange={(e) => setAuthStationPref(e.target.value)}
                    >
                      <option value="apartment">Apartment</option>
                      <option value="mall">Mall</option>
                      <option value="office">Office</option>
                      <option value="public_hub">Highway Hub</option>
                    </select>
                  </div>
                </div>
              )}

              {authError && <div className="callout callout-danger">{authError}</div>}

              <button type="submit" className="btn btn-primary" disabled={authBusy}>
                {authBusy
                  ? 'Please wait…'
                  : authMode === 'login'
                    ? 'Sign In'
                    : 'Create Free Account'}
              </button>
            </form>
          </div>

          <div className="stack-md">
            <div className="glass-panel">
              <h2 className="panel-title">Check a booking code</h2>
              <p className="panel-subtitle" style={{ marginBottom: 12 }}>
                Enter your token ID to verify your bay and slot time.
              </p>
              <form onSubmit={handleLookup} style={{ display: 'flex', gap: 8 }}>
                <input
                  type="text"
                  className="text-input tabular"
                  placeholder="FG-MALL-0001"
                  value={lookupCode}
                  onChange={(e) => setLookupCode(e.target.value.toUpperCase())}
                />
                <button type="submit" className="btn btn-secondary">
                  Find
                </button>
              </form>
              {lookupError && (
                <div className="callout callout-danger" style={{ marginTop: 12 }}>
                  {lookupError}
                </div>
              )}
              {lookupResult && (
                <div className="callout callout-success" style={{ marginTop: 12 }}>
                  <strong className="tabular">{lookupResult.token_code}</strong> ·{' '}
                  {STATUS_META[lookupResult.status]?.label || lookupResult.status}
                  <div style={{ fontSize: 12.5, marginTop: 4 }}>
                    {lookupResult.station_name} · {lookupResult.assigned_bay || 'Pending bay'}
                  </div>
                </div>
              )}
            </div>

            <div className="glass-panel">
              <h2 className="panel-title">Display</h2>
              <div className="pref-rows" style={{ marginTop: 12 }}>
                <button type="button" className="motion-toggle" onClick={toggleTheme}>
                  <span>Theme</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    {theme === 'dark' ? <Moon size={14} /> : <Sun size={14} />}
                    {theme === 'dark' ? 'Dark' : 'Light'}
                  </span>
                </button>
                <button
                  type="button"
                  className="motion-toggle"
                  onClick={() => setReducedMotion((p) => !p)}
                >
                  <span>Reduced motion</span>
                  <span className="tabular">{reducedMotion ? 'On' : 'Off'}</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      ) : (
        <>
          {/* My Garage (clean Amazon-style saved cards) */}
          <section className="glass-panel">
            <div className="section-head" style={{ marginBottom: 14 }}>
              <div>
                <h2 className="panel-title">My saved EVs</h2>
                <p className="panel-subtitle">Selected automatically when you book a charging slot.</p>
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShowAddVehicle((p) => !p)}
              >
                <Plus size={15} />
                <span>{showAddVehicle ? 'Close' : 'Add Vehicle'}</span>
              </button>
            </div>

            {vehicles.length > 0 ? (
              <div className="garage-grid">
                {vehicles.map((v) => (
                  <div key={v.id} className={`garage-card ${v.is_primary ? 'primary' : ''}`}>
                    <div className="garage-card-head">
                      <div>
                        <strong>{v.label}</strong>
                        {v.is_primary ? (
                          <span className="garage-primary-tag">Default</span>
                        ) : null}
                        <div className="sq-sub tabular">
                          {v.plate_number || 'No plate'} · {v.connector_type} · {v.battery_capacity_kwh} kWh
                        </div>
                      </div>
                      <button
                        type="button"
                        className="toast-close"
                        aria-label={`Remove ${v.label}`}
                        onClick={() => removeVehicle(v.id)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                    <div className="garage-card-foot">
                      <span className="tabular" style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                        Up to {v.max_accept_kw} kW · Target {v.default_target_soc}%
                      </span>
                      {!v.is_primary && (
                        <button
                          type="button"
                          className="ticket-details-toggle"
                          onClick={() => editVehicle(v.id, { is_primary: true })}
                        >
                          Set as default
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="panel-subtitle">No vehicles saved yet. Add one for faster bookings.</p>
            )}

            {showAddVehicle && (
              <form onSubmit={handleAddVehicle} className="add-vehicle-form" style={{ marginTop: 16 }}>
                <div className="form-grid-3">
                  <div>
                    <label htmlFor="veh-label" className="field-label">
                      Car model
                    </label>
                    <input
                      id="veh-label"
                      type="text"
                      className="text-input"
                      value={vehLabel}
                      onChange={(e) => setVehLabel(e.target.value)}
                      placeholder="MG ZS EV"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="veh-plate" className="field-label">
                      Number plate
                    </label>
                    <input
                      id="veh-plate"
                      type="text"
                      className="text-input tabular"
                      value={vehPlate}
                      onChange={(e) => setVehPlate(e.target.value.toUpperCase())}
                      placeholder="KA-05-EV-4421"
                    />
                  </div>
                  <div>
                    <label htmlFor="veh-conn" className="field-label">
                      Plug type
                    </label>
                    <select
                      id="veh-conn"
                      className="select-input"
                      value={vehConnector}
                      onChange={(e) => setVehConnector(e.target.value)}
                    >
                      <option value="CCS2">CCS2</option>
                      <option value="Type2">Type2</option>
                      <option value="CHAdeMO">CHAdeMO</option>
                    </select>
                  </div>
                </div>
                <div className="form-grid-4" style={{ marginTop: 12 }}>
                  <div>
                    <label htmlFor="veh-bat" className="field-label">
                      Battery (kWh)
                    </label>
                    <input
                      id="veh-bat"
                      type="number"
                      min="5"
                      max="250"
                      className="text-input tabular"
                      value={vehBattery}
                      onChange={(e) => setVehBattery(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="veh-kw" className="field-label">
                      Max kW
                    </label>
                    <input
                      id="veh-kw"
                      type="number"
                      min="3"
                      max="350"
                      className="text-input tabular"
                      value={vehMaxKw}
                      onChange={(e) => setVehMaxKw(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="veh-min" className="field-label">
                      Min safe (%)
                    </label>
                    <input
                      id="veh-min"
                      type="number"
                      min="5"
                      max="100"
                      className="text-input tabular"
                      value={vehMin}
                      onChange={(e) => setVehMin(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="veh-tgt" className="field-label">
                      Default target (%)
                    </label>
                    <input
                      id="veh-tgt"
                      type="number"
                      min="10"
                      max="100"
                      className="text-input tabular"
                      value={vehTarget}
                      onChange={(e) => setVehTarget(e.target.value)}
                    />
                  </div>
                </div>
                <div style={{ marginTop: 14, display: 'flex', gap: 10 }}>
                  <button type="submit" className="btn btn-primary" disabled={vehBusy}>
                    {vehBusy ? 'Saving…' : 'Save Vehicle'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setShowAddVehicle(false)}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </section>

          <HabitPreferencesPanel />

          {/* My Bookings List (Amazon Orders style) */}
          <section className="glass-panel">
            <div className="panel-header" style={{ marginBottom: history.length ? 14 : 6 }}>
              <div>
                <h2 className="panel-title">My bookings</h2>
                <p className="panel-subtitle">All upcoming, completed, and cancelled charging passes.</p>
              </div>
            </div>
            {history.length === 0 ? (
              <p className="panel-subtitle">No bookings yet. Reserve a slot from the Home page.</p>
            ) : (
              <div className="simple-queue-list">
                {history.map((t) => (
                  <div key={t.token_code} className="simple-queue-row">
                    <div className="sq-main">
                      <div className="sq-title">
                        <span className="tabular">{t.token_code}</span>
                        <span aria-hidden="true">·</span>
                        <span>{t.station_name}</span>
                      </div>
                      <div className="sq-sub tabular">
                        {CATEGORY_TEXT[t.station_category] || t.station_category} ·{' '}
                        {t.assigned_bay || 'Pending bay'} · {formatDateTimeShort(t.requested_at)}
                      </div>
                    </div>
                    <div className="sq-right tabular">
                      <div className="sq-time">{STATUS_META[t.status]?.label || t.status}</div>
                      <div className="sq-status">
                        {Number(t.completed_kwh ?? t.energy_needed_kwh).toFixed(1)} kWh
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="grid-2">
            <div className="glass-panel">
              <h2 className="panel-title" style={{ marginBottom: 14 }}>
                Personal details
              </h2>
              <form onSubmit={handleProfileSave} className="stack-md">
                <div>
                  <label htmlFor="prof-name" className="field-label">
                    Full name
                  </label>
                  <input
                    id="prof-name"
                    type="text"
                    className="text-input"
                    value={profName}
                    onChange={(e) => setProfName(e.target.value)}
                    required
                  />
                </div>
                <div className="form-grid-2">
                  <div>
                    <label htmlFor="prof-phone" className="field-label">
                      Phone
                    </label>
                    <input
                      id="prof-phone"
                      type="tel"
                      className="text-input"
                      value={profPhone}
                      onChange={(e) => setProfPhone(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="prof-pref" className="field-label">
                      Favorite place
                    </label>
                    <select
                      id="prof-pref"
                      className="select-input"
                      value={profPref}
                      onChange={(e) => setProfPref(e.target.value)}
                    >
                      <option value="apartment">Apartment</option>
                      <option value="mall">Mall</option>
                      <option value="office">Office</option>
                      <option value="public_hub">Highway Hub</option>
                    </select>
                  </div>
                </div>
                <button type="submit" className="btn btn-primary" disabled={profBusy}>
                  {profBusy ? 'Saving…' : 'Save Changes'}
                </button>
              </form>
            </div>

            <div className="stack-md">
              <div className="glass-panel">
                <h2 className="panel-title">Check a booking code</h2>
                <form onSubmit={handleLookup} style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                  <input
                    type="text"
                    className="text-input tabular"
                    placeholder="FG-MALL-0001"
                    value={lookupCode}
                    onChange={(e) => setLookupCode(e.target.value.toUpperCase())}
                  />
                  <button type="submit" className="btn btn-secondary">
                    Find
                  </button>
                </form>
                {lookupError && (
                  <div className="callout callout-danger" style={{ marginTop: 10 }}>
                    {lookupError}
                  </div>
                )}
                {lookupResult && (
                  <div className="callout callout-success" style={{ marginTop: 10 }}>
                    <strong className="tabular">{lookupResult.token_code}</strong> ·{' '}
                    {STATUS_META[lookupResult.status]?.label || lookupResult.status}
                    <div style={{ fontSize: 12.5, marginTop: 4 }}>
                      {lookupResult.station_name} · {lookupResult.assigned_bay || 'Pending bay'}
                    </div>
                  </div>
                )}
              </div>

              <div className="glass-panel">
                <h2 className="panel-title" style={{ marginBottom: 12 }}>
                  Reminders &amp; display
                </h2>
                <div className="pref-rows">
                  <div>
                    <div className="notif-pref-label">Remind before charging starts</div>
                    <div className="notif-pref-row">
                      {[5, 10, 15, 30].map((min) => (
                        <button
                          key={min}
                          type="button"
                          className={`notif-pref-btn tabular ${
                            (user?.notify_before_start_min ?? 10) === min ? 'active' : ''
                          }`}
                          onClick={() =>
                            saveProfile({ notify_before_start_min: min })
                              .then(() => addToast('success', `Start reminder: ${min} min before`))
                              .catch((err) => addToast('error', 'Update failed', formatApiError(err)))
                          }
                        >
                          {min}m
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="notif-pref-label">Remind before slot ends</div>
                    <div className="notif-pref-row">
                      {[5, 10, 15].map((min) => (
                        <button
                          key={min}
                          type="button"
                          className={`notif-pref-btn tabular ${
                            (user?.notify_before_end_min ?? 5) === min ? 'active' : ''
                          }`}
                          onClick={() =>
                            saveProfile({ notify_before_end_min: min })
                              .then(() => addToast('success', `End reminder: ${min} min before`))
                              .catch((err) => addToast('error', 'Update failed', formatApiError(err)))
                          }
                        >
                          {min}m
                        </button>
                      ))}
                    </div>
                  </div>
                  <button type="button" className="motion-toggle" onClick={toggleTheme}>
                    <span>Theme</span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      {theme === 'dark' ? <Moon size={14} /> : <Sun size={14} />}
                      {theme === 'dark' ? 'Dark' : 'Light'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="motion-toggle"
                    onClick={() => setReducedMotion((p) => !p)}
                  >
                    <span>Reduced motion</span>
                    <span className="tabular">{reducedMotion ? 'On' : 'Off'}</span>
                  </button>
                </div>
              </div>
            </div>
          </section>
        </>
      )}

      <CloudDatabasePanel />
    </div>
  );
}
