const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

function toInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

/**
 * Reads runtime configuration from environment variables.
 * Kept as a function so tests can override process.env cleanly without module-cache hazards.
 */
function getEnv() {
  const storageModeRaw = String(process.env.STORAGE_MODE || '').trim().toLowerCase();
  const databaseUrl = String(process.env.DATABASE_URL || '').trim();
  const storageMode = storageModeRaw || (databaseUrl ? 'postgres' : 'memory');

  return {
    nodeEnv: process.env.NODE_ENV || 'development',
    port: toInt(process.env.PORT, 3000),
    logLevel: process.env.LOG_LEVEL || 'info',

    // Storage / PostgreSQL
    storageMode,
    databaseUrl,
    pgPoolMax: toInt(process.env.PG_POOL_MAX, 10),

    // WhatsApp Connector: 'baileys' (QR / Pairing Code) or 'cloud_api' (Official Meta Cloud API)
    whatsappProvider: String(process.env.WHATSAPP_PROVIDER || 'baileys').trim().toLowerCase(),
    baileysAuthDir: String(process.env.BAILEYS_AUTH_DIR || '.auth').trim(),
    pairingPhoneNumber: String(process.env.PAIRING_PHONE_NUMBER || '').replace(/\D/g, ''),
    pairingCodeTtlMs: toInt(process.env.PAIRING_CODE_TTL_MS, 5 * 60 * 1000),
    whatsappApiVersion: process.env.WHATSAPP_API_VERSION || 'v21.0',
    whatsappPhoneNumberId: String(process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim(),
    whatsappAccessToken: String(process.env.WHATSAPP_ACCESS_TOKEN || '').trim(),
    whatsappVerifyToken: String(process.env.WHATSAPP_VERIFY_TOKEN || 'change_me_verify_token').trim(),
    whatsappAppSecret: String(process.env.WHATSAPP_APP_SECRET || '').trim(),
    whatsappVerifySignature: toBool(process.env.WHATSAPP_VERIFY_SIGNATURE, true),

    // AI Providers
    aiProvider: String(process.env.AI_PROVIDER || 'openai').trim().toLowerCase(),
    aiTimeoutMs: toInt(process.env.AI_TIMEOUT_MS, 25000),
    aiMaxHistoryMessages: toInt(process.env.AI_MAX_HISTORY_MESSAGES, 16),
    openaiApiKey: String(process.env.OPENAI_API_KEY || '').trim(),
    openaiBaseUrl: String(process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').trim().replace(/\/+$/, ''),
    openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    openaiTranscriptionModel: process.env.OPENAI_TRANSCRIPTION_MODEL || 'whisper-1',
    geminiApiKey: String(process.env.GEMINI_API_KEY || '').trim(),
    geminiModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',

    // Developer Handover & Notifications
    developerWhatsappNumber: String(process.env.DEVELOPER_WHATSAPP_NUMBER || '').replace(/\D/g, ''),
    developerName: process.env.DEVELOPER_NAME || 'Eric',
    notificationWebhookUrl: String(process.env.NOTIFICATION_WEBHOOK_URL || '').trim(),
    smtpHost: String(process.env.SMTP_HOST || '').trim(),
    smtpPort: toInt(process.env.SMTP_PORT, 587),
    smtpSecure: toBool(process.env.SMTP_SECURE, false),
    smtpUser: String(process.env.SMTP_USER || '').trim(),
    smtpPass: String(process.env.SMTP_PASS || '').trim(),
    smtpFrom: String(process.env.SMTP_FROM || '').trim(),
    smtpTo: String(process.env.SMTP_TO || '').trim(),

    // Admin Dashboard & API Auth
    adminApiKey: String(process.env.ADMIN_API_KEY || '').trim(),
    adminUsername: String(process.env.ADMIN_USERNAME || 'admin').trim(),
    adminPassword: String(process.env.ADMIN_PASSWORD || '').trim(),

    // Public URL & Payments (Paystack)
    publicBaseUrl: String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, ''),
    paystackSecretKey: String(process.env.PAYSTACK_SECRET_KEY || '').trim(),
    paystackPublicKey: String(process.env.PAYSTACK_PUBLIC_KEY || '').trim(),
    paystackDefaultEmailDomain: String(process.env.PAYSTACK_DEFAULT_EMAIL_DOMAIN || 'orders.whatsapp-bot.local').trim(),

    // Rate Limiting & Data Retention
    rateLimitWindowMs: toInt(process.env.RATE_LIMIT_WINDOW_MS, 60000),
    rateLimitMaxRequests: toInt(process.env.RATE_LIMIT_MAX_REQUESTS, 120),
    webhookRateLimitMax: toInt(process.env.WEBHOOK_RATE_LIMIT_MAX, 300),
    dataRetentionDays: toInt(process.env.DATA_RETENTION_DAYS, 90),
    welcomeResetHours: toInt(process.env.WELCOME_RESET_HOURS, 72),
    autoResumeInactivityHours: toInt(process.env.AUTO_RESUME_INACTIVITY_HOURS, 12)
  };
}

module.exports = {
  getEnv,
  toInt,
  toBool
};
