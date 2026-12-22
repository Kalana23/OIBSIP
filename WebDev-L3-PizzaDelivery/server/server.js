const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const { connectDB, disconnectDB, pingDatabase } = require('./config/db');

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;
const ALLOWED_ORIGINS = ['http://localhost:5173'];

app.use(
  cors({
    origin: ALLOWED_ORIGINS,
    credentials: true,
  })
);
app.use(express.json());

app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    project: 'PIZZA RUSH',
    version: '1.0.0',
    message: 'PIZZA RUSH API is running!',
  });
});

app.get('/api/health', (req, res) => {
  res.status(200).json({
    success: true,
    status: 'OK',
    service: 'PIZZA RUSH API',
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/ready', async (req, res) => {
  const pingResult = await pingDatabase();

  if (pingResult.ok) {
    return res.status(200).json({
      success: true,
      status: 'READY',
      service: 'PIZZA RUSH API',
      database: {
        status: pingResult.status,
        ping: 'ok',
        latencyMs: pingResult.latencyMs,
      },
      timestamp: new Date().toISOString(),
    });
  }

  return res.status(503).json({
    success: false,
    status: 'NOT_READY',
    service: 'PIZZA RUSH API',
    database: {
      status: pingResult.status,
      ping: 'unavailable',
    },
    timestamp: new Date().toISOString(),
  });
});

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
});

app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      success: false,
      message: 'Invalid JSON payload.',
    });
  }

  const statusCode = err.status || 500;
  return res.status(statusCode).json({
    success: false,
    message: statusCode === 500 ? 'Internal server error.' : err.message,
  });
});

let server;

async function startServer() {
  await connectDB();

  server = app.listen(PORT, () => {
    console.log(`PIZZA RUSH server running on http://localhost:${PORT}`);
  });

  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use.`);
    } else {
      console.error('Server error:', error.message);
    }
    process.exit(1);
  });
}

async function shutdown(signal) {
  console.log(`[SERVER] Received ${signal}. Shutting down gracefully...`);
  try {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await disconnectDB();
    process.exit(0);
  } catch (error) {
    console.error('[SERVER] Error during shutdown:', error.message);
    process.exit(1);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

startServer();
