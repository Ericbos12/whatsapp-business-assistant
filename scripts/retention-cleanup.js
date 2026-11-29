const { getEnv } = require('../src/config/env');
const { createDatabase } = require('../src/db');

async function main() {
  const env = getEnv();
  const db = await createDatabase();
  try {
    const result = await db.purgeExpiredData(env.dataRetentionDays);
    console.log(
      `Retention cleanup complete (${env.dataRetentionDays} days):`,
      JSON.stringify(result)
    );
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('Retention cleanup failed:', err.message);
  process.exit(1);
});
