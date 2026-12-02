-- Migration 006: Remove fixed WhatsApp chatbot pricing (GHS 500 / GHS 600 / GHS 100)
-- All services including WhatsApp chatbots now defer to tailored quotations from Eric.

UPDATE knowledge_base
SET
  content = 'WhatsApp chatbot pricing is NOT fixed and no prices should be quoted automatically. Pricing depends on the customer''s business needs, desired features, complexity, integrations, and hosting requirements. Never quote GHS 500, GHS 600, GHS 100, or any fixed amount—always gather the customer''s requirements first so Eric can provide a tailored quotation directly.',
  is_active = TRUE,
  updated_at = NOW()
WHERE slug = 'pricing-whatsapp-chatbot';

UPDATE knowledge_base
SET
  content = 'Pricing is NOT fixed for any service—including WhatsApp chatbots, websites, custom software, AI applications, and general IT projects. Never quote or invent any price or fee automatically. Always gather the customer''s requirements, goals, and optional budget so Eric can provide a tailored quotation directly. Never pressure customers for immediate payment and NEVER invent payment accounts, mobile money (MoMo) numbers, or bank details; explain that Eric provides official payment instructions.',
  is_active = TRUE,
  updated_at = NOW()
WHERE slug = 'pricing-policy';

UPDATE knowledge_base
SET
  content = 'Tell us what you want to build or the IT problem you want solved. For WhatsApp chatbots, we gather your business name, industry, goals, desired features, and timeline, summarize your project, and connect you with Eric for a tailored quotation and next steps.',
  is_active = TRUE,
  updated_at = NOW()
WHERE slug = 'faq-getting-started';
