const crypto = require('crypto');
const axios = require('axios');

const PAYSTACK_BASE_URL = 'https://api.paystack.co';

/**
 * Formats a Ghanaian phone number into local 10-digit format (e.g. 0241234567)
 * which Paystack's Mobile Money Charge API expects for Ghana (GHS).
 */
function formatPaystackMomoPhone(phone, currency = 'GHS') {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (String(currency || 'GHS').toUpperCase() === 'GHS') {
    if (digits.startsWith('233') && digits.length === 12) {
      return `0${digits.slice(3)}`;
    }
    if (digits.length === 9 && !digits.startsWith('0')) {
      return `0${digits}`;
    }
  }
  return digits;
}

/**
 * Detects Paystack Ghana mobile money provider code ('mtn' | 'vod' | 'tgo')
 * from explicit user wording or phone prefix.
 */
function detectGhanaMomoProvider(phone, hintText = '') {
  const hint = String(hintText || '').toLowerCase();
  if (/\b(mtn|mtn\s*momo)\b/.test(hint)) return 'mtn';
  if (/\b(telecel|vodafone|voda|vod)\b/.test(hint)) return 'vod';
  if (/\b(airteltigo|airtel|tigo|at\s*money|tgo)\b/.test(hint)) return 'tgo';

  const local = formatPaystackMomoPhone(phone, 'GHS');
  if (!local || local.length < 3) return null;
  const prefix = local.slice(0, 3);
  if (['024', '025', '053', '054', '055', '059'].includes(prefix)) return 'mtn';
  if (['020', '050'].includes(prefix)) return 'vod';
  if (['026', '027', '056', '057'].includes(prefix)) return 'tgo';
  return null;
}

function getMomoProviderLabel(code) {
  if (code === 'mtn') return 'MTN Mobile Money';
  if (code === 'vod') return 'Telecel Cash (Vodafone)';
  if (code === 'tgo') return 'AT Money (AirtelTigo)';
  return 'Mobile Money';
}

/**
 * Cryptographically verifies Paystack's `x-paystack-signature` header (HMAC-SHA512).
 */
function verifyPaystackSignature(rawBody, signatureHeader, secretKey) {
  if (!secretKey || !signatureHeader || !rawBody) return false;
  const payloadBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
  const expected = crypto.createHmac('sha512', String(secretKey)).update(payloadBuf).digest('hex');
  const provided = String(signatureHeader).trim().toLowerCase();

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

class PaystackProvider {
  constructor({ httpClient = axios, baseUrl = PAYSTACK_BASE_URL } = {}) {
    this.name = 'paystack';
    this.http = httpClient;
    this.baseUrl = baseUrl;
  }

  getHeaders(secretKey) {
    if (!secretKey) {
      throw new Error('Paystack secret key is not configured for this business');
    }
    return {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json'
    };
  }

  /**
   * Initializes a hosted Paystack Checkout Link (supports Mobile Money, Cards, Bank Transfer).
   */
  async initializeTransaction({
    secretKey,
    email,
    amountMinor,
    currency = 'GHS',
    reference,
    callbackUrl = null,
    channels = ['mobile_money', 'card', 'bank'],
    metadata = {}
  }) {
    const payload = {
      email,
      amount: Math.max(1, Number.parseInt(amountMinor, 10)),
      currency: String(currency || 'GHS').toUpperCase(),
      reference,
      channels,
      metadata
    };
    if (callbackUrl) {
      payload.callback_url = callbackUrl;
    }

    const res = await this.http.post(`${this.baseUrl}/transaction/initialize`, payload, {
      headers: this.getHeaders(secretKey),
      timeout: 15000
    });

    const data = res.data?.data || {};
    if (!res.data?.status || !data.authorization_url) {
      throw new Error(res.data?.message || 'Paystack failed to create payment link');
    }

    return {
      provider: 'paystack',
      authorizationUrl: data.authorization_url,
      accessCode: data.access_code || null,
      reference: data.reference || reference,
      raw: res.data
    };
  }

  /**
   * Initiates a Direct Mobile Money Charge prompt directly to the customer's phone.
   */
  async chargeMobileMoney({
    secretKey,
    email,
    amountMinor,
    currency = 'GHS',
    reference,
    phone,
    provider,
    metadata = {}
  }) {
    const formattedPhone = formatPaystackMomoPhone(phone, currency);
    if (!formattedPhone) {
      throw new Error('A valid Mobile Money phone number is required');
    }
    const resolvedProvider = provider || detectGhanaMomoProvider(formattedPhone) || 'mtn';

    const payload = {
      email,
      amount: Math.max(1, Number.parseInt(amountMinor, 10)),
      currency: String(currency || 'GHS').toUpperCase(),
      reference,
      mobile_money: {
        phone: formattedPhone,
        provider: resolvedProvider
      },
      metadata
    };

    const res = await this.http.post(`${this.baseUrl}/charge`, payload, {
      headers: this.getHeaders(secretKey),
      timeout: 20000
    });

    const data = res.data?.data || {};
    if (!res.data?.status) {
      throw new Error(res.data?.message || data.message || 'Paystack failed to initiate Mobile Money prompt');
    }

    return {
      provider: 'paystack',
      reference: data.reference || reference,
      status: String(data.status || 'pay_offline').toLowerCase(),
      displayText:
        data.display_text ||
        res.data?.message ||
        'Please approve the Mobile Money payment prompt on your phone.',
      momoPhone: formattedPhone,
      momoProvider: resolvedProvider,
      raw: res.data
    };
  }

  /**
   * Submits an OTP / voucher code for a pending Mobile Money charge when required by the telco.
   */
  async submitChargeOtp({ secretKey, reference, otp }) {
    const cleanOtp = String(otp || '').trim();
    if (!cleanOtp) throw new Error('OTP code is required');

    const res = await this.http.post(
      `${this.baseUrl}/charge/submit_otp`,
      { reference, otp: cleanOtp },
      {
        headers: this.getHeaders(secretKey),
        timeout: 20000
      }
    );

    const data = res.data?.data || {};
    if (!res.data?.status) {
      throw new Error(res.data?.message || data.message || 'Failed to verify OTP');
    }

    return {
      provider: 'paystack',
      reference: data.reference || reference,
      status: String(data.status || 'pay_offline').toLowerCase(),
      displayText: data.display_text || res.data?.message || 'OTP submitted. Please complete payment on your phone.',
      raw: res.data
    };
  }

  async verifyTransaction({ secretKey, reference }) {
    const res = await this.http.get(`${this.baseUrl}/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: this.getHeaders(secretKey),
      timeout: 15000
    });

    const data = res.data?.data || {};
    return {
      verified: Boolean(res.data?.status && data.status === 'success'),
      status: data.status || 'unknown',
      reference: data.reference || reference,
      amountMinor: Number.parseInt(data.amount, 10) || 0,
      currency: data.currency || null,
      paidAt: data.paid_at || null,
      raw: res.data
    };
  }

  verifyWebhookSignature(rawBody, signatureHeader, secretKey) {
    return verifyPaystackSignature(rawBody, signatureHeader, secretKey);
  }
}

module.exports = {
  PaystackProvider,
  verifyPaystackSignature,
  formatPaystackMomoPhone,
  detectGhanaMomoProvider,
  getMomoProviderLabel
};
