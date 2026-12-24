const express = require('express');
const cors = require('cors');
const { pingDatabase } = require('./config/db');
const { loadAuthConfig } = require('./config/auth');
const { loadEmailConfig } = require('./config/email');
const UserDefaultModel = require('./models/User');
const AuthTokenDefaultModel = require('./models/AuthToken');
const { createEmailService } = require('./services/emailService');
const { createBoundedEmailDispatcher } = require('./utils/emailDispatcher');
const { createAuthService } = require('./services/authService');
const { createAuthController } = require('./controllers/authController');
const { createAuthMiddleware } = require('./middleware/authMiddleware');
const { createAuthRateLimiters } = require('./middleware/rateLimiter');
const { rejectNoSqlInjection } = require('./middleware/validateRequest');
const { createAuthRouter } = require('./routes/authRoutes');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

const ALLOWED_ORIGINS = ['http://localhost:5173'];

function createApp(options = {}) {
  const app = express();
  const authConfig = options.authConfig || loadAuthConfig();
  const emailConfig = options.emailConfig || loadEmailConfig();
  const UserModel = (options.models && options.models.User) || UserDefaultModel;
  const AuthTokenModel = (options.models && options.models.AuthToken) || AuthTokenDefaultModel;
  const pingDb = options.pingDb || pingDatabase;

  app.disable('x-powered-by');
  app.use(
    cors({
      origin: ALLOWED_ORIGINS,
      credentials: true,
    })
  );
  app.use(express.json({ limit: options.jsonBodyLimit || '16kb' }));
  app.use(rejectNoSqlInjection);

  app.get('/', (_req, res) => {
    res.status(200).json({
      success: true,
      project: 'PIZZA RUSH',
      version: '1.0.0',
      message: 'PIZZA RUSH API is running!',
    });
  });

  app.get('/api/health', (_req, res) => {
    res.status(200).json({
      success: true,
      status: 'OK',
      service: 'PIZZA RUSH API',
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/ready', async (_req, res) => {
    const pingResult = await pingDb();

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

  const emailService =
    options.emailService ||
    createEmailService({
      emailConfig,
      transport: options.emailTransport || null,
    });

  const emailDispatcher = options.emailDispatcher || createBoundedEmailDispatcher();

  const authService = createAuthService({
    UserModel,
    AuthTokenModel,
    authConfig,
    emailConfig,
    emailService,
    emailDispatcher,
    passwordResetMaxPerHour: options.passwordResetMaxPerHour,
    testHooks: options.testHooks || null,
  });
  const authController = createAuthController({ authService });
  const authMiddleware = createAuthMiddleware({ UserModel, authConfig });
  const rateLimiters = createAuthRateLimiters(options.rateLimitConfig);
  const authRouter = createAuthRouter({ authController, authMiddleware, rateLimiters });

  app.use('/api/auth', authRouter);

  if (typeof options.mountExtraRoutes === 'function') {
    options.mountExtraRoutes(app, { authMiddleware });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = {
  createApp,
  ALLOWED_ORIGINS,
};
