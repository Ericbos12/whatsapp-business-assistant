const fs = require('fs');
const path = require('path');
const { logger } = require('../utils/logger');

const MIGRATIONS_DIR = path.resolve(__dirname, '../../migrations');

/**
 * Applies all unapplied SQL migrations in migrations/ inside individual transactions.
 */
async function runMigrations(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id SERIAL PRIMARY KEY,
      filename TEXT UNIQUE NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const appliedRes = await pool.query('SELECT filename FROM schema_migrations');
  const applied = new Set(appliedRes.rows.map((r) => r.filename));

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const newlyApplied = [];

  for (const filename of files) {
    if (applied.has(filename)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, filename), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [filename]);
      await client.query('COMMIT');
      newlyApplied.push(filename);
      logger.info({ filename }, 'Applied SQL migration');
    } catch (err) {
      await client.query('ROLLBACK');
      logger.error({ err, filename }, 'Failed SQL migration');
      throw err;
    } finally {
      client.release();
    }
  }

  return newlyApplied;
}

module.exports = {
  runMigrations,
  MIGRATIONS_DIR
};
