const {
  AI_IDENTITY_DISCLOSURE,
  FALLBACK_CONFUSED_MESSAGE
} = require('../../config/constants');
const { isValidEmail } = require('../../utils/sanitize');

/**
 * Context-aware fallback NLU engine used when no external LLM key is configured
 * or when an upstream AI provider temporarily fails.
 * Handles typos, informal phrasing, progressive project discovery, and strict grounding.
 */

function extractInlineDetails(text, existingLead = {}) {
  const lower = text.toLowerCase();
  const customerUpdates = {};
  const leadUpdates = { features: [] };

  // Name extraction ("my name is Jane", "I'm John")
  const nameMatch = text.match(/(?:my name is|i am|i'm|call me)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/i);
  if (nameMatch && !/^(looking|interested|trying|building|needing|wanting|good|fine|doing|well)$/i.test(nameMatch[1])) {
    customerUpdates.name = nameMatch[1].trim();
  }

  // Email extraction
  const emailMatch = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  if (emailMatch && isValidEmail(emailMatch[0])) {
    customerUpdates.email = emailMatch[0].toLowerCase();
  }

  // Domain detection (MUST check negative phrasing before positive so "I don't have a domain" sets false)
  if (/\b(no domain|don'?t have a domain|do not have a domain|haven'?t got a domain|need a domain|not yet.*domain|don'?t own a domain)\b/i.test(lower)) {
    leadUpdates.has_domain = false;
  } else if (/\b(have a domain|already have a domain|got a domain|own a domain|yes.*domain|domain is)\b/i.test(lower)) {
    leadUpdates.has_domain = true;
  }

  // Timeline detection (handles "By 10th December", "December 10", "3 weeks", "end of month", etc.)
  const monthPat = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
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
    /(?:budget(?:\s+is|\s+of|\s+around)?\s*)?(?:\$|usd|ghs|cedis|eur|£|€)\s*[\d,]+(?:\s*-\s*[\d,]+)?|[\d,]+\s*(?:usd|dollars|ghs|cedis|euros|pounds)/i
  );
  if (budgetMatch) {
    leadUpdates.budget = budgetMatch[0].trim();
  }

  // Website / software / AI subtype detection (only set service_category if not already established)
  if (!existingLead?.service_category) {
    if (/\b(e-?commerce|online store|online shop|sell products|shopify|storefront)\b/i.test(lower)) {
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
    } else if (/\b(chatbot|chat bot|whatsapp bot|virtual assistant|ai assistant|ai agent)\b/i.test(lower)) {
      leadUpdates.service_category = 'ai';
      leadUpdates.project_type = 'AI chatbot / virtual assistant';
    } else if (/\b(automate|automation|workflow|streamline|repetitive)\b/i.test(lower)) {
      leadUpdates.service_category = 'automation';
      leadUpdates.project_type = 'Business workflow automation';
    } else if (/\b(web\s?sit|webiste|wbsite|website|site for my|business online|get.*online|company site)\b/i.test(lower)) {
      leadUpdates.service_category = 'website';
      if (!existingLead?.project_type && /\b(company|business|clinic|restaurant|salon|shop|agency|firm)\b/i.test(lower)) {
        leadUpdates.project_type = 'Business website';
      }
    } else if (/\b(software|web app|management system|dashboard|crm|erp)\b/i.test(lower)) {
      leadUpdates.service_category = 'software';
      leadUpdates.project_type = existingLead?.project_type || 'Custom web application / software';
    } else if (/\b(\bai\b|artificial intelligence|machine learning|llm|gpt)\b/i.test(lower)) {
      leadUpdates.service_category = 'ai';
    }
  }

  // Feature cues
  const featureKeywords = [
    ['booking', 'Online booking / appointments'],
    ['payment', 'Online payments'],
    ['momo', 'Mobile money payments'],
    ['chat', 'Live / AI chat'],
    ['whatsapp', 'WhatsApp integration'],
    ['dashboard', 'Admin dashboard'],
    ['login', 'User accounts / login'],
    ['contact form', 'Contact form'],
    ['blog', 'Blog / news section'],
    ['report', 'Analytics & reports'],
    ['qr', 'QR code support'],
    ['notification', 'Automated notifications']
  ];
  for (const [kw, label] of featureKeywords) {
    if (lower.includes(kw)) leadUpdates.features.push(label);
  }

  // Existing software cues for AI / automation
  const swMatch = text.match(/\b(excel|google sheets|wordpress|shopify|hubspot|salesforce|quickbooks|zoho|whatsapp business|notion|airtable)\b/i);
  if (swMatch) {
    leadUpdates.existing_software = swMatch[0];
  }

  // If currently in discovery and user writes a descriptive sentence, capture purpose / business problem
  const isPureShortMeta =
    text.length < 32 &&
    (Boolean(timelineMatch) ||
      Boolean(budgetMatch) ||
      leadUpdates.has_domain !== undefined ||
      /^(yes|no|yeah|nope|not sure|none|nothing)[!.?\s]*$/i.test(lower));

  if (existingLead?.service_category === 'website' && !existingLead.purpose && text.length >= 18 && !isPureShortMeta) {
    leadUpdates.purpose = text.slice(0, 240);
  }
  if (
    ['ai', 'automation', 'software'].includes(existingLead?.service_category) &&
    !existingLead.business_problem &&
    text.length >= 18 &&
    !isPureShortMeta
  ) {
    leadUpdates.business_problem = text.slice(0, 240);
  }

  return { customerUpdates, leadUpdates };
}

function buildRequirementsSummary(lead, customer) {
  const parts = [];
  if (customer?.name) parts.push(`• Name: ${customer.name}`);
  if (lead.service_category) parts.push(`• Service: ${lead.service_category}`);
  if (lead.project_type) parts.push(`• Project Type: ${lead.project_type}`);
  if (lead.purpose) parts.push(`• Purpose: ${lead.purpose}`);
  if (lead.business_problem) parts.push(`• Goal / Problem: ${lead.business_problem}`);
  if (lead.has_domain !== null && lead.has_domain !== undefined) {
    parts.push(`• Domain Name: ${lead.has_domain ? 'Already owned' : 'Needs domain setup'}`);
  }
  if (lead.existing_software) parts.push(`• Current Software: ${lead.existing_software}`);
  if (Array.isArray(lead.features) && lead.features.length > 0) {
    parts.push(`• Preferred Features: ${lead.features.join(', ')}`);
  }
  if (lead.timeline) parts.push(`• Expected Timeline: ${lead.timeline}`);
  if (lead.budget) parts.push(`• Estimated Budget: ${lead.budget}`);
  return parts.join('\n');
}

function generateFallbackResponse({ userMessage, historyMessages = [], customer = {}, lead = null, knowledgeBase = [] }) {
  let text = String(userMessage || '').trim();
  const lastAssistantMsg = [...(historyMessages || [])]
    .reverse()
    .find((m) => m.direction === 'outbound')?.content || '';

  // Map quick numeric option replies from Baileys formatted menus
  if (!lead?.service_category) {
    if (text === '1') text = 'I am interested in Website Development';
    else if (text === '2') text = 'I am interested in AI Solutions and Chatbots';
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

  // 1. Honesty check: "Are you a human or AI/bot?"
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
    /^(yes|yeah|yep|sure|please|ok|okay|connect me|go ahead|yes please)\b/i.test(lower)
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

  // 3. Ordinary greetings & general conversation (Section 9)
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
      reply: "I'm doing well, thank you! How can I assist you with your website or AI project today?",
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
    const customOverview = knowledgeBase.find((k) => k.slug === 'business-overview' && k.is_active);
    const reply =
      'We develop professional websites, custom software, AI-powered solutions, and business automation that help businesses work smarter and grow digitally.\n\n' +
      'Which area are you most interested in exploring—a website, custom software, an AI solution, or automating a business workflow?';
    return {
      reply: customOverview ? reply : reply,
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

  // 4. Extract structured details from this message
  const { customerUpdates, leadUpdates } = extractInlineDetails(text, lead || {});
  const mergedLead = {
    ...(lead || {}),
    ...Object.fromEntries(Object.entries(leadUpdates).filter(([, v]) => v !== undefined && v !== null && (!Array.isArray(v) || v.length > 0))),
    features: Array.from(new Set([...(lead?.features || []), ...(leadUpdates.features || [])]))
  };

  // 5. Pricing questions (never invent prices)
  if (/\b(how much|price|pricing|cost|quote|quotation|charge|fee|rates?)\b/i.test(lower)) {
    const svc = mergedLead.service_category;
    const followUp =
      svc === 'website'
        ? 'What type of website are you looking to build and what is its main goal?'
        : 'Could you tell me a little about what you want to build so the developer can provide a suitable quotation?';
    return {
      reply: `Pricing depends on the project's requirements, complexity, and features. ${followUp}`,
      intent: 'pricing',
      customer_updates: customerUpdates,
      lead_updates: leadUpdates,
      needs_handover: false,
      handover_reason: null,
      show_service_list: false,
      conversation_summary: `Customer asked about pricing${svc ? ` for ${svc}` : ''}.`,
      provider: 'fallback'
    };
  }

  // 6. Specific AI chatbot inquiry (Section 9)
  if (/\b(do you build|can you build|can you make|do you develop).*(chat\s?bots?|ai\s?bots?)\b/i.test(lower)) {
    return {
      reply:
        'Absolutely! We develop intelligent AI chatbots for customer support, automated enquiries, virtual business assistants, and workflow automation. What kind of chatbot are you interested in?',
      intent: 'ai',
      customer_updates: customerUpdates,
      lead_updates: { ...leadUpdates, service_category: 'ai', project_type: 'AI chatbot' },
      needs_handover: false,
      handover_reason: null,
      show_service_list: false,
      conversation_summary: 'Customer interested in AI chatbot development.',
      provider: 'fallback'
    };
  }

  // 7. Progressive discovery when a service category is identified
  if (mergedLead.service_category) {
    const cat = mergedLead.service_category;
    const isWebsite = cat === 'website';

    // Check if we have enough core details to summarize
    const websiteFieldsCount = [
      mergedLead.project_type,
      mergedLead.purpose,
      mergedLead.has_domain !== null && mergedLead.has_domain !== undefined ? 'yes' : null,
      mergedLead.features?.length ? 'yes' : null,
      mergedLead.timeline
    ].filter(Boolean).length;

    const aiSoftFieldsCount = [
      mergedLead.project_type,
      mergedLead.business_problem || mergedLead.purpose,
      mergedLead.features?.length ? 'yes' : null,
      mergedLead.timeline
    ].filter(Boolean).length;

    if ((isWebsite && websiteFieldsCount >= 4) || (!isWebsite && aiSoftFieldsCount >= 3)) {
      const summary = buildRequirementsSummary(mergedLead, { ...customer, ...customerUpdates });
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

    // Ask 1-2 natural next questions (never repeating known fields)
    if (isWebsite) {
      if (!mergedLead.project_type) {
        return {
          reply:
            "I'd be happy to help with your website! What type of website do you need (for example, a business site, e-commerce store, portfolio, or landing page), and what is its main purpose?",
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
            'Thanks for sharing that! Do you already have a domain name, and are there any specific features you would like included (like online bookings, payments, or a contact form)?',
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
          // Treat any other follow-up reply to the timeline question as their timeline so we never loop
          mergedLead.timeline = /^(no|nope|not sure|flexible|none|anytime)[!.?\s]*$/i.test(lower)
            ? 'Flexible / TBD'
            : text.slice(0, 120);
          leadUpdates.timeline = mergedLead.timeline;
          const summary = buildRequirementsSummary(mergedLead, { ...customer, ...customerUpdates });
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
    } else {
      // AI / Software / Automation discovery
      if (!mergedLead.business_problem) {
        return {
          reply:
            "That sounds like a great project! What business problem are you trying to solve, and what would you like the system to accomplish?",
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
  }

  // 8. Polite thank-you / acknowledgement
  if (/^(thanks|thank you|thx|appreciate it|ok thanks|okay thanks)[!.?]*$/i.test(lower)) {
    return {
      reply: "You're very welcome! Let me know anytime if you'd like to discuss a project or speak with the developer.",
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

  // 9. Unclear / unrecognized message (Section 10 exact copy)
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
  buildRequirementsSummary
};
