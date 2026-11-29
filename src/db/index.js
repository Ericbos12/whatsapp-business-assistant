const { getEnv } = require('../config/env');
const { createPgPool } = require('./pool');
const { runMigrations } = require('./migrate');
const { PostgresStore } = require('./postgresStore');
const { MemoryStore } = require('./memoryStore');
const { logger } = require('../utils/logger');

async function createDatabase({ autoMigrate = true, modeOverride = null } = {}) {
  const env = getEnv();
  const mode = modeOverride || env.storageMode;

  if (mode === 'postgres' && env.databaseUrl) {
    const pool = createPgPool(env.databaseUrl);
    if (autoMigrate) {
      await runMigrations(pool);
    }
    logger.info('Connected to PostgreSQL storage');
    return new PostgresStore(pool);
  }

  logger.warn(
    { mode, hasDatabaseUrl: Boolean(env.databaseUrl) },
    'Using in-memory storage (configure STORAGE_MODE=postgres and DATABASE_URL for production)'
  );
  return new MemoryStore();
}

module.exports = {
  createDatabase,
  PostgresStore,
  MemoryStore
};
