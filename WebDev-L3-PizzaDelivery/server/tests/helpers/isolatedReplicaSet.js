const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const mongoose = require('mongoose');

const REPLICA_SET_NAME = 'pizzaRushTestRS';
const TEST_DB_PREFIX = 'pizza_rush_test_';
const TEMP_DIR_PREFIX = 'pizza-rush-rs-test-';

function findLocalMongodExecutable() {
  if (process.env.MONGOD_PATH && fs.existsSync(process.env.MONGOD_PATH)) {
    return process.env.MONGOD_PATH;
  }

  const programFilesRoots = [
    path.join('C:', 'Program Files', 'MongoDB', 'Server'),
    path.join('C:', 'Program Files (x86)', 'MongoDB', 'Server'),
  ];

  for (const root of programFilesRoots) {
    if (!fs.existsSync(root)) continue;
    const versions = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse();

    for (const ver of versions) {
      const candidate = path.join(root, ver, 'bin', 'mongod.exe');
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }

  throw new Error(
    'Isolated test blocker: local mongod executable not found. Refusing to fall back to Atlas or system service.'
  );
}

function getFreeLocalPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = address && typeof address === 'object' ? address.port : null;
      srv.close((closeErr) => {
        if (closeErr) return reject(closeErr);
        if (!port || port === 27017) {
          return reject(new Error('Failed to allocate a non-default localhost port.'));
        }
        return resolve(port);
      });
    });
  });
}

function assertStrictLocalTestUri(uri, expectedPort, expectedDbName) {
  if (typeof uri !== 'string' || !uri.startsWith('mongodb://')) {
    throw new Error('Rejected non-local or SRV URI for isolated integration tests.');
  }
  if (uri.startsWith('mongodb+srv://')) {
    throw new Error('mongodb+srv:// Atlas connections are strictly forbidden in integration tests.');
  }

  const parsed = new URL(uri);
  if (parsed.hostname !== '127.0.0.1') {
    throw new Error(`Rejected non-localhost host "${parsed.hostname}". Only 127.0.0.1 is permitted.`);
  }
  const portNum = Number(parsed.port);
  if (!Number.isInteger(portNum) || portNum === 27017 || portNum !== expectedPort) {
    throw new Error(`Rejected unsafe MongoDB port "${parsed.port}".`);
  }
  const dbName = parsed.pathname.replace(/^\//, '');
  if (!dbName.startsWith(TEST_DB_PREFIX) || dbName !== expectedDbName || dbName === 'pizza_rush') {
    throw new Error(`Rejected unsafe database name "${dbName}".`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForTcpPort(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() >= deadline) {
          reject(new Error(`Timed out waiting for temporary mongod on 127.0.0.1:${port}.`));
        } else {
          setTimeout(attempt, 200);
        }
      });
    };
    attempt();
  });
}

async function startIsolatedReplicaSet(schemaMap, options = {}) {
  mongoose.set('autoCreate', false);
  mongoose.set('autoIndex', false);

  const mongodPath = findLocalMongodExecutable();
  const port = await getFreeLocalPort();
  const dbName = `${TEST_DB_PREFIX}${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const tempDbPath = fs.mkdtempSync(path.join(os.tmpdir(), TEMP_DIR_PREFIX));
  const ttlSleepSecs = options.ttlMonitorSleepSecs || 1;

  const mongodArgs = [
    '--replSet',
    REPLICA_SET_NAME,
    '--bind_ip',
    '127.0.0.1',
    '--port',
    String(port),
    '--dbpath',
    tempDbPath,
    '--setParameter',
    `ttlMonitorSleepSecs=${ttlSleepSecs}`,
  ];

  const mongodStderr = [];
  const mongodProcess = spawn(mongodPath, mongodArgs, {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  mongodProcess.stderr.on('data', (chunk) => {
    mongodStderr.push(chunk.toString());
  });

  const earlyExitPromise = new Promise((_, reject) => {
    mongodProcess.once('exit', (code) => {
      reject(
        new Error(
          `Temporary mongod exited early with code ${code}. ${mongodStderr.join('').slice(0, 400)}`
        )
      );
    });
  });

  await Promise.race([waitForTcpPort(port, 15000), earlyExitPromise]);

  const directUri = `mongodb://127.0.0.1:${port}/${dbName}?directConnection=true`;
  assertStrictLocalTestUri(directUri, port, dbName);

  const initConn = await mongoose
    .createConnection(directUri, {
      serverSelectionTimeoutMS: 10000,
      autoCreate: false,
      autoIndex: false,
    })
    .asPromise();

  try {
    await initConn.db.admin().command({
      replSetInitiate: {
        _id: REPLICA_SET_NAME,
        members: [{ _id: 0, host: `127.0.0.1:${port}` }],
      },
    });

    const deadline = Date.now() + 15000;
    let isPrimary = false;
    while (Date.now() < deadline) {
      const hello = await initConn.db.admin().command({ hello: 1 });
      if (hello.isWritablePrimary && hello.setName === REPLICA_SET_NAME) {
        isPrimary = true;
        break;
      }
      await sleep(250);
    }
    if (!isPrimary) {
      throw new Error('Temporary replica set failed to elect a writable primary within 15s.');
    }
  } finally {
    await initConn.close();
  }

  const rsUri = `mongodb://127.0.0.1:${port}/${dbName}?replicaSet=${REPLICA_SET_NAME}&directConnection=true`;
  assertStrictLocalTestUri(rsUri, port, dbName);

  const connection = await mongoose
    .createConnection(rsUri, {
      serverSelectionTimeoutMS: 10000,
      autoCreate: false,
      autoIndex: false,
    })
    .asPromise();

  const models = {};
  for (const [modelName, schema] of Object.entries(schemaMap)) {
    models[modelName] = connection.model(modelName, schema);
    await models[modelName].createCollection();
    await models[modelName].syncIndexes();
  }

  async function stop() {
    if (connection && connection.readyState !== 0) {
      try {
        await connection.close();
      } catch {
        // Continue to child process cleanup
      }
    }

    if (mongodProcess && mongodProcess.exitCode === null) {
      const exitPromise = new Promise((resolve) => mongodProcess.once('exit', resolve));
      mongodProcess.kill('SIGTERM');
      await Promise.race([exitPromise, sleep(4000)]);
      if (mongodProcess.exitCode === null) {
        mongodProcess.kill('SIGKILL');
        await Promise.race([exitPromise, sleep(3000)]);
      }
    }

    const resolvedTmp = path.resolve(os.tmpdir());
    const resolvedDir = path.resolve(tempDbPath);
    if (
      resolvedDir.startsWith(resolvedTmp) &&
      path.basename(resolvedDir).startsWith(TEMP_DIR_PREFIX) &&
      fs.existsSync(resolvedDir)
    ) {
      fs.rmSync(resolvedDir, { recursive: true, force: true });
    }
  }

  return {
    connection,
    models,
    port,
    dbName,
    replicaSetName: REPLICA_SET_NAME,
    stop,
  };
}

module.exports = {
  startIsolatedReplicaSet,
  assertStrictLocalTestUri,
  REPLICA_SET_NAME,
  TEST_DB_PREFIX,
  TEMP_DIR_PREFIX,
};
