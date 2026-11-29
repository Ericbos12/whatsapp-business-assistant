const path = require('path');
const express = require('express');
const helmet = require('helmet');
const { getEnv } = require('./config/env');
const { createGeneralRateLimiter } = require('./middleware/rateLimiter');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const { WhatsAppClient } = require('./modules/whatsapp/whatsappClient');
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
  aiService = new AIService(),
  notificationService = null,
  mediaService = null
} = {}) {
  if (!db) {
    throw new Error('createApp requires a database store instance');
  }

  const resolvedMedia = mediaService || new MediaService({ whatsappClient });
  const resolvedNotification = notificationService || new NotificationService({ whatsappClient });
  const handoverService = new HandoverService({ db, notificationService: resolvedNotification });
  const messageProcessor = new MessageProcessor({
    db,
    aiService,
    handoverService,
    whatsappClient,
    mediaService: resolvedMedia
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
      const stats = await db.getDashboardStats();
      res.json({
        status: 'ok',
        service: 'whatsapp-business-assistant',
        storageMode: db.mode,
        aiProvider: env.aiProvider,
        whatsappConfigured: whatsappClient.isConfigured(),
        stats
      });
    } catch (err) {
      next(err);
    }
  });

  // Official Meta WhatsApp Cloud API webhook routes
  app.use('/webhook', createWebhookRouter({ messageProcessor }));

  // Authenticated Admin REST API (rate limited)
  app.use('/api/admin', createGeneralRateLimiter(), createAdminRouter({ db, whatsappClient }));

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
      aiService,
      notificationService: resolvedNotification,
      handoverService,
      mediaService: resolvedMedia,
      messageProcessor
    }
  };
}

module.exports = { createApp };
