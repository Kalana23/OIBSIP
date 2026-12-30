const dns = require('dns');
const mongoose = require('mongoose');

const READY_STATES = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};

const DEFAULT_CONNECTION_OPTIONS = {
  serverSelectionTimeoutMS: 5000,
  connectTimeoutMS: 5000,
  socketTimeoutMS: 45000,
  maxPoolSize: 10,
  autoCreate: false,
  autoIndex: false,
};

let connectionPromise = null;
let listenersRegistered = false;

function sanitizeErrorMessage(error) {
  const raw = error && error.message ? String(error.message) : 'Unknown database error';
  return raw.replace(/mongodb(\+srv)?:\/\/[^\s"'`]+/gi, '[REDACTED_MONGODB_URI]');
}

function registerConnectionListeners() {
  if (listenersRegistered) {
    return;
  }

  mongoose.connection.on('connected', () => {
    const { host, name } = mongoose.connection;
    console.log(`[DB] MongoDB connected (host: ${host || 'unknown'}, db: ${name || 'unknown'})`);
  });

  mongoose.connection.on('error', (error) => {
    console.error(`[DB] MongoDB connection error: ${sanitizeErrorMessage(error)}`);
  });

  mongoose.connection.on('disconnected', () => {
    console.warn('[DB] MongoDB disconnected.');
  });

  mongoose.connection.on('reconnected', () => {
    console.log('[DB] MongoDB reconnected.');
  });

  listenersRegistered = true;
}

function ensureSrvDnsResolvers(uri) {
  if (!uri.startsWith('mongodb+srv://')) {
    return;
  }

  const currentServers = dns.getServers();
  const isLoopbackOnly =
    currentServers.length === 0 ||
    currentServers.every((ip) => ip === '127.0.0.1' || ip === '::1');

  if (isLoopbackOnly) {
    const fallbackServers = (process.env.DNS_SERVERS || '1.1.1.1,8.8.8.8')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    dns.setServers(fallbackServers);
    console.log(
      `[DB] Configured SRV DNS resolvers (${fallbackServers.join(', ')}) for mongodb+srv resolution.`
    );
  }
}

async function connectDB(customUri) {
  registerConnectionListeners();

  if (mongoose.connection.readyState === 1) {
    return {
      connected: true,
      alreadyConnected: true,
      connection: mongoose.connection,
    };
  }

  if (connectionPromise) {
    return connectionPromise;
  }

  const uri = (customUri !== undefined ? String(customUri) : process.env.MONGODB_URI || '').trim();

  if (!uri) {
    console.warn('[DB] MONGODB_URI is not configured. Running without an active database connection.');
    return {
      connected: false,
      reason: 'MONGODB_URI is not configured.',
    };
  }

  if (!uri.startsWith('mongodb://') && !uri.startsWith('mongodb+srv://')) {
    console.error('[DB] Invalid MONGODB_URI format. Expected mongodb:// or mongodb+srv://.');
    return {
      connected: false,
      reason: 'Invalid MONGODB_URI format.',
    };
  }

  ensureSrvDnsResolvers(uri);

  connectionPromise = (async () => {
    try {
      await mongoose.connect(uri, DEFAULT_CONNECTION_OPTIONS);
      return {
        connected: true,
        alreadyConnected: false,
        connection: mongoose.connection,
      };
    } catch (error) {
      const safeMessage = sanitizeErrorMessage(error);
      console.error(`[DB] Failed to connect to MongoDB: ${safeMessage}`);
      return {
        connected: false,
        reason: safeMessage,
      };
    } finally {
      connectionPromise = null;
    }
  })();

  return connectionPromise;
}

function getDatabaseStatus() {
  const stateCode = mongoose.connection.readyState;
  const status = READY_STATES[stateCode] || 'unknown';
  return {
    stateCode,
    status,
    isConnected: stateCode === 1,
    databaseName: stateCode === 1 ? mongoose.connection.name || null : null,
  };
}

async function pingDatabase() {
  const current = getDatabaseStatus();

  if (!current.isConnected || !mongoose.connection.db) {
    return {
      ok: false,
      status: current.status,
    };
  }

  const start = Date.now();
  try {
    await mongoose.connection.db.admin().command({ ping: 1 });
    return {
      ok: true,
      status: 'connected',
      latencyMs: Date.now() - start,
      databaseName: current.databaseName,
    };
  } catch (error) {
    console.error(`[DB] MongoDB ping failed: ${sanitizeErrorMessage(error)}`);
    return {
      ok: false,
      status: 'error',
    };
  }
}

async function checkTransactionSupport() {
  const current = getDatabaseStatus();

  if (!current.isConnected || !mongoose.connection.db) {
    return {
      checked: false,
      supported: false,
      topology: 'unavailable',
      replicaSetName: null,
    };
  }

  try {
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    const isReplicaSet = Boolean(hello.setName);
    const isSharded = hello.msg === 'isdbgrid';
    const topology = isSharded ? 'sharded' : isReplicaSet ? 'replicaSet' : 'standalone';

    return {
      checked: true,
      supported: isReplicaSet || isSharded,
      topology,
      replicaSetName: hello.setName || null,
    };
  } catch (error) {
    console.error(`[DB] Topology check failed: ${sanitizeErrorMessage(error)}`);
    return {
      checked: false,
      supported: false,
      topology: 'unknown',
      replicaSetName: null,
    };
  }
}

async function disconnectDB() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

module.exports = {
  connectDB,
  disconnectDB,
  getDatabaseStatus,
  pingDatabase,
  checkTransactionSupport,
  ensureSrvDnsResolvers,
};
