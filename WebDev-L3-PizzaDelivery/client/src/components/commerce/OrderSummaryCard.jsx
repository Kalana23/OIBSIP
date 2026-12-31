import { formatCurrency } from '../../utils/catalogAssets';

export function OrderSummaryCard({
  items = [],
  subtotalPaise = 0,
  taxPaise = 0,
  deliveryFeePaise = 0,
  totalPaise = 0,
  currency = 'INR',
  heading = 'Order Summary',
  isAuthoritative = false,
  footer = null,
}) {
  return (
    <aside className="pr-glass-card pr-checkout-summary" aria-label={heading}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '8px',
          marginBottom: '16px',
        }}
      >
        <h2 style={{ fontSize: '20px' }}>{heading}</h2>
        <span className="pr-muted" style={{ fontSize: '12px' }}>
          {isAuthoritative ? 'Server Verified' : 'Estimated Total'}
        </span>
      </div>

      <div className="pr-summary-items">
        {items.map((item) => {
          const key = item.cartKey || `${item.nameSnapshot || item.name}-${item.sizeId || 'std'}-${item.quantity}`;
          const name = item.nameSnapshot || item.name;
          const sizeLabel = item.sizeLabel || null;
          const lineTotal =
            typeof item.lineTotalSnapshot === 'number'
              ? item.lineTotalSnapshot
              : (Number(item.unitPricePaise) || 0) * (Number(item.quantity) || 1);
          const itemCurrency = item.currency || currency;

          return (
            <div key={key} className="pr-summary-line">
              {item.image && (
                <img
                  src={item.image}
                  alt={name}
                  className="pr-summary-thumb"
                  loading="lazy"
                />
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: '14px', color: 'var(--pr-cream)' }}>
                  {item.quantity}× {name}
                </div>
                {sizeLabel && (
                  <div className="pr-muted" style={{ fontSize: '12px', marginTop: '2px' }}>
                    {sizeLabel}
                  </div>
                )}
                {item.customizationSummary && (
                  <div className="pr-muted" style={{ fontSize: '12px', marginTop: '2px' }}>
                    {item.customizationSummary}
                  </div>
                )}
                {Array.isArray(item.customSelections) && item.customSelections.length > 0 && (
                  <div className="pr-muted" style={{ fontSize: '12px', marginTop: '2px' }}>
                    {item.customSelections.map((s) => s.nameSnapshot).join(', ')}
                  </div>
                )}
              </div>
              <span style={{ color: 'var(--pr-gold)', fontWeight: 700, fontSize: '14px', whiteSpace: 'nowrap' }}>
                {formatCurrency(lineTotal, itemCurrency)}
              </span>
            </div>
          );
        })}
      </div>

      <div className="pr-summary-totals">
        <div className="pr-summary-row">
          <span className="pr-muted">Items Subtotal</span>
          <span>{formatCurrency(subtotalPaise, currency)}</span>
        </div>
        <div className="pr-summary-row">
          <span className="pr-muted">Tax (Demo Configuration)</span>
          <span>{formatCurrency(taxPaise, currency)}</span>
        </div>
        <div className="pr-summary-row">
          <span className="pr-muted">Delivery Fee</span>
          <span>{formatCurrency(deliveryFeePaise, currency)}</span>
        </div>
        <div className="pr-summary-row pr-summary-row--total">
          <span>{isAuthoritative ? 'Total Paid / Due' : 'Estimated Total'}</span>
          <span>{formatCurrency(totalPaise, currency)}</span>
        </div>
      </div>

      {footer && <div style={{ marginTop: '20px' }}>{footer}</div>}
    </aside>
  );
}
