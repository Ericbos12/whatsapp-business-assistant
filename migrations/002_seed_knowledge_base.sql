-- Migration 002: Seed approved business knowledge base and default settings

INSERT INTO knowledge_base (slug, category, title, content, is_active, sort_order)
VALUES
  (
    'business-overview',
    'business_info',
    'Business Overview',
    'We are a software engineering and AI solutions practice helping businesses build professional websites, custom software, AI integrations, and workflow automation that help them work smarter and grow digitally.',
    TRUE,
    1
  ),
  (
    'service-website-development',
    'service',
    'Website Development',
    'We design and build modern, mobile-friendly websites tailored to your goals: business websites, personal portfolio websites, e-commerce online stores, high-converting landing pages, educational websites, and responsive web experiences.',
    TRUE,
    10
  ),
  (
    'service-software-development',
    'service',
    'Software Development',
    'We build custom business software and web-based applications designed around how your team actually works: business management systems, school management systems, attendance management systems, inventory management systems, and tailored internal portals.',
    TRUE,
    20
  ),
  (
    'service-ai-solutions',
    'service',
    'AI Solutions',
    'We build practical AI systems that save time and improve customer experience: AI chatbots, AI-powered business assistants, AI integration into existing applications, AI workflow automation, intelligent customer support systems, and custom AI-powered applications.',
    TRUE,
    30
  ),
  (
    'service-business-automation',
    'service',
    'Business Automation',
    'We streamline repetitive tasks across your business: automated customer communication, business workflow automation, data processing automation, administrative automation, technical consultation, and digital transformation solutions.',
    TRUE,
    40
  ),
  (
    'pricing-policy',
    'pricing',
    'Pricing & Quotations',
    'Pricing depends on the project requirements, complexity, integrations, and desired features. We do not quote fixed prices without understanding the scope. Once we learn what you want to build, the developer will prepare a clear, tailored quotation.',
    TRUE,
    50
  ),
  (
    'faq-getting-started',
    'faq',
    'How to Get Started',
    'Simply tell us what you want to build or the business challenge you want to solve. We will clarify a few key details (goals, features, timeline, and optional budget) and connect you directly with the developer for a consultation and quotation.',
    TRUE,
    60
  ),
  (
    'policy-honesty-and-privacy',
    'policy',
    'AI Identity & Privacy',
    'This assistant is an AI-powered virtual assistant. It never invents prices, completed projects, client testimonials, or guarantees. Customer messages and enquiry details are used strictly to assist with your project and can be deleted upon request.',
    TRUE,
    70
  )
ON CONFLICT (slug) DO NOTHING;

INSERT INTO assistant_settings (key, value)
VALUES
  ('global_automation_paused', 'false'::jsonb),
  ('business_name', '"Software Engineering & AI Solutions"'::jsonb),
  ('developer_title', '"Software Engineer & AI Solutions Developer"'::jsonb)
ON CONFLICT (key) DO NOTHING;
