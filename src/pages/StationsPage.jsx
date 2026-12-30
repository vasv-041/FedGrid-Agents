import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import {
  fetchStationQueue,
  fetchStations,
  formatApiError,
  rebalanceStationQueue,
} from '../api/appClient';
import { useAuth } from '../context/AuthContext';
import { useApp } from '../context/AppContext';
import { CATEGORY_TEXT, SITUATION_TEXT, STATUS_META, formatTimeShort } from '../components/TokenPassCard';
import RequestTokenModal from '../components/RequestTokenModal';
import {
  formatOperatingHours,
  getChargeSpeedLabel,
  getStationImage,
} from '../utils/stationMedia';

const CATEGORY_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'apartment', label: 'Apartment' },
  { key: 'mall', label: 'Mall' },
  { key: 'office', label: 'Office' },
  { key: 'public_hub', label: 'Highway Hub' },
];

export default function StationsPage() {
  const { isAuthenticated } = useAuth();
  const { addToast } = useApp();

  const [stations, setStations] = useState([]);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [activeStationId, setActiveStationId] = useState('');
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [rebalancing, setRebalancing] = useState(false);

  const [bookingOpen, setBookingOpen] = useState(false);
  const [bookingBay, setBookingBay] = useState('');

  const loadStations = useCallback(async () => {
    try {
      const list = await fetchStations();
      setStations(list);
      setLoadError('');
      setActiveStationId((prev) => prev || list[0]?.id || '');
    } catch (err) {
      const msg = formatApiError(err);
      setLoadError(msg);
      addToast('error', 'Could not load stations', msg);
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  const loadDetail = useCallback(async (id) => {
    if (!id) return;
    try {
      const data = await fetchStationQueue(id);
      setDetail(data);
    } catch {
      setDetail(null);
    }
  }, []);

  useEffect(() => {
    loadStations();
  }, [loadStations]);

  useEffect(() => {
    if (activeStationId) loadDetail(activeStationId);
  }, [activeStationId, loadDetail]);

  useEffect(() => {
    const es = new EventSource('/api/tokens/stream');
    const onQueue = () => {
      loadStations();
      if (activeStationId) loadDetail(activeStationId);
    };
    es.addEventListener('queue_updated', onQueue);
    return () => es.close();
  }, [loadStations, loadDetail, activeStationId]);

  const handleRebalance = async () => {
    if (!activeStationId) return;
    setRebalancing(true);
    try {
      await rebalanceStationQueue(activeStationId);
      addToast('success', 'Queue refreshed', 'Bay order updated.');
      await loadStations();
      await loadDetail(activeStationId);
    } catch (err) {
      addToast('error', 'Could not refresh queue', formatApiError(err));
    } finally {
      setRebalancing(false);
    }
  };

  const openBookBay = (bayId = '') => {
    setBookingBay(bayId);
    setBookingOpen(true);
  };

  const visibleStations = useMemo(() => {
    const q = query.trim().toLowerCase();
    return stations.filter((s) => {
      if (filter !== 'all' && s.category !== filter) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.address.toLowerCase().includes(q) ||
        (CATEGORY_TEXT[s.category] || '').toLowerCase().includes(q)
      );
    });
  }, [stations, filter, query]);

  return (
    <div className="real-stack">
      <section className="real-hero-row">
        <div>
          <h1 className="real-page-title">Stations &amp; bay maps</h1>
          <p className="real-page-lead">
            Pick a place to see which bays are open right now, then tap any bay to book your slot.
          </p>
        </div>

        <button
          type="button"
          className="btn btn-primary"
          onClick={() => openBookBay('')}
          disabled={!stations.length}
        >
          Book a Slot
        </button>
      </section>

      <div className="station-toolbar">
        <div className="segmented-bar" role="tablist" aria-label="Filter stations">
          {CATEGORY_FILTERS.map((cat) => (
            <button
              key={cat.key}
              type="button"
              role="tab"
              aria-selected={filter === cat.key}
              className={`segmented-btn ${filter === cat.key ? 'active' : ''}`}
              onClick={() => setFilter(cat.key)}
            >
              {cat.label}
            </button>
          ))}
        </div>

        <div className="station-search-wrap">
          <Search size={15} aria-hidden="true" className="station-search-icon" />
          <input
            type="search"
            className="text-input station-search-input"
            placeholder="Search station or area…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search stations"
          />
        </div>
      </div>

      {loading ? (
        <div className="consumer-grid">
          {[1, 2].map((n) => (
            <div key={n} className="consumer-card consumer-card-skeleton" />
          ))}
        </div>
      ) : loadError && stations.length === 0 ? (
        <div className="glass-panel empty-inline" role="alert">
          <p style={{ fontWeight: 600 }}>Could not load EV stations</p>
          <p className="panel-subtitle">{loadError}</p>
          <button type="button" className="btn btn-primary" style={{ marginTop: 12 }} onClick={() => { setLoading(true); loadStations(); }}>
            Retry
          </button>
        </div>
      ) : visibleStations.length === 0 ? (
        <div className="glass-panel empty-inline">
          <p style={{ fontWeight: 600 }}>No matching stations found</p>
          <p className="panel-subtitle">Try clearing your search or choosing &ldquo;All&rdquo;.</p>
        </div>
      ) : (
        <section className="consumer-grid">
          {visibleStations.map((s) => {
            const isSelected = activeStationId === s.id;
            return (
              <article
                key={s.id}
                className={`consumer-card ${isSelected ? 'selected' : ''}`}
                onClick={() => setActiveStationId(s.id)}
              >
                <div className="consumer-card-media">
                  <img
                    src={getStationImage(s.category)}
                    alt={`${s.name} EV station`}
                    className="consumer-card-img"
                    referrerPolicy="no-referrer"
                  />
                </div>
                <div className="consumer-card-body">
                  <div className="consumer-card-kicker">
                    <span>{CATEGORY_TEXT[s.category] || s.category}</span>
                    <span aria-hidden="true">·</span>
                    <span>{getChargeSpeedLabel(s.max_bay_kw)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatOperatingHours(s.open_hour, s.close_hour)}</span>
                  </div>
                  <h2 className="consumer-card-title">{s.name}</h2>
                  <p className="consumer-card-address">{s.address}</p>

                  <div className="consumer-card-meta tabular">
                    <span className={s.available_bays > 0 ? 'avail-text-ok' : 'avail-text-busy'}>
                      {s.available_bays} of {s.total_bays} bays open
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{s.active_tokens_count} in queue</span>
                    <span aria-hidden="true">·</span>
                    <span>{s.connector_types.join(' / ')}</span>
                  </div>

                  <div className="consumer-card-footer">
                    <div className="consumer-price tabular">
                      ₹{Number(s.tariff_per_kwh).toFixed(2)}
                      <span>/kWh</span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveStationId(s.id);
                        openBookBay('');
                      }}
                    >
                      Book Slot
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {detail?.station && (
        <section className="glass-panel bay-board-panel">
          <div className="section-head" style={{ marginBottom: 16 }}>
            <div>
              <h2 className="section-title">{detail.station.name} — tap a bay to book</h2>
              <p className="panel-subtitle">
                Green bays are open right now. Blue or filled bays already have an active booking.
              </p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span className="bay-legend">
                <span className="bay-legend-item">
                  <span className="bay-swatch free" /> Free
                </span>
                <span className="bay-legend-item">
                  <span className="bay-swatch booked" /> In use / booked
                </span>
              </span>
              {isAuthenticated && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={rebalancing}
                  onClick={handleRebalance}
                >
                  <RefreshCw size={14} />
                  <span>{rebalancing ? 'Refreshing…' : 'Refresh Order'}</span>
                </button>
              )}
            </div>
          </div>

          <div className="seat-map-grid seat-map-large">
            {(detail.bays || []).map((bay) => {
              const isOpen = bay.state === 'available';
              const stateText =
                bay.state === 'charging'
                  ? 'Charging'
                  : bay.state === 'checked_in'
                    ? 'Arrived'
                    : bay.state === 'reserved'
                      ? 'Booked'
                      : 'Free';
              return (
                <button
                  key={bay.bay_id}
                  type="button"
                  className={`seat-tile ${isOpen ? 'free' : 'booked'}`}
                  onClick={() => openBookBay(bay.bay_id)}
                >
                  <span className="seat-title tabular">{bay.bay_id}</span>
                  <span className="seat-sub tabular">
                    {bay.connector_type} · {bay.max_kw} kW
                  </span>
                  <span className="seat-status-line tabular">
                    {bay.token_code
                      ? `${stateText} · ${formatTimeShort(bay.slot_start)}–${formatTimeShort(bay.slot_end)}`
                      : 'Open · Tap to book'}
                  </span>
                </button>
              );
            })}
          </div>

          <div style={{ marginTop: 24 }}>
            <h3 className="panel-title" style={{ marginBottom: 10 }}>
              Current queue ({detail.queue.length})
            </h3>
            {detail.queue.length === 0 ? (
              <p className="panel-subtitle">
                No vehicles waiting right now. Book a slot and drive straight in.
              </p>
            ) : (
              <div className="simple-queue-list">
                {detail.queue.map((t) => {
                  const st = STATUS_META[t.status] || { label: t.status };
                  return (
                    <div
                      key={t.token_code}
                      className={`simple-queue-row ${t.is_mine ? 'mine' : ''}`}
                    >
                      <div className="sq-rank tabular">#{t.queue_position ?? '—'}</div>
                      <div className="sq-main">
                        <div className="sq-title">
                          <span className="tabular">{t.token_code}</span>
                          {t.is_mine ? <span className="sq-you">Your booking</span> : null}
                          <span aria-hidden="true">·</span>
                          <span>{t.assigned_bay || 'Bay pending'}</span>
                        </div>
                        <div className="sq-sub">
                          {t.vehicle_label}
                          {t.plate_number ? ` (${t.plate_number})` : ''} ·{' '}
                          {SITUATION_TEXT[t.situation] || t.situation}
                        </div>
                      </div>
                      <div className="sq-right tabular">
                        <div className="sq-time">
                          {formatTimeShort(t.slot_start)}–{formatTimeShort(t.slot_end)}
                        </div>
                        <div className="sq-status">{st.label}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}

      <RequestTokenModal
        open={bookingOpen}
        stations={stations}
        initialStationId={activeStationId}
        initialBay={bookingBay}
        onClose={() => setBookingOpen(false)}
        onCreated={(token) => {
          addToast(
            'success',
            `Booking confirmed · ${token.token_code}`,
            `${token.assigned_bay} · ${formatTimeShort(token.slot_start)}–${formatTimeShort(token.slot_end)}`
          );
          setActiveStationId(token.station_id);
          loadStations();
          loadDetail(token.station_id);
        }}
      />
    </div>
  );
}
