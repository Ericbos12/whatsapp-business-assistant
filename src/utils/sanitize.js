/**
 * Input validation and sanitization utilities.
 */

function normalizePhone(input) {
  return String(input || '').replace(/\D/g, '');
}

function cleanText(input, maxLength = 4000) {
  if (input === null || input === undefined) return '';
  return String(input)
    .replace(/\u0000/g, '')
    .trim()
    .slice(0, maxLength);
}

function sanitizeStringArray(input, maxItems = 20, maxItemLen = 120) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const out = [];
  for (const item of input) {
    const cleaned = cleanText(item, maxItemLen);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

function isValidEmail(email) {
  const s = cleanText(email, 254);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

function safeJsonParse(str, fallback = null) {
  if (typeof str !== 'string') return fallback;
  const trimmed = str.trim();
  if (!trimmed) return fallback;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Attempt resilient extraction if the model wrapped JSON with stray text or code fences
    const unfenced = trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    try {
      return JSON.parse(unfenced);
    } catch {
      const start = unfenced.indexOf('{');
      const end = unfenced.lastIndexOf('}');
      if (start !== -1 && end > start) {
        try {
          return JSON.parse(unfenced.slice(start, end + 1));
        } catch {
          return fallback;
        }
      }
      return fallback;
    }
  }
}

function slugifyTenantId(input) {
  return cleanText(input, 60)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function sanitizeImageUrl(input) {
  const raw = cleanText(input, 1000);
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  const host = String(parsed.hostname || '').toLowerCase();
  if (!host) return null;
  // Block localhost, private/link-local IPs, and internal hostnames (SSRF protection)
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^0\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^\[?(fe80|fc00|fd[0-9a-f]{2}):/i.test(host)
  ) {
    return null;
  }
  return parsed.toString();
}

module.exports = {
  normalizePhone,
  cleanText,
  sanitizeStringArray,
  isValidEmail,
  safeJsonParse,
  slugifyTenantId,
  sanitizeImageUrl
};
