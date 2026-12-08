const path = require('path');
const express = require('express');
const helmet = require('helmet');
const { getEnv } = require('./config/env');
const { createGeneralRateLimiter, createAuthFailureRateLimiter } = require('./middleware/rateLimiter');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const { WhatsAppClient } = require('./modules/whatsapp/whatsappClient');
const { BaileysSessionManager } = require('./modules/whatsapp/baileysManager');
const { MediaService } = require('./modules/whatsapp/mediaService');
const { AIService } = require('./modules/ai/aiService');
const { NotificationService } = require('./modules/notification/notificationService');
const { HandoverService } = require('./modules/handover/handoverService');
const { MessageProcessor } = require('./modules/conversation/messageProcessor');
const { createWebhookRouter } = require('./modules/whatsapp/webhookRoutes');
const { PaymentService } = require('./modules/payments/paymentService');
const { createPaymentRouter } = require('./modules/payments/paymentRoutes');
const { OrderService } = require('./modules/orders/orderService');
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
  mediaService = null,
  paymentService = null,
  orderService = null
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
  const resolvedPayment =
    paymentService ||
    new PaymentService({
      db,
      whatsappClient,
      whatsappManager: resolvedManager,
      notificationService: resolvedNotification
    });
  const resolvedOrder =
    orderService ||
    new OrderService({
      db,
      paymentService: resolvedPayment,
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
    mediaService: resolvedMedia,
    orderService: resolvedOrder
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
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Prevent search engine indexing of the server & admin portal
  app.use((_req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    next();
  });

  // Security headers (allowing inline admin styles/scripts served from same origin)
  app.use(
    helmet({
      referrerPolicy: { policy: 'no-referrer' },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          frameAncestors: ["'none'"]
        }
      }
    })
  );

  // Disallow all web crawlers
  app.get('/robots.txt', (_req, res) => {
    res.type('text/plain').send('User-agent: *\nDisallow: /\n');
  });

  // Capture raw request buffer for X-Hub-Signature-256 verification on /webhook
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      }
    })
  );

  // Minimal unauthenticated health endpoint (exposes no internal counts, tenants, or config)
  app.get(['/', '/health'], async (_req, res, next) => {
    try {
      await db.ping();
      res.setHeader('Cache-Control', 'no-store');
      res.json({ status: 'ok' });
    } catch (err) {
      next(err);
    }
  });

  // Official Meta WhatsApp Cloud API webhook routes (multi-tenant routing by phone_number_id)
  app.use('/webhook', createWebhookRouter({ db, messageProcessor }));

  // Paystack payment webhooks & checkout callback landing page
  app.use('/', createPaymentRouter({ paymentService: resolvedPayment }));

  // Authenticated Admin REST API (general rate limit + brute-force auth lock + no-store caching)
  app.use(
    '/api/admin',
    (_req, res, next) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
      next();
    },
    createGeneralRateLimiter(),
    createAuthFailureRateLimiter(),
    createAdminRouter({
      db,
      whatsappClient,
      whatsappManager: resolvedManager,
      orderService: resolvedOrder,
      paymentService: resolvedPayment
    })
  );

  // Serve uploaded JPEG/PNG bot media by unguessable UUID (strictly validated image bytes only)
  app.get('/media/:id', createGeneralRateLimiter(), async (req, res, next) => {
    try {
      const mediaId = String(req.params.id || '').trim();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(mediaId)) {
        return res.status(404).json({ error: 'Media not found' });
      }
      const item = typeof db.getMediaById === 'function' ? await db.getMediaById(mediaId) : null;
      if (!item || !item.data_base64 || !['image/jpeg', 'image/png'].includes(item.mime_type)) {
        return res.status(404).json({ error: 'Media not found' });
      }
      const buf = Buffer.from(item.data_base64, 'base64');
      res.setHeader('Content-Type', item.mime_type);
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.send(buf);
    } catch (err) {
      return next(err);
    }
  });

  // Serve ONLY the Admin Web Dashboard static assets (explicitly deny dotfiles & indexing)
  const adminPublicDir = path.resolve(__dirname, 'public/admin');
  app.use(
    '/admin',
    (_req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      next();
    },
    express.static(adminPublicDir, { dotfiles: 'deny', index: 'index.html' })
  );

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
      paymentService: resolvedPayment,
      orderService: resolvedOrder,
      messageProcessor
    }
  };
}

module.exports = { createApp };
