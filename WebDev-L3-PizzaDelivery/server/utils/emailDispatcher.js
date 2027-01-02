const { redactSensitiveText } = require('./sanitize');

const DEFAULT_MAX_CONCURRENT = 5;
const DEFAULT_MAX_QUEUE = 50;
const DEFAULT_TIMEOUT_MS = 15000;

function createBoundedEmailDispatcher(options = {}) {
  const maxConcurrent = options.maxConcurrent || DEFAULT_MAX_CONCURRENT;
  const maxQueue = options.maxQueue || DEFAULT_MAX_QUEUE;
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  const onEvent = typeof options.onEvent === 'function' ? options.onEvent : null;

  let activeCount = 0;
  const queue = [];
  const inFlight = new Set();

  function emit(event) {
    if (!onEvent) return;
    try {
      onEvent(event);
    } catch {
      // Never allow observability callbacks to affect dispatch isolation
    }
  }

  function runWithTimeout(taskFn) {
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const timeoutErr = new Error(`Email dispatch timed out after ${timeoutMs}ms`);
        timeoutErr.code = 'EMAIL_DISPATCH_TIMEOUT';
        timeoutErr.ambiguousOutcome = true;
        reject(timeoutErr);
      }, timeoutMs);
      if (timer.unref) timer.unref();
    });

    return Promise.race([Promise.resolve().then(taskFn), timeoutPromise]).finally(() => {
      clearTimeout(timer);
    });
  }

  function pump() {
    while (activeCount < maxConcurrent && queue.length > 0) {
      const item = queue.shift();
      activeCount += 1;

      const work = runWithTimeout(item.taskFn)
        .then((result) => {
          emit({
            type:
              result && result.status === 'transport_accepted'
                ? 'transport_accepted'
                : 'completed',
            label: item.label,
          });
        })
        .catch((error) => {
          const safeMsg = redactSensitiveText(
            error && error.message ? String(error.message) : 'Email dispatch error'
          ).replace(/#token=[^\s"'`]+/gi, '#token=[REDACTED]');
          const isUncertain = Boolean(
            error &&
              (error.code === 'EMAIL_DISPATCH_TIMEOUT' ||
                error.code === 'EMAIL_DELIVERY_UNCERTAIN' ||
                error.ambiguousOutcome === true ||
                (error.details && error.details.ambiguousOutcome === true))
          );
          emit({
            type: isUncertain ? 'delivery_uncertain' : 'failed',
            label: item.label,
            code: (error && error.code) || 'EMAIL_DISPATCH_ERROR',
          });
          console.error(
            `[EMAIL_DISPATCH] ${item.label} (${isUncertain ? 'delivery_uncertain' : 'failed'}): ${safeMsg}`
          );
        })
        .finally(() => {
          activeCount -= 1;
          inFlight.delete(work);
          pump();
        });

      inFlight.add(work);
    }
  }

  function dispatch(label, taskFn) {
    if (queue.length >= maxQueue) {
      emit({ type: 'queue_saturated', label });
      console.error(`[EMAIL_DISPATCH] Queue capacity reached (${maxQueue}); dropped ${label}.`);
      return false;
    }
    queue.push({ label, taskFn });
    emit({ type: 'queued', label });
    pump();
    return true;
  }

  async function drain() {
    while (inFlight.size > 0 || queue.length > 0) {
      pump();
      if (inFlight.size > 0) {
        await Promise.allSettled(Array.from(inFlight));
      }
    }
  }

  return {
    dispatch,
    drain,
    getStats() {
      return {
        activeCount,
        queuedCount: queue.length,
        maxConcurrent,
        maxQueue,
        timeoutMs,
      };
    },
  };
}

module.exports = {
  createBoundedEmailDispatcher,
};
