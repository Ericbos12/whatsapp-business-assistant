const crypto = require('crypto');
const { getEnv } = require('../config/env');
const { logger } = require('../utils/logger');

/**
 * Computes Meta's expected X-Hub-Signature-256 value for a raw Buffer or string body.
 */
function computeWebhookSignature(rawBody, appSecret) {
  const hmac = crypto.createHmac('sha256', appSecret);
  hmac.update(Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''), 'utf8'));
  return `sha256=${hmac.digest('hex')}`;
}

/**
 * Timing-safe verification of Meta's X-Hub-Signature-256 webhook header.
 */
function verifyWebhookSignature(rawBody, signatureHeader, appSecret) {
  if (!signatureHeader || !appSecret) return false;
  const expected = computeWebhookSignature(rawBody, appSecret);
  const a = Buffer.from(String(signatureHeader), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function webhookSignatureMiddleware(req, res, next) {
  const env = getEnv();

  // Only enforce signature verification when enabled
  if (!env.whatsappVerifySignature) {
    return next();
  }

  // If app secret is not configured in dev, warn and fail closed in production
  if (!env.whatsappAppSecret) {
    if (env.nodeEnv === 'production') {
      logger.error('WHATSAPP_APP_SECRET is missing in production; rejecting webhook');
      return res.status(500).json({ error: 'Webhook signature configuration error' });
    }
    logger.warn('WHATSAPP_APP_SECRET not set; skipping signature check in non-production mode');
    return next();
  }

  const signature = req.get('x-hub-signature-256') || '';
  const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}), 'utf8');

  if (!verifyWebhookSignature(rawBody, signature, env.whatsappAppSecret)) {
    logger.warn({ ip: req.ip }, 'Invalid WhatsApp webhook signature rejected');
    return res.status(401).json({ error: 'Invalid webhook signature' });
  }

  return next();
}

module.exports = {
  computeWebhookSignature,
  verifyWebhookSignature,
  webhookSignatureMiddleware
};
