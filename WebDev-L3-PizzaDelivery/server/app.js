const express = require('express');
const cors = require('cors');
const { pingDatabase } = require('./config/db');
const { loadAuthConfig } = require('./config/auth');
const { loadEmailConfig } = require('./config/email');
const UserDefaultModel = require('./models/User');
const AuthTokenDefaultModel = require('./models/AuthToken');
const AuthSessionDefaultModel = require('./models/AuthSession');
const PizzaDefaultModel = require('./models/Pizza');
const IngredientDefaultModel = require('./models/Ingredient');
const StockMovementDefaultModel = require('./models/StockMovement');
const { createEmailService } = require('./services/emailService');
const { createBoundedEmailDispatcher } = require('./utils/emailDispatcher');
const { createAuthService } = require('./services/authService');
const { createAuthController } = require('./controllers/authController');
const { createAuthMiddleware } = require('./middleware/authMiddleware');
const { createAuthRateLimiters } = require('./middleware/rateLimiter');
const { createCsrfProtection } = require('./middleware/csrfProtection');
const { rejectNoSqlInjection } = require('./middleware/validateRequest');
const { createAuthRouter } = require('./routes/authRoutes');
const { createCatalogService } = require('./services/catalogService');
const { createCatalogController } = require('./controllers/catalogController');
const { createCatalogRouter } = require('./routes/catalogRoutes');
const { createBuilderService } = require('./services/builderService');
const { createBuilderController } = require('./controllers/builderController');
const { createBuilderRouter } = require('./routes/builderRoutes');
const { createAdminCatalogService } = require('./services/adminCatalogService');
const { createInventoryService } = require('./services/inventoryService');
const { createAdminCatalogController } = require('./controllers/adminCatalogController');
const { createInventoryController } = require('./controllers/inventoryController');
const { createAdminCatalogRouter } = require('./routes/adminCatalogRoutes');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

const DEFAULT_ALLOWED_ORIGINS = ['http://localhost:5173'];

function createApp(options = {}) {
  const app = express();
  const authConfig = options.authConfig || loadAuthConfig();
  const emailConfig = options.emailConfig || loadEmailConfig();
  const UserModel = (options.models && options.models.User) || UserDefaultModel;
  const AuthTokenModel = (options.models && options.models.AuthToken) || AuthTokenDefaultModel;
  const AuthSessionModel =
    (options.models && options.models.AuthSession) || AuthSessionDefaultModel;
  const PizzaModel = (options.models && options.models.Pizza) || PizzaDefaultModel;
  const IngredientModel = (options.models && options.models.Ingredient) || IngredientDefaultModel;
  const StockMovementModel =
    (options.models && options.models.StockMovement) || StockMovementDefaultModel;
  const pingDb = options.pingDb || pingDatabase;
  const allowedOrigins =
    (authConfig && Array.isArray(authConfig.corsAllowedOrigins) && authConfig.corsAllowedOrigins.length > 0
      ? [...authConfig.corsAllowedOrigins]
      : DEFAULT_ALLOWED_ORIGINS);

  app.disable('x-powered-by');
  app.use(
    cors({
      origin: allowedOrigins,
      credentials: true,
      allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Protection'],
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
      const databaseInfo = {
        status: pingResult.status,
        ping: 'ok',
        latencyMs: pingResult.latencyMs,
      };
      if (pingResult.databaseName) databaseInfo.name = pingResult.databaseName;
      if (pingResult.mode) databaseInfo.mode = pingResult.mode;
      if (pingResult.clusterHost) databaseInfo.clusterHost = pingResult.clusterHost;

      return res.status(200).json({
        success: true,
        status: 'READY',
        service: 'PIZZA RUSH API',
        database: databaseInfo,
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
    AuthSessionModel,
    authConfig,
    emailConfig,
    emailService,
    emailDispatcher,
    passwordResetMaxPerHour: options.passwordResetMaxPerHour,
    testHooks: options.testHooks || null,
  });
  const authController = createAuthController({ authService, authConfig });
  const authMiddleware = createAuthMiddleware({ UserModel, AuthSessionModel, authConfig });
  const rateLimiters = createAuthRateLimiters(options.rateLimitConfig);
  const csrfProtection = createCsrfProtection(allowedOrigins);
  const authRouter = createAuthRouter({
    authController,
    authMiddleware,
    rateLimiters,
    csrfProtection,
  });

  const catalogService = createCatalogService({
    PizzaModel,
    IngredientModel,
  });
  const catalogController = createCatalogController({ catalogService });
  const catalogRouter = createCatalogRouter({
    catalogController,
    catalogReadLimiter: rateLimiters.catalogReadLimiter,
  });

  const builderService = createBuilderService({
    IngredientModel,
  });
  const builderController = createBuilderController({ builderService });
  const builderRouter = createBuilderRouter({
    builderController,
    builderQuoteLimiter: rateLimiters.builderQuoteLimiter,
  });

  const adminCatalogService = createAdminCatalogService({
    PizzaModel,
    IngredientModel,
  });
  const inventoryService = createInventoryService({
    IngredientModel,
    StockMovementModel,
    UserModel,
    testHooks: options.testHooks || null,
  });
  const adminCatalogController = createAdminCatalogController({ adminCatalogService });
  const inventoryController = createInventoryController({ inventoryService });
  const adminCatalogRouter = createAdminCatalogRouter({
    adminCatalogController,
    inventoryController,
    authMiddleware,
    csrfProtection,
    rateLimiters,
  });

  app.use('/api/auth', authRouter);
  app.use('/api/builder', builderRouter);
  app.use('/api/admin', adminCatalogRouter);
  app.use('/api', catalogRouter);

  if (typeof options.mountExtraRoutes === 'function') {
    options.mountExtraRoutes(app, { authMiddleware });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = {
  createApp,
  ALLOWED_ORIGINS: DEFAULT_ALLOWED_ORIGINS,
};
