const { getEnv } = require('./config/env');
const { createDatabase } = require('./db');
const { createApp } = require('./app');
const { WhatsAppClient } = require('./modules/whatsapp/whatsappClient');
const { BaileysWhatsAppClient } = require('./modules/whatsapp/baileysClient');
const { logger } = require('./utils/logger');

async function start() {
  const env = getEnv();
  const db = await createDatabase({ autoMigrate: true });

  const isBaileys = env.whatsappProvider === 'baileys';
  const whatsappClient = isBaileys ? new BaileysWhatsAppClient({ db }) : new WhatsAppClient();

  const { app, services } = createApp({ db, whatsappClient });

  const server = app.listen(env.port, () => {
    logger.info(
      {
        port: env.port,
        storageMode: db.mode,
        whatsappProvider: env.whatsappProvider,
        aiProvider: env.aiProvider
      },
      'WhatsApp Business Assistant server started'
    );
    console.log('==============================================================');
    console.log('AI-Powered WhatsApp Business Assistant');
    console.log(`Server:    http://localhost:${env.port}`);
    console.log(`Health:    http://localhost:${env.port}/health`);
    console.log(`Admin UI:  http://localhost:${env.port}/admin`);
    console.log(`WhatsApp:  ${env.whatsappProvider.toUpperCase()}`);
    console.log(`Storage:   ${db.mode.toUpperCase()} | AI Provider: ${env.aiProvider.toUpperCase()}`);
    console.log('==============================================================');
  });

  if (isBaileys) {
    await whatsappClient.start(
      async (incoming) => {
        await services.messageProcessor.processIncomingMessage(incoming);
      },
      {
        onOwnerMessage: async (ownerMsg) => {
          await services.messageProcessor.processOwnerMessage(ownerMsg);
        }
      }
    );
  } else if (!whatsappClient.isConfigured()) {
    console.log(
      'Cloud API mode active, but WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID are not set yet in .env.'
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
      await whatsappClient.stop();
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
