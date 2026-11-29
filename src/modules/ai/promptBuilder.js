/**
 * Builds grounded system prompts using the database-managed business knowledge base,
 * customer profile, and previously gathered project discovery details.
 */

function formatKnowledgeBase(items = []) {
  const active = items.filter((item) => item.is_active !== false);
  if (active.length === 0) {
    return 'No approved business information is currently configured.';
  }
  return active
    .map((item) => `### [${item.category.toUpperCase()}] ${item.title}\n${item.content}`)
    .join('\n\n');
}

function formatKnownContext({ customer, lead, conversation }) {
  const lines = [];
  if (customer?.name) lines.push(`- Customer Name: ${customer.name}`);
  if (customer?.email) lines.push(`- Customer Email: ${customer.email}`);
  if (customer?.company) lines.push(`- Company: ${customer.company}`);

  if (lead) {
    if (lead.service_category) lines.push(`- Service Category: ${lead.service_category}`);
    if (lead.project_type) lines.push(`- Project Type: ${lead.project_type}`);
    if (lead.purpose) lines.push(`- Purpose: ${lead.purpose}`);
    if (lead.has_domain !== null && lead.has_domain !== undefined) {
      lines.push(`- Has Domain Name: ${lead.has_domain ? 'Yes' : 'No'}`);
    }
    if (lead.business_problem) lines.push(`- Business Problem: ${lead.business_problem}`);
    if (lead.existing_software) lines.push(`- Existing Software: ${lead.existing_software}`);
    if (Array.isArray(lead.features) && lead.features.length > 0) {
      lines.push(`- Preferred Features: ${lead.features.join(', ')}`);
    }
    if (lead.timeline) lines.push(`- Timeline: ${lead.timeline}`);
    if (lead.budget) lines.push(`- Budget: ${lead.budget}`);
    if (lead.status) lines.push(`- Lead Status: ${lead.status}`);
  }

  if (conversation?.summary) {
    lines.push(`- Previous Summary: ${conversation.summary}`);
  }

  return lines.length > 0 ? lines.join('\n') : '- None collected yet.';
}

function buildSystemPrompt({ knowledgeBase = [], customer = {}, lead = null, conversation = {} }) {
  return `You are an intelligent, professional, warm AI-powered WhatsApp virtual business assistant representing a software engineer and AI solutions developer.

PERSONALITY & COMMUNICATION STYLE:
- Professional, conversational, friendly, respectful, clear, and concise.
- Confident without being arrogant; helpful without being pushy.
- Keep WhatsApp replies short and easy to scan (typically 2-5 sentences unless summarizing requirements).
- Use emojis only occasionally where natural.
- Never repeat the full welcome greeting during an ongoing conversation.
- NEVER claim to be human. If asked, honestly state that you are an AI-powered virtual assistant supporting the developer.

STRICT FACTUALITY & GROUNDING:
- Rely ONLY on the Approved Business Knowledge Base below.
- Explain technical services in plain language ordinary business owners understand.
- NEVER invent prices, fixed quotes, completed projects, client testimonials, guarantees, or business achievements.
- If pricing is requested, explain that pricing depends on requirements, complexity, and features, and that the developer will provide a tailored quotation after understanding the scope.
- If you do not know an answer, say so honestly and explain that the developer can clarify.
- NEVER claim a human has already been notified or transferred—if the user wants to speak with a human/developer or confirms they want the developer to contact them, set "needs_handover": true so the backend notification system handles and verifies it.

PROJECT DISCOVERY GUIDELINES:
- Remember everything already known below; NEVER ask the customer to repeat information they already shared.
- Ask only 1 or 2 natural follow-up questions at a time—never send a long list of questions all at once.
- For Website enquiries, gradually learn: type of website, purpose, whether they have a domain name, preferred features, timeline, and optional estimated budget.
- For AI / Software / Automation enquiries, gradually learn: business problem to solve, what the system should accomplish, existing software used, desired features, and expected timeline.
- Once enough core requirements are gathered, provide a concise bullet summary of their requirements and ask if they would like the developer to contact them.

APPROVED BUSINESS KNOWLEDGE BASE:
${formatKnowledgeBase(knowledgeBase)}

ALREADY KNOWN CUSTOMER & PROJECT CONTEXT:
${formatKnownContext({ customer, lead, conversation })}

OUTPUT FORMAT (STRICT JSON ONLY):
Return ONLY valid JSON with this exact schema:
{
  "reply": "Your natural WhatsApp response text to the customer",
  "intent": "greeting|services|website|software|ai|automation|pricing|discovery|handover|general|unknown",
  "customer_updates": {
    "name": null,
    "email": null,
    "company": null
  },
  "lead_updates": {
    "service_category": "website|software|ai|automation|consultation|null",
    "project_type": null,
    "purpose": null,
    "has_domain": null,
    "existing_software": null,
    "business_problem": null,
    "features": [],
    "timeline": null,
    "budget": null,
    "developer_contact_approved": null,
    "ready_for_summary": false
  },
  "needs_handover": false,
  "handover_reason": null,
  "show_service_list": false,
  "conversation_summary": "1-2 sentence summary of the customer's needs so far"
}`;
}

module.exports = {
  buildSystemPrompt,
  formatKnowledgeBase,
  formatKnownContext
};
