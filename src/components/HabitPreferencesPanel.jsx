import React, { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import {
  claimSkipDayReward,
  createTempPreference,
  deleteTempPreference,
  fetchHabitProfile,
  formatApiError,
  respondHabitPrompt,
} from '../api/appClient';
import { useApp } from '../context/AppContext';
import { formatDateTimeShort } from './TokenPassCard';

function formatHour(hour) {
  if (hour === null || hour === undefined || !Number.isFinite(Number(hour))) return 'Learning…';
  const h = ((Number(hour) % 24) + 24) % 24;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:00 ${suffix}`;
}

function defaultExpiryDate() {
  const d = new Date(Date.now() + 7 * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

export default function HabitPreferencesPanel() {
  const { addToast } = useApp();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');

  const [prefLabel, setPrefLabel] = useState('');
  const [prefTarget, setPrefTarget] = useState(90);
  const [prefExpires, setPrefExpires] = useState(defaultExpiryDate);

  const load = useCallback(async () => {
    try {
      const res = await fetchHabitProfile();
      setData(res);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handlePromptDecision = async (promptId, decision) => {
    setBusy(`prompt:${promptId}`);
    try {
      await respondHabitPrompt(promptId, decision);
      addToast(
        'success',
        decision === 'accept' ? 'Profile updated' : 'Assumption discarded',
        decision === 'accept'
          ? 'Your learned charging profile now reflects this pattern.'
          : 'Recent usage will continue to be observed without erasing your profile.'
      );
      await load();
    } catch (err) {
      addToast('error', 'Could not update pattern', formatApiError(err));
    } finally {
      setBusy('');
    }
  };

  const handleAddTempPref = async (e) => {
    e.preventDefault();
    if (!prefLabel.trim() || !prefExpires) return;
    setBusy('add-pref');
    try {
      const endIso = new Date(`${prefExpires}T23:59:59`).toISOString();
      await createTempPreference({
        label: prefLabel.trim(),
        target_soc_pct: Number(prefTarget) || 100,
        expires_at: endIso,
      });
      setPrefLabel('');
      addToast('success', 'Temporary preference saved', `Active until ${prefExpires}.`);
      await load();
    } catch (err) {
      addToast('error', 'Could not save preference', formatApiError(err));
    } finally {
      setBusy('');
    }
  };

  const handleDeleteTempPref = async (id) => {
    setBusy(`del-pref:${id}`);
    try {
      await deleteTempPreference(id);
      addToast('success', 'Preference removed');
      await load();
    } catch (err) {
      addToast('error', 'Could not remove preference', formatApiError(err));
    } finally {
      setBusy('');
    }
  };

  const handleSkipDay = async () => {
    setBusy('skip-day');
    try {
      const res = await claimSkipDayReward({ deferred_kwh: 20 });
      addToast(
        'success',
        `+${res.awarded_points} bonus points earned`,
        `Estimated grid savings ₹${res.estimated_grid_savings_inr}.`
      );
      await load();
    } catch (err) {
      addToast('info', 'Skip-day reward', formatApiError(err));
    } finally {
      setBusy('');
    }
  };

  const habit = data?.habit;
  const tempPrefs = data?.temp_preferences || [];
  const pendingPrompts = data?.pending_prompts || [];
  const bonusLedger = data?.bonus_ledger || [];

  return (
    <section className="glass-panel stack-md">
      <div className="section-head" style={{ marginBottom: 4 }}>
        <div>
          <h2 className="panel-title">Smart charging habits &amp; bonus points</h2>
          <p className="panel-subtitle">
            Continual learning from your sessions, temporary overrides, and skip-day rewards.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy === 'skip-day'}
          onClick={handleSkipDay}
        >
          {busy === 'skip-day' ? 'Checking…' : 'Skip Today & Earn Points'}
        </button>
      </div>

      {/* 48-hour habit drift confirmation prompts */}
      {pendingPrompts.map((p) => (
        <div key={p.id} className="callout callout-warning" role="status">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
            <div>
              <strong>New usage pattern detected (48h window):</strong> {p.detected_summary}
              <div style={{ fontSize: 12.5, marginTop: 2 }}>
                Respond by <span className="tabular">{formatDateTimeShort(p.expires_at)}</span>.
                If ignored, this assumption is discarded without erasing your learned profile.
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary"
                style={{ minHeight: 34, fontSize: 12.5, padding: '5px 12px' }}
                disabled={busy === `prompt:${p.id}`}
                onClick={() => handlePromptDecision(p.id, 'accept')}
              >
                Confirm New Pattern
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ minHeight: 34, fontSize: 12.5, padding: '5px 12px' }}
                disabled={busy === `prompt:${p.id}`}
                onClick={() => handlePromptDecision(p.id, 'discard')}
              >
                Discard
              </button>
            </div>
          </div>
        </div>
      ))}

      <div className="personal-stats-grid">
        <div>
          <div className="fact-label">Usual charge time</div>
          <div className="fact-value tabular">{loading ? '—' : formatHour(habit?.usual_charge_hour)}</div>
        </div>
        <div>
          <div className="fact-label">Usual departure</div>
          <div className="fact-value tabular">
            {loading ? '—' : formatHour(habit?.usual_departure_hour)}
          </div>
        </div>
        <div>
          <div className="fact-label">Avg consumption</div>
          <div className="fact-value tabular">
            {loading ? '—' : `${Number(habit?.avg_kwh_per_km ?? 0.16).toFixed(2)} kWh/km`}
          </div>
        </div>
        <div>
          <div className="fact-label">Typical target</div>
          <div className="fact-value tabular">
            {loading ? '—' : `${habit?.avg_target_soc ?? 100}%`}
          </div>
        </div>
        <div>
          <div className="fact-label">Bonus points</div>
          <div className="fact-value tabular">
            {loading ? '—' : `${data?.bonus_points ?? 0} pts`}
          </div>
        </div>
      </div>

      {/* Temporary preferences */}
      <div className="grid-2">
        <div className="stack-md">
          <div>
            <h3 className="field-label" style={{ marginBottom: 8 }}>
              Temporary preferences (auto-expire after end date)
            </h3>
            {tempPrefs.length === 0 ? (
              <p className="panel-subtitle">No active temporary preferences.</p>
            ) : (
              <div className="simple-queue-list">
                {tempPrefs.map((pref) => (
                  <div key={pref.id} className="simple-queue-row">
                    <div className="sq-main">
                      <div className="sq-title">{pref.label}</div>
                      <div className="sq-sub tabular">
                        Target {pref.target_soc_pct ?? 100}% · Ends {formatDateTimeShort(pref.expires_at)}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="toast-close"
                      aria-label={`Remove ${pref.label}`}
                      disabled={busy === `del-pref:${pref.id}`}
                      onClick={() => handleDeleteTempPref(pref.id)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <form onSubmit={handleAddTempPref} className="form-grid-3" style={{ alignItems: 'end' }}>
            <div>
              <label htmlFor="temp-pref-label" className="field-label">
                Label
              </label>
              <input
                id="temp-pref-label"
                type="text"
                className="text-input"
                placeholder="Road trip week"
                value={prefLabel}
                onChange={(e) => setPrefLabel(e.target.value)}
                required
              />
            </div>
            <div>
              <label htmlFor="temp-pref-target" className="field-label">
                Target (%)
              </label>
              <input
                id="temp-pref-target"
                type="number"
                min="20"
                max="100"
                className="text-input tabular"
                value={prefTarget}
                onChange={(e) => setPrefTarget(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="temp-pref-end" className="field-label">
                End date
              </label>
              <input
                id="temp-pref-end"
                type="date"
                className="text-input tabular"
                value={prefExpires}
                onChange={(e) => setPrefExpires(e.target.value)}
                required
              />
            </div>
            <button type="submit" className="btn btn-secondary" disabled={busy === 'add-pref'}>
              {busy === 'add-pref' ? 'Saving…' : 'Add Override'}
            </button>
          </form>
        </div>

        {/* Bonus points ledger */}
        <div>
          <h3 className="field-label" style={{ marginBottom: 8 }}>
            Bonus activity (max {data?.max_redeem_per_booking ?? 30} pts/booking · no paid boosts)
          </h3>
          {bonusLedger.length === 0 ? (
            <p className="panel-subtitle">
              Skip charging on busy days to earn bonus points for a limited priority boost.
            </p>
          ) : (
            <div className="simple-queue-list">
              {bonusLedger.slice(0, 6).map((entry) => (
                <div key={entry.id} className="simple-queue-row">
                  <div className="sq-main">
                    <div className="sq-title">
                      {entry.delta_points > 0 ? `+${entry.delta_points}` : entry.delta_points} pts
                    </div>
                    <div className="sq-sub">
                      {entry.reason}
                      {entry.ledger_hash ? ` · #${String(entry.ledger_hash).slice(0, 8)}` : ''}
                    </div>
                  </div>
                  <div className="sq-right tabular">
                    <div className="sq-status">{formatDateTimeShort(entry.created_at)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
