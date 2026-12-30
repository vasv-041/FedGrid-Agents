import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CalendarDays, MapPin, Search, ShieldCheck, Zap } from 'lucide-react';
import {
  cancelToken,
  checkInToken,
  completeTokenCharging,
  confirmToken,
  fetchMyTokens,
  fetchStations,
  fetchStatsOverview,
  formatApiError,
  pauseTokenCharging,
  requestSlotExtension,
  resumeTokenCharging,
  startTokenCharging,
} from '../api/appClient';
import { useAuth } from '../context/AuthContext';
import { useApp } from '../context/AppContext';
import TokenPassCard, { CATEGORY_TEXT, formatTimeShort } from '../components/TokenPassCard';
import RequestTokenModal from '../components/RequestTokenModal';
import {
  HERO_IMAGE,
  formatOperatingHours,
  getChargeSpeedLabel,
  getStationImage,
} from '../utils/stationMedia';

function todayDateStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

export default function DashboardPage() {
  const { isAuthenticated, user } = useAuth();
  const { addToast } = useApp();

  const [stations, setStations] = useState([]);
  const [stats, setStats] = useState(null);
  const [myActive, setMyActive] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState('');

  // RedBus-style quick search strip
  const [searchCategory, setSearchCategory] = useState('all');
  const [searchStationId, setSearchStationId] = useState('');
  const [searchDate, setSearchDate] = useState(todayDateStr);

  // Booking modal state
  const [bookingOpen, setBookingOpen] = useState(false);
  const [bookingStationId, setBookingStationId] = useState('');
  const [bookingDate, setBookingDate] = useState(todayDateStr);

  const loadData = useCallback(async () => {
    try {
      const [stationList, overview] = await Promise.all([
        fetchStations(),
        fetchStatsOverview(),
      ]);
      setStations(stationList);
      setStats(overview);
      if (isAuthenticated) {
        const mine = await fetchMyTokens();
        setMyActive(mine.active || []);
      } else {
        setMyActive([]);
      }
    } catch (err) {
      addToast('error', 'Could not load stations', formatApiError(err));
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated, addToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    const es = new EventSource('/api/tokens/stream');
    const handleUpdate = () => loadData();
    es.addEventListener('queue_updated', handleUpdate);
    const interval = setInterval(handleUpdate, 15000);
    return () => {
      es.close();
      clearInterval(interval);
    };
  }, [loadData]);

  const filteredStations = useMemo(() => {
    if (searchCategory === 'all') return stations;
    return stations.filter((s) => s.category === searchCategory);
  }, [stations, searchCategory]);

  const openBooking = (stationId = '', dateOverride = '') => {
    setBookingStationId(stationId || searchStationId || filteredStations[0]?.id || stations[0]?.id || '');
    setBookingDate(dateOverride || searchDate || todayDateStr());
    setBookingOpen(true);
  };

  const handleQuickSearch = (e) => {
    e.preventDefault();
    openBooking(searchStationId || filteredStations[0]?.id || stations[0]?.id || '', searchDate);
  };

  const runTokenAction = async (token, fn, successTitle) => {
    setBusyAction(token.token_code);
    try {
      await fn(token.token_code);
      addToast('success', successTitle, token.token_code);
      await loadData();
    } catch (err) {
      addToast('error', 'Could not update pass', formatApiError(err));
    } finally {
      setBusyAction('');
    }
  };

  const handleExtendToken = async (token, minutes, reason) => {
    setBusyAction(token.token_code);
    try {
      const res = await requestSlotExtension(token.token_code, minutes, reason);
      if (res.outcome === 'auto_approved') {
        addToast('success', `Extended by +${minutes} min`, `No booking followed ${token.assigned_bay}.`);
      } else {
        addToast('info', 'Extension request sent', 'Waiting for the next driver to accept or decline.');
      }
      await loadData();
      return true;
    } catch (err) {
      addToast('error', 'Could not extend slot', formatApiError(err));
      return false;
    } finally {
      setBusyAction('');
    }
  };

  const summary = stats?.summary;

  return (
    <div className="home-stack">
      {/* 1. Consumer Booking Hero + Quick Search Bar (RedBus / BookMyShow inspired) */}
      <section className="booking-hero">
        <img
          src={HERO_IMAGE}
          alt="Modern sunlit EV charging plaza with cars parked under solar canopies"
          className="booking-hero-img"
          referrerPolicy="no-referrer"
        />
        <div className="booking-hero-scrim" aria-hidden="true" />
        <div className="booking-hero-content">
          <h1 className="booking-hero-title">
            {isAuthenticated
              ? `Ready to charge, ${user.name.split(' ')[0]}?`
              : 'Book your EV charging slot in seconds'}
          </h1>
          <p className="booking-hero-subtitle">
            Pick a station, lock an exclusive bay and time window, and drive in with your booking
            token—no waiting, no double-bookings.
          </p>

          <form className="quick-search-card" onSubmit={handleQuickSearch}>
            <label className="qs-field">
              <span className="qs-label">
                <MapPin size={13} aria-hidden="true" />
                Place type
              </span>
              <select
                className="qs-input"
                value={searchCategory}
                onChange={(e) => {
                  const nextCat = e.target.value;
                  setSearchCategory(nextCat);
                  setSearchStationId('');
                }}
              >
                <option value="all">All places</option>
                <option value="apartment">Apartments</option>
                <option value="mall">Malls</option>
                <option value="office">Offices</option>
                <option value="public_hub">Highway Hubs</option>
              </select>
            </label>

            <label className="qs-field">
              <span className="qs-label">
                <Zap size={13} aria-hidden="true" />
                Station
              </span>
              <select
                className="qs-input"
                value={searchStationId}
                onChange={(e) => setSearchStationId(e.target.value)}
              >
                <option value="">Any available station</option>
                {filteredStations.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.available_bays} free)
                  </option>
                ))}
              </select>
            </label>

            <label className="qs-field">
              <span className="qs-label">
                <CalendarDays size={13} aria-hidden="true" />
                Date
              </span>
              <input
                type="date"
                className="qs-input tabular"
                value={searchDate}
                min={todayDateStr()}
                onChange={(e) => setSearchDate(e.target.value)}
              />
            </label>

            <button
              type="submit"
              className="btn btn-primary qs-submit"
              disabled={!stations.length}
            >
              <Search size={16} aria-hidden="true" />
              <span>Find Slots</span>
            </button>
          </form>

          <div className="hero-live-facts tabular">
            <span>{loading ? '—' : `${summary?.available_bays ?? 0} bays open right now`}</span>
            <span aria-hidden="true">·</span>
            <span>{loading ? '—' : `${summary?.total_stations ?? stations.length} locations`}</span>
            <span aria-hidden="true">·</span>
            <span>
              {loading
                ? '—'
                : summary?.avg_wait_minutes
                  ? `~${summary.avg_wait_minutes} min avg wait`
                  : 'No queue right now'}
            </span>
          </div>
        </div>
      </section>

      {/* 2. Your Active Booking Passes (BookMyShow ticket style) */}
      {isAuthenticated && myActive.length > 0 && (
        <section className="real-section">
          <div className="section-head">
            <div>
              <h2 className="section-title">Your upcoming bookings</h2>
              <p className="panel-subtitle">Show your pass code when you reach the bay.</p>
            </div>
            <Link to="/profile" className="real-inline-link">
              <span>All bookings</span>
              <ArrowRight size={14} />
            </Link>
          </div>
          <div className="tickets-grid">
            {myActive.map((token) => (
              <TokenPassCard
                key={token.token_code}
                token={token}
                busyAction={busyAction}
                onConfirm={(t) => runTokenAction(t, confirmToken, 'Booking confirmed')}
                onCheckIn={(t) => runTokenAction(t, checkInToken, 'Checked in at bay')}
                onStart={(t) => runTokenAction(t, startTokenCharging, 'Charging started')}
                onPause={(t) => runTokenAction(t, pauseTokenCharging, 'Charging paused safely')}
                onResume={(t) => runTokenAction(t, resumeTokenCharging, 'Charging resumed')}
                onComplete={(t) =>
                  runTokenAction(
                    t,
                    (code) => completeTokenCharging(code, t.energy_needed_kwh),
                    'Session completed'
                  )
                }
                onCancel={(t) => runTokenAction(t, cancelToken, 'Booking cancelled')}
                onExtend={handleExtendToken}
              />
            ))}
          </div>
        </section>
      )}

      {/* 3. Photo-Led Charging Station Grid (Amazon / BookMyShow card style) */}
      <section className="real-section">
        <div className="section-head">
          <div>
            <h2 className="section-title">Popular charging stations</h2>
            <p className="panel-subtitle">Choose a location to pick your bay and time slot.</p>
          </div>
          <Link to="/stations" className="real-inline-link">
            <span>View bay maps</span>
            <ArrowRight size={14} />
          </Link>
        </div>

        <div className="segmented-bar" role="tablist" aria-label="Filter places">
          {[
            { key: 'all', label: 'All' },
            { key: 'apartment', label: 'Apartment' },
            { key: 'mall', label: 'Mall' },
            { key: 'office', label: 'Office' },
            { key: 'public_hub', label: 'Highway Hub' },
          ].map((cat) => (
            <button
              key={cat.key}
              type="button"
              role="tab"
              aria-selected={searchCategory === cat.key}
              className={`segmented-btn ${searchCategory === cat.key ? 'active' : ''}`}
              onClick={() => setSearchCategory(cat.key)}
            >
              {cat.label}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="consumer-grid">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="consumer-card consumer-card-skeleton" />
            ))}
          </div>
        ) : (
          <div className="consumer-grid">
            {filteredStations.map((s) => (
              <article
                key={s.id}
                className="consumer-card"
                onClick={() => openBooking(s.id)}
              >
                <div className="consumer-card-media">
                  <img
                    src={getStationImage(s.category)}
                    alt={`${s.name} EV charging station`}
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
                  <h3 className="consumer-card-title">{s.name}</h3>
                  <p className="consumer-card-address">{s.address}</p>

                  <div className="consumer-card-meta tabular">
                    <span className={s.available_bays > 0 ? 'avail-text-ok' : 'avail-text-busy'}>
                      {s.available_bays > 0
                        ? `${s.available_bays} of ${s.total_bays} bays open`
                        : 'All bays busy'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{s.next_open_minutes === 0 ? 'Ready now' : `Next ~${s.next_open_minutes}m`}</span>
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
                        openBooking(s.id);
                      }}
                    >
                      Book Slot
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* 4. Simple 3-Step Guide + Sign-in nudge */}
      <section className="how-it-works-section">
        <div className="how-grid">
          <div className="how-item">
            <div className="how-num tabular">1</div>
            <div>
              <h3 className="how-title">Pick your place &amp; bay</h3>
              <p className="how-desc">
                Browse live photos and open bays at apartments, malls, offices, or highway hubs.
              </p>
            </div>
          </div>
          <div className="how-item">
            <div className="how-num tabular">2</div>
            <div>
              <h3 className="how-title">Lock your exclusive time</h3>
              <p className="how-desc">
                Once you reserve a bay and window, nobody else can double-book or overlap your slot.
              </p>
            </div>
          </div>
          <div className="how-item">
            <div className="how-num tabular">3</div>
            <div>
              <h3 className="how-title">Show token &amp; plug in</h3>
              <p className="how-desc">
                Tap &ldquo;I&apos;ve Arrived&rdquo; on your ticket pass, charge safely, and check out when done.
              </p>
            </div>
          </div>
        </div>

        {!isAuthenticated && (
          <div className="how-cta-bar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <ShieldCheck size={18} style={{ color: 'var(--accent-green)', flexShrink: 0 }} />
              <span>
                <strong>Save your EV once</strong> to book slots in two clicks and track every receipt.
              </span>
            </div>
            <Link to="/profile" className="btn btn-secondary">
              Sign In / Create Account
            </Link>
          </div>
        )}
      </section>

      <RequestTokenModal
        open={bookingOpen}
        stations={stations}
        initialStationId={bookingStationId}
        initialDate={bookingDate}
        onClose={() => setBookingOpen(false)}
        onCreated={(token) => {
          const cont = token.contention_result;
          const isPending = token.status === 'booking_pending';
          if (cont?.contested) {
            addToast(
              cont.you_won ? 'success' : 'info',
              cont.you_won
                ? `Algorithm confirmed your slot · ${token.token_code}`
                : `Queued as pending · ${token.token_code}`,
              cont.decision_reason
            );
          } else {
            addToast(
              isPending ? 'info' : 'success',
              isPending
                ? `Pending request saved · ${token.token_code}`
                : `Booking confirmed · ${token.token_code}`,
              isPending
                ? token.pending_reason || 'Eligible inside the 24-hour window if a compatible bay is free.'
                : `${token.assigned_bay} · ${formatTimeShort(token.slot_start)}–${formatTimeShort(token.slot_end)}`
            );
          }
          loadData();
        }}
      />
    </div>
  );
}
