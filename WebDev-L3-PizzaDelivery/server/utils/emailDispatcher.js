const { redactSensitiveText } = require('./sanitize');

const DEFAULT_MAX_CONCURRENT = 5;
const DEFAULT_MAX_QUEUE = 50;
const DEFAULT_TIMEOUT_MS = 15000;

function createBoundedEmailDispatcher(options = {}) {
  const maxConcurrent = options.maxConcurrent || DEFAULT_MAX_CONCURRENT;
  const maxQueue = options.maxQueue || DEFAULT_MAX_QUEUE;
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;

  let activeCount = 0;
  const queue = [];
  const inFlight = new Set();

  function runWithTimeout(taskFn) {
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Email dispatch timed out after ${timeoutMs}ms`));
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
        .catch((error) => {
          const safeMsg = redactSensitiveText(
            error && error.message ? String(error.message) : 'Email dispatch error'
          ).replace(/#token=[^\s"'`]+/gi, '#token=[REDACTED]');
          console.error(`[EMAIL_DISPATCH] ${item.label}: ${safeMsg}`);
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
      console.error(`[EMAIL_DISPATCH] Queue capacity reached (${maxQueue}); dropped ${label}.`);
      return false;
    }
    queue.push({ label, taskFn });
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
