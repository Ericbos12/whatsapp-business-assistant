const crypto = require('crypto');
const { getEnv } = require('../config/env');
const { logger } = require('../utils/logger');

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Authenticates Admin API requests using either:
 *  - Master X-Admin-Key / Bearer token matching ADMIN_API_KEY (full access to all client bots)
 *  - Master HTTP Basic Auth matching ADMIN_USERNAME / ADMIN_PASSWORD (full access)
 *  - Scoped Client Bot X-Admin-Key / Bearer token matching tenants.admin_api_key (locked to that single bot)
 */
function createAdminAuthMiddleware({ db = null } = {}) {
  return async function adminAuthMiddleware(req, res, next) {
    try {
      const env = getEnv();

      const hasApiKey = Boolean(env.adminApiKey);
      const hasBasicCreds = Boolean(env.adminUsername && env.adminPassword);

      const headerKey = (req.get('x-admin-key') || '').trim();
      const authHeader = req.get('authorization') || '';
      const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const suppliedKey = headerKey || bearerToken;

      // 1. Check Master API Key
      if (hasApiKey && suppliedKey && safeEqual(suppliedKey, env.adminApiKey)) {
        req.adminAuth = { role: 'master', tenantId: null };
        return next();
      }

      // 2. Check Master Basic Auth
      if (hasBasicCreds && authHeader.startsWith('Basic ')) {
        const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
        const sep = decoded.indexOf(':');
        if (sep > -1) {
          const user = decoded.slice(0, sep);
          const pass = decoded.slice(sep + 1);
          if (safeEqual(user, env.adminUsername) && safeEqual(pass, env.adminPassword)) {
            req.adminAuth = { role: 'master', tenantId: null };
            return next();
          }
        }
      }

      // 3. Check Scoped Client Bot API Key
      if (suppliedKey && db && typeof db.getTenantByAdminKey === 'function') {
        const tenant = await db.getTenantByAdminKey(suppliedKey);
        if (tenant) {
          req.adminAuth = { role: 'tenant', tenantId: tenant.id, tenant };
          return next();
        }
      }

      // 4. Local development bypass when no master credentials are configured at all
      if (!hasApiKey && !hasBasicCreds) {
        if (env.nodeEnv === 'production') {
          return res.status(503).json({
            error: 'Admin authentication is not configured. Set ADMIN_API_KEY or ADMIN_PASSWORD.'
          });
        }
        req.adminAuth = { role: 'master', tenantId: null };
        return next();
      }

      logger.warn({ ip: req.ip, path: req.originalUrl }, 'Unauthorized admin API request blocked');
      return res.status(401).json({ error: 'Unauthorized admin request' });
    } catch (err) {
      return next(err);
    }
  };
}

const adminAuthMiddleware = createAdminAuthMiddleware();

module.exports = { adminAuthMiddleware, createAdminAuthMiddleware };
