import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  claimSkipDayReward,
  fetchStationAvailability,
  formatApiError,
  previewToken,
  requestToken,
} from '../api/appClient';
import { CATEGORY_TEXT, formatDateTimeShort, formatTimeShort } from './TokenPassCard';
import { getStationImage } from '../utils/stationMedia';

const SLOT_DURATION_PRESETS = [
  { label: '30 min', minutes: 30 },
  { label: '1 hr', minutes: 60 },
  { label: '1.5 hrs', minutes: 90 },
  { label: '2 hrs', minutes: 120 },
];

const DEADLINE_PRESETS = [
  { label: '45 min', hours: 0.75 },
  { label: '1.5 hrs', hours: 1.5 },
  { label: '3 hrs', hours: 3 },
  { label: '6 hrs', hours: 6 },
  { label: 'Overnight', hours: 10 },
];

const PURPOSE_OPTIONS = [
  { key: 'regular', label: 'Regular charge', desc: 'Everyday top-up' },
  { key: 'work', label: 'Work commute', desc: 'Heading to office' },
  { key: 'long_trip', label: 'Long trip', desc: 'Highway journey' },
  { key: 'fleet_dispatch', label: 'Delivery / fleet', desc: 'Commercial route' },
  { key: 'medical', label: 'Medical need', desc: 'Priority trip' },
  { key: 'emergency', label: 'Emergency', desc: 'Urgent assistance' },
];

function pad2(n) {
  return String(n).padStart(2, '0');
}

function getDefaultDateAndTimes() {
  const now = new Date();
  const next = new Date(now.getTime());
  next.setMinutes(0, 0, 0);
  next.setHours(next.getHours() + 1);
  const end = new Date(next.getTime() + 60 * 60_000);
  return {
    date: `${next.getFullYear()}-${pad2(next.getMonth() + 1)}-${pad2(next.getDate())}`,
    startTime: `${pad2(next.getHours())}:${pad2(next.getMinutes())}`,
    endTime: `${pad2(end.getHours())}:${pad2(end.getMinutes())}`,
  };
}

function buildIsoFromLocal(dateStr, timeStr) {
  if (!dateStr || !timeStr) return null;
  const d = new Date(`${dateStr}T${timeStr}:00`);
  if (!Number.isFinite(d.getTime())) return null;
  return d.toISOString();
}

function formatHourChip(hour) {
  const h = ((hour % 24) + 24) % 24;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:00 ${suffix}`;
}

export default function RequestTokenModal({
  open,
  stations = [],
  initialStationId = '',
  initialBay = '',
  initialDate = '',
  onClose,
  onCreated,
}) {
  const { isAuthenticated, vehicles } = useAuth();
  const primaryVehicle = vehicles.find((v) => v.is_primary) || vehicles[0] || null;
  const defaults = useMemo(() => getDefaultDateAndTimes(), [open]);

  const [step, setStep] = useState(1); // 1: Place & Time, 2: Car & Battery, 3: Confirm
  const [bookingMode, setBookingMode] = useState('slot'); // 'slot' | 'auto'
  const [stationId, setStationId] = useState(initialStationId || stations[0]?.id || '');
  const [selectedBay, setSelectedBay] = useState(initialBay || 'Bay 01');
  const [slotDate, setSlotDate] = useState(initialDate || defaults.date);
  const [startTime, setStartTime] = useState(defaults.startTime);
  const [durationMin, setDurationMin] = useState(60);
  const [endTime, setEndTime] = useState(defaults.endTime);
  const [showCustomTime, setShowCustomTime] = useState(false);

  const [availability, setAvailability] = useState(null);
  const [loadingAvail, setLoadingAvail] = useState(false);

  const [selectedVehicleId, setSelectedVehicleId] = useState(primaryVehicle?.id || '');
  const [vehicleLabel, setVehicleLabel] = useState('My EV');
  const [plateNumber, setPlateNumber] = useState('');
  const [connectorType, setConnectorType] = useState('CCS2');
  const [batteryKwh, setBatteryKwh] = useState(60);
  const [maxAcceptKw, setMaxAcceptKw] = useState(60);

  const [currentSoc, setCurrentSoc] = useState(30);
  const [targetSoc, setTargetSoc] = useState(primaryVehicle?.default_target_soc ?? 100);
  const [minSoc, setMinSoc] = useState(primaryVehicle?.default_min_soc ?? 45);
  const [situation, setSituation] = useState('regular');
  const [userPriority, setUserPriority] = useState('normal');
  const [tripDistanceKm, setTripDistanceKm] = useState(40);
  const [deadlineHours, setDeadlineHours] = useState(3);
  const [redeemBonus, setRedeemBonus] = useState(0);
  const [skipDayBusy, setSkipDayBusy] = useState(false);
  const [skipDayMessage, setSkipDayMessage] = useState('');
  const [preview, setPreview] = useState(null);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setStep(1);
      setError('');
      setShowCustomTime(false);
      setShowAdvanced(false);
      setStationId(initialStationId || stations[0]?.id || '');
      if (initialBay) setSelectedBay(initialBay);
      if (initialDate) setSlotDate(initialDate);
      else setSlotDate(defaults.date);
      setStartTime(defaults.startTime);
      setEndTime(defaults.endTime);
      setDurationMin(60);
      setRedeemBonus(0);
      setSkipDayMessage('');
      if (primaryVehicle) {
        setSelectedVehicleId(primaryVehicle.id);
        setMinSoc(primaryVehicle.default_min_soc ?? 45);
        setTargetSoc(primaryVehicle.default_target_soc ?? 100);
      } else {
        setTargetSoc(100);
      }
    }
  }, [open, initialStationId, initialBay, initialDate, stations, primaryVehicle, defaults]);

  const station = stations.find((s) => s.id === stationId) || stations[0];
  const slotStartIso = useMemo(() => buildIsoFromLocal(slotDate, startTime), [slotDate, startTime]);
  const slotEndIso = useMemo(() => buildIsoFromLocal(slotDate, endTime), [slotDate, endTime]);
  const slotDurationInvalid =
    bookingMode === 'slot' &&
    (!slotStartIso || !slotEndIso || Date.parse(slotEndIso) <= Date.parse(slotStartIso));

  // Fetch live bay availability whenever station or window changes
  useEffect(() => {
    if (!open || !station?.id) return;
    let cancelled = false;
    setLoadingAvail(true);
    const params =
      bookingMode === 'slot' && slotStartIso && slotEndIso && Date.parse(slotEndIso) > Date.parse(slotStartIso)
        ? { date: slotDate, start: slotStartIso, end: slotEndIso }
        : { date: slotDate };
    fetchStationAvailability(station.id, params)
      .then((data) => {
        if (cancelled) return;
        setAvailability(data);
        const bayList = data?.bays || [];
        if (bayList.length && !bayList.some((b) => b.bay_id === selectedBay)) {
          const firstOpen = bayList.find((b) => !b.conflict) || bayList[0];
          setSelectedBay(firstOpen.bay_id);
        }
      })
      .catch(() => {
        if (!cancelled) setAvailability(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingAvail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, station?.id, bookingMode, slotDate, slotStartIso, slotEndIso]);

  const selectStartHour = (hour) => {
    const startStr = `${pad2(hour)}:00`;
    setStartTime(startStr);
    const baseIso = buildIsoFromLocal(slotDate, startStr);
    if (baseIso) {
      const end = new Date(Date.parse(baseIso) + durationMin * 60_000);
      setEndTime(`${pad2(end.getHours())}:${pad2(end.getMinutes())}`);
    }
    setError('');
  };

  const applyDurationPreset = (minutes) => {
    setDurationMin(minutes);
    if (!slotStartIso) return;
    const end = new Date(Date.parse(slotStartIso) + minutes * 60_000);
    setEndTime(`${pad2(end.getHours())}:${pad2(end.getMinutes())}`);
    setError('');
  };

  // Showtime-style hourly chips based on station hours
  const timeChips = useMemo(() => {
    const openH = station?.open_hour ?? 6;
    const closeH = station?.close_hour ?? 22;
    const now = new Date();
    const isToday = slotDate === defaults.date;
    const list = [];
    const endH = closeH <= openH ? 23 : Math.min(23, closeH - 1);
    for (let h = openH; h <= endH; h += 1) {
      if (isToday && h <= now.getHours()) continue;
      list.push({
        hour: h,
        value: `${pad2(h)}:00`,
        label: formatHourChip(h),
      });
    }
    // If today is near midnight, show next day's early slots hint seamlessly by returning empty
    return list.slice(0, 12);
  }, [station, slotDate, defaults.date]);

  const savedVehicle = vehicles.find((v) => v.id === selectedVehicleId) || null;
  const effBattery = savedVehicle ? savedVehicle.battery_capacity_kwh : Number(batteryKwh) || 60;
  const effMaxKw = savedVehicle ? savedVehicle.max_accept_kw : Number(maxAcceptKw) || 60;
  const selectedBayInfo = availability?.bays?.find((b) => b.bay_id === selectedBay) || null;

  const hasConflict =
    bookingMode === 'slot' &&
    Boolean(selectedBayInfo && selectedBayInfo.conflict && !slotDurationInvalid);
  const canContendSlot = Boolean(
    hasConflict &&
      preview?.contention_preview?.contested &&
      preview?.contention_preview?.can_contend_algorithm
  );
  const conflictIsPhysical = Boolean(
    hasConflict && preview?.contention_preview?.physically_locked
  );
  const POLICY_NAMES = {
    cost_first: 'Cost First',
    green_first: 'Green First',
    battery_preserving: 'Battery Preserving',
  };
  const activePolicyLabel =
    POLICY_NAMES[preview?.allocation_policy || station?.allocation_policy] || 'Green First';

  const freeBayCount = (availability?.bays || []).filter((b) => !b.conflict).length;

  // Fetch live algorithm preview (power level, 24h gate, min charge, shortfall, bonus)
  useEffect(() => {
    if (!open || !station?.id) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      previewToken({
        station_id: station.id,
        assigned_bay: bookingMode === 'slot' ? selectedBay : undefined,
        slot_start: bookingMode === 'slot' ? slotStartIso : undefined,
        slot_end: bookingMode === 'slot' ? slotEndIso : undefined,
        battery_capacity_kwh: effBattery,
        max_accept_kw: effMaxKw,
        current_soc_pct: Number(currentSoc),
        target_soc_pct: Number(targetSoc),
        min_required_soc_pct: Number(minSoc),
        situation,
        trip_distance_km: Number(tripDistanceKm) || 0,
        redeem_bonus_points: Number(redeemBonus) || 0,
      })
        .then((data) => {
          if (!cancelled) setPreview(data);
        })
        .catch(() => {
          if (!cancelled) setPreview(null);
        });
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    open,
    station?.id,
    bookingMode,
    selectedBay,
    slotStartIso,
    slotEndIso,
    effBattery,
    effMaxKw,
    currentSoc,
    targetSoc,
    minSoc,
    situation,
    tripDistanceKm,
    redeemBonus,
  ]);

  const estimate = useMemo(() => {
    const cur = Math.max(0, Math.min(99, Number(currentSoc) || 0));
    const tgt = Math.max(cur + 1, Math.min(100, Number(targetSoc) || 100));
    const min = Math.max(0, Math.min(tgt, Number(minSoc) || 0));
    const energyKwh = (effBattery * (tgt - cur)) / 100;
    const minEnergyKwh = (effBattery * Math.max(0, min - cur)) / 100;
    const safeKw = Math.max(3.3, Math.min(station?.max_bay_kw || 22, effMaxKw));
    const eff = 0.92;
    const totalMin = Math.ceil((energyKwh / (safeKw * eff)) * 60);
    const minChargeMin = minEnergyKwh > 0 ? Math.ceil((minEnergyKwh / (safeKw * eff)) * 60) : 0;
    const availMin =
      bookingMode === 'slot' && slotStartIso && slotEndIso
        ? Math.max(0, Math.round((Date.parse(slotEndIso) - Date.parse(slotStartIso)) / 60_000))
        : Math.round(deadlineHours * 60);
    const waitMin = bookingMode === 'slot' ? 0 : station?.next_open_minutes || 0;
    const tightMinCharge = minEnergyKwh > 0 && waitMin + minChargeMin > availMin;
    const estCost = energyKwh * Number(station?.tariff_per_kwh || 12);
    return {
      energyKwh,
      safeKw,
      totalMin,
      availMin,
      waitMin,
      tightMinCharge,
      estCost,
    };
  }, [currentSoc, targetSoc, minSoc, effBattery, effMaxKw, station, deadlineHours, bookingMode, slotStartIso, slotEndIso]);

  if (!open) return null;

  const goToStep2 = () => {
    setError('');
    if (bookingMode === 'slot') {
      if (slotDurationInvalid) {
        setError('Please pick an end time after your start time.');
        return;
      }
      if (conflictIsPhysical) {
        setError(
          `${selectedBay} is currently in use (${formatTimeShort(selectedBayInfo.conflict.slot_start)}–${formatTimeShort(selectedBayInfo.conflict.slot_end)}). Pick a free bay or queue for another window.`
        );
        return;
      }
    }
    setStep(2);
  };

  const goToStep3 = () => {
    setError('');
    if (!savedVehicle && !vehicleLabel.trim()) {
      setError('Enter your vehicle name.');
      return;
    }
    if (Number(targetSoc) <= Number(currentSoc)) {
      setError('Target charge must be higher than current battery.');
      return;
    }
    setStep(3);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!station) return;
    setSubmitting(true);
    try {
      const departureDeadline =
        bookingMode === 'slot' && slotEndIso
          ? slotEndIso
          : new Date(Date.now() + deadlineHours * 3600_000).toISOString();
      const clampedMin = Math.min(Number(minSoc) || 0, Number(targetSoc));
      const payload = {
        station_id: station.id,
        current_soc_pct: Number(currentSoc),
        min_required_soc_pct: clampedMin,
        target_soc_pct: Number(targetSoc),
        situation,
        user_priority: userPriority,
        trip_distance_km: Number(tripDistanceKm) || 0,
        departure_deadline: departureDeadline,
        redeem_bonus_points: Number(redeemBonus) || 0,
        allow_contention: true,
        ...(bookingMode === 'slot'
          ? {
              assigned_bay: selectedBay,
              slot_start: slotStartIso,
              slot_end: slotEndIso,
            }
          : {}),
        ...(savedVehicle
          ? { vehicle_id: savedVehicle.id }
          : {
              vehicle_label: vehicleLabel.trim() || 'My EV',
              plate_number: plateNumber.trim(),
              connector_type: connectorType,
              battery_capacity_kwh: Number(batteryKwh),
              max_accept_kw: Number(maxAcceptKw),
            }),
      };
      const token = await requestToken(payload);
      onCreated?.(token);
      onClose?.();
    } catch (err) {
      setError(formatApiError(err, 'Could not complete booking.'));
      if (err?.response?.status === 409 && station?.id) {
        setStep(1);
        fetchStationAvailability(station.id, {
          date: slotDate,
          start: slotStartIso,
          end: slotEndIso,
        })
          .then(setAvailability)
          .catch(() => {});
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="booking-modal-title">
      <div className="modal-sheet modal-sheet-wide">
        {/* Top Station Banner */}
        <div className="modal-station-head">
          <div className="modal-station-info">
            {station && (
              <img
                src={getStationImage(station.category)}
                alt={station.name}
                className="modal-station-thumb"
                referrerPolicy="no-referrer"
              />
            )}
            <div>
              <h2 id="booking-modal-title" className="panel-title">
                {station ? station.name : 'Book Charging Slot'}
              </h2>
              <p className="panel-subtitle tabular">
                {station
                  ? `${CATEGORY_TEXT[station.category] || station.category} · ₹${Number(
                      station.tariff_per_kwh
                    ).toFixed(2)}/kWh · up to ${station.max_bay_kw} kW`
                  : 'Select a station to reserve your bay'}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="toast-close"
            onClick={onClose}
            aria-label="Close booking dialog"
          >
            <X size={20} />
          </button>
        </div>

        {!isAuthenticated ? (
          <div className="stack-md" style={{ paddingTop: 12 }}>
            <div className="callout">
              Sign in or create a free account to lock an exclusive bay slot and get your booking
              token.
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={onClose}>
                Cancel
              </button>
              <Link to="/profile" className="btn btn-primary" onClick={onClose}>
                Sign In / Create Account
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="stack-md">
            {/* Simple 3-Step Indicator */}
            <div className="booking-stepper" aria-label="Booking progress">
              {[
                { num: 1, label: '1. Bay & Time' },
                { num: 2, label: '2. Car & Battery' },
                { num: 3, label: '3. Confirm' },
              ].map((s) => (
                <button
                  key={s.num}
                  type="button"
                  className={`step-pill ${step === s.num ? 'active' : step > s.num ? 'done' : ''}`}
                  onClick={() => {
                    if (s.num < step) setStep(s.num);
                  }}
                  disabled={s.num > step}
                >
                  {s.label}
                </button>
              ))}
            </div>

            {/* STEP 1: PLACE, TIME & VISUAL BAY MAP */}
            {step === 1 && (
              <div className="stack-md">
                <div className="form-grid-2">
                  <div>
                    <label htmlFor="req-station" className="field-label">
                      Station
                    </label>
                    <select
                      id="req-station"
                      className="select-input"
                      value={stationId}
                      onChange={(e) => {
                        setStationId(e.target.value);
                        setError('');
                      }}
                    >
                      {stations.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({CATEGORY_TEXT[s.category] || s.category})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="req-date" className="field-label">
                      Date
                    </label>
                    <input
                      id="req-date"
                      type="date"
                      className="text-input tabular"
                      value={slotDate}
                      min={defaults.date}
                      onChange={(e) => setSlotDate(e.target.value)}
                      required
                    />
                  </div>
                </div>

                <div className="segmented-bar" role="tablist" aria-label="Booking mode">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={bookingMode === 'slot'}
                    className={`segmented-btn ${bookingMode === 'slot' ? 'active' : ''}`}
                    onClick={() => setBookingMode('slot')}
                  >
                    Pick Bay &amp; Time
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={bookingMode === 'auto'}
                    className={`segmented-btn ${bookingMode === 'auto' ? 'active' : ''}`}
                    onClick={() => setBookingMode('auto')}
                  >
                    Next Available (Auto)
                  </button>
                </div>

                {bookingMode === 'slot' ? (
                  <>
                    {/* Duration Chips */}
                    <div>
                      <span className="field-label">How long do you need?</span>
                      <div className="preset-row">
                        {SLOT_DURATION_PRESETS.map((p) => (
                          <button
                            key={p.label}
                            type="button"
                            className={`preset-btn ${durationMin === p.minutes ? 'active' : ''}`}
                            onClick={() => applyDurationPreset(p.minutes)}
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* BookMyShow-style Showtime Grid */}
                    <div>
                      <div className="field-label-row">
                        <span className="field-label" style={{ marginBottom: 0 }}>
                          Choose start time
                        </span>
                        <button
                          type="button"
                          className="ticket-details-toggle"
                          onClick={() => setShowCustomTime((p) => !p)}
                        >
                          <span>{showCustomTime ? 'Hide exact times' : 'Custom time'}</span>
                          {showCustomTime ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                        </button>
                      </div>

                      {timeChips.length > 0 ? (
                        <div className="showtime-grid">
                          {timeChips.map((chip) => (
                            <button
                              key={chip.value}
                              type="button"
                              className={`showtime-btn tabular ${startTime === chip.value ? 'active' : ''}`}
                              onClick={() => selectStartHour(chip.hour)}
                            >
                              {chip.label}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <p className="panel-subtitle">Pick tomorrow&apos;s date or enter a custom time below.</p>
                      )}

                      {showCustomTime && (
                        <div className="form-grid-2" style={{ marginTop: 10 }}>
                          <div>
                            <label htmlFor="req-start" className="field-label">
                              Start time
                            </label>
                            <input
                              id="req-start"
                              type="time"
                              className="text-input tabular"
                              value={startTime}
                              onChange={(e) => setStartTime(e.target.value)}
                            />
                          </div>
                          <div>
                            <label htmlFor="req-end" className="field-label">
                              End time
                            </label>
                            <input
                              id="req-end"
                              type="time"
                              className="text-input tabular"
                              value={endTime}
                              onChange={(e) => setEndTime(e.target.value)}
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* BookMyShow Seat-Map Style Bay Selector */}
                    <div>
                      <div className="field-label-row">
                        <span className="field-label" style={{ marginBottom: 0 }}>
                          Tap a bay to reserve ({loadingAvail ? 'checking…' : `${freeBayCount} free`})
                        </span>
                        <span className="bay-legend">
                          <span className="bay-legend-item">
                            <span className="bay-swatch free" /> Free
                          </span>
                          <span className="bay-legend-item">
                            <span className="bay-swatch selected" /> Selected
                          </span>
                          <span className="bay-legend-item">
                            <span className="bay-swatch booked" /> Booked
                          </span>
                        </span>
                      </div>

                      <div className="seat-map-grid">
                        {(availability?.bays || []).map((b) => {
                          const isBooked = Boolean(b.conflict);
                          const isSelected = selectedBay === b.bay_id;
                          return (
                            <button
                              key={b.bay_id}
                              type="button"
                              className={`seat-tile ${isSelected ? 'selected' : isBooked ? 'booked' : 'free'}`}
                              onClick={() => {
                                setSelectedBay(b.bay_id);
                                setError('');
                              }}
                            >
                              <span className="seat-title tabular">{b.bay_id}</span>
                              <span className="seat-sub">
                                {isBooked
                                  ? `${formatTimeShort(b.conflict.slot_start)}–${formatTimeShort(b.conflict.slot_end)}`
                                  : `${b.connector_type} · Free`}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {slotDurationInvalid ? (
                      <div className="callout callout-danger">End time must be after start time.</div>
                    ) : conflictIsPhysical ? (
                      <div className="callout callout-danger token-warning" role="alert">
                        <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                        <span>
                          <strong>{selectedBay} is physically in use</strong> from{' '}
                          <span className="tabular">
                            {formatTimeShort(selectedBayInfo.conflict.slot_start)}–
                            {formatTimeShort(selectedBayInfo.conflict.slot_end)}
                          </span>
                          . Active charging sessions are never interrupted—tap a green bay or choose another time.
                        </span>
                      </div>
                    ) : hasConflict ? (
                      <div className="callout callout-warning token-warning" role="status">
                        <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                        <span>
                          <strong>{selectedBay} already has a queued booking</strong> (
                          <span className="tabular">
                            {formatTimeShort(selectedBayInfo.conflict.slot_start)}–
                            {formatTimeShort(selectedBayInfo.conflict.slot_end)}
                          </span>
                          ). You can pick another green bay or continue to{' '}
                          <strong>queue &amp; run the {activePolicyLabel} algorithm</strong>—whichever EV has higher priority/urgency gets confirmed and the other moves to pending.
                        </span>
                      </div>
                    ) : selectedBayInfo ? (
                      <div className="callout callout-success token-warning">
                        <CheckCircle2 size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                        <span>
                          <strong>No vehicle queued on {selectedBay}</strong> (
                          <span className="tabular">
                            {startTime}–{endTime}
                          </span>
                          ). Any EV can confirm and charge right away.
                        </span>
                      </div>
                    ) : null}

                    {preview?.confirmation_gate && !preview.confirmation_gate.within24h && (
                      <div className="callout callout-warning token-warning" role="status">
                        <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                        <span>
                          <strong>24-hour confirmation rule:</strong> More than 24 hours away, so
                          this request saves as <strong>Booking Pending</strong>. Eligible from{' '}
                          <span className="tabular">
                            {formatDateTimeShort(preview.confirmation_gate.confirmAfterIso)}
                          </span>
                          .
                        </span>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="stack-md">
                    <div className="callout">
                      Need the earliest possible bay? Tell us when you need to leave and FedGrid
                      automatically assigns the best open slot.
                    </div>
                    <div>
                      <span className="field-label">When do you need to leave?</span>
                      <div className="preset-row">
                        {DEADLINE_PRESETS.map((p) => (
                          <button
                            key={p.label}
                            type="button"
                            className={`preset-btn ${deadlineHours === p.hours ? 'active' : ''}`}
                            onClick={() => setDeadlineHours(p.hours)}
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {error && <div className="callout callout-danger">{error}</div>}

                <div className="modal-actions">
                  <button type="button" className="btn btn-secondary" onClick={onClose}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={goToStep2}
                    disabled={conflictIsPhysical || slotDurationInvalid}
                  >
                    {canContendSlot ? 'Contend: Car & Battery' : 'Next: Car & Battery'}
                  </button>
                </div>
              </div>
            )}

            {/* STEP 2: CAR, BATTERY SLIDERS & PURPOSE */}
            {step === 2 && (
              <div className="stack-md">
                {vehicles.length > 0 && (
                  <div>
                    <span className="field-label">Select your vehicle</span>
                    <div className="vehicle-choice-grid">
                      {vehicles.map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          className={`choice-card ${selectedVehicleId === v.id ? 'active' : ''}`}
                          onClick={() => {
                            setSelectedVehicleId(v.id);
                            setMinSoc(v.default_min_soc ?? 45);
                            setTargetSoc(v.default_target_soc ?? 100);
                          }}
                        >
                          <strong>{v.label}</strong>
                          <span className="tabular">
                            {v.plate_number || v.connector_type} · {v.battery_capacity_kwh} kWh
                          </span>
                        </button>
                      ))}
                      <button
                        type="button"
                        className={`choice-card ${selectedVehicleId === '' ? 'active' : ''}`}
                        onClick={() => setSelectedVehicleId('')}
                      >
                        <strong>Another EV</strong>
                        <span>Enter details below</span>
                      </button>
                    </div>
                  </div>
                )}

                {!savedVehicle && (
                  <div className="form-grid-2">
                    <div>
                      <label htmlFor="req-vlabel" className="field-label">
                        Car model
                      </label>
                      <input
                        id="req-vlabel"
                        type="text"
                        className="text-input"
                        value={vehicleLabel}
                        onChange={(e) => setVehicleLabel(e.target.value)}
                        placeholder="e.g. Tata Nexon EV"
                        required
                      />
                    </div>
                    <div>
                      <label htmlFor="req-plate" className="field-label">
                        Number plate (optional)
                      </label>
                      <input
                        id="req-plate"
                        type="text"
                        className="text-input tabular"
                        value={plateNumber}
                        onChange={(e) => setPlateNumber(e.target.value.toUpperCase())}
                        placeholder="KA-01-EV-2026"
                      />
                    </div>
                    <div>
                      <label htmlFor="req-battery" className="field-label">
                        Battery size (kWh)
                      </label>
                      <input
                        id="req-battery"
                        type="number"
                        min="5"
                        max="250"
                        className="text-input tabular"
                        value={batteryKwh}
                        onChange={(e) => setBatteryKwh(e.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="req-connector" className="field-label">
                        Plug type &amp; max kW
                      </label>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 84px', gap: 8 }}>
                        <select
                          id="req-connector"
                          className="select-input"
                          value={connectorType}
                          onChange={(e) => setConnectorType(e.target.value)}
                        >
                          <option value="CCS2">CCS2</option>
                          <option value="Type2">Type2</option>
                          <option value="CHAdeMO">CHAdeMO</option>
                        </select>
                        <input
                          type="number"
                          min="3"
                          max="350"
                          className="text-input tabular"
                          value={maxAcceptKw}
                          onChange={(e) => setMaxAcceptKw(e.target.value)}
                          aria-label="Max kW"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* Friendly Battery Sliders */}
                <div className="battery-slider-box">
                  <div className="slider-row">
                    <div className="field-label-row">
                      <label htmlFor="cur-soc-range" className="field-label" style={{ marginBottom: 0 }}>
                        Current battery
                      </label>
                      <strong className="tabular">{currentSoc}%</strong>
                    </div>
                    <input
                      id="cur-soc-range"
                      type="range"
                      min="0"
                      max="95"
                      value={currentSoc}
                      className="range-input"
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setCurrentSoc(val);
                        if (targetSoc <= val) setTargetSoc(Math.min(100, val + 5));
                      }}
                    />
                  </div>

                  <div className="slider-row">
                    <div className="field-label-row">
                      <label htmlFor="tgt-soc-range" className="field-label" style={{ marginBottom: 0 }}>
                        Charge up to
                      </label>
                      <strong className="tabular">{targetSoc}%</strong>
                    </div>
                    <input
                      id="tgt-soc-range"
                      type="range"
                      min={Math.min(100, Number(currentSoc) + 5)}
                      max="100"
                      value={targetSoc}
                      className="range-input"
                      onChange={(e) => setTargetSoc(Number(e.target.value))}
                    />
                  </div>

                  <div className="slider-estimate tabular">
                    <span>+{estimate.energyKwh.toFixed(1)} kWh</span>
                    <span aria-hidden="true">·</span>
                    <span>~{estimate.totalMin} min</span>
                    <span aria-hidden="true">·</span>
                    <span>Est. ₹{estimate.estCost.toFixed(0)}</span>
                  </div>
                </div>

                {/* Purpose Cards */}
                <div>
                  <span className="field-label">What&apos;s this charge for?</span>
                  <div className="purpose-grid">
                    {PURPOSE_OPTIONS.map((p) => (
                      <button
                        key={p.key}
                        type="button"
                        className={`choice-card ${situation === p.key ? 'active' : ''}`}
                        onClick={() => {
                          setSituation(p.key);
                          if (p.key === 'emergency' || p.key === 'medical') {
                            setUserPriority('critical');
                          } else if (p.key === 'long_trip' || p.key === 'fleet_dispatch') {
                            setUserPriority('high');
                          } else {
                            setUserPriority('normal');
                          }
                        }}
                      >
                        <strong>{p.label}</strong>
                        <span>{p.desc}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Optional Priority / Minimum Charge Controls */}
                <div>
                  <button
                    type="button"
                    className="ticket-details-toggle"
                    onClick={() => setShowAdvanced((p) => !p)}
                  >
                    <span>
                      {showAdvanced
                        ? 'Hide urgency & minimum charge options'
                        : 'Need urgency or minimum charge protection?'}
                    </span>
                    {showAdvanced ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </button>

                  {showAdvanced && (
                    <div className="form-grid-3" style={{ marginTop: 10 }}>
                      <div>
                        <label htmlFor="req-min" className="field-label">
                          Minimum needed (%)
                        </label>
                        <input
                          id="req-min"
                          type="number"
                          min="0"
                          max={Number(targetSoc)}
                          className="text-input tabular"
                          value={minSoc}
                          onChange={(e) => setMinSoc(e.target.value)}
                        />
                      </div>
                      <div>
                        <label htmlFor="req-prio" className="field-label">
                          Urgency
                        </label>
                        <select
                          id="req-prio"
                          className="select-input"
                          value={userPriority}
                          onChange={(e) => setUserPriority(e.target.value)}
                        >
                          <option value="low">Low (flexible)</option>
                          <option value="normal">Normal</option>
                          <option value="high">High</option>
                          <option value="critical">Critical</option>
                        </select>
                      </div>
                      <div>
                        <label htmlFor="req-trip" className="field-label">
                          Next trip (km)
                        </label>
                        <input
                          id="req-trip"
                          type="number"
                          min="0"
                          max="2000"
                          className="text-input tabular"
                          value={tripDistanceKm}
                          onChange={(e) => setTripDistanceKm(e.target.value)}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Bonus Points & Skip-Day Incentive */}
                <div className="battery-slider-box">
                  <div className="field-label-row">
                    <span className="field-label" style={{ marginBottom: 0 }}>
                      Bonus points ({preview?.bonus?.available_points ?? 0} available)
                    </span>
                    <span className="tabular" style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                      Max {preview?.bonus?.max_redeemable ?? 30}/booking · Boost +{preview?.bonus?.priority_boost ?? 0}
                    </span>
                  </div>
                  {(preview?.bonus?.available_points ?? 0) > 0 && (
                    <input
                      type="range"
                      min="0"
                      max={Math.min(
                        preview?.bonus?.max_redeemable ?? 30,
                        preview?.bonus?.available_points ?? 0
                      )}
                      value={redeemBonus}
                      className="range-input"
                      aria-label="Redeem bonus points for limited priority boost"
                      onChange={(e) => setRedeemBonus(Number(e.target.value))}
                    />
                  )}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
                    <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                      No paid priority boosts. Bonus points never bypass safety limits.
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ minHeight: 32, fontSize: 12, padding: '4px 10px' }}
                      disabled={skipDayBusy || !station?.id}
                      onClick={async () => {
                        setSkipDayBusy(true);
                        setSkipDayMessage('');
                        try {
                          const res = await claimSkipDayReward({
                            station_id: station.id,
                            deferred_kwh: estimate.energyKwh,
                          });
                          setSkipDayMessage(
                            `Skipped today: earned +${res.awarded_points} pts (est. grid savings ₹${res.estimated_grid_savings_inr}).`
                          );
                          setPreview((p) =>
                            p
                              ? { ...p, bonus: { ...p.bonus, available_points: res.bonus_points } }
                              : p
                          );
                        } catch (err) {
                          setSkipDayMessage(formatApiError(err, 'Already claimed skip-day reward today.'));
                        } finally {
                          setSkipDayBusy(false);
                        }
                      }}
                    >
                      {skipDayBusy
                        ? 'Checking…'
                        : `Skip Today (+${preview?.bonus?.skip_day_estimate?.bonusPoints ?? 10} pts)`}
                    </button>
                  </div>
                  {skipDayMessage && (
                    <div className="callout" style={{ marginTop: 8, fontSize: 12.5 }}>
                      {skipDayMessage}
                    </div>
                  )}
                </div>

                {error && <div className="callout callout-danger">{error}</div>}

                <div className="modal-actions">
                  <button type="button" className="btn btn-secondary" onClick={() => setStep(1)}>
                    Back
                  </button>
                  <button type="button" className="btn btn-primary" onClick={goToStep3}>
                    Review Booking
                  </button>
                </div>
              </div>
            )}

            {/* STEP 3: TICKET REVIEW & CONFIRM */}
            {step === 3 && (
              <div className="stack-md">
                <div className="review-ticket">
                  <div className="review-ticket-row">
                    <span>Location</span>
                    <strong>{station?.name}</strong>
                  </div>
                  <div className="review-ticket-row">
                    <span>Bay &amp; booking type</span>
                    <strong className="tabular">
                      {bookingMode === 'slot' ? `${selectedBay} · Exclusive slot` : 'Auto-assigned fair queue'}
                    </strong>
                  </div>
                  <div className="review-ticket-row">
                    <span>Date &amp; time</span>
                    <strong className="tabular">
                      {bookingMode === 'slot'
                        ? `${slotDate} · ${startTime}–${endTime} (${estimate.availMin} min)`
                        : `Next open within ${deadlineHours}h`}
                    </strong>
                  </div>
                  <div className="review-ticket-row">
                    <span>Vehicle</span>
                    <strong>
                      {savedVehicle ? savedVehicle.label : vehicleLabel}
                      {savedVehicle?.plate_number || plateNumber
                        ? ` · ${savedVehicle?.plate_number || plateNumber}`
                        : ''}
                    </strong>
                  </div>
                  <div className="review-ticket-row">
                    <span>Charge plan</span>
                    <strong className="tabular">
                      {currentSoc}% → {targetSoc}% (+{estimate.energyKwh.toFixed(1)} kWh)
                    </strong>
                  </div>
                  <div className="review-ticket-row">
                    <span>Purpose</span>
                    <strong>
                      {PURPOSE_OPTIONS.find((p) => p.key === situation)?.label || situation}
                    </strong>
                  </div>
                  <div className="review-ticket-row">
                    <span>Station policy</span>
                    <strong>{activePolicyLabel}</strong>
                  </div>
                  <div className="review-ticket-row">
                    <span>Grid power &amp; tariff</span>
                    <strong className="tabular">
                      {preview?.power_level || 'HIGH'} · {preview?.safe_kw ?? Math.round(estimate.safeKw)} kW · ₹
                      {Number(preview?.dynamic_tariff_per_kwh ?? station?.tariff_per_kwh ?? 12).toFixed(2)}/kWh
                    </strong>
                  </div>
                  <div className="review-ticket-row">
                    <span>Minimum safe target</span>
                    <strong className="tabular">
                      {preview?.min_charge?.estimatedMinSocPct ?? minSoc}%
                    </strong>
                  </div>
                  <div className="review-ticket-row">
                    <span>Confirmation</span>
                    <strong>
                      {canContendSlot
                        ? 'Agent Arbitration (Contested)'
                        : preview?.confirmation_gate && !preview.confirmation_gate.canConfirm
                          ? 'Awaiting Agent (24h gate)'
                          : 'Agent Auto-Confirms'}
                    </strong>
                  </div>
                  {Number(redeemBonus) > 0 && (
                    <div className="review-ticket-row">
                      <span>Bonus points redeemed</span>
                      <strong className="tabular">
                        {redeemBonus} pts (+{preview?.bonus?.priority_boost ?? 0} boost)
                      </strong>
                    </div>
                  )}
                  <div className="review-ticket-total">
                    <span>Estimated total</span>
                    <strong className="tabular">
                      ₹{Number(preview?.estimated_cost_inr ?? estimate.estCost).toFixed(0)}
                    </strong>
                  </div>
                </div>

                {canContendSlot && (
                  <div className="callout callout-warning token-warning" role="status">
                    <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>
                      <strong>Simultaneous queue arbitration:</strong> Comparing your request against{' '}
                      <span className="tabular">{preview.contention_preview.existing_token_code}</span>{' '}
                      using the {activePolicyLabel} algorithm (Priority → Min-Charge → Deadline →
                      Fairness → SJF → FIFO). Winner gets confirmed; runner-up waits as pending.
                    </span>
                  </div>
                )}

                {!canContendSlot && preview?.confirmation_gate && !preview.confirmation_gate.canConfirm && (
                  <div className="callout callout-warning token-warning" role="status">
                    <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>{preview.confirmation_gate.reason}</span>
                  </div>
                )}

                {preview?.min_charge?.shortfallWarning && (
                  <div className="callout callout-warning token-warning" role="alert">
                    <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>{preview.min_charge.shortfallWarning}</span>
                  </div>
                )}

                {preview?.min_charge?.uncertaintyNote && !preview?.min_charge?.shortfallWarning && (
                  <div className="callout token-warning">
                    <span>{preview.min_charge.uncertaintyNote}</span>
                  </div>
                )}

                {!preview?.min_charge?.shortfallWarning && estimate.tightMinCharge && (
                  <div className="callout callout-warning token-warning" role="alert">
                    <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>
                      Reaching {minSoc}% may take longer than this slot at this station&apos;s speed.
                      You can still book or extend the slot length.
                    </span>
                  </div>
                )}

                {error && <div className="callout callout-danger">{error}</div>}

                <div className="modal-actions">
                  <button type="button" className="btn btn-secondary" onClick={() => setStep(2)}>
                    Back
                  </button>
                  <button type="submit" className="btn btn-primary" disabled={submitting}>
                    {submitting
                      ? 'Submitting…'
                      : canContendSlot
                        ? 'Queue for Agent Arbitration'
                        : preview?.confirmation_gate && !preview.confirmation_gate.canConfirm
                          ? 'Submit to Agent (Pending)'
                          : 'Submit to Agent'}
                  </button>
                </div>
              </div>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
