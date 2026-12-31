/**
 * Razorpay Standard Hosted Checkout SDK Loader (Phase 05 — Step 26)
 *
 * Security & reliability invariants:
 * - Official fixed script destination ONLY: https://checkout.razorpay.com/v1/checkout.js
 * - Never loaded unless backend returned a valid payable test-mode paymentInit payload.
 * - Strictly validates test-mode public key (rzp_test_*) and rejects live keys (rzp_live_*).
 * - Deduplicates script injection via single-flight promise; resets on load failure/timeout.
 * - Prevents duplicate concurrent checkout modals and cleans up modal lock on close/callback/failure.
 */

export const RAZORPAY_CHECKOUT_SCRIPT_URL = 'https://checkout.razorpay.com/v1/checkout.js';
const TEST_PUBLIC_KEY_REGEX = /^rzp_test_[A-Za-z0-9]{8,}$/;
const LIVE_KEY_REGEX = /^rzp_live_/i;
const DEFAULT_SCRIPT_TIMEOUT_MS = 12000;

export function validateHostedPaymentInit(paymentInit, expiresAt = null) {
  if (!paymentInit || typeof paymentInit !== 'object') {
    return { valid: false, code: 'INVALID_PAYMENT_INIT', message: 'Missing payment initialization details.' };
  }

  const provider = String(paymentInit.provider || paymentInit.gateway || '').trim().toLowerCase();
  if (provider !== 'razorpay') {
    return {
      valid: false,
      code: 'UNSUPPORTED_PAYMENT_PROVIDER',
      message: 'Configured payment provider is not supported in hosted checkout.',
    };
  }

  const keyId = String(paymentInit.keyId || '').trim();
  if (LIVE_KEY_REGEX.test(keyId)) {
    return {
      valid: false,
      code: 'LIVE_KEY_REJECTED',
      message: 'Live payment keys are blocked in test-mode checkout.',
    };
  }
  if (!TEST_PUBLIC_KEY_REGEX.test(keyId)) {
    return {
      valid: false,
      code: 'INVALID_PUBLIC_KEY',
      message: 'Backend did not return a valid Razorpay test-mode public key.',
    };
  }

  const gatewayOrderId = String(paymentInit.gatewayOrderId || '').trim();
  if (!gatewayOrderId || gatewayOrderId.startsWith('pending_attempt:')) {
    return {
      valid: false,
      code: 'INVALID_GATEWAY_ORDER',
      message: 'Payment gateway order reference is not ready yet.',
    };
  }

  if (!Number.isInteger(paymentInit.amount) || paymentInit.amount < 100) {
    return {
      valid: false,
      code: 'INVALID_AMOUNT',
      message: 'Payment amount must be at least ₹1.00 (100 paise).',
    };
  }

  if (String(paymentInit.currency || '').toUpperCase() !== 'INR') {
    return {
      valid: false,
      code: 'UNSUPPORTED_CURRENCY',
      message: 'Only INR currency is supported for checkout.',
    };
  }

  if (expiresAt) {
    const expMs = Date.parse(expiresAt);
    if (Number.isFinite(expMs) && Date.now() >= expMs) {
      return {
        valid: false,
        code: 'RESERVATION_EXPIRED',
        message: 'This order reservation has expired and can no longer open payment checkout.',
      };
    }
  }

  return { valid: true };
}

export function createRazorpayCheckoutLoader({
  timeoutMs = DEFAULT_SCRIPT_TIMEOUT_MS,
  getDocument = () => (typeof document !== 'undefined' ? document : null),
  getWindow = () => (typeof window !== 'undefined' ? window : null),
} = {}) {
  let inflightLoadPromise = null;
  let activeModalOpen = false;

  function loadScript() {
    const win = getWindow();
    const doc = getDocument();

    if (win && typeof win.Razorpay === 'function') {
      return Promise.resolve(win.Razorpay);
    }

    if (!doc) {
      return Promise.reject(new Error('Browser document is unavailable for payment checkout.'));
    }

    if (inflightLoadPromise) {
      return inflightLoadPromise;
    }

    inflightLoadPromise = new Promise((resolve, reject) => {
      let settled = false;
      let timerId = null;

      const finish = (err, ctor) => {
        if (settled) return;
        settled = true;
        if (timerId !== null) {
          clearTimeout(timerId);
          timerId = null;
        }
        if (err) {
          inflightLoadPromise = null;
          reject(err);
        } else {
          resolve(ctor);
        }
      };

      let scriptEl = doc.querySelector(`script[src="${RAZORPAY_CHECKOUT_SCRIPT_URL}"]`);
      const onLoad = () => {
        const currentWin = getWindow();
        if (currentWin && typeof currentWin.Razorpay === 'function') {
          finish(null, currentWin.Razorpay);
        } else {
          finish(new Error('Payment checkout SDK loaded without exposing Razorpay constructor.'));
        }
      };
      const onError = () => {
        if (scriptEl && scriptEl.parentNode) {
          scriptEl.parentNode.removeChild(scriptEl);
        }
        finish(new Error('Unable to load hosted payment checkout script. Please check your network.'));
      };

      timerId = setTimeout(() => {
        if (scriptEl) {
          scriptEl.removeEventListener('load', onLoad);
          scriptEl.removeEventListener('error', onError);
        }
        finish(new Error('Hosted payment checkout script timed out while loading.'));
      }, timeoutMs);

      if (!scriptEl) {
        scriptEl = doc.createElement('script');
        scriptEl.src = RAZORPAY_CHECKOUT_SCRIPT_URL;
        scriptEl.async = true;
        scriptEl.setAttribute('data-pizza-rush-checkout', 'razorpay');
        scriptEl.addEventListener('load', onLoad, { once: true });
        scriptEl.addEventListener('error', onError, { once: true });
        (doc.head || doc.body).appendChild(scriptEl);
      } else {
        scriptEl.addEventListener('load', onLoad, { once: true });
        scriptEl.addEventListener('error', onError, { once: true });
      }
    });

    return inflightLoadPromise;
  }

  async function openCheckout({
    paymentInit,
    order,
    expiresAt = null,
    prefill = {},
    onSuccess,
    onDismiss,
    onFailed,
  }) {
    const check = validateHostedPaymentInit(paymentInit, expiresAt);
    if (!check.valid) {
      const err = new Error(check.message);
      err.code = check.code;
      throw err;
    }

    if (activeModalOpen) {
      const err = new Error('A payment checkout window is already open.');
      err.code = 'CHECKOUT_MODAL_ALREADY_OPEN';
      throw err;
    }

    const RazorpayCtor = await loadScript();
    activeModalOpen = true;
    let resolvedOutcome = false;

    const releaseModal = () => {
      activeModalOpen = false;
    };

    try {
      const instance = new RazorpayCtor({
        key: paymentInit.keyId,
        amount: paymentInit.amount,
        currency: paymentInit.currency,
        order_id: paymentInit.gatewayOrderId,
        name: 'PIZZA RUSH',
        description: order && order.orderNumber ? `Order ${order.orderNumber}` : 'PIZZA RUSH Order',
        prefill: {
          name: prefill.name || '',
          email: prefill.email || '',
          contact: prefill.contact || '',
        },
        theme: { color: '#d71920' },
        handler(response) {
          if (resolvedOutcome) return;
          resolvedOutcome = true;
          releaseModal();
          if (typeof onSuccess === 'function') {
            onSuccess({
              gatewayOrderId: String((response && response.razorpay_order_id) || paymentInit.gatewayOrderId),
              gatewayPaymentId: String((response && response.razorpay_payment_id) || ''),
              gatewaySignature: String((response && response.razorpay_signature) || ''),
            });
          }
        },
        modal: {
          ondismiss() {
            if (resolvedOutcome) return;
            resolvedOutcome = true;
            releaseModal();
            if (typeof onDismiss === 'function') {
              onDismiss();
            }
          },
        },
      });

      if (instance && typeof instance.on === 'function') {
        instance.on('payment.failed', (failureResp) => {
          if (resolvedOutcome) return;
          resolvedOutcome = true;
          releaseModal();
          const reason =
            (failureResp &&
              failureResp.error &&
              (failureResp.error.description || failureResp.error.reason)) ||
            'Payment attempt reported failed by hosted checkout.';
          if (typeof onFailed === 'function') {
            onFailed({ reason: String(reason).slice(0, 200) });
          }
        });
      }

      instance.open();

      return {
        close() {
          releaseModal();
          if (instance && typeof instance.close === 'function') {
            try {
              instance.close();
            } catch {
              // Ignore provider close errors
            }
          }
        },
      };
    } catch (err) {
      releaseModal();
      throw err;
    }
  }

  return {
    loadScript,
    openCheckout,
    isModalOpen: () => activeModalOpen,
    resetForCleanup: () => {
      activeModalOpen = false;
      inflightLoadPromise = null;
    },
  };
}

export const defaultRazorpayCheckoutLoader = createRazorpayCheckoutLoader();
