# AI-Powered WhatsApp Business Assistant

A production-minded, modular **WhatsApp Business Assistant** built for a software engineer and AI solutions developer. It runs on **Node.js + Express.js**, integrates with the **Official Meta WhatsApp Business Platform Cloud API**, persists customer memory, leads, and business knowledge in **PostgreSQL**, supports configurable **OpenAI** or **Google Gemini** LLMs (with graceful fallback), and includes an authenticated **Admin Management Portal**.

---

## Features

- **Natural, Grounded AI Assistant:** Welcomes first-time customers with the exact approved greeting (never repeated mid-conversation), honestly identifies as an AI-powered virtual assistant if asked, explains services in plain business language, and never fabricates prices, past projects, testimonials, or guarantees.
- **Progressive Project Discovery & Lead Capture:** Understands typos, informal phrasing, and incomplete prompts; remembers customer context across turns; asks 1–2 natural follow-up questions at a time; summarizes requirements once sufficient details are gathered; and saves structured leads to PostgreSQL.
- **Verified Human Handover:** Recognizes direct developer/human requests, pauses automated replies, preserves full history, notifies the developer via WhatsApp Cloud API / Webhook / SMTP Email, and **only** confirms delivery to the customer if the notification channel actually succeeds.
- **Official WhatsApp Cloud API Support:** Webhook verification (`GET /webhook`), `X-Hub-Signature-256` HMAC validation (`POST /webhook`), duplicate message prevention, interactive reply buttons & service lists, image & document enquiries, voice note transcription (OpenAI Whisper or Gemini audio), and delivery status tracking.
- **Admin Dashboard & REST API (`/admin`, `/api/admin/*`):** Review conversations, leads, summaries, and handover queues; export leads to CSV; manually reply to customers via WhatsApp (auto-pauses AI); pause/resume AI per chat or globally; edit the approved knowledge base; and run customer data deletion / retention cleanup.

---

## Project Structure

```text
├── migrations/
│   ├── 001_initial_schema.sql
│   └── 002_seed_knowledge_base.sql
├── scripts/
│   ├── migrate.js
│   └── retention-cleanup.js
├── src/
│   ├── index.js
│   ├── app.js
│   ├── config/
│   │   ├── env.js
│   │   └── constants.js
│   ├── db/
│   │   ├── index.js
│   │   ├── pool.js
│   │   ├── migrate.js
│   │   ├── postgresStore.js
│   │   └── memoryStore.js
│   ├── middleware/
│   │   ├── adminAuth.js
│   │   ├── errorHandler.js
│   │   ├── rateLimiter.js
│   │   └── webhookSignature.js
│   ├── modules/
│   │   ├── whatsapp/ (webhookRoutes, whatsappClient, messageParser, mediaService)
│   │   ├── ai/ (aiService, promptBuilder, openaiProvider, geminiProvider, fallbackAssistant)
│   │   ├── conversation/ (messageProcessor)
│   │   ├── handover/ (handoverService)
│   │   ├── notification/ (notificationService)
│   │   └── admin/ (adminRoutes)
│   ├── public/admin/ (index.html, styles.css, app.js)
│   └── utils/ (logger, sanitize)
└── tests/
    ├── helpers.js
    ├── webhook.test.js
    ├── conversation.test.js
    ├── handover.test.js
    └── admin.test.js
```

---

## Quick Start (Direct WhatsApp Link via Baileys — Default)

No Meta Business Verification or Meta Cloud API credentials are required to start using the bot with your own WhatsApp number.

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```

Key settings in `.env`:
- **WhatsApp Mode:** Keep `WHATSAPP_PROVIDER=baileys` (links directly via QR code or 8-digit Pairing Code).
  - Set `PAIRING_PHONE_NUMBER=233200572859` to get an **8-digit Pairing Code** in the terminal, OR leave `PAIRING_PHONE_NUMBER=` blank to scan a **QR Code** in the terminal.
- **Database:** Set `STORAGE_MODE=postgres` + `DATABASE_URL` (Neon, Supabase, Railway, Render, or local PostgreSQL), or `STORAGE_MODE=memory` for quick local testing without Postgres.
- **AI Provider:** Set `AI_PROVIDER=openai` with `OPENAI_API_KEY`, or `AI_PROVIDER=gemini` with `GEMINI_API_KEY` (if omitted, the built-in context-aware fallback assistant still responds naturally).
- **Developer Alerts:** Set `DEVELOPER_WHATSAPP_NUMBER=233200572859` so handover alerts go straight to your WhatsApp.
- **Admin Portal:** Set `ADMIN_API_KEY` to protect `/admin` and `/api/admin/*`.

### 3. Run PostgreSQL Migrations (when using Postgres)
```bash
npm run migrate
```
*(Migrations also run automatically on server startup when `STORAGE_MODE=postgres`.)*

### 4. Start the Bot & Admin Portal
```bash
npm start
```
Link WhatsApp using the QR code or 8-digit Pairing Code printed in the terminal (WhatsApp → **Linked Devices** → **Link a Device**).

Endpoints once running:
- Admin Web Dashboard: `http://localhost:3000/admin`
- Health check: `GET http://localhost:3000/health`
- Admin REST API: `http://localhost:3000/api/admin/*` (pass `X-Admin-Key: <ADMIN_API_KEY>`)
- Optional Meta Webhook (if you later set `WHATSAPP_PROVIDER=cloud_api`): `GET/POST http://localhost:3000/webhook`

### 5. Run Automated Tests
```bash
npm test
```

---

## Connecting Meta WhatsApp Business Cloud API

1. Create a Business App in [Meta for Developers](https://developers.facebook.com/) and add the **WhatsApp** product.
2. Under **WhatsApp → API Setup**, copy your **Phone Number ID** (`WHATSAPP_PHONE_NUMBER_ID`) and generate a permanent **System User Access Token** (`WHATSAPP_ACCESS_TOKEN`) in Meta Business Settings.
3. Under **App Settings → Basic**, copy your **App Secret** (`WHATSAPP_APP_SECRET`) so incoming webhooks pass `X-Hub-Signature-256` HMAC verification.
4. Deploy this server behind HTTPS (e.g., Railway, Render, Fly.io, or a VPS with Nginx/Caddy).
5. Under **WhatsApp → Configuration**, set:
   - **Callback URL:** `https://your-domain.com/webhook`
   - **Verify Token:** the exact value of `WHATSAPP_VERIFY_TOKEN` in your `.env`
   - Subscribe to the **`messages`** webhook field.

---

## Privacy & Data Retention

- **Customer Data Deletion:** Delete any customer and all associated conversations, messages, leads, and handover logs via `DELETE /api/admin/customers/:id` (or the **Delete Data** button in the Admin UI).
- **Scheduled Retention Purge:** Runs automatically every 24 hours based on `DATA_RETENTION_DAYS` (default `90`), or trigger manually via:
  ```bash
  npm run cleanup:retention
  ```

---

## Deployment Checklist

1. Provision a PostgreSQL database (e.g., Neon, Render Postgres, Railway Postgres, or Supabase) and set `DATABASE_URL` + `STORAGE_MODE=postgres`.
2. Set `NODE_ENV=production`, `WHATSAPP_VERIFY_SIGNATURE=true`, strong `ADMIN_API_KEY`, `WHATSAPP_APP_SECRET`, and your Meta & LLM keys in your hosting provider's secrets manager.
3. Start command: `npm start` (or `pm2 start src/index.js --name whatsapp-business-assistant`).
4. Verify `GET https://your-domain.com/health` returns `{"status":"ok","storageMode":"postgres"}`.
