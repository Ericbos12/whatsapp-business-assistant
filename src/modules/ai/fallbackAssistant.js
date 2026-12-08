const {
  AI_IDENTITY_DISCLOSURE,
  FALLBACK_CONFUSED_MESSAGE,
  GENERAL_IT_FALLBACK,
  DEMO_SAMPLE_IMAGES
} = require('../../config/constants');

function pickDemoSampleImage(contextText = '') {
  const s = String(contextText || '').toLowerCase();
  if (/\b(sneaker|shoe|trainer|boot|footwear)\b/.test(s)) return DEMO_SAMPLE_IMAGES.sneakers;
  if (/\b(bag|tote|purse|handbag|backpack|leather)\b/.test(s)) return DEMO_SAMPLE_IMAGES.bag;
  if (/\b(watch|smartwatch|timepiece)\b/.test(s)) return DEMO_SAMPLE_IMAGES.watch;
  if (/\b(food|jollof|rice|chicken|burger|pizza|restaurant|kitchen|meal|menu)\b/.test(s)) return DEMO_SAMPLE_IMAGES.food;
  if (/\b(headphone|gadget|phone|laptop|electronic|tech|earbud)\b/.test(s)) return DEMO_SAMPLE_IMAGES.electronics;
  if (/\b(salon|spa|beauty|skincare|facial|clinic|cosmetic)\b/.test(s)) return DEMO_SAMPLE_IMAGES.beauty;
  return DEMO_SAMPLE_IMAGES.fashion;
}
const { isValidEmail } = require('../../utils/sanitize');

/**
 * Context-aware fallback NLU engine used when no external LLM key is configured
 * or when an upstream AI provider temporarily fails.
 * Dynamically reads approved WhatsApp chatbot pricing from the editable Knowledge Base.
 */

function parseChatbotPricingFromKB(knowledgeBase = []) {
  const item = knowledgeBase.find((k) => k.slug === 'pricing-whatsapp-chatbot' && k.is_active !== false);
  const content = item?.content || '';
  const devMatch = content.match(/Initial Development Fee:\s*([A-Z]{2,4}\s*[\d,]+(?:\.\d+)?)/i);
  const hostMatch = content.match(/Monthly Hosting[^:]*:\s*([A-Z]{2,4}\s*[\d,]+(?:\.\d+)?)/i);
  const firstMonthMatch = content.match(/First Month Total:\s*([A-Z]{2,4}\s*[\d,]+(?:\.\d+)?)/i);

  if (devMatch && hostMatch) {
    const devFee = devMatch[1].trim();
    const monthlyFee = hostMatch[1].trim();
    const firstMonth = firstMonthMatch ? firstMonthMatch[1].trim() : null;
    return { devFee, monthlyFee, firstMonth, hasPricing: true };
  }
  return { devFee: null, monthlyFee: null, firstMonth: null, hasPricing: false };
}

function formatChatbotPricingReply(pricing) {
  if (!pricing.hasPricing) {
    return "Our WhatsApp chatbot pricing isn't fixed—it depends on your business needs, desired features, complexity, and hosting requirements. Could you tell me a bit about your business and what you'd like the chatbot to do so Eric can prepare a tailored quotation for you?";
  }
  const firstLine = pricing.firstMonth
    ? `So, you pay ${pricing.firstMonth} for the first month, which includes development and the first month's hosting. After that, you only pay ${pricing.monthlyFee} monthly for hosting.`
    : `After the one-time setup, you only pay ${pricing.monthlyFee} monthly for hosting.`;

  return (
    'Our WhatsApp chatbot development package is structured into two payments:\n\n' +
    `• ${pricing.devFee} one-time development fee for creating and setting up your chatbot.\n` +
    `• ${pricing.monthlyFee} monthly hosting fee to keep your chatbot running.\n\n` +
    `${firstLine}\n\n` +
    'Would you like us to create a WhatsApp chatbot for your business?'
  );
}

function extractInlineDetails(text, existingLead = {}) {
  const lower = text.toLowerCase();
  const customerUpdates = {};
  const leadUpdates = { features: [] };

  // Name extraction ("my name is Jane", "I'm John")
  const nameMatch = text.match(/(?:my name is|i am|i'm|call me)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/i);
  if (
    nameMatch &&
    !/^(looking|interested|trying|building|needing|wanting|good|fine|doing|well|asking|here)$/i.test(
      nameMatch[1]
    )
  ) {
    customerUpdates.name = nameMatch[1].trim();
  }

  // Company / business name extraction
  const companyMatch = text.match(
    /(?:my business is|business name is|company is|called|named|we are)\s+([A-Za-z0-9&' .-]{2,50}?)(?:[.,!?]|$)/i
  );
  if (companyMatch && companyMatch[1].trim().length >= 2) {
    customerUpdates.company = companyMatch[1].trim();
  }

  // Email extraction
  const emailMatch = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  if (emailMatch && isValidEmail(emailMatch[0])) {
    customerUpdates.email = emailMatch[0].toLowerCase();
  }

  // Domain detection (check negative FIRST so "I don't have a domain" sets false)
  if (
    /\b(no domain|don'?t have a domain|do not have a domain|haven'?t got a domain|need a domain|not yet.*domain|don'?t own a domain)\b/i.test(
      lower
    )
  ) {
    leadUpdates.has_domain = false;
  } else if (
    /\b(have a domain|already have a domain|got a domain|own a domain|yes.*domain|domain is)\b/i.test(
      lower
    )
  ) {
    leadUpdates.has_domain = true;
  }

  // Timeline detection (handles "By 10th December", "December 10", "3 weeks", "end of month", etc.)
  const monthPat =
    '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const timelineRx = new RegExp(
    `\\b(asap|urgent|immediately|this week|next week|this month|next month|next year|end of (?:the )?(?:week|month|year)|in a (?:week|month)|\\d+\\s*(?:days?|weeks?|months?)|(?:by\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${monthPat}|(?:by\\s+)?${monthPat}\\s+\\d{1,2}(?:st|nd|rd|th)?|by\\s+${monthPat}|\\d{1,2}[\\/\\-]\\d{1,2}(?:[\\/\\-]\\d{2,4})?)\\b`,
    'i'
  );
  const timelineMatch = text.match(timelineRx);
  if (timelineMatch) {
    leadUpdates.timeline = timelineMatch[0].trim();
  }

  // Budget detection (only if customer voluntarily shares one)
  const budgetMatch = text.match(
    /(?:budget(?:\s+is|\s+of|\s+around)?\s*)?(?:\$|usd|ghs|gh¢|cedis|eur|£|€)\s*[\d,]+(?:\s*-\s*[\d,]+)?|[\d,]+\s*(?:usd|dollars|ghs|cedis|euros|pounds)/i
  );
  if (budgetMatch) {
    leadUpdates.budget = budgetMatch[0].trim();
  }

  // Service category detection (only set if not already established in this conversation)
  if (!existingLead?.service_category) {
    if (/\b(whatsapp\s*(?:chat\s?)?bot|whatsapp\s*(?:ai|assistant|automation)|chat\s?bot|virtual assistant)\b/i.test(lower)) {
      leadUpdates.service_category = 'whatsapp_chatbot';
      leadUpdates.project_type = 'WhatsApp AI chatbot';
    } else if (/\b(e-?commerce|online store|online shop|sell products|shopify|storefront)\b/i.test(lower)) {
      leadUpdates.service_category = 'website';
      leadUpdates.project_type = 'E-commerce website';
    } else if (/\b(portfolio|personal site|personal website)\b/i.test(lower)) {
      leadUpdates.service_category = 'website';
      leadUpdates.project_type = 'Personal portfolio website';
    } else if (/\b(landing page)\b/i.test(lower)) {
      leadUpdates.service_category = 'website';
      leadUpdates.project_type = 'Landing page';
    } else if (/\b(school|university|education|educational|course|learning)\b/i.test(lower)) {
      if (/\b(system|management|portal|app|software)\b/i.test(lower)) {
        leadUpdates.service_category = 'software';
        leadUpdates.project_type = 'School management system';
      } else {
        leadUpdates.service_category = 'website';
        leadUpdates.project_type = 'Educational website';
      }
    } else if (/\b(attendance)\b/i.test(lower)) {
      leadUpdates.service_category = 'software';
      leadUpdates.project_type = 'Attendance management system';
    } else if (/\b(inventory|stock)\b/i.test(lower)) {
      leadUpdates.service_category = 'software';
      leadUpdates.project_type = 'Inventory management system';
    } else if (/\b(web\s?sit|webiste|wbsite|website|site for my|business online|get.*online|company site)\b/i.test(lower)) {
      leadUpdates.service_category = 'website';
      if (/\b(company|business|clinic|restaurant|salon|shop|agency|firm)\b/i.test(lower)) {
        leadUpdates.project_type = 'Business website';
      }
    } else if (/\b(software|web app|management system|dashboard|crm|erp|database)\b/i.test(lower)) {
      leadUpdates.service_category = 'software';
      leadUpdates.project_type = 'Custom web application / software';
    } else if (/\b(\bai\b|artificial intelligence|machine learning|automate|automation|workflow)\b/i.test(lower)) {
      leadUpdates.service_category = 'ai';
      leadUpdates.project_type = 'AI / Business automation solution';
    } else if (/\b(it support|tech support|it service|it solution|network|server|computer|email setup|cloud|mobile app|consulting)\b/i.test(lower)) {
      leadUpdates.service_category = 'general_it';
      leadUpdates.project_type = 'General IT solution';
    }
  }

  // Feature cues
  const featureKeywords = [
    ['booking', 'Online booking / appointments'],
    ['payment', 'Online payments'],
    ['momo', 'Mobile money payments'],
    ['chat', 'Automated / AI chat'],
    ['whatsapp', 'WhatsApp integration'],
    ['dashboard', 'Admin dashboard'],
    ['login', 'User accounts / login'],
    ['contact form', 'Contact form'],
    ['blog', 'Blog / news section'],
    ['report', 'Analytics & reports'],
    ['qr', 'QR code support'],
    ['notification', 'Automated notifications'],
    ['hosting', 'Web hosting'],
    ['order', 'Order / lead capture'],
    ['support', 'Customer support automation']
  ];
  for (const [kw, label] of featureKeywords) {
    if (lower.includes(kw)) leadUpdates.features.push(label);
  }

  // Existing software cues
  const swMatch = text.match(
    /\b(excel|google sheets|wordpress|shopify|hubspot|salesforce|quickbooks|zoho|whatsapp business|notion|airtable)\b/i
  );
  if (swMatch) {
    leadUpdates.existing_software = swMatch[0];
  }

  // Capture descriptive purpose / business problem without overwriting with short meta replies
  const isPureShortMeta =
    text.length < 32 &&
    (Boolean(timelineMatch) ||
      Boolean(budgetMatch) ||
      leadUpdates.has_domain !== undefined ||
      /^(yes|no|yeah|nope|not sure|none|nothing)[!.?\s]*$/i.test(lower));

  if (
    ['website', 'whatsapp_chatbot'].includes(existingLead?.service_category) &&
    !existingLead.purpose &&
    text.length >= 18 &&
    !isPureShortMeta
  ) {
    leadUpdates.purpose = text.slice(0, 240);
  }
  if (
    ['ai', 'software', 'general_it'].includes(existingLead?.service_category) &&
    !existingLead.business_problem &&
    text.length >= 18 &&
    !isPureShortMeta
  ) {
    leadUpdates.business_problem = text.slice(0, 240);
  }

  return { customerUpdates, leadUpdates };
}

function buildRequirementsSummary(lead, customer, knowledgeBase = []) {
  const parts = [];
  if (customer?.name) parts.push(`• Name: ${customer.name}`);
  if (customer?.company) parts.push(`• Business: ${customer.company}`);
  if (lead.service_category) parts.push(`• Service: ${lead.service_category.replace('_', ' ')}`);
  if (lead.project_type) parts.push(`• Solution / Type: ${lead.project_type}`);
  if (lead.purpose) parts.push(`• Goal / Purpose: ${lead.purpose}`);
  if (lead.business_problem) parts.push(`• Business Problem: ${lead.business_problem}`);
  if (lead.has_domain !== null && lead.has_domain !== undefined) {
    parts.push(`• Domain Name: ${lead.has_domain ? 'Already owned' : 'Needs domain setup'}`);
  }
  if (lead.existing_software) parts.push(`• Current Software: ${lead.existing_software}`);
  if (Array.isArray(lead.features) && lead.features.length > 0) {
    parts.push(`• Main Features: ${lead.features.join(', ')}`);
  }
  if (lead.timeline) parts.push(`• Expected Timeline: ${lead.timeline}`);
  if (lead.budget) parts.push(`• Estimated Budget: ${lead.budget}`);

  if (lead.service_category === 'whatsapp_chatbot') {
    const pricing = parseChatbotPricingFromKB(knowledgeBase);
    if (pricing.hasPricing) {
      parts.push(`\nPricing:\n• Development: ${pricing.devFee} (one-time)\n• Monthly hosting: ${pricing.monthlyFee} (recurring)`);
    }
  }
  return parts.join('\n');
}

function pickUploadedMedia(mediaItems = [], contextText = '') {
  if (!Array.isArray(mediaItems) || mediaItems.length === 0) return null;
  const words = String(contextText || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);
  let best = null;
  let bestScore = 0;
  for (const m of mediaItems) {
    const label = String(m.label || '').toLowerCase();
    let score = 0;
    for (const w of words) {
      if (label.includes(w)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = m;
    }
  }
  return best || mediaItems[0];
}

function generateClientTenantFallback({
  tenant,
  userMessage,
  historyMessages = [],
  customer = {},
  lead = null,
  conversation = {},
  knowledgeBase = [],
  mediaItems = []
}) {
  const text = String(userMessage || '').trim();
  const lower = text.toLowerCase();
  const businessName = tenant.name || 'our business';
  const ownerName = tenant.owner_name || 'our team';
  const activeKb = (knowledgeBase || []).filter((k) => k.is_active !== false);
  const { customerUpdates } = extractInlineDetails(text, lead || {});
  const brainStr = String(tenant.brain_text || '');
  const isDemoEnabled =
    /\[DEMO_MODE\]/i.test(String(tenant.system_instructions || '')) ||
    (/\bdemo\b/i.test(brainStr) &&
      /(trigger|simulation|interactive|live\s+demo|sample\s+store|shopping\s+simulation)/i.test(brainStr));
  const lastOut =
    [...(historyMessages || [])].reverse().find((m) => m.direction === 'outbound')?.content || '';

  // 0. Interactive Live Demo mode (when enabled on this tenant)
  if (isDemoEnabled) {
    const cleanForDemo = lower.replace(/^\[customer replied to your whatsapp status\]:\s*/i, '').trim();
    if (/^(demo|bot demo|try demo|start demo|show demo|live demo|hi demo)[!.?\s]*$/i.test(cleanForDemo)) {
      return {
        reply:
          `🚀 *Welcome to the Live WhatsApp Commerce Bot Demo!*\n\n` +
          `Experience how your own customers can browse products, ask questions, and order right inside WhatsApp—automatically 24/7.\n\n` +
          `*Pick a live business demo to try right now* (reply 1, 2, 3, or 4):\n` +
          `1️⃣ *Online Shop / Boutique* — browse items & place a sample order\n` +
          `2️⃣ *Clinic / Salon Booking* — check services & book an appointment\n` +
          `3️⃣ *Restaurant / Food Delivery* — view menu & order food\n` +
          `4️⃣ *Test It For YOUR Business* — tell me what you sell and watch me act as YOUR bot!\n\n` +
          `💡 Anytime you want a bot like this for your business, reply *"I want one"* or *"Talk to ${ownerName}"*.`,
        intent: 'whatsapp_chatbot',
        customer_updates: customerUpdates,
        lead_updates: { service_category: 'whatsapp_chatbot', purpose: 'Started Live WhatsApp Bot Demo', status: 'discovering' },
        needs_handover: false,
        handover_reason: null,
        show_service_list: false,
        conversation_summary: 'Contact started the live WhatsApp commerce bot demo.',
        provider: 'fallback'
      };
    }
    const justShowedDemoMenu = /Pick a live business demo to try right now/i.test(lastOut);
    if (justShowedDemoMenu) {
      if (text === '1' || /\b(shop|boutique|store|fashion|ecommerce|e-commerce)\b/i.test(lower)) {
        return {
          reply:
            '🛍️ *[DEMO MODE — StyleHub Boutique]*\n' +
            'Welcome to StyleHub Boutique! Here are today\'s top picks:\n' +
            '• Classic Sneakers — GHS 350\n' +
            '• Leather Crossbody Bag — GHS 280\n' +
            '• Smart Fitness Watch — GHS 420\n\n' +
            'We deliver across Accra (same day) and nationwide! Which item would you like to ask about or place a sample order for?\n' +
            `_(Reply *"I want one"* anytime to get a bot like this for your own business!)_`,
          intent: 'whatsapp_chatbot',
          customer_updates: customerUpdates,
          lead_updates: { service_category: 'whatsapp_chatbot', purpose: 'Tested Online Shop Bot Demo', status: 'discovering' },
          needs_handover: false,
          handover_reason: null,
          show_service_list: false,
          conversation_summary: 'Testing Online Shop live WhatsApp bot demo.',
          provider: 'fallback'
        };
      }
      if (text === '2' || /\b(clinic|salon|spa|booking|appointment|dental)\b/i.test(lower)) {
        return {
          reply:
            '✨ *[DEMO MODE — GlowCare Clinic & Spa]*\n' +
            'Welcome to GlowCare! Our popular services:\n' +
            '• General Consultation\n' +
            '• Deep Cleansing Facial\n' +
            '• Teeth Cleaning & Whitening\n\n' +
            'We\'re open Mon–Sat, 8:00 AM – 6:00 PM. Which service would you like to book, and what day/time works best for you?\n' +
            `_(Reply *"I want one"* anytime to build a bot like this for your business!)_`,
          intent: 'whatsapp_chatbot',
          customer_updates: customerUpdates,
          lead_updates: { service_category: 'whatsapp_chatbot', purpose: 'Tested Clinic/Salon Booking Demo', status: 'discovering' },
          needs_handover: false,
          handover_reason: null,
          show_service_list: false,
          conversation_summary: 'Testing Clinic/Salon live WhatsApp bot demo.',
          provider: 'fallback'
        };
      }
      if (text === '3' || /\b(restaurant|food|kitchen|delivery|menu|jollof)\b/i.test(lower)) {
        return {
          reply:
            '🍽️ *[DEMO MODE — TasteBox Kitchen]*\n' +
            'Welcome to TasteBox Kitchen! Today\'s hot menu:\n' +
            '• Smoky Jollof + Grilled Chicken — GHS 95\n' +
            '• Special Fried Rice + Spicy Wings — GHS 105\n' +
            '• Fresh Pineapple-Ginger Smoothie — GHS 35\n\n' +
            'What would you like to order, and would you prefer delivery or pickup?\n' +
            `_(Reply *"I want one"* anytime to build a bot like this for your business!)_`,
          intent: 'whatsapp_chatbot',
          customer_updates: customerUpdates,
          lead_updates: { service_category: 'whatsapp_chatbot', purpose: 'Tested Restaurant Ordering Demo', status: 'discovering' },
          needs_handover: false,
          handover_reason: null,
          show_service_list: false,
          conversation_summary: 'Testing Restaurant live WhatsApp bot demo.',
          provider: 'fallback'
        };
      }
      if (text === '4' || /\b(my (own )?business|custom|for me)\b/i.test(lower)) {
        return {
          reply:
            '🎯 *Awesome! Let\'s test a custom AI bot for YOUR business right now!*\n\n' +
            'Tell me your *business name* and *what you sell or offer* (just 1–2 sentences), and I\'ll immediately act as your WhatsApp AI assistant so you can test it live!',
          intent: 'whatsapp_chatbot',
          customer_updates: customerUpdates,
          lead_updates: { service_category: 'whatsapp_chatbot', purpose: 'Testing Custom Business Bot Demo', status: 'discovering' },
          needs_handover: false,
          handover_reason: null,
          show_service_list: false,
          conversation_summary: 'Contact wants to test custom AI bot for their own business.',
          provider: 'fallback'
        };
      }
    }

    if (/\b(i want one|build mine|get (a |my )?bot|want (a |this )?bot|create (one|a bot) for me|interested in getting)\b/i.test(lower)) {
      return {
        reply:
          `Awesome! ${ownerName} builds custom 24/7 AI WhatsApp bots tailored to your exact business. Pricing depends on your business needs and features.\n\n` +
          `To get started, what is your *business name* and what main tasks would you like your WhatsApp bot to handle? (Or say *"Talk to ${ownerName}"* to connect directly!)`,
        intent: 'whatsapp_chatbot',
        customer_updates: customerUpdates,
        lead_updates: { service_category: 'whatsapp_chatbot', status: 'qualified' },
        needs_handover: false,
        handover_reason: null,
        show_service_list: false,
        conversation_summary: 'Demo contact expressed interest in getting their own WhatsApp bot.',
        provider: 'fallback'
      };
    }

    const inActiveDemo =
      historyMessages.length > 0 &&
      /(demo|storefront|catalog|cart|checkout|boutique|menu|sample store)/i.test(
        `${conversation?.summary || ''} ${lastOut}`
      );
    if (inActiveDemo) {
      if (/\b(pic|pics|picture|pictures|photo|photos|image|images|see it|show me|look like)\b/i.test(lower)) {
        const uploaded = pickUploadedMedia(mediaItems, `${text} ${conversation?.summary || ''} ${lastOut}`);
        const sampleImage = uploaded ? uploaded.url : pickDemoSampleImage(`${text} ${conversation?.summary || ''} ${lastOut}`);
        const photoCaption = uploaded
          ? `📸 Here's a photo of *${uploaded.label}*!\n\nWould you like to *add this item to your cart*, ask about delivery, or see another item?`
          : `📸 Here's a sample product photo from the demo store!\n\n` +
            `In your live WhatsApp store, customers see your real product photos and can order or pay right inside chat. Would you like to *add this item to your sample cart*, ask about delivery, or reply *"I want one"* to build this for your own business?`;
        return {
          reply: photoCaption,
          image_url: sampleImage,
          intent: 'order',
          customer_updates: customerUpdates,
          lead_updates: {},
          needs_handover: false,
          handover_reason: null,
          show_service_list: false,
          conversation_summary: conversation?.summary || 'Contact asked to see a product picture during the live demo.',
          provider: 'fallback'
        };
      }
      return {
        reply:
          `Got it! 👍 We're right in the middle of your live demo—would you like to add an item to your sample cart, check delivery options, switch to another sample store, or reply *"I want one"* to get a WhatsApp bot like this for your business?`,
        intent: 'order',
        customer_updates: customerUpdates,
        lead_updates: {},
        needs_handover: false,
        handover_reason: null,
        show_service_list: false,
        conversation_summary: conversation?.summary || 'Contact continuing interactive live demo.',
        provider: 'fallback'
      };
    }
  }

  // 1. AI honesty check
  if (/\b(are you human|are you a human|are you real|are you a bot|are you ai|real person)\b/i.test(lower)) {
    return {
      reply: `I'm ${businessName}'s AI-powered virtual assistant! I can share information about our services, answer common questions, and connect you with ${ownerName} whenever you'd like.`,
      intent: 'general',
      customer_updates: customerUpdates,
      lead_updates: {},
      needs_handover: false,
      handover_reason: null,
      show_service_list: false,
      conversation_summary: lead?.summary || 'Customer asked about assistant identity.',
      provider: 'fallback'
    };
  }

  // 2. Greetings
  if (/^(hi|hello|hey|good morning|good afternoon|good evening|hola|yo)[!.?\s]*$/i.test(lower)) {
    return {
      reply: `Hello! 👋 Welcome to ${businessName}. How can I help you today?`,
      intent: 'greeting',
      customer_updates: customerUpdates,
      lead_updates: {},
      needs_handover: false,
      handover_reason: null,
      show_service_list: false,
      conversation_summary: lead?.summary || 'Customer greeted the assistant.',
      provider: 'fallback'
    };
  }

  // 3. Thank you
  if (/^(thanks|thank you|thx|appreciate it|ok thanks|okay thanks)[!.?\s]*$/i.test(lower)) {
    return {
      reply: `You're very welcome! Let me know anytime if you have another question or would like to speak with ${ownerName}.`,
      intent: 'general',
      customer_updates: customerUpdates,
      lead_updates: {},
      needs_handover: false,
      handover_reason: null,
      show_service_list: false,
      conversation_summary: lead?.summary || 'Customer thanked the assistant.',
      provider: 'fallback'
    };
  }

  // 3b. Uploaded product photo request for non-demo business bots
  if (
    Array.isArray(mediaItems) &&
    mediaItems.length > 0 &&
    /\b(pic|pics|picture|pictures|photo|photos|image|images|see it|show me)\b/i.test(lower)
  ) {
    const uploaded = pickUploadedMedia(mediaItems, `${text} ${lastOut}`);
    return {
      reply: `📸 Here's a photo of *${uploaded.label}*! Would you like more details or to place an order?`,
      image_url: uploaded.url,
      intent: 'services',
      customer_updates: customerUpdates,
      lead_updates: {},
      needs_handover: false,
      handover_reason: null,
      show_service_list: false,
      conversation_summary: `Sent product photo for ${uploaded.label}.`,
      provider: 'fallback'
    };
  }

  // 4. Knowledge base keyword matching
  const words = lower
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['the', 'and', 'for', 'you', 'your', 'are', 'with', 'have', 'this', 'that', 'can', 'how', 'what', 'about', 'from'].includes(w));

  let bestItem = null;
  let bestScore = 0;
  for (const item of activeKb) {
    const haystack = `${item.title || ''} ${item.category || ''} ${item.content || ''}`.toLowerCase();
    let score = 0;
    for (const w of words) {
      if (haystack.includes(w)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestItem = item;
    }
  }

  if (bestItem && bestScore >= 1) {
    return {
      reply: `${bestItem.content}\n\nWould you like more details, or should I connect you with ${ownerName}?`,
      intent: bestItem.category === 'pricing' ? 'pricing' : 'services',
      customer_updates: customerUpdates,
      lead_updates: {
        service_category: bestItem.title,
        purpose: text.slice(0, 240),
        status: 'discovering'
      },
      needs_handover: false,
      handover_reason: null,
      show_service_list: false,
      conversation_summary: `Customer enquired about ${bestItem.title}.`,
      provider: 'fallback'
    };
  }

  // 5. General services / pricing fallback using overview KB if available
  const overview = activeKb.find((k) => k.slug === 'business-overview') || activeKb[0];
  if (/\b(services|what do you do|offer|price|pricing|cost|how much|hours|location|book|order)\b/i.test(lower)) {
    const info = overview
      ? `${overview.content}\n\n`
      : `Welcome to ${businessName}! `;
    return {
      reply: `${info}Could you tell me a bit more about what you need so I can assist or connect you with ${ownerName}?`,
      intent: 'services',
      customer_updates: customerUpdates,
      lead_updates: { purpose: text.slice(0, 240), status: 'discovering' },
      needs_handover: false,
      handover_reason: null,
      show_service_list: false,
      conversation_summary: `Customer asked general enquiry: "${text.slice(0, 100)}"`,
      provider: 'fallback'
    };
  }

  // 6. General enquiry acknowledgement
  return {
    reply: `Thanks for reaching out to ${businessName}! Could you share a few more details about what you need, or let me know if you'd like me to connect you directly with ${ownerName}?`,
    intent: 'general',
    customer_updates: customerUpdates,
    lead_updates: text.length >= 10 ? { purpose: text.slice(0, 240), status: 'discovering' } : {},
    needs_handover: false,
    handover_reason: null,
    show_service_list: false,
    conversation_summary: lead?.summary || `Customer message: "${text.slice(0, 100)}"`,
    provider: 'fallback'
  };
}

function generateFallbackResponse({ tenant = null, userMessage, historyMessages = [], customer = {}, lead = null, conversation = {}, knowledgeBase = [], mediaItems = [] }) {
  const hasCustomBrain = Boolean(tenant?.brain_text && String(tenant.brain_text).trim());
  if ((tenant && tenant.id && tenant.id !== 'default') || hasCustomBrain) {
    return generateClientTenantFallback({ tenant, userMessage, historyMessages, customer, lead, conversation, knowledgeBase, mediaItems });
  }

  let text = String(userMessage || '').trim();
  const lastAssistantMsg =
    [...(historyMessages || [])].reverse().find((m) => m.direction === 'outbound')?.content || '';

  // Map quick numeric option replies from Baileys formatted menus
  if (!lead?.service_category) {
    if (text === '1') text = 'I am interested in a WhatsApp Chatbot';
    else if (text === '2') text = 'I am interested in Website Development';
    else if (text === '3') {
      return {
        reply: '',
        intent: 'handover',
        customer_updates: {},
        lead_updates: {},
        needs_handover: true,
        handover_reason: 'Customer selected option 3 (Talk to Developer).',
        show_service_list: false,
        conversation_summary: 'Customer requested to speak with the developer.',
        provider: 'fallback'
      };
    }
  }

  const lower = text.toLowerCase();
  const chatbotPricing = parseChatbotPricingFromKB(knowledgeBase);

  // 1. Honesty check: "Are you human / a bot?"
  if (/\b(are you human|are you a human|are you real|are you a bot|are you ai|real person)\b/i.test(lower)) {
    return {
      reply: AI_IDENTITY_DISCLOSURE,
      intent: 'general',
      customer_updates: {},
      lead_updates: {},
      needs_handover: false,
      handover_reason: null,
      show_service_list: false,
      conversation_summary: lead?.summary || 'Customer asked about assistant identity.',
      provider: 'fallback'
    };
  }

  // 2. Approval to connect with developer after summary
  if (
    lead?.status === 'qualified' &&
    /^(yes|yeah|yep|sure|please|ok|okay|connect me|go ahead|yes please|forward it)\b/i.test(lower)
  ) {
    return {
      reply: '',
      intent: 'handover',
      customer_updates: {},
      lead_updates: { developer_contact_approved: true, status: 'handover_requested' },
      needs_handover: true,
      handover_reason: 'Customer confirmed they would like the developer to follow up on their project summary.',
      show_service_list: false,
      conversation_summary: lead.summary || 'Customer approved developer contact.',
      provider: 'fallback'
    };
  }

  // 3. Why is there a monthly payment?
  if (/\b(why.*monthly|why.*every month|why.*recurring|what.*hosting fee|lifetime hosting)\b/i.test(lower)) {
    const reply = chatbotPricing.hasPricing
      ? `The ${chatbotPricing.monthlyFee} monthly payment covers the hosting and continued operation of your chatbot. It helps keep your automated assistant available 24/7 to serve your customers (the initial development fee covers setup and creation, not lifetime hosting).`
      : 'Hosting and maintenance cover keeping your chatbot running reliably 24/7 in the cloud. Eric can share full hosting options and a tailored quotation based on your project needs.';
    return {
      reply,
      intent: 'pricing',
      customer_updates: {},
      lead_updates: {},
      needs_handover: false,
      handover_reason: null,
      show_service_list: false,
      conversation_summary: lead?.summary || 'Explained hosting and continued operation.',
      provider: 'fallback'
    };
  }

  // 4. Ordinary greetings & general overview
  if (/^(hi|hello|hey|good morning|good afternoon|good evening)[!.?]*$/i.test(lower)) {
    return {
      reply: 'Hello! 👋 Welcome. How can I help you today?',
      intent: 'greeting',
      customer_updates: {},
      lead_updates: {},
      needs_handover: false,
      handover_reason: null,
      show_service_list: false,
      conversation_summary: lead?.summary || 'Customer greeted the assistant.',
      provider: 'fallback'
    };
  }

  if (/\b(how are you|how're you|how r u|how are u)\b/i.test(lower)) {
    return {
      reply: "I'm doing well, thank you! How can I assist you with a WhatsApp chatbot, website, software, or IT project today?",
      intent: 'greeting',
      customer_updates: {},
      lead_updates: {},
      needs_handover: false,
      handover_reason: null,
      show_service_list: false,
      conversation_summary: lead?.summary || 'General greeting.',
      provider: 'fallback'
    };
  }

  if (/\b(what do you do|your services|what services|what can you build|list.*services|explore.*services)\b/i.test(lower)) {
    return {
      reply:
        'We provide WhatsApp chatbot development (our featured service), website development, custom software, AI solutions, and general IT consulting to help businesses work smarter.\n\n' +
        'Which service are you interested in, or what IT problem can we help you solve?',
      intent: 'services',
      customer_updates: {},
      lead_updates: {},
      needs_handover: false,
      handover_reason: null,
      show_service_list: true,
      conversation_summary: lead?.summary || 'Customer asked about available services.',
      provider: 'fallback'
    };
  }

  // 5. Extract structured details from this message
  const { customerUpdates, leadUpdates } = extractInlineDetails(text, lead || {});
  const mergedLead = {
    ...(lead || {}),
    ...Object.fromEntries(
      Object.entries(leadUpdates).filter(
        ([, v]) => v !== undefined && v !== null && (!Array.isArray(v) || v.length > 0)
      )
    ),
    features: Array.from(new Set([...(lead?.features || []), ...(leadUpdates.features || [])]))
  };

  // 6. Pricing questions (exact KB pricing for WhatsApp chatbots; flexible quote for websites/software/IT)
  if (/\b(how much|price|pricing|cost|quote|quotation|charge|fee|rates?)\b/i.test(lower)) {
    const mentionsChatbot =
      /\b(whatsapp|chat\s?bot|bot)\b/i.test(lower) || mergedLead.service_category === 'whatsapp_chatbot';
    const mentionsWebsite =
      /\b(web\s?sit|webiste|wbsite|website|landing page|portfolio|e-?commerce)\b/i.test(lower) ||
      mergedLead.service_category === 'website';

    if (mentionsChatbot && !mentionsWebsite) {
      return {
        reply: formatChatbotPricingReply(chatbotPricing),
        intent: 'pricing',
        customer_updates: customerUpdates,
        lead_updates: { ...leadUpdates, service_category: 'whatsapp_chatbot' },
        needs_handover: false,
        handover_reason: null,
        show_service_list: false,
        conversation_summary: 'Customer asked about WhatsApp chatbot pricing.',
        provider: 'fallback'
      };
    }

    if (mentionsWebsite) {
      return {
        reply:
          'Our website development pricing is not fixed—it depends on the type of website, number of pages, features, complexity, and your budget. Could you tell me what kind of website you want to build so the developer can prepare a suitable quotation?',
        intent: 'pricing',
        customer_updates: customerUpdates,
        lead_updates: { ...leadUpdates, service_category: 'website' },
        needs_handover: false,
        handover_reason: null,
        show_service_list: false,
        conversation_summary: 'Customer asked about website development pricing.',
        provider: 'fallback'
      };
    }

    return {
      reply:
        "Pricing depends on the project's requirements, complexity, and features. Could you tell me a little about what you want to build so Eric can provide a tailored quotation?",
      intent: 'pricing',
      customer_updates: customerUpdates,
      lead_updates: leadUpdates,
      needs_handover: false,
      handover_reason: null,
      show_service_list: false,
      conversation_summary: 'Customer asked general pricing question.',
      provider: 'fallback'
    };
  }

  // 7. Direct general IT support / unlisted IT enquiry (NEVER reject!)
  if (
    /\b(do you provide it|it support|tech support|fix.*computer|network|server|email setup|other it)\b/i.test(
      lower
    ) &&
    !lead?.service_category
  ) {
    return {
      reply: GENERAL_IT_FALLBACK,
      intent: 'general_it',
      customer_updates: customerUpdates,
      lead_updates: { ...leadUpdates, service_category: 'general_it', status: 'discovering' },
      needs_handover: false,
      handover_reason: null,
      show_service_list: false,
      conversation_summary: 'Customer asked about general IT solutions.',
      provider: 'fallback'
    };
  }

  // 8. Specific AI chatbot capability question
  if (/\b(do you build|can you build|can you make|do you develop).*(chat\s?bots?|ai\s?bots?)\b/i.test(lower)) {
    return {
      reply:
        'Absolutely! WhatsApp AI chatbots are our main featured service—we build automated customer support, enquiry handling, and AI business assistants. What kind of business are you looking to build a chatbot for?',
      intent: 'whatsapp_chatbot',
      customer_updates: customerUpdates,
      lead_updates: { ...leadUpdates, service_category: 'whatsapp_chatbot', project_type: 'WhatsApp AI chatbot' },
      needs_handover: false,
      handover_reason: null,
      show_service_list: false,
      conversation_summary: 'Customer interested in AI chatbot development.',
      provider: 'fallback'
    };
  }

  // 9. Progressive discovery when a service category is identified
  if (mergedLead.service_category) {
    const cat = mergedLead.service_category;

    const websiteFieldsCount = [
      mergedLead.project_type,
      mergedLead.purpose,
      mergedLead.has_domain !== null && mergedLead.has_domain !== undefined ? 'yes' : null,
      mergedLead.features?.length ? 'yes' : null,
      mergedLead.timeline
    ].filter(Boolean).length;

    const chatbotFieldsCount = [
      customer?.company || customerUpdates.company,
      mergedLead.purpose,
      mergedLead.features?.length ? 'yes' : null,
      mergedLead.timeline
    ].filter(Boolean).length;

    const otherFieldsCount = [
      mergedLead.project_type,
      mergedLead.business_problem || mergedLead.purpose,
      mergedLead.features?.length ? 'yes' : null,
      mergedLead.timeline
    ].filter(Boolean).length;

    if (
      (cat === 'website' && websiteFieldsCount >= 4) ||
      (cat === 'whatsapp_chatbot' && chatbotFieldsCount >= 3) ||
      (!['website', 'whatsapp_chatbot'].includes(cat) && otherFieldsCount >= 3)
    ) {
      const summary = buildRequirementsSummary(
        mergedLead,
        { ...customer, ...customerUpdates },
        knowledgeBase
      );
      return {
        reply: `Thank you for sharing your requirements! Here's a summary of your project:\n\n${summary}\n\nWould you like me to forward your requirements to the developer so you can proceed?`,
        intent: 'discovery',
        customer_updates: customerUpdates,
        lead_updates: { ...leadUpdates, status: 'qualified', ready_for_summary: true, summary },
        needs_handover: false,
        handover_reason: null,
        show_service_list: false,
        conversation_summary: `Qualified ${cat} enquiry ready for developer follow-up.`,
        provider: 'fallback'
      };
    }

    if (cat === 'whatsapp_chatbot') {
      if (!customer?.company && !customerUpdates.company) {
        return {
          reply:
            "Great choice! Our WhatsApp chatbots handle customer enquiries and support 24/7. What is your business or organization name, and what type of business do you run?",
          intent: 'whatsapp_chatbot',
          customer_updates: customerUpdates,
          lead_updates: { ...leadUpdates, status: 'discovering' },
          needs_handover: false,
          handover_reason: null,
          show_service_list: false,
          conversation_summary: 'WhatsApp chatbot enquiry started.',
          provider: 'fallback'
        };
      }
      if (!mergedLead.purpose) {
        return {
          reply:
            'Thanks! What main tasks would you like the chatbot to handle, and would you prefer simple automated menus or an AI-powered conversational assistant?',
          intent: 'discovery',
          customer_updates: customerUpdates,
          lead_updates: { ...leadUpdates, status: 'discovering' },
          needs_handover: false,
          handover_reason: null,
          show_service_list: false,
          conversation_summary: 'Gathering chatbot goals and features.',
          provider: 'fallback'
        };
      }
      if (!mergedLead.timeline) {
        return {
          reply:
            'Awesome! Do you have any special features in mind, and when would you like the chatbot launched?',
          intent: 'discovery',
          customer_updates: customerUpdates,
          lead_updates: { ...leadUpdates, status: 'discovering' },
          needs_handover: false,
          handover_reason: null,
          show_service_list: false,
          conversation_summary: 'Gathering chatbot timeline and special features.',
          provider: 'fallback'
        };
      }
    }

    if (cat === 'website') {
      if (!mergedLead.project_type) {
        return {
          reply:
            'Absolutely! We develop modern, professional, and responsive websites for businesses, organizations, and individuals. Our website development pricing depends on the type of website, features, and your budget. Could you tell me what kind of website you want to build?',
          intent: 'website',
          customer_updates: customerUpdates,
          lead_updates: { ...leadUpdates, status: 'discovering' },
          needs_handover: false,
          handover_reason: null,
          show_service_list: false,
          conversation_summary: 'Website development enquiry in discovery.',
          provider: 'fallback'
        };
      }
      if (!mergedLead.purpose) {
        return {
          reply: `Got it—a ${mergedLead.project_type.toLowerCase()}. What is the main purpose of the site, and do you already have a domain name?`,
          intent: 'discovery',
          customer_updates: customerUpdates,
          lead_updates: { ...leadUpdates, status: 'discovering' },
          needs_handover: false,
          handover_reason: null,
          show_service_list: false,
          conversation_summary: `Customer wants a ${mergedLead.project_type}.`,
          provider: 'fallback'
        };
      }
      if (mergedLead.has_domain === null || mergedLead.has_domain === undefined) {
        return {
          reply:
            'Thanks for sharing that! Do you already have a domain name and hosting, and are there any specific features or pages you would like included?',
          intent: 'discovery',
          customer_updates: customerUpdates,
          lead_updates: { ...leadUpdates, status: 'discovering' },
          needs_handover: false,
          handover_reason: null,
          show_service_list: false,
          conversation_summary: `Gathering domain and features for ${mergedLead.project_type}.`,
          provider: 'fallback'
        };
      }
      if (!mergedLead.timeline) {
        const alreadyAskedTimeline = /when would you like.*completed|target completion date|timeframe/i.test(
          lastAssistantMsg
        );
        if (alreadyAskedTimeline) {
          if (/^(yes|yeah|yep|sure|i do)[!.?\s]*$/i.test(lower)) {
            return {
              reply:
                'Awesome! What target date or timeframe are you aiming for, and what budget range did you have in mind?',
              intent: 'discovery',
              customer_updates: customerUpdates,
              lead_updates: { ...leadUpdates, status: 'discovering' },
              needs_handover: false,
              handover_reason: null,
              show_service_list: false,
              conversation_summary: `Following up on specific timeline and budget for ${mergedLead.project_type}.`,
              provider: 'fallback'
            };
          }
          mergedLead.timeline = /^(no|nope|not sure|flexible|none|anytime)[!.?\s]*$/i.test(lower)
            ? 'Flexible / TBD'
            : text.slice(0, 120);
          leadUpdates.timeline = mergedLead.timeline;
          const summary = buildRequirementsSummary(
            mergedLead,
            { ...customer, ...customerUpdates },
            knowledgeBase
          );
          return {
            reply: `Thanks for sharing those details! Here's a quick summary of your project so far:\n\n${summary}\n\nWould you like me to connect you with the developer so they can follow up with next steps and a quotation?`,
            intent: 'discovery',
            customer_updates: customerUpdates,
            lead_updates: { ...leadUpdates, status: 'qualified', ready_for_summary: true, summary },
            needs_handover: false,
            handover_reason: null,
            show_service_list: false,
            conversation_summary: `Qualified ${cat} enquiry ready for developer follow-up.`,
            provider: 'fallback'
          };
        }
        return {
          reply:
            'Great! When would you like the website completed, and do you have an estimated budget in mind (optional)?',
          intent: 'discovery',
          customer_updates: customerUpdates,
          lead_updates: { ...leadUpdates, status: 'discovering' },
          needs_handover: false,
          handover_reason: null,
          show_service_list: false,
          conversation_summary: `Gathering timeline and optional budget for ${mergedLead.project_type}.`,
          provider: 'fallback'
        };
      }
    }

    // Software / AI / General IT discovery
    if (!mergedLead.business_problem) {
      return {
        reply:
          cat === 'general_it'
            ? GENERAL_IT_FALLBACK
            : 'That sounds like a great project! What business problem are you trying to solve, and what main features would you like the system to have?',
        intent: cat,
        customer_updates: customerUpdates,
        lead_updates: { ...leadUpdates, status: 'discovering' },
        needs_handover: false,
        handover_reason: null,
        show_service_list: false,
        conversation_summary: `${cat} enquiry started.`,
        provider: 'fallback'
      };
    }
    if (!mergedLead.existing_software && mergedLead.features.length === 0) {
      return {
        reply:
          'Thanks! Do you currently use any software or tools for this, and what key features would be most helpful?',
        intent: 'discovery',
        customer_updates: customerUpdates,
        lead_updates: { ...leadUpdates, status: 'discovering' },
        needs_handover: false,
        handover_reason: null,
        show_service_list: false,
        conversation_summary: `Gathering software stack and features for ${cat}.`,
        provider: 'fallback'
      };
    }
    if (!mergedLead.timeline) {
      return {
        reply: 'Makes sense! What is your expected timeline for getting this up and running?',
        intent: 'discovery',
        customer_updates: customerUpdates,
        lead_updates: { ...leadUpdates, status: 'discovering' },
        needs_handover: false,
        handover_reason: null,
        show_service_list: false,
        conversation_summary: `Gathering timeline for ${cat} project.`,
        provider: 'fallback'
      };
    }
  }

  // 10. Polite thank-you / acknowledgement
  if (/^(thanks|thank you|thx|appreciate it|ok thanks|okay thanks)[!.?]*$/i.test(lower)) {
    return {
      reply:
        "You're very welcome! Let me know anytime if you'd like to discuss a project or speak with the developer.",
      intent: 'general',
      customer_updates: customerUpdates,
      lead_updates: {},
      needs_handover: false,
      handover_reason: null,
      show_service_list: false,
      conversation_summary: lead?.summary || 'Customer thanked the assistant.',
      provider: 'fallback'
    };
  }

  // 11. Unclear / unrecognized message
  return {
    reply: FALLBACK_CONFUSED_MESSAGE,
    intent: 'unknown',
    customer_updates: customerUpdates,
    lead_updates: {},
    needs_handover: false,
    handover_reason: null,
    show_service_list: false,
    conversation_summary: lead?.summary || 'Unclear message; asked customer to clarify.',
    provider: 'fallback'
  };
}

module.exports = {
  generateFallbackResponse,
  extractInlineDetails,
  buildRequirementsSummary,
  parseChatbotPricingFromKB
};
