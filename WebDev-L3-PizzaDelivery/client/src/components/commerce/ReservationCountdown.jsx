import { useEffect, useRef, useState } from 'react';

function parseExpiryMs(expiresAt) {
  if (!expiresAt) return null;
  const target = Date.parse(expiresAt);
  return Number.isFinite(target) ? target : null;
}

function formatCountdown(ms) {
  const totalSeconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Server-timestamp-driven reservation countdown.
 * Derives remaining time from server expiresAt + 1s interval ticks (zero synchronous setState in effect).
 */
export function ReservationCountdown({
  expiresAt,
  reconciliationStatus = 'none',
  onExpired = null,
}) {
  const targetMs = parseExpiryMs(expiresAt);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const expiredNotifiedRef = useRef(false);
  const onExpiredRef = useRef(onExpired);

  useEffect(() => {
    onExpiredRef.current = onExpired;
  }, [onExpired]);

  useEffect(() => {
    expiredNotifiedRef.current = false;
    if (targetMs === null) return undefined;

    if (Date.now() >= targetMs) {
      expiredNotifiedRef.current = true;
      if (typeof onExpiredRef.current === 'function') {
        onExpiredRef.current();
      }
      return undefined;
    }

    const id = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= targetMs) {
        clearInterval(id);
        if (!expiredNotifiedRef.current) {
          expiredNotifiedRef.current = true;
          if (typeof onExpiredRef.current === 'function') {
            onExpiredRef.current();
          }
        }
      }
    }, 1000);

    return () => clearInterval(id);
  }, [targetMs]);

  if (targetMs === null) return null;

  const remainingMs = Math.max(0, targetMs - nowMs);
  const isExpired = remainingMs <= 0;
  const isLow = !isExpired && remainingMs <= 120000;

  return (
    <div
      className={`pr-countdown ${isExpired ? 'pr-countdown--expired' : isLow ? 'pr-countdown--low' : ''}`}
      role="status"
      aria-live="polite"
    >
      <span aria-hidden="true">{isExpired ? '!' : '◷'}</span>
      {isExpired ? (
        <span>
          {reconciliationStatus === 'payment_state_uncertain'
            ? 'Payment window elapsed while payment verification is still in progress. Refresh order status for authoritative state.'
            : 'Payment reservation window has expired. New payment initiation is disabled—refresh order status to confirm final state.'}
        </span>
      ) : (
        <span>
          Reservation hold expires in <strong>{formatCountdown(remainingMs)}</strong>
        </span>
      )}
    </div>
  );
}
