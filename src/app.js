const path = require('path');
const express = require('express');
const helmet = require('helmet');
const { getEnv } = require('./config/env');
const { createGeneralRateLimiter } = require('./middleware/rateLimiter');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const { WhatsAppClient } = require('./modules/whatsapp/whatsappClient');
const { BaileysSessionManager } = require('./modules/whatsapp/baileysManager');
const { MediaService } = require('./modules/whatsapp/mediaService');
const { AIService } = require('./modules/ai/aiService');
const { NotificationService } = require('./modules/notification/notificationService');
const { HandoverService } = require('./modules/handover/handoverService');
const { MessageProcessor } = require('./modules/conversation/messageProcessor');
const { createWebhookRouter } = require('./modules/whatsapp/webhookRoutes');
const { createAdminRouter } = require('./modules/admin/adminRoutes');

/**
 * Composes the Express application and all domain services with dependency injection
 * so both production and automated tests run through the exact same HTTP stack.
 */
function createApp({
  db,
  whatsappClient = new WhatsAppClient(),
  whatsappManager = null,
  aiService = new AIService(),
  notificationService = null,
  mediaService = null
} = {}) {
  if (!db) {
    throw new Error('createApp requires a database store instance');
  }

  const resolvedManager =
    whatsappManager ||
    new BaileysSessionManager({
      db,
      defaultClient: whatsappClient,
      autoStartSockets: false
    });

  const resolvedMedia = mediaService || new MediaService({ whatsappClient });
  const resolvedNotification =
    notificationService ||
    new NotificationService({
      whatsappClient,
      whatsappManager: resolvedManager
    });
  const handoverService = new HandoverService({ db, notificationService: resolvedNotification });
  const messageProcessor = new MessageProcessor({
    db,
    aiService,
    handoverService,
    whatsappClient,
    whatsappManager: resolvedManager,
    mediaService: resolvedMedia
  });

  resolvedManager.setHandlers({
    onIncomingMessage: async (incoming) => {
      await messageProcessor.processIncomingMessage(incoming);
    },
    onOwnerMessage: async (ownerMsg) => {
      await messageProcessor.processOwnerMessage(ownerMsg);
    }
  });

  const app = express();
  app.set('trust proxy', 1);

  // Security headers (allowing inline admin styles/scripts served from same origin)
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:']
        }
      }
    })
  );

  // Capture raw request buffer for X-Hub-Signature-256 verification on /webhook
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      }
    })
  );

  // Health endpoint
  app.get(['/', '/health'], async (_req, res, next) => {
    try {
      const env = getEnv();
      await db.ping();
      const [stats, tenants] = await Promise.all([
        db.getDashboardStats(null),
        typeof db.listTenants === 'function' ? db.listTenants() : Promise.resolve([])
      ]);
      const statuses = resolvedManager.getAllStatuses();
      const connectedBots = Object.values(statuses).filter((s) => s.connected).length;
      res.json({
        status: 'ok',
        service: 'whatsapp-business-assistant',
        multiTenant: true,
        storageMode: db.mode,
        aiProvider: env.aiProvider,
        whatsappConfigured: resolvedManager.isConfigured('default'),
        totalTenants: tenants.length || 1,
        connectedBots,
        stats
      });
    } catch (err) {
      next(err);
    }
  });

  // Official Meta WhatsApp Cloud API webhook routes (routes to default tenant)
  app.use('/webhook', createWebhookRouter({ messageProcessor }));

  // Authenticated Admin REST API (rate limited; supports Master Admin + Scoped Client Bot keys)
  app.use(
    '/api/admin',
    createGeneralRateLimiter(),
    createAdminRouter({ db, whatsappClient, whatsappManager: resolvedManager })
  );

  // Serve Admin Web Dashboard static files
  const adminPublicDir = path.resolve(__dirname, 'public/admin');
  app.use('/admin', express.static(adminPublicDir));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return {
    app,
    services: {
      db,
      whatsappClient,
      whatsappManager: resolvedManager,
      aiService,
      notificationService: resolvedNotification,
      handoverService,
      mediaService: resolvedMedia,
      messageProcessor
    }
  };
}

module.exports = { createApp };
