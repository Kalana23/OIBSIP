import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { useCart } from '../context/useCart';
import { useCommerceClient } from '../context/useCommerceClient';
import { AlertBanner } from '../components/AlertBanner';
import { OrderSummaryCard } from '../components/commerce/OrderSummaryCard';
import { ReservationCountdown } from '../components/commerce/ReservationCountdown';
import {
  CheckoutErrorNotice,
  PaymentVerificationState,
} from '../components/commerce/CheckoutFeedbackComponents';
import {
  buildCanonicalCheckoutItems,
  computeCheckoutIntentSignature,
  generateCheckoutIdempotencyKey,
  mapCheckoutErrorToNotice,
  validateDeliveryAddressForm,
} from '../utils/commerceFormatters';

function createInitialForm(user) {
  return {
    recipientName: (user && user.fullName) || '',
    phone: '',
    line1: '',
    line2: '',
    city: '',
    state: '',
    postalCode: '',
    country: 'India',
    deliveryNotes: '',
  };
}

export function CheckoutPage() {
  const { user, isAuthenticated, isLoading } = useAuth();
  const key = `${isAuthenticated ? 'auth' : 'guest'}:${user ? user.id : 'anon'}`;
  return (
    <CheckoutPageContent
      key={key}
      user={user}
      isAuthenticated={isAuthenticated}
      isLoading={isLoading}
    />
  );
}

function CheckoutPageContent({ user, isAuthenticated, isLoading }) {
  const {
    items,
    subtotalPaise,
    deliveryFeePaise,
    totalPaise,
    hasLegacyPreviewItems,
    removePurchasedItems,
  } = useCart();
  const { commerceClient, razorpayLoader } = useCommerceClient();
  const navigate = useNavigate();

  const [form, setForm] = useState(() => createInitialForm(user));
  const [fieldErrors, setFieldErrors] = useState({});
  const [phase, setPhase] = useState('idle'); // idle | submitting | awaiting_payment | verifying | resolved
  const [errorNotice, setErrorNotice] = useState(null);
  const [activeOrder, setActiveOrder] = useState(null);
  const [activePaymentInit, setActivePaymentInit] = useState(null);
  const [activeExpiresAt, setActiveExpiresAt] = useState(null);
  const [reservationExpired, setReservationExpired] = useState(false);
  const [failureOutcome, setFailureOutcome] = useState(null);
  const [confirmedPriceState, setConfirmedPriceState] = useState(null);

  const idempotencyKeyRef = useRef(generateCheckoutIdempotencyKey());
  const submittedSignatureRef = useRef('');
  const frozenCartSnapshotRef = useRef([]);
  const submittingLockRef = useRef(false);
  const activeModalRef = useRef(null);

  // Clean up any open hosted payment modal handle on unmount
  useEffect(() => {
    return () => {
      if (activeModalRef.current && typeof activeModalRef.current.close === 'function') {
        activeModalRef.current.close();
      }
    };
  }, []);

  const cartItemsDigest = useMemo(
    () => items.map((i) => `${i.cartKey}:${i.quantity}:${i.unitPricePaise}`).join('|'),
    [items]
  );

  const currentExpectedTotal = useMemo(() => {
    if (
      confirmedPriceState &&
      confirmedPriceState.digest === cartItemsDigest &&
      typeof confirmedPriceState.amount === 'number'
    ) {
      return confirmedPriceState.amount;
    }
    return totalPaise;
  }, [confirmedPriceState, cartItemsDigest, totalPaise]);

  const handleFieldChange = useCallback((field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }, []);

  const handleRefreshAuthoritativeOrder = useCallback(
    async (orderId) => {
      if (!orderId) return;
      try {
        const detail = await commerceClient.getOrderDetails(orderId);
        if (detail && detail.order) {
          setActiveOrder(detail.order);
          if (detail.order.paymentExpiresAt) {
            setActiveExpiresAt(detail.order.paymentExpiresAt);
          }
          if (
            detail.order.paymentStatus === 'paid' &&
            detail.order.fulfillmentStatus !== 'cancelled'
          ) {
            removePurchasedItems(frozenCartSnapshotRef.current);
            navigate(`/orders/${detail.order.id}`, { replace: true });
          }
        }
      } catch (err) {
        setErrorNotice(mapCheckoutErrorToNotice(err));
      }
    },
    [commerceClient, navigate, removePurchasedItems]
  );

  const handleReservationExpired = useCallback(() => {
    setReservationExpired(true);
    if (activeOrder && activeOrder.id) {
      handleRefreshAuthoritativeOrder(activeOrder.id);
    }
  }, [activeOrder, handleRefreshAuthoritativeOrder]);

  const launchHostedPaymentModal = useCallback(
    async ({ order, paymentInit, expiresAt }) => {
      setErrorNotice(null);
      setFailureOutcome(null);
      setPhase('awaiting_payment');

      try {
        const handle = await razorpayLoader.openCheckout({
          paymentInit,
          order,
          expiresAt,
          prefill: {
            name: form.recipientName.trim(),
            email: (user && user.email) || '',
            contact: form.phone.trim(),
          },
          onSuccess: async ({ gatewayOrderId, gatewayPaymentId, gatewaySignature }) => {
            activeModalRef.current = null;
            setPhase('verifying');
            setErrorNotice(null);
            setFailureOutcome(null);

            try {
              const verifyRes = await commerceClient.verifyPayment({
                orderId: order.id,
                gatewayOrderId,
                gatewayPaymentId,
                gatewaySignature,
              });

              if (verifyRes && verifyRes.verified && verifyRes.order) {
                removePurchasedItems(frozenCartSnapshotRef.current);
                frozenCartSnapshotRef.current = [];
                submittedSignatureRef.current = '';
                idempotencyKeyRef.current = generateCheckoutIdempotencyKey();
                setPhase('resolved');
                navigate(`/orders/${verifyRes.order.id}`, { replace: true });
                return;
              }

              setPhase('idle');
              setErrorNotice({
                variant: 'warning',
                code: 'VERIFICATION_INCOMPLETE',
                title: 'Payment Verification Pending',
                message:
                  'Payment confirmation could not be finalized immediately. Check your order status before retrying.',
                recoverableOrder: order,
              });
            } catch (verifyErr) {
              setPhase('idle');
              setErrorNotice(mapCheckoutErrorToNotice(verifyErr));
              if (verifyErr && verifyErr.payload && verifyErr.payload.order) {
                setActiveOrder(verifyErr.payload.order);
              }
            }
          },
          onDismiss: async () => {
            activeModalRef.current = null;
            setPhase('verifying');
            try {
              const failRes = await commerceClient.reportPaymentFailure({
                orderId: order.id,
                gatewayOrderId: paymentInit.gatewayOrderId,
                reason: 'Customer closed hosted payment window.',
              });
              setFailureOutcome(failRes);
              if (failRes && failRes.order) {
                setActiveOrder(failRes.order);
              }
              if (
                failRes &&
                failRes.outcome === 'verified_capture' &&
                failRes.order &&
                failRes.order.fulfillmentStatus !== 'cancelled'
              ) {
                removePurchasedItems(frozenCartSnapshotRef.current);
                frozenCartSnapshotRef.current = [];
              }
              if (failRes && failRes.outcome === 'definitive_failure') {
                submittedSignatureRef.current = '';
                idempotencyKeyRef.current = generateCheckoutIdempotencyKey();
              }
              setPhase('idle');
            } catch (failErr) {
              setPhase('idle');
              setErrorNotice(mapCheckoutErrorToNotice(failErr));
            }
          },
          onFailed: async ({ reason }) => {
            activeModalRef.current = null;
            setPhase('verifying');
            try {
              const failRes = await commerceClient.reportPaymentFailure({
                orderId: order.id,
                gatewayOrderId: paymentInit.gatewayOrderId,
                reason,
              });
              setFailureOutcome(failRes);
              if (failRes && failRes.order) {
                setActiveOrder(failRes.order);
              }
              if (failRes && failRes.outcome === 'definitive_failure') {
                submittedSignatureRef.current = '';
                idempotencyKeyRef.current = generateCheckoutIdempotencyKey();
              }
              setPhase('idle');
            } catch (failErr) {
              setPhase('idle');
              setErrorNotice(mapCheckoutErrorToNotice(failErr));
            }
          },
        });
        activeModalRef.current = handle;
      } catch (sdkErr) {
        setPhase('idle');
        setErrorNotice({
          variant: 'error',
          code: (sdkErr && sdkErr.code) || 'SDK_LOAD_ERROR',
          title: 'Unable to Open Hosted Payment Checkout',
          message:
            (sdkErr && sdkErr.message) ||
            'Unable to open the payment window right now. Your order has been preserved—check your order details before trying again.',
          recoverableOrder: order,
        });
      }
    },
    [commerceClient, form.phone, form.recipientName, navigate, razorpayLoader, removePurchasedItems, user]
  );

  const submitCheckout = useCallback(
    async ({ overrideExpectedTotal = null } = {}) => {
      if (submittingLockRef.current || phase === 'submitting' || phase === 'verifying') {
        return;
      }
      if (!isAuthenticated || items.length === 0 || hasLegacyPreviewItems) {
        return;
      }

      const validationErrors = validateDeliveryAddressForm(form);
      setFieldErrors(validationErrors);
      if (Object.keys(validationErrors).length > 0) {
        return;
      }

      // If an earlier active order already has an uncertain/pending reconciliation state, do NOT silently create another!
      if (
        activeOrder &&
        activeOrder.reconciliationStatus &&
        activeOrder.reconciliationStatus !== 'none' &&
        activeOrder.reconciliationStatus !== 'resolved'
      ) {
        setErrorNotice({
          variant: 'warning',
          code: 'PAYMENT_STATE_UNCERTAIN',
          title: 'Existing Order Awaiting Confirmation',
          message:
            'Your previous checkout attempt still requires status confirmation. Inspect that order before creating a new one.',
          recoverableOrder: activeOrder,
        });
        return;
      }

      const nextSignature = computeCheckoutIntentSignature(items, form);
      // Only rotate idempotency key when NO prior unresolved order exists AND the checkout intent genuinely changed
      const priorResolved =
        !activeOrder ||
        activeOrder.fulfillmentStatus === 'cancelled' ||
        activeOrder.paymentStatus === 'failed';
      if (
        submittedSignatureRef.current &&
        submittedSignatureRef.current !== nextSignature &&
        priorResolved
      ) {
        idempotencyKeyRef.current = generateCheckoutIdempotencyKey();
      }
      submittedSignatureRef.current = nextSignature;

      // Freeze purchased cart snapshot before network call
      frozenCartSnapshotRef.current = items.map((item) => ({
        cartKey: item.cartKey,
        quantity: item.quantity,
      }));

      submittingLockRef.current = true;
      setPhase('submitting');
      setErrorNotice(null);
      setFailureOutcome(null);
      setReservationExpired(false);

      const expectedTotalToSend =
        typeof overrideExpectedTotal === 'number' ? overrideExpectedTotal : currentExpectedTotal;

      try {
        const res = await commerceClient.checkoutOrder({
          items: buildCanonicalCheckoutItems(items),
          deliveryAddress: {
            recipientName: form.recipientName.trim(),
            phone: form.phone.trim(),
            line1: form.line1.trim(),
            line2: form.line2.trim(),
            city: form.city.trim(),
            state: form.state.trim(),
            postalCode: form.postalCode.trim(),
            country: 'India',
          },
          deliveryNotes: form.deliveryNotes.trim(),
          expectedTotalAmount: expectedTotalToSend,
          idempotencyKey: idempotencyKeyRef.current,
        });

        const order = res && res.order ? res.order : null;
        const paymentInit = res && res.paymentInit ? res.paymentInit : null;
        const expiresAt =
          (res && res.reservation && res.reservation.expiresAt) ||
          (order && order.paymentExpiresAt) ||
          null;

        setActiveOrder(order);
        setActivePaymentInit(paymentInit);
        setActiveExpiresAt(expiresAt);

        // If replaying an already-paid idempotent order, safely clean purchased items and open receipt
        if (order && order.paymentStatus === 'paid' && order.fulfillmentStatus !== 'cancelled') {
          removePurchasedItems(frozenCartSnapshotRef.current);
          frozenCartSnapshotRef.current = [];
          setPhase('resolved');
          navigate(`/orders/${order.id}`, { replace: true });
          return;
        }

        if (order && paymentInit) {
          await launchHostedPaymentModal({ order, paymentInit, expiresAt });
        } else {
          setPhase('idle');
          setErrorNotice({
            variant: 'warning',
            code: 'PAYMENT_INIT_UNAVAILABLE',
            title: 'Payment Initialization Unavailable',
            message:
              'The server did not return hosted payment initialization details. Inspect your order status before trying again.',
            recoverableOrder: order,
          });
        }
      } catch (err) {
        setPhase('idle');
        const notice = mapCheckoutErrorToNotice(err);
        setErrorNotice(notice);
        if (notice && notice.recoverableOrder) {
          setActiveOrder(notice.recoverableOrder);
          if (notice.recoverableOrder.paymentExpiresAt) {
            setActiveExpiresAt(notice.recoverableOrder.paymentExpiresAt);
          }
        }
        // If PRICE_CHANGED, rotate key only when the user explicitly confirms the updated total
      } finally {
        submittingLockRef.current = false;
      }
    },
    [
      activeOrder,
      commerceClient,
      currentExpectedTotal,
      form,
      hasLegacyPreviewItems,
      isAuthenticated,
      items,
      launchHostedPaymentModal,
      navigate,
      phase,
      removePurchasedItems,
    ]
  );

  const handleConfirmUpdatedPrice = useCallback(
    (serverPricing) => {
      if (!serverPricing || typeof serverPricing.totalAmount !== 'number') return;
      setConfirmedPriceState({ digest: cartItemsDigest, amount: serverPricing.totalAmount });
      // Explicit customer reconfirmation of a new authoritative price begins a clean submission
      idempotencyKeyRef.current = generateCheckoutIdempotencyKey();
      submittedSignatureRef.current = '';
      submitCheckout({ overrideExpectedTotal: serverPricing.totalAmount });
    },
    [cartItemsDigest, submitCheckout]
  );

  const handleFormSubmit = (e) => {
    e.preventDefault();
    submitCheckout();
  };

  if (isLoading) {
    return (
      <div className="pr-container pr-section--compact">
        <div className="pr-loading-box" role="status" aria-live="polite">
          <div className="pr-spinner" aria-hidden="true" />
          <p>Checking your PIZZA RUSH session...</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="pr-container pr-section--compact">
        <div className="pr-section-head">
          <div>
            <span className="pr-eyebrow">PIZZA RUSH &bull; Secure Checkout</span>
            <h1 className="pr-section-title">Sign In to Complete Checkout</h1>
            <p className="pr-section-subtitle">
              Your cart is preserved. Sign in with your verified account to reserve ingredients and
              place your order.
            </p>
          </div>
        </div>

        <section className="pr-glass-card pr-empty-state">
          <h2 style={{ fontSize: '22px', marginBottom: '10px' }}>Verified Account Required</h2>
          <p className="pr-muted" style={{ marginBottom: '22px', maxWidth: '520px', marginInline: 'auto' }}>
            Orders, inventory reservations, and payment verifications are linked directly to your
            authenticated PIZZA RUSH account.
          </p>
          <div className="pr-inline-actions" style={{ justifyContent: 'center' }}>
            <Link
              to="/login"
              state={{
                from: '/checkout',
                notice: 'Sign in to continue to PIZZA RUSH checkout. Your cart has been preserved.',
              }}
              className="pr-btn pr-btn--primary"
            >
              Sign In to Checkout
            </Link>
            <Link to="/register" className="pr-btn pr-btn--secondary">
              Create Account
            </Link>
            <Link to="/cart" className="pr-btn pr-btn--ghost">
              Return to Cart
            </Link>
          </div>
        </section>
      </div>
    );
  }

  const isBusy = phase === 'submitting' || phase === 'verifying' || phase === 'awaiting_payment';
  const formLocked = isBusy || Boolean(activeOrder && activeOrder.fulfillmentStatus === 'awaiting_payment');

  return (
    <div className="pr-container pr-section--compact">
      <div className="pr-section-head">
        <div>
          <span className="pr-eyebrow">PIZZA RUSH &bull; Secure Checkout</span>
          <h1 className="pr-section-title">Delivery &amp; Payment</h1>
          <p className="pr-section-subtitle">
            Server-authoritative pricing, 15-minute atomic ingredient reservation, and hosted
            Razorpay test-mode verification.
          </p>
        </div>
      </div>

      {hasLegacyPreviewItems && (
        <div style={{ marginBottom: '18px' }}>
          <AlertBanner variant="error" title="Legacy Preview Items Cannot Proceed">
            Remove legacy preview items in your cart and reselect live products from the menu before
            checking out.
          </AlertBanner>
        </div>
      )}

      {activeExpiresAt && activeOrder && activeOrder.fulfillmentStatus === 'awaiting_payment' && (
        <div style={{ marginBottom: '18px' }}>
          <ReservationCountdown
            expiresAt={activeExpiresAt}
            reconciliationStatus={activeOrder.reconciliationStatus}
            onExpired={handleReservationExpired}
          />
        </div>
      )}

      <PaymentVerificationState
        phase={phase}
        outcomeResult={failureOutcome}
        order={activeOrder}
        onRetryPaymentModal={
          activeOrder && activePaymentInit && !reservationExpired
            ? () =>
                launchHostedPaymentModal({
                  order: activeOrder,
                  paymentInit: activePaymentInit,
                  expiresAt: activeExpiresAt,
                })
            : null
        }
        onRefreshOrder={handleRefreshAuthoritativeOrder}
      />

      <CheckoutErrorNotice
        notice={errorNotice}
        onConfirmUpdatedPrice={handleConfirmUpdatedPrice}
        onRefreshOrder={handleRefreshAuthoritativeOrder}
      />

      {items.length === 0 ? (
        <div className="pr-glass-card pr-empty-state">
          <h2 style={{ fontSize: '22px', marginBottom: '8px' }}>Your cart is empty</h2>
          <p className="pr-muted" style={{ marginBottom: '18px' }}>
            Add stone-baked pizzas from the live menu or craft a custom pizza before checking out.
          </p>
          <div className="pr-inline-actions" style={{ justifyContent: 'center' }}>
            <Link to="/menu" className="pr-btn pr-btn--primary">
              Explore Live Menu
            </Link>
            <Link to="/account" className="pr-btn pr-btn--secondary">
              View My Orders
            </Link>
          </div>
        </div>
      ) : (
        <div className="pr-checkout-grid">
          <form
            id="pizza-rush-checkout-form"
            className="pr-glass-card pr-form"
            onSubmit={handleFormSubmit}
            noValidate
            aria-label="Delivery details and payment checkout"
          >
            <div className="pr-checkout-account-strip">
              <div>
                <div style={{ fontSize: '12px', textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--pr-muted)' }}>
                  Ordering As
                </div>
                <strong style={{ color: 'var(--pr-cream)' }}>{user.fullName}</strong>{' '}
                <span className="pr-muted" style={{ fontSize: '13px' }}>
                  ({user.email})
                </span>
              </div>
              <Link to="/account" className="pr-btn pr-btn--ghost pr-btn--sm">
                My Orders
              </Link>
            </div>

            <h2 style={{ fontSize: '20px' }}>1. Delivery Address</h2>

            <div className="pr-checkout-two-col">
              <div className="pr-field">
                <label className="pr-label" htmlFor="checkout-recipient-name">
                  Recipient Full Name *
                </label>
                <input
                  id="checkout-recipient-name"
                  name="recipientName"
                  type="text"
                  autoComplete="name"
                  className="pr-input"
                  maxLength={100}
                  placeholder="Alex Rivera"
                  value={form.recipientName}
                  onChange={(e) => handleFieldChange('recipientName', e.target.value)}
                  disabled={formLocked}
                  aria-invalid={Boolean(fieldErrors.recipientName)}
                  aria-describedby={fieldErrors.recipientName ? 'err-recipient-name' : undefined}
                  required
                />
                {fieldErrors.recipientName && (
                  <p id="err-recipient-name" className="pr-field-error" role="alert">
                    {fieldErrors.recipientName}
                  </p>
                )}
              </div>

              <div className="pr-field">
                <label className="pr-label" htmlFor="checkout-phone">
                  Delivery Phone Number *
                </label>
                <input
                  id="checkout-phone"
                  name="phone"
                  type="tel"
                  autoComplete="tel"
                  className="pr-input"
                  maxLength={20}
                  placeholder="+91 98765 43210"
                  value={form.phone}
                  onChange={(e) => handleFieldChange('phone', e.target.value)}
                  disabled={formLocked}
                  aria-invalid={Boolean(fieldErrors.phone)}
                  aria-describedby={fieldErrors.phone ? 'err-phone' : undefined}
                  required
                />
                {fieldErrors.phone && (
                  <p id="err-phone" className="pr-field-error" role="alert">
                    {fieldErrors.phone}
                  </p>
                )}
              </div>
            </div>

            <div className="pr-field">
              <label className="pr-label" htmlFor="checkout-line1">
                Address Line 1 (House / Flat, Street) *
              </label>
              <input
                id="checkout-line1"
                name="line1"
                type="text"
                autoComplete="address-line1"
                className="pr-input"
                maxLength={200}
                placeholder="42 Ember Residency, MG Road"
                value={form.line1}
                onChange={(e) => handleFieldChange('line1', e.target.value)}
                disabled={formLocked}
                aria-invalid={Boolean(fieldErrors.line1)}
                aria-describedby={fieldErrors.line1 ? 'err-line1' : undefined}
                required
              />
              {fieldErrors.line1 && (
                <p id="err-line1" className="pr-field-error" role="alert">
                  {fieldErrors.line1}
                </p>
              )}
            </div>

            <div className="pr-field">
              <label className="pr-label" htmlFor="checkout-line2">
                Address Line 2 (Apartment, Landmark — Optional)
              </label>
              <input
                id="checkout-line2"
                name="line2"
                type="text"
                autoComplete="address-line2"
                className="pr-input"
                maxLength={200}
                placeholder="Suite 4B, Near Central Park"
                value={form.line2}
                onChange={(e) => handleFieldChange('line2', e.target.value)}
                disabled={formLocked}
                aria-invalid={Boolean(fieldErrors.line2)}
                aria-describedby={fieldErrors.line2 ? 'err-line2' : undefined}
              />
              {fieldErrors.line2 && (
                <p id="err-line2" className="pr-field-error" role="alert">
                  {fieldErrors.line2}
                </p>
              )}
            </div>

            <div className="pr-checkout-two-col">
              <div className="pr-field">
                <label className="pr-label" htmlFor="checkout-city">
                  City *
                </label>
                <input
                  id="checkout-city"
                  name="city"
                  type="text"
                  autoComplete="address-level2"
                  className="pr-input"
                  maxLength={100}
                  placeholder="Bengaluru"
                  value={form.city}
                  onChange={(e) => handleFieldChange('city', e.target.value)}
                  disabled={formLocked}
                  aria-invalid={Boolean(fieldErrors.city)}
                  aria-describedby={fieldErrors.city ? 'err-city' : undefined}
                  required
                />
                {fieldErrors.city && (
                  <p id="err-city" className="pr-field-error" role="alert">
                    {fieldErrors.city}
                  </p>
                )}
              </div>

              <div className="pr-field">
                <label className="pr-label" htmlFor="checkout-state">
                  State *
                </label>
                <input
                  id="checkout-state"
                  name="state"
                  type="text"
                  autoComplete="address-level1"
                  className="pr-input"
                  maxLength={100}
                  placeholder="Karnataka"
                  value={form.state}
                  onChange={(e) => handleFieldChange('state', e.target.value)}
                  disabled={formLocked}
                  aria-invalid={Boolean(fieldErrors.state)}
                  aria-describedby={fieldErrors.state ? 'err-state' : undefined}
                  required
                />
                {fieldErrors.state && (
                  <p id="err-state" className="pr-field-error" role="alert">
                    {fieldErrors.state}
                  </p>
                )}
              </div>
            </div>

            <div className="pr-checkout-two-col">
              <div className="pr-field">
                <label className="pr-label" htmlFor="checkout-postal">
                  Postal Code *
                </label>
                <input
                  id="checkout-postal"
                  name="postalCode"
                  type="text"
                  autoComplete="postal-code"
                  className="pr-input"
                  maxLength={20}
                  placeholder="560001"
                  value={form.postalCode}
                  onChange={(e) => handleFieldChange('postalCode', e.target.value)}
                  disabled={formLocked}
                  aria-invalid={Boolean(fieldErrors.postalCode)}
                  aria-describedby={fieldErrors.postalCode ? 'err-postal' : undefined}
                  required
                />
                {fieldErrors.postalCode && (
                  <p id="err-postal" className="pr-field-error" role="alert">
                    {fieldErrors.postalCode}
                  </p>
                )}
              </div>

              <div className="pr-field">
                <label className="pr-label" htmlFor="checkout-country">
                  Country (INR Demo Region)
                </label>
                <input
                  id="checkout-country"
                  name="country"
                  type="text"
                  autoComplete="country-name"
                  className="pr-input"
                  value="India"
                  readOnly
                />
              </div>
            </div>

            <div className="pr-field">
              <label className="pr-label" htmlFor="checkout-notes">
                Delivery &amp; Kitchen Notes (Optional)
              </label>
              <textarea
                id="checkout-notes"
                name="deliveryNotes"
                rows={3}
                maxLength={300}
                className="pr-textarea"
                placeholder="Gate instructions or cutlery preferences..."
                value={form.deliveryNotes}
                onChange={(e) => handleFieldChange('deliveryNotes', e.target.value)}
                disabled={formLocked}
                aria-invalid={Boolean(fieldErrors.deliveryNotes)}
                aria-describedby={fieldErrors.deliveryNotes ? 'err-notes' : undefined}
              />
              {fieldErrors.deliveryNotes && (
                <p id="err-notes" className="pr-field-error" role="alert">
                  {fieldErrors.deliveryNotes}
                </p>
              )}
            </div>

            <div style={{ paddingTop: '14px', borderTop: '1px solid var(--pr-border)' }}>
              <h2 style={{ fontSize: '20px', marginBottom: '8px' }}>2. Hosted Payment Method</h2>
              <p className="pr-muted" style={{ fontSize: '13.5px', lineHeight: 1.55 }}>
                Payments are processed securely via hosted Razorpay Checkout with server-side
                HMAC-SHA256 signature verification. PIZZA RUSH never collects or stores card
                numbers, CVV, or banking credentials directly in application forms.
              </p>
              <p className="pr-muted" style={{ fontSize: '12.5px', marginTop: '8px' }}>
                Interrupted checkout? Check{' '}
                <Link to="/account" style={{ color: 'var(--pr-gold)' }}>
                  Account &rarr; Active Orders
                </Link>{' '}
                to inspect or cancel any awaiting-payment order instead of placing a duplicate.
              </p>
            </div>
          </form>

          <OrderSummaryCard
            items={items}
            subtotalPaise={subtotalPaise}
            taxPaise={0}
            deliveryFeePaise={deliveryFeePaise}
            totalPaise={currentExpectedTotal}
            currency="INR"
            heading="Order Summary"
            isAuthoritative={Boolean(activeOrder)}
            footer={
              <div className="pr-action-stack">
                <button
                  type="submit"
                  form="pizza-rush-checkout-form"
                  className="pr-btn pr-btn--primary pr-btn--full"
                  disabled={isBusy || hasLegacyPreviewItems || reservationExpired}
                >
                  {phase === 'submitting'
                    ? 'Creating Order & Reserving Stock...'
                    : phase === 'awaiting_payment'
                      ? 'Hosted Payment Window Active...'
                      : phase === 'verifying'
                        ? 'Verifying Payment...'
                        : reservationExpired
                          ? 'Reservation Expired'
                          : 'Place Order & Pay Securely'}
                </button>
                <Link to="/cart" className="pr-btn pr-btn--secondary pr-btn--full">
                  Return to Cart
                </Link>
              </div>
            }
          />
        </div>
      )}
    </div>
  );
}
