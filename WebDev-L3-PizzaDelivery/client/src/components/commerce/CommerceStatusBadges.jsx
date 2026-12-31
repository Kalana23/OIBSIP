import {
  FULFILLMENT_STATUS_META,
  PAYMENT_STATUS_META,
  RECONCILIATION_META,
} from '../../utils/commerceFormatters';

export function OrderStatusBadge({ status }) {
  const meta = FULFILLMENT_STATUS_META[status] || {
    label: status || 'Unknown',
    icon: '•',
    tone: 'neutral',
  };
  return (
    <span className={`pr-status-pill pr-status-pill--${meta.tone}`}>
      <span aria-hidden="true">{meta.icon}</span>
      <span>{meta.label}</span>
    </span>
  );
}

export function PaymentStatusBadge({ status }) {
  const meta = PAYMENT_STATUS_META[status] || {
    label: status || 'Unknown',
    icon: '•',
    tone: 'neutral',
  };
  return (
    <span className={`pr-status-pill pr-status-pill--${meta.tone}`}>
      <span aria-hidden="true">{meta.icon}</span>
      <span>{meta.label}</span>
    </span>
  );
}

export function ReconciliationNotice({ reconciliationStatus }) {
  const meta = RECONCILIATION_META[reconciliationStatus];
  if (!meta) return null;
  return (
    <div
      className={`pr-alert pr-alert--${meta.tone === 'info' ? 'info' : 'warning'}`}
      role="status"
      aria-live="polite"
    >
      <div className="pr-alert-title">{meta.title}</div>
      <div className="pr-alert-body">{meta.message}</div>
    </div>
  );
}
