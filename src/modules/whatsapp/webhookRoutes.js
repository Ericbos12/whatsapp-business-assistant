const express = require('express');
const { getEnv } = require('../../config/env');
const { logger } = require('../../utils/logger');
const { webhookSignatureMiddleware } = require('../../middleware/webhookSignature');
const { createWebhookRateLimiter } = require('../../middleware/rateLimiter');
const { parseWebhookPayload } = require('./messageParser');

function createWebhookRouter({ messageProcessor }) {
  const router = express.Router();
  const webhookLimiter = createWebhookRateLimiter();

  // Official Meta WhatsApp Cloud API webhook verification handshake
  router.get('/', (req, res) => {
    const env = getEnv();
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === env.whatsappVerifyToken) {
      logger.info('Meta WhatsApp webhook verified');
      return res.status(200).type('text/plain').send(String(challenge || ''));
    }

    logger.warn({ mode }, 'Meta WhatsApp webhook verification rejected');
    return res.status(403).type('text/plain').send('Verification failed');
  });

  // Official Meta WhatsApp Cloud API incoming events
  router.post('/', webhookLimiter, webhookSignatureMiddleware, async (req, res, next) => {
    try {
      const payload = req.body;
      if (!payload || typeof payload !== 'object') {
        return res.status(400).json({ error: 'Invalid webhook payload' });
      }

      const { messages, statuses } = parseWebhookPayload(payload);

      // Process statuses and incoming messages.
      // In test mode (or when ?sync=true), await completion so integration tests can assert results deterministically.
      const runWork = async () => {
        if (statuses.length > 0) {
          await messageProcessor.processStatusUpdates(statuses);
        }
        const results = [];
        for (const msg of messages) {
          const result = await messageProcessor.processIncomingMessage(msg);
          results.push(result);
        }
        return results;
      };

      const env = getEnv();
      if (env.nodeEnv === 'test' || req.query.sync === 'true') {
        const results = await runWork();
        return res.status(200).json({ status: 'EVENT_RECEIVED', processed: results.length, results });
      }

      // Acknowledge Meta immediately in production so retries do not pile up
      res.status(200).type('text/plain').send('EVENT_RECEIVED');

      setImmediate(() => {
        runWork().catch((err) => {
          logger.error({ err: err.message }, 'Async webhook processing error');
        });
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createWebhookRouter };
