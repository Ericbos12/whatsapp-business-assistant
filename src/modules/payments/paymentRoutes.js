const express = require('express');
const { createWebhookRateLimiter } = require('../../middleware/rateLimiter');
const { logger } = require('../../utils/logger');

function createPaymentRouter({ paymentService }) {
  const router = express.Router();
  const webhookLimiter = createWebhookRateLimiter();

  async function handlePaystack(req, res, next) {
    try {
      const signature = req.get('x-paystack-signature') || '';
      const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}), 'utf8');
      const tenantIdHint = req.params.tenantId || null;

      const result = await paymentService.handlePaystackWebhook({
        rawBody,
        signature,
        payload: req.body,
        tenantIdHint
      });

      return res.status(200).json({ status: 'ok', ...result });
    } catch (err) {
      if (err.statusCode === 401) {
        logger.warn({ ip: req.ip, path: req.originalUrl }, 'Rejected Paystack webhook with invalid signature');
        return res.status(401).json({ error: err.message });
      }
      return next(err);
    }
  }

  router.post('/webhooks/paystack', webhookLimiter, handlePaystack);
  router.post('/webhooks/paystack/:tenantId', webhookLimiter, handlePaystack);

  // Post-payment redirect landing page for Paystack Checkout Link
  router.get('/payments/callback', (req, res) => {
    const orderNum = String(req.query.order || '').replace(/[^A-Za-z0-9_-]/g, '');
    const title = orderNum ? `Order ${orderNum}` : 'Your Order';
    res
      .status(200)
      .type('text/html')
      .send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Payment Processing — ${title}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 1.5rem; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 2rem; max-width: 440px; text-align: center; box-shadow: 0 20px 50px rgba(0,0,0,0.4); }
    .icon { font-size: 3rem; margin-bottom: 0.5rem; }
    h1 { margin: 0.25rem 0 0.75rem; font-size: 1.4rem; }
    p { color: #cbd5e1; line-height: 1.5; margin: 0.5rem 0; }
    .tag { display: inline-block; margin-top: 1rem; padding: 0.4rem 0.9rem; border-radius: 999px; background: #10b98122; color: #34d399; font-weight: 600; font-size: 0.9rem; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">✅</div>
    <h1>Thank You!</h1>
    <p>Your payment is being confirmed automatically.</p>
    <p>You can close this page and return to <strong>WhatsApp</strong> — your receipt and order updates will arrive there shortly.</p>
    ${orderNum ? `<div class="tag">${orderNum}</div>` : ''}
  </div>
</body>
</html>`);
  });

  return router;
}

module.exports = { createPaymentRouter };
