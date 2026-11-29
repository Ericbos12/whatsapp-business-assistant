const crypto = require('crypto');
const { getEnv } = require('../config/env');

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Authenticates Admin API requests using either:
 *  - X-Admin-Key header (or Authorization: Bearer <ADMIN_API_KEY>)
 *  - HTTP Basic Auth matching ADMIN_USERNAME / ADMIN_PASSWORD
 */
function adminAuthMiddleware(req, res, next) {
  const env = getEnv();

  const hasApiKey = Boolean(env.adminApiKey);
  const hasBasicCreds = Boolean(env.adminUsername && env.adminPassword);

  if (!hasApiKey && !hasBasicCreds) {
    if (env.nodeEnv === 'production') {
      return res.status(503).json({
        error: 'Admin authentication is not configured. Set ADMIN_API_KEY or ADMIN_PASSWORD.'
      });
    }
    return next();
  }

  // 1. Check X-Admin-Key or Bearer token
  const headerKey = req.get('x-admin-key') || '';
  const authHeader = req.get('authorization') || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (hasApiKey && (safeEqual(headerKey, env.adminApiKey) || safeEqual(bearerToken, env.adminApiKey))) {
    return next();
  }

  // 2. Check Basic Auth
  if (hasBasicCreds && authHeader.startsWith('Basic ')) {
    const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    if (sep > -1) {
      const user = decoded.slice(0, sep);
      const pass = decoded.slice(sep + 1);
      if (safeEqual(user, env.adminUsername) && safeEqual(pass, env.adminPassword)) {
        return next();
      }
    }
  }

  return res.status(401).json({ error: 'Unauthorized admin request' });
}

module.exports = { adminAuthMiddleware };
