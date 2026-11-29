/**
 * Approved business constants, exact welcome copy, and default knowledge base entries.
 */

const WELCOME_MESSAGE = `Hello! 👋 Welcome!

Thank you for reaching out.

I'm the virtual assistant for a software engineer and AI solutions developer.

I can help you explore our services, discuss your project ideas, answer questions and connect you with the developer.

What would you like help with today?`;

const FALLBACK_CONFUSED_MESSAGE =
  "I'm sorry, I didn't quite understand that. Could you explain what you mean? I'm happy to help.";

const FALLBACK_ERROR_MESSAGE =
  "I'm having a quick technical issue on my end right now. Please try sending that again in a moment, or let me know if you'd like to speak directly with the developer.";

const AI_IDENTITY_DISCLOSURE =
  "I'm an AI-powered virtual assistant supporting the software engineer and AI solutions developer. I can explain our services, gather details about your project, and connect you directly with the developer whenever you're ready.";

const DEFAULT_KNOWLEDGE_BASE = [
  {
    slug: 'business-overview',
    category: 'business_info',
    title: 'Business Overview',
    content:
      'We are a software engineering and AI solutions practice helping businesses build professional websites, custom software, AI integrations, and workflow automation that help them work smarter and grow digitally.',
    is_active: true,
    sort_order: 1
  },
  {
    slug: 'service-website-development',
    category: 'service',
    title: 'Website Development',
    content:
      'We design and build modern, mobile-friendly websites tailored to your goals: business websites, personal portfolio websites, e-commerce websites, landing pages, educational websites, and responsive website development.',
    is_active: true,
    sort_order: 10
  },
  {
    slug: 'service-software-development',
    category: 'service',
    title: 'Software Development',
    content:
      'We develop custom business software and web-based applications: management systems, school management systems, attendance management systems, inventory management systems, and tailored operational tools.',
    is_active: true,
    sort_order: 20
  },
  {
    slug: 'service-ai-solutions',
    category: 'service',
    title: 'AI Solutions',
    content:
      'We build practical AI solutions: AI chatbot development, AI-powered business assistants, AI integration into existing applications, AI workflow automation, intelligent customer support systems, and custom AI-powered applications.',
    is_active: true,
    sort_order: 30
  },
  {
    slug: 'service-business-automation',
    category: 'service',
    title: 'Business Automation',
    content:
      'We streamline business operations through automated customer communication, business workflow automation, data processing automation, administrative automation, technical consultation, and digital transformation solutions.',
    is_active: true,
    sort_order: 40
  },
  {
    slug: 'pricing-policy',
    category: 'pricing',
    title: 'Pricing & Quotations',
    content:
      "Pricing depends on the project's requirements, complexity, and features. We never guess or invent fixed quotes; once we understand what you want to build, the developer will provide a tailored quotation.",
    is_active: true,
    sort_order: 50
  },
  {
    slug: 'faq-getting-started',
    category: 'faq',
    title: 'How to Get Started',
    content:
      'Share what you want to build or the problem you want to solve. We will ask a few helpful questions about your goals, preferred features, timeline, and optional budget, then connect you with the developer for a tailored quotation.',
    is_active: true,
    sort_order: 60
  },
  {
    slug: 'policy-honesty-and-privacy',
    category: 'policy',
    title: 'AI Identity & Privacy',
    content:
      'This assistant is an AI-powered virtual assistant. It never invents prices, completed projects, testimonials, or guarantees. Customer details are only used to assist with your enquiry and can be deleted upon request.',
    is_active: true,
    sort_order: 70
  }
];

const QUICK_SERVICE_BUTTONS = [
  { id: 'svc_website', title: 'Website Development' },
  { id: 'svc_ai', title: 'AI & Chatbots' },
  { id: 'svc_human', title: 'Talk to Developer' }
];

const SERVICE_LIST_SECTIONS = [
  {
    title: 'Our Core Services',
    rows: [
      {
        id: 'svc_website',
        title: 'Website Development',
        description: 'Business, e-commerce, portfolio, landing & educational sites'
      },
      {
        id: 'svc_software',
        title: 'Software Development',
        description: 'Custom web apps, school, attendance & inventory systems'
      },
      {
        id: 'svc_ai',
        title: 'AI Solutions',
        description: 'AI chatbots, virtual assistants & AI workflow automation'
      },
      {
        id: 'svc_automation',
        title: 'Business Automation',
        description: 'Customer comms, data processing & admin automation'
      },
      {
        id: 'svc_human',
        title: 'Speak with Developer',
        description: 'Request direct consultation with the developer'
      }
    ]
  }
];

module.exports = {
  WELCOME_MESSAGE,
  FALLBACK_CONFUSED_MESSAGE,
  FALLBACK_ERROR_MESSAGE,
  AI_IDENTITY_DISCLOSURE,
  DEFAULT_KNOWLEDGE_BASE,
  QUICK_SERVICE_BUTTONS,
  SERVICE_LIST_SECTIONS
};
