const { Pool } = require('pg');
const { getEnv } = require('../config/env');
const { logger } = require('../utils/logger');

function shouldUseSsl(connectionString) {
  if (!connectionString) return false;
  if (/sslmode=(require|verify-ca|verify-full)/i.test(connectionString)) return true;
  if (/neon\.tech|supabase\.co|render\.com|railway\.app|amazonaws\.com/i.test(connectionString)) {
    return true;
  }
  return false;
}

function createPgPool(overrideUrl) {
  const env = getEnv();
  const connectionString = overrideUrl || env.databaseUrl;
  if (!connectionString) {
    throw new Error('DATABASE_URL is required when STORAGE_MODE=postgres');
  }

  const pool = new Pool({
    connectionString,
    max: env.pgPoolMax,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    ssl: shouldUseSsl(connectionString) ? { rejectUnauthorized: false } : false
  });

  pool.on('error', (err) => {
    logger.error({ err }, 'Unexpected PostgreSQL pool error');
  });

  return pool;
}

module.exports = {
  createPgPool,
  shouldUseSsl
};
