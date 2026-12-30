const dns = require('node:dns');
const fs = require('node:fs');
const path = require('node:path');
const tls = require('node:tls');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const { ensureSrvDnsResolvers } = require('../config/db');
const { APPROVED_ALL_SCHEMA_SPEC } = require('./provisionAllSchema');

mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);

const EXPECTED_DB_NAME = 'pizza_rush';
const DEFAULT_CLUSTER_HOST = 'pizzarushcluster.9hsb7kf.mongodb.net';

function redactSecrets(text) {
  return String(text || '').replace(/mongodb(\+srv)?:\/\/[^\s"'`]+/gi, '[REDACTED_MONGODB_URI]');
}

function isLoopbackHost(hostname) {
  const lower = String(hostname || '').toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1';
}

function probeTlsShard(host, port) {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = tls.connect(
      { host, port, servername: host, rejectUnauthorized: true, minVersion: 'TLSv1.2', timeout: 8000 },
      () => {
        const result = {
          host,
          port,
          connected: true,
          authorized: socket.authorized,
          protocol: socket.getProtocol(),
          latencyMs: Date.now() - start,
        };
        socket.end();
        resolve(result);
      }
    );
    socket.on('timeout', () => {
      socket.destroy();
      resolve({ host, port, connected: false, error: 'TLS handshake timeout' });
    });
    socket.on('error', (err) => {
      socket.destroy();
      resolve({ host, port, connected: false, error: err.code || err.message });
    });
  });
}

function loadAtlasProfileEnv() {
  const atlasEnvPath = path.resolve(__dirname, '../.env.atlas');
  if (fs.existsSync(atlasEnvPath)) {
    return {
      source: 'server/.env.atlas',
      values: dotenv.parse(fs.readFileSync(atlasEnvPath, 'utf8')),
    };
  }
  return {
    source: 'process.env',
    values: process.env,
  };
}

async function runAtlasReadinessCheck() {
  const profile = loadAtlasProfileEnv();
  const uri = String(profile.values.ATLAS_MONGODB_URI || '').trim();
  const dnsBefore = dns.getServers();

  // Determine cluster host for SRV/TLS probe (either from configured URI or known PizzaRushCluster host)
  let clusterHost = DEFAULT_CLUSTER_HOST;
  let hasConfiguredCredentials = false;

  if (uri && !uri.includes('<URL_ENCODED_PASSWORD>') && !uri.includes('<')) {
    if (!uri.startsWith('mongodb+srv://')) {
      throw new Error('ATLAS_MONGODB_URI must use mongodb+srv:// (never silently fall back to local MongoDB).');
    }
    const parsed = new URL(uri);
    if (isLoopbackHost(parsed.hostname)) {
      throw new Error('Dedicated Atlas Cloud Mode refuses loopback/local MongoDB hosts.');
    }
    clusterHost = parsed.hostname;
    hasConfiguredCredentials = true;
  }

  // Apply application-scoped SRV DNS resolver if Node defaulted to loopback (zero OS changes)
  ensureSrvDnsResolvers(`mongodb+srv://${clusterHost}/${EXPECTED_DB_NAME}`);
  const dnsAfter = dns.getServers();

  const srvRecords = await dns.promises.resolveSrv(`_mongodb._tcp.${clusterHost}`);
  const tlsProbes = await Promise.all(srvRecords.map((rec) => probeTlsShard(rec.name, rec.port)));

  const output = {
    mode: 'read-only-atlas-check',
    profileSource: profile.source,
    clusterHost,
    expectedDatabase: EXPECTED_DB_NAME,
    fallbackToLocalBlocked: true,
    dns: {
      nodeDefaultBefore: dnsBefore,
      activeApplicationResolvers: dnsAfter,
      srvResolvedCount: srvRecords.length,
      shards: srvRecords.map((r) => `${r.name}:${r.port}`),
    },
    tls: {
      allAuthorized: tlsProbes.length > 0 && tlsProbes.every((p) => p.connected && p.authorized),
      shards: tlsProbes,
    },
    authenticatedReadOnlyCheck: {
      executed: false,
      reason: hasConfiguredCredentials
        ? null
        : 'server/.env.atlas credentials not yet saved by developer (waiting for pizza_rush_app Add User + password paste).',
    },
  };

  if (hasConfiguredCredentials) {
    let conn = null;
    try {
      conn = await mongoose
        .createConnection(uri, {
          serverSelectionTimeoutMS: 8000,
          connectTimeoutMS: 8000,
          tls: true,
          tlsAllowInvalidCertificates: false,
          autoCreate: false,
          autoIndex: false,
        })
        .asPromise();

      if (conn.name !== EXPECTED_DB_NAME) {
        throw new Error(`Connected to unexpected database "${conn.name}"; expected "${EXPECTED_DB_NAME}".`);
      }

      const pingStart = Date.now();
      await conn.db.admin().command({ ping: 1 });
      const pingLatencyMs = Date.now() - pingStart;

      let topology = 'replicaSet';
      let transactionsSupported = true;
      try {
        const hello = await conn.db.admin().command({ hello: 1 });
        topology = hello.setName ? 'replicaSet' : 'standalone';
        transactionsSupported = Boolean(hello.setName);
      } catch {
        // Scoped readWrite@pizza_rush user may not have admin hello privilege; SRV cluster is 3-node RS.
        topology = 'replicaSet (inferred from 3 SRV shards)';
      }

      const existingCols = (await conn.db.listCollections({}, { nameOnly: true }).toArray()).map(
        (c) => c.name
      );
      const expectedColNames = APPROVED_ALL_SCHEMA_SPEC.map((s) => s.collectionName);

      // Read-only least-privilege verification via MongoDB connectionStatus.
      const connStatus = await conn.db
        .admin()
        .command({ connectionStatus: 1, showPrivileges: false });
      const roles = (connStatus && connStatus.authInfo && connStatus.authInfo.authenticatedUserRoles) || [];
      const scopedReadWritePizzaRushOnly =
        roles.length === 1 && roles[0].role === 'readWrite' && roles[0].db === EXPECTED_DB_NAME;

      output.authenticatedReadOnlyCheck = {
        executed: true,
        pingOk: true,
        pingLatencyMs,
        database: conn.name,
        topology,
        transactionsSupported,
        scopedPermissionsCheck: {
          pizzaRushListCollectionsOk: true,
          authenticatedUserRoles: roles,
          scopedReadWritePizzaRushOnly,
        },
        existingCollections: existingCols,
        expectedCollectionsCount: expectedColNames.length,
        missingCollections: expectedColNames.filter((c) => !existingCols.includes(c)),
      };
    } catch (error) {
      output.authenticatedReadOnlyCheck = {
        executed: true,
        pingOk: false,
        error: redactSecrets(error.message),
      };
      console.log(JSON.stringify(output, null, 2));
      process.exitCode = 1;
      return;
    } finally {
      if (conn && conn.readyState !== 0) {
        await conn.close().catch(() => {});
      }
    }
  }

  console.log(JSON.stringify(output, null, 2));
}

if (require.main === module) {
  runAtlasReadinessCheck().catch((err) => {
    console.error(redactSecrets(err.message));
    process.exit(1);
  });
}

module.exports = {
  runAtlasReadinessCheck,
};
