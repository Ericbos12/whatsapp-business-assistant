const pino = require('pino');
const { getEnv } = require('../config/env');

const env = getEnv();

const logger = pino({
  level: env.nodeEnv === 'test' ? 'silent' : env.logLevel,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers["x-admin-key"]',
      'accessToken',
      'apiKey',
      'password',
      'smtpPass'
    ],
    censor: '[REDACTED]'
  },
  base: { service: 'whatsapp-business-assistant' }
});

module.exports = { logger };
