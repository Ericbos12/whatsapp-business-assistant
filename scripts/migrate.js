const { createPgPool } = require('../src/db/pool');
const { runMigrations } = require('../src/db/migrate');

async function main() {
  const pool = createPgPool();
  try {
    const applied = await runMigrations(pool);
    if (applied.length === 0) {
      console.log('Database is already up to date.');
    } else {
      console.log(`Applied migrations: ${applied.join(', ')}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err.message);
  process.exit(1);
});
