import {
  FULFILLMENT_STAGES,
  formatOrderDateTime,
} from '../../utils/commerceFormatters';
import { ReconciliationNotice } from './CommerceStatusBadges';

/**
 * Server-driven fulfillment timeline using exact backend status enums & statusHistory timestamps.
 * Never fabricates timestamps, completed milestones, driver locations, or delivery ETAs.
 */
export function OrderProgressTimeline({
  fulfillmentStatus,
  paymentStatus,
  reconciliationStatus = 'none',
  statusHistory = [],
}) {
  const stageIndex = FULFILLMENT_STAGES.findIndex((s) => s.key === fulfillmentStatus);
  const isCancelled = fulfillmentStatus === 'cancelled';

  const timestampByStage = new Map();
  if (Array.isArray(statusHistory)) {
    for (const entry of statusHistory) {
      if (entry && entry.fulfillmentStatus && entry.changedAt) {
        if (!timestampByStage.has(entry.fulfillmentStatus)) {
          timestampByStage.set(entry.fulfillmentStatus, entry.changedAt);
        }
      }
    }
  }

  return (
    <div className="pr-order-timeline-wrap">
      {reconciliationStatus && reconciliationStatus !== 'none' && reconciliationStatus !== 'resolved' && (
        <div style={{ marginBottom: '16px' }}>
          <ReconciliationNotice reconciliationStatus={reconciliationStatus} />
        </div>
      )}

      {isCancelled ? (
        <div className="pr-alert pr-alert--error" role="status">
          <div className="pr-alert-title">Order Cancelled</div>
          <div className="pr-alert-body">
            {paymentStatus === 'paid' && reconciliationStatus === 'late_payment_refund_required'
              ? 'This order was cancelled after its reservation expired. Because a late payment capture was recorded, it is queued for refund reconciliation and will not enter kitchen fulfillment.'
              : paymentStatus === 'refunded'
                ? 'This order was cancelled and its full payment has been refunded.'
                : 'This order was cancelled and will not be prepared or delivered.'}
            {timestampByStage.has('cancelled') && (
              <div style={{ marginTop: '6px', fontSize: '12.5px' }}>
                Cancelled at: <strong>{formatOrderDateTime(timestampByStage.get('cancelled'))}</strong>
              </div>
            )}
          </div>
        </div>
      ) : (
        <ol className="pr-timeline pr-timeline--live" aria-label="Order fulfillment progress">
          {FULFILLMENT_STAGES.map((stage, idx) => {
            const isCompleted = stageIndex >= 0 && idx < stageIndex;
            const isCurrent = idx === stageIndex;
            const reachedAt = timestampByStage.get(stage.key) || null;
            const stateClass = isCurrent
              ? 'pr-timeline-step--current'
              : isCompleted
                ? 'pr-timeline-step--done'
                : 'pr-timeline-step--upcoming';

            return (
              <li
                key={stage.key}
                className={`pr-timeline-step ${stateClass}`}
                aria-current={isCurrent ? 'step' : undefined}
              >
                <div className="pr-step-num">
                  <span aria-hidden="true">{isCompleted ? '✓' : stage.icon}</span> STAGE 0{idx + 1}
                </div>
                <h4 style={{ fontSize: '16px', marginBottom: '6px' }}>{stage.label}</h4>
                <p className="pr-muted" style={{ fontSize: '13px', marginBottom: '8px' }}>
                  {stage.description}
                </p>
                <div style={{ fontSize: '12px', color: reachedAt ? 'var(--pr-gold)' : 'var(--pr-muted)' }}>
                  {reachedAt
                    ? formatOrderDateTime(reachedAt)
                    : isCurrent
                      ? 'Current stage'
                      : 'Pending'}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
