const { getEnv } = require('./config/env');
const { createDatabase } = require('./db');
const { createApp } = require('./app');
const { WhatsAppClient } = require('./modules/whatsapp/whatsappClient');
const { BaileysSessionManager } = require('./modules/whatsapp/baileysManager');
const { logger } = require('./utils/logger');

async function start() {
  const env = getEnv();
  const db = await createDatabase({ autoMigrate: true });

  const isBaileys = env.whatsappProvider === 'baileys';
  const whatsappClient = isBaileys ? null : new WhatsAppClient();
  const whatsappManager = new BaileysSessionManager({
    db,
    defaultClient: isBaileys ? null : whatsappClient,
    autoStartSockets: isBaileys
  });

  const { app, services } = createApp({ db, whatsappClient, whatsappManager });

  const server = app.listen(env.port, () => {
    logger.info(
      {
        port: env.port,
        storageMode: db.mode,
        whatsappProvider: env.whatsappProvider,
        aiProvider: env.aiProvider,
        multiTenant: true
      },
      'Multi-Tenant WhatsApp Business Assistant server started'
    );
    console.log('==============================================================');
    console.log('AI-Powered Multi-Tenant WhatsApp Business Assistant');
    console.log(`Server:    http://localhost:${env.port}`);
    console.log(`Health:    http://localhost:${env.port}/health`);
    console.log(`Admin UI:  http://localhost:${env.port}/admin`);
    console.log(`WhatsApp:  ${env.whatsappProvider.toUpperCase()} (Multi-Client Sessions)`);
    console.log(`Storage:   ${db.mode.toUpperCase()} | AI Provider: ${env.aiProvider.toUpperCase()}`);
    console.log('==============================================================');
  });

  await services.whatsappManager.startAll();
  if (!isBaileys && !whatsappClient.isConfigured()) {
    console.log(
      'Cloud API mode active, but WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID are not set yet in .env (per-tenant Meta credentials can still be configured in Admin Portal).'
    );
  }

  // Periodic data retention cleanup (runs once every 24h)
  const retentionInterval = setInterval(() => {
    db.purgeExpiredData(env.dataRetentionDays)
      .then((res) => logger.info({ res }, 'Scheduled data retention cleanup completed'))
      .catch((err) => logger.error({ err: err.message }, 'Scheduled retention cleanup failed'));
  }, 24 * 60 * 60 * 1000);
  retentionInterval.unref();

  const shutdown = async (signal) => {
    logger.info({ signal }, 'Shutting down gracefully');
    clearInterval(retentionInterval);
    if (isBaileys) {
      await services.whatsappManager.stopAll();
    }
    server.close(async () => {
      await db.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

if (require.main === module) {
  start().catch((err) => {
    logger.fatal({ err: err.message, stack: err.stack }, 'Fatal startup failure');
    process.exit(1);
  });
}

module.exports = { start };
