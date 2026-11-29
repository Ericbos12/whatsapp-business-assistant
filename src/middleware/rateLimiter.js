const rateLimit = require('express-rate-limit');
const { getEnv } = require('../config/env');

function createGeneralRateLimiter() {
  const env = getEnv();
  return rateLimit({
    windowMs: env.rateLimitWindowMs,
    max: env.rateLimitMaxRequests,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests, please try again shortly.' }
  });
}

function createWebhookRateLimiter() {
  const env = getEnv();
  return rateLimit({
    windowMs: env.rateLimitWindowMs,
    max: env.webhookRateLimitMax,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Webhook rate limit exceeded.' }
  });
}

module.exports = {
  createGeneralRateLimiter,
  createWebhookRateLimiter
};
