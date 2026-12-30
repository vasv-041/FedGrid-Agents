import React, { useMemo, useState } from 'react';
import { AlertTriangle, Check, ChevronDown, ChevronUp, Copy } from 'lucide-react';

export const SITUATION_TEXT = {
  regular: 'Regular charge',
  work: 'Office commute',
  long_trip: 'Long trip',
  fleet_dispatch: 'Delivery / fleet',
  medical: 'Medical need',
  emergency: 'Emergency',
};

export const CATEGORY_TEXT = {
  apartment: 'Apartment',
  mall: 'Mall',
  office: 'Office',
  public_hub: 'Highway Hub',
};

export const STATUS_META = {
  booking_pending: { label: 'Booking pending', cls: 'cyan' },
  scheduled: { label: 'Booked', cls: 'success' },
  waiting: { label: 'In queue', cls: 'cyan' },
  checked_in: { label: 'Arrived', cls: 'cyan' },
  charging: { label: 'Charging now', cls: 'success' },
  paused: { label: 'Paused', cls: 'cyan' },
  completed: { label: 'Completed', cls: 'neutral' },
  cancelled: { label: 'Cancelled', cls: 'danger' },
  expired: { label: 'Expired', cls: 'neutral' },
};

const READINESS_LABELS = {
  ready: 'Ready before departure',
  on_track: 'On track',
  tight: 'Tight window',
  at_risk: 'Shortfall risk',
  pending_24h: 'Awaiting 24h window',
};

const CANCEL_LOCKOUT_MS = 2 * 3_600_000;

export function formatTimeShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatDateShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

export function formatDateTimeShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function TokenMatrixSvg({ code }) {
  const cells = useMemo(() => {
    let seed = 2166136261;
    const str = String(code || 'FG-0000');
    for (let i = 0; i < str.length; i += 1) {
      seed ^= str.charCodeAt(i);
      seed = Math.imul(seed, 16777619);
    }
    const grid = [];
    for (let r = 0; r < 9; r += 1) {
      for (let c = 0; c < 9; c += 1) {
        const corner = (r < 3 && c < 3) || (r < 3 && c >= 6) || (r >= 6 && c < 3);
        if (corner) {
          const border =
            r === 0 || r === 2 || r === 6 || r === 8 || c === 0 || c === 2 || c === 6 || c === 8;
          const center = (r === 1 && c === 1) || (r === 1 && c === 7) || (r === 7 && c === 1);
          grid.push({ r, c, on: border || center });
        } else {
          seed = Math.imul(seed ^ (r * 31 + c * 17), 1664525) + 1013904223;
          grid.push({ r, c, on: (seed >>> 28) % 2 === 0 });
        }
      }
    }
    return grid;
  }, [code]);

  return (
    <svg
      width="80"
      height="80"
      viewBox="0 0 90 90"
      className="token-qr-svg"
      role="img"
      aria-label={`Pass code ${code}`}
    >
      <rect width="90" height="90" rx="6" fill="currentColor" fillOpacity="0.04" />
      {cells.map((cell) =>
        cell.on ? (
          <rect
            key={`${cell.r}-${cell.c}`}
            x={4 + cell.c * 9}
            y={4 + cell.r * 9}
            width="8"
            height="8"
            rx="1.5"
            fill="currentColor"
          />
        ) : null
      )}
    </svg>
  );
}

export default function TokenPassCard({
  token,
  busyAction,
  onConfirm,
  onCheckIn,
  onStart,
  onPause,
  onResume,
  onComplete,
  onCancel,
  onExtend,
}) {
  const [copied, setCopied] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [showExtend, setShowExtend] = useState(false);
  const [extMinutes, setExtMinutes] = useState(15);
  const [extReason, setExtReason] = useState('');
  const status = STATUS_META[token.status] || { label: token.status, cls: 'neutral' };

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(token.token_code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable.
    }
  };

  const handleSubmitExtend = async (e) => {
    e.preventDefault();
    if (!onExtend) return;
    const ok = await onExtend(token, extMinutes, extReason.trim());
    if (ok) {
      setShowExtend(false);
      setExtReason('');
    }
  };

  const isPending = token.status === 'booking_pending';
  const isPaused = token.status === 'paused';
  const confirmAfterMs = token.confirm_after ? Date.parse(token.confirm_after) : null;
  const eligibleToConfirm =
    isPending && (confirmAfterMs === null || !Number.isFinite(confirmAfterMs) || Date.now() >= confirmAfterMs);

  const slotStartMs = token.slot_start ? Date.parse(token.slot_start) : null;
  const withinCancelLockout =
    !isPending &&
    !['completed', 'cancelled', 'expired'].includes(token.status) &&
    slotStartMs !== null &&
    Number.isFinite(slotStartMs) &&
    slotStartMs - Date.now() < CANCEL_LOCKOUT_MS;
  const cancelBlocked =
    ['charging', 'checked_in', 'paused', 'completed', 'cancelled', 'expired'].includes(token.status) ||
    withinCancelLockout;
  const cancelHint =
    token.status === 'charging' || token.status === 'checked_in' || token.status === 'paused'
      ? 'Finish the session instead of cancelling.'
      : withinCancelLockout
        ? 'Cancellation locked within 2 hours of start.'
        : null;

  const canCheckIn = token.status === 'scheduled' || token.status === 'waiting';
  const canStart = token.status === 'checked_in' || token.status === 'scheduled' || token.status === 'waiting';
  const canComplete = ['charging', 'checked_in', 'scheduled', 'paused'].includes(token.status);
  const canCancel = !['completed', 'cancelled', 'expired'].includes(token.status);
  const hasOverstay = Number(token.overstay_minutes || 0) > 0;
  const hasPenalty = Number(token.penalty_amount || 0) > 0;
  const shortHash = token.ledger_hash ? `${String(token.ledger_hash).slice(0, 12)}…` : null;

  return (
    <article className="ticket-card" aria-label={`Charging pass ${token.token_code}`}>
      <div className="ticket-main">
        <div className="ticket-info">
          <div className="token-meta-line">
            <span>{CATEGORY_TEXT[token.station_category] || token.station_category}</span>
            <span aria-hidden="true">·</span>
            <span className={`ticket-status-text ticket-status-${status.cls}`}>{status.label}</span>
            {token.slot_locked ? (
              <>
                <span aria-hidden="true">·</span>
                <span>Exclusive slot</span>
              </>
            ) : null}
            {Number(token.extended_minutes || 0) > 0 ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular">+{token.extended_minutes}m ext</span>
              </>
            ) : null}
          </div>

          <h3 className="ticket-station-name">{token.station_name}</h3>
          <p className="ticket-slot-line tabular">
            <strong>{token.assigned_bay || 'Bay pending'}</strong> · {formatDateShort(token.slot_start)} ·{' '}
            {formatTimeShort(token.slot_start)}–{formatTimeShort(token.slot_end)}
          </p>

          <div className="ticket-quick-facts">
            <div>
              <div className="fact-label">Vehicle</div>
              <div className="fact-value">
                {token.vehicle_label}
                {token.plate_number ? ` · ${token.plate_number}` : ''}
              </div>
            </div>
            <div>
              <div className="fact-label">Charge</div>
              <div className="fact-value tabular">
                {Math.round(token.current_soc_pct)}% → {Math.round(token.target_soc_pct)}%
              </div>
            </div>
            <div>
              <div className="fact-label">Energy</div>
              <div className="fact-value tabular">{Number(token.energy_needed_kwh).toFixed(1)} kWh</div>
            </div>
            <div>
              <div className="fact-label">Purpose</div>
              <div className="fact-value">{SITUATION_TEXT[token.situation] || token.situation}</div>
            </div>
          </div>
        </div>

        <div className="ticket-stub">
          <TokenMatrixSvg code={token.token_code} />
          <div className="ticket-code tabular">{token.token_code}</div>
          <button
            type="button"
            className="ticket-copy-link"
            onClick={copyCode}
            aria-label="Copy booking code"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? 'Copied' : 'Copy code'}</span>
          </button>
        </div>
      </div>

      {isPending && (
        <div className="callout callout-warning token-warning" role="status">
          <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>
            <strong>Awaiting confirmation (24h rule).</strong>{' '}
            {token.pending_reason ||
              (token.confirm_after
                ? `Eligible to confirm from ${formatDateTimeShort(token.confirm_after)}.`
                : 'Will auto-confirm when a compatible bay is free inside the 24-hour window.')}
          </span>
        </div>
      )}

      {isPaused && (
        <div className="callout token-warning" role="status">
          <span>
            <strong>Charging paused safely.</strong> Progress saved:{' '}
            <span className="tabular">{Number(token.paused_kwh || 0).toFixed(2)} kWh</span> of{' '}
            <span className="tabular">{Number(token.energy_needed_kwh).toFixed(1)} kWh</span>.
          </span>
        </div>
      )}

      {hasOverstay && (
        <div className="callout callout-danger token-warning" role="alert">
          <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>
            <strong>Time finished ({token.overstay_minutes} min over).</strong>{' '}
            {hasPenalty
              ? `Late fee accruing: ₹${token.penalty_amount}. Unplug now or petition to extend.`
              : 'Please remove your vehicle now or request an extension to avoid a late fee.'}
          </span>
        </div>
      )}

      {token.min_charge_warning && !hasOverstay && !isPending && (
        <div className="callout callout-warning token-warning" role="alert">
          <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>{token.min_charge_warning}</span>
        </div>
      )}

      {showExtend && onExtend && (
        <form className="extend-box" onSubmit={handleSubmitExtend}>
          <div className="notif-pref-label">Request extra time on {token.assigned_bay || 'this bay'}</div>
          <div className="notif-pref-row">
            {[15, 30, 45, 60].map((m) => (
              <button
                key={m}
                type="button"
                className={`notif-pref-btn tabular ${extMinutes === m ? 'active' : ''}`}
                onClick={() => setExtMinutes(m)}
              >
                +{m} min
              </button>
            ))}
          </div>
          <input
            type="text"
            className="text-input"
            style={{ minHeight: 36, fontSize: 13 }}
            placeholder="Optional note for the next driver…"
            value={extReason}
            onChange={(e) => setExtReason(e.target.value)}
            maxLength={140}
          />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="submit"
              className="btn btn-primary"
              style={{ minHeight: 34, fontSize: 12.5, padding: '5px 12px' }}
              disabled={busyAction === token.token_code}
            >
              Send Extension Request
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ minHeight: 34, fontSize: 12.5, padding: '5px 12px' }}
              onClick={() => setShowExtend(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {showDetails && (
        <div className="ticket-extra-details">
          <span>
            Min safe: <strong className="tabular">{Math.round(token.min_required_soc_pct)}%</strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Grid power: <strong className="tabular">{token.power_level || 'HIGH'}</strong> ({Number(token.allocated_kw).toFixed(0)} kW)
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Est. cost: <strong className="tabular">₹{Number(token.estimated_cost_inr || 0).toFixed(0)}</strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {READINESS_LABELS[token.readiness_status] || token.readiness_status || 'On track'}
          </span>
          {Number(token.bonus_points_redeemed || 0) > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular">{token.bonus_points_redeemed} bonus pts applied</span>
            </>
          )}
          {shortHash && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular" title={token.ledger_hash}>
                Audit hash: {shortHash}
              </span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span>{token.explanation}</span>
        </div>
      )}

      <div className="ticket-footer">
        <div className="ticket-actions">
          {isPending ? (
            onConfirm && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busyAction === token.token_code || !eligibleToConfirm}
                onClick={() => onConfirm(token)}
                title={
                  eligibleToConfirm
                    ? 'Confirm booking now if a compatible bay is free'
                    : `Eligible from ${formatDateTimeShort(token.confirm_after)}`
                }
              >
                {eligibleToConfirm ? 'Confirm Slot' : 'Pending 24h Window'}
              </button>
            )
          ) : token.status === 'scheduled' || token.status === 'waiting' ? (
            <>
              {canCheckIn && onCheckIn && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyAction === token.token_code}
                  onClick={() => onCheckIn(token)}
                >
                  I&apos;ve Arrived
                </button>
              )}
              {canStart && onStart && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busyAction === token.token_code}
                  onClick={() => onStart(token)}
                >
                  Start Charging
                </button>
              )}
            </>
          ) : token.status === 'checked_in' ? (
            <>
              {canStart && onStart && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyAction === token.token_code}
                  onClick={() => onStart(token)}
                >
                  Start Charging
                </button>
              )}
              {canComplete && onComplete && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busyAction === token.token_code}
                  onClick={() => onComplete(token)}
                >
                  Done Charging
                </button>
              )}
            </>
          ) : token.status === 'charging' ? (
            <>
              {onPause && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busyAction === token.token_code}
                  onClick={() => onPause(token)}
                >
                  Pause Safely
                </button>
              )}
              {canComplete && onComplete && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyAction === token.token_code}
                  onClick={() => onComplete(token)}
                >
                  Finish &amp; Free Bay
                </button>
              )}
            </>
          ) : token.status === 'paused' ? (
            <>
              {onResume && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyAction === token.token_code}
                  onClick={() => onResume(token)}
                >
                  Resume Charging
                </button>
              )}
              {canComplete && onComplete && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busyAction === token.token_code}
                  onClick={() => onComplete(token)}
                >
                  Finish Session
                </button>
              )}
            </>
          ) : (
            canComplete &&
            onComplete && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busyAction === token.token_code}
                onClick={() => onComplete(token)}
              >
                Finish &amp; Free Bay
              </button>
            )
          )}

          {onExtend && !isPending && canCancel && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busyAction === token.token_code}
              onClick={() => setShowExtend((p) => !p)}
            >
              Extend Time
            </button>
          )}

          {canCancel && onCancel && (
            <button
              type="button"
              className="btn btn-ghost ticket-cancel-btn"
              disabled={busyAction === token.token_code || cancelBlocked}
              title={cancelHint || 'Cancel this booking'}
              onClick={() => onCancel(token)}
            >
              {withinCancelLockout ? 'Locked (<2h)' : 'Cancel'}
            </button>
          )}
        </div>

        <button
          type="button"
          className="ticket-details-toggle"
          onClick={() => setShowDetails((prev) => !prev)}
        >
          <span>{showDetails ? 'Hide details' : 'Why this slot?'}</span>
          {showDetails ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      </div>
    </article>
  );
}
