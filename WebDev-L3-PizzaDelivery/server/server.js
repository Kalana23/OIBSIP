const dotenv = require('dotenv');
const { connectDB, disconnectDB } = require('./config/db');
const { createApp } = require('./app');

dotenv.config();

const PORT = process.env.PORT || 5000;
const app = createApp();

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
