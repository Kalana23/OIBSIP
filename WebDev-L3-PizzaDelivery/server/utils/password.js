const crypto = require('node:crypto');

// OWASP-recommended scrypt configuration: N=32768 (2^15), r=8, p=3 (~32 MiB per hash).
const SCRYPT_PARAMS = Object.freeze({
  N: 32768,
  r: 8,
  p: 3,
  keylen: 64,
  maxmem: 64 * 1024 * 1024, // 64 MiB (> 128 * N * r = 32 MiB)
});

// Supported verification parameter bounds (preserves backwards compatibility with N=16384, r=8, p=1
// while preventing crafted hash strings from triggering memory/CPU exhaustion).
const SUPPORTED_BOUNDS = Object.freeze({
  minN: 16384,
  maxN: 131072,
  minR: 8,
  maxR: 16,
  minP: 1,
  maxP: 8,
  maxDerivedBytes: 128,
  maxMemoryBytes: 128 * 1024 * 1024,
});

const SALT_BYTES = 16;
const MAX_CONCURRENT_SCRYPT = 4;

let activeScryptCount = 0;
const scryptQueue = [];

function acquireScryptSlot() {
  if (activeScryptCount < MAX_CONCURRENT_SCRYPT) {
    activeScryptCount += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    scryptQueue.push(resolve);
  });
}

function releaseScryptSlot() {
  if (scryptQueue.length > 0) {
    const nextResolve = scryptQueue.shift();
    nextResolve();
  } else {
    activeScryptCount = Math.max(0, activeScryptCount - 1);
  }
}

function isPowerOfTwo(n) {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

function validateScryptParams({ N, r, p, keylen }) {
  if (
    !isPowerOfTwo(N) ||
    N < SUPPORTED_BOUNDS.minN ||
    N > SUPPORTED_BOUNDS.maxN
  ) {
    return false;
  }
  if (!Number.isInteger(r) || r < SUPPORTED_BOUNDS.minR || r > SUPPORTED_BOUNDS.maxR) {
    return false;
  }
  if (!Number.isInteger(p) || p < SUPPORTED_BOUNDS.minP || p > SUPPORTED_BOUNDS.maxP) {
    return false;
  }
  if (!Number.isInteger(keylen) || keylen < 32 || keylen > SUPPORTED_BOUNDS.maxDerivedBytes) {
    return false;
  }
  const estimatedMemory = 128 * N * r;
  if (estimatedMemory > SUPPORTED_BOUNDS.maxMemoryBytes) {
    return false;
  }
  return true;
}

async function scryptAsync(password, salt, keylen, options) {
  await acquireScryptSlot();
  try {
    return await new Promise((resolve, reject) => {
      crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
        if (err) return reject(err);
        return resolve(derivedKey);
      });
    });
  } finally {
    releaseScryptSlot();
  }
}

async function hashPassword(plaintext) {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new Error('Password must be a non-empty string.');
  }

  const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
  const derived = await scryptAsync(plaintext, salt, SCRYPT_PARAMS.keylen, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    maxmem: SCRYPT_PARAMS.maxmem,
  });

  return `$scrypt$N=${SCRYPT_PARAMS.N},r=${SCRYPT_PARAMS.r},p=${SCRYPT_PARAMS.p}$${salt}$${derived.toString('hex')}`;
}

async function verifyPassword(plaintext, storedHash) {
  if (typeof plaintext !== 'string' || typeof storedHash !== 'string') {
    return false;
  }

  const parts = storedHash.split('$');
  // Expected format: ["", "scrypt", "N=...,r=...,p=...", "<saltHex>", "<hashHex>"]
  if (parts.length !== 5 || parts[1] !== 'scrypt') {
    return false;
  }

  const paramPairs = {};
  for (const segment of parts[2].split(',')) {
    const [k, v] = segment.split('=');
    if (!k || v === undefined) return false;
    paramPairs[k] = Number(v);
  }

  const { N, r, p } = paramPairs;
  const salt = parts[3];
  const expectedHex = parts[4];

  if (
    !salt ||
    salt.length < 16 ||
    !expectedHex ||
    expectedHex.length % 2 !== 0 ||
    !/^[a-f0-9]+$/i.test(expectedHex)
  ) {
    return false;
  }

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (!validateScryptParams({ N, r, p, keylen: expectedBuf.length })) {
    return false;
  }

  const requiredMaxMem = Math.min(
    SUPPORTED_BOUNDS.maxMemoryBytes * 2,
    Math.max(SCRYPT_PARAMS.maxmem, 128 * N * r * 2)
  );

  const derived = await scryptAsync(plaintext, salt, expectedBuf.length, {
    N,
    r,
    p,
    maxmem: requiredMaxMem,
  });

  if (derived.length !== expectedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(derived, expectedBuf);
}

let dummyHashPromise = null;

async function verifyDummyPassword(plaintext) {
  if (!dummyHashPromise) {
    dummyHashPromise = hashPassword('DummyTimingMitigation!2026');
  }
  const dummyHash = await dummyHashPromise;
  await verifyPassword(typeof plaintext === 'string' ? plaintext : 'fallback', dummyHash);
}

module.exports = {
  hashPassword,
  verifyPassword,
  verifyDummyPassword,
  validateScryptParams,
  SCRYPT_PARAMS,
  SUPPORTED_BOUNDS,
  MAX_CONCURRENT_SCRYPT,
};
