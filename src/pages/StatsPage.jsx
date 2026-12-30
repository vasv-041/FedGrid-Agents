import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { RefreshCw } from 'lucide-react';
import { fetchStatsOverview, formatApiError } from '../api/appClient';
import { useAuth } from '../context/AuthContext';
import { useApp } from '../context/AppContext';
import { CATEGORY_TEXT, formatDateTimeShort } from '../components/TokenPassCard';

export default function StatsPage() {
  const { isAuthenticated } = useAuth();
  const { addToast } = useApp();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const overview = await fetchStatsOverview();
      setData(overview);
    } catch (err) {
      addToast('error', 'Could not load activity', formatApiError(err));
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    load();
  }, [load]);

  const summary = data?.summary;
  const byCategory = (data?.by_category || []).map((row) => ({
    ...row,
    label: CATEGORY_TEXT[row.category] || row.category,
  }));
  const hourly = data?.hourly_demand || [];
  const recent = data?.recent_completed || [];

  return (
    <div className="real-stack">
      <section className="real-hero-row">
        <div>
          <h1 className="real-page-title">Charging activity</h1>
          <p className="real-page-lead">
            A clear snapshot of busy hours, open bays, and completed charging sessions.
          </p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={load}>
          <RefreshCw size={14} />
          <span>Refresh</span>
        </button>
      </section>

      <section className="kpi-strip" aria-label="Network overview">
        <div className="kpi-cell">
          <div className="kpi-label">Bookings made</div>
          <div className="kpi-value">{loading ? '—' : summary?.total_tokens ?? 0}</div>
          <div className="kpi-hint">{summary?.active_tokens ?? 0} active now</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Open bays now</div>
          <div className="kpi-value">
            {loading ? '—' : `${summary?.available_bays ?? 0}/${summary?.total_bays ?? 0}`}
          </div>
          <div className="kpi-hint">Across {summary?.total_stations ?? 0} stations</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Energy charged</div>
          <div className="kpi-value">
            {loading ? '—' : `${summary?.total_energy_delivered_kwh ?? 0} kWh`}
          </div>
          <div className="kpi-hint">{summary?.completed_sessions ?? 0} sessions done</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">On-time finishes</div>
          <div className="kpi-value">
            {loading
              ? '—'
              : summary?.on_time_min_charge_pct !== null && summary?.on_time_min_charge_pct !== undefined
                ? `${summary.on_time_min_charge_pct}%`
                : '—'}
          </div>
          <div className="kpi-hint">Met minimum charge target</div>
        </div>
      </section>

      {isAuthenticated && data?.personal && (
        <section className="glass-panel">
          <div className="section-head" style={{ marginBottom: 14 }}>
            <div>
              <h2 className="panel-title">Your charging summary</h2>
              <p className="panel-subtitle">Everything booked from your driver account.</p>
            </div>
            <Link to="/profile" className="real-inline-link">
              View all receipts
            </Link>
          </div>
          <div className="personal-stats-grid">
            <div>
              <div className="fact-label">Bookings</div>
              <div className="fact-value tabular">{data.personal.total_tokens}</div>
            </div>
            <div>
              <div className="fact-label">Upcoming / active</div>
              <div className="fact-value tabular">{data.personal.active_tokens}</div>
            </div>
            <div>
              <div className="fact-label">Completed</div>
              <div className="fact-value tabular">{data.personal.completed_sessions}</div>
            </div>
            <div>
              <div className="fact-label">Energy added</div>
              <div className="fact-value tabular">{data.personal.energy_charged_kwh} kWh</div>
            </div>
            <div>
              <div className="fact-label">Typical target</div>
              <div className="fact-value tabular">{data.personal.avg_target_soc}%</div>
            </div>
          </div>
        </section>
      )}

      <section className="grid-2">
        <div className="glass-panel">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">Busiest hours</h2>
              <p className="panel-subtitle">See when stations get booked most so you can plan ahead.</p>
            </div>
          </div>
          <div style={{ width: '100%', height: 230 }}>
            <ResponsiveContainer>
              <BarChart data={hourly}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
                <XAxis
                  dataKey="hour"
                  tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                  interval={3}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border-strong)',
                    borderRadius: 8,
                    fontSize: 12.5,
                  }}
                />
                <Bar dataKey="tokens" name="Bookings" fill="var(--accent-green)" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="glass-panel">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">By place type</h2>
              <p className="panel-subtitle">Active bookings and completed charges by location.</p>
            </div>
          </div>
          <div className="simple-queue-list">
            {byCategory.map((row) => (
              <div key={row.category} className="simple-queue-row">
                <div className="sq-main">
                  <div className="sq-title">{row.label}</div>
                  <div className="sq-sub tabular">
                    {row.stations} station{row.stations === 1 ? '' : 's'} · {row.bays} total bays
                  </div>
                </div>
                <div className="sq-right tabular">
                  <div className="sq-time">{row.active_tokens} active</div>
                  <div className="sq-status">
                    {row.completed_sessions} done · {row.energy_kwh} kWh
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="glass-panel">
        <div className="panel-header" style={{ marginBottom: recent.length ? 14 : 6 }}>
          <div>
            <h2 className="panel-title">Recent completed sessions</h2>
            <p className="panel-subtitle">Latest finished charging sessions across the network.</p>
          </div>
        </div>
        {recent.length === 0 ? (
          <p className="panel-subtitle">
            No completed sessions yet. Finish a booking on the Home page to see receipts here.
          </p>
        ) : (
          <div className="simple-queue-list">
            {recent.map((r) => (
              <div key={r.token_code} className="simple-queue-row">
                <div className="sq-main">
                  <div className="sq-title">
                    <span className="tabular">{r.token_code}</span>
                    <span aria-hidden="true">·</span>
                    <span>{r.station_name}</span>
                  </div>
                  <div className="sq-sub tabular">
                    {r.assigned_bay || 'Bay'} · Completed {formatDateTimeShort(r.completed_at)}
                  </div>
                </div>
                <div className="sq-right tabular">
                  <div className="sq-time">{Number(r.delivered_kwh).toFixed(1)} kWh</div>
                  <div className="sq-status">Verified receipt</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
