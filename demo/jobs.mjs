// Jobs an owner can give agents. Each names the apps it works with and which of their calls it needs:
// "look" calls agents may just use, "act" calls that change something and so start as ask first.
// Only a starting point: Rose's chat and the owner decide, and the gatekeeper in core enforces.
const W = words => new RegExp(`(^|_)(${words})(_|$)`, 'i');

export const JOBS = [
  { id: 'emails', lookLabel: 'Read your emails', actLabel: 'Draft replies', title: 'Answer customer emails', line: 'Read your inbox and draft replies for you to check.',
    apps: ['gmail', 'outlook'], look: W('FETCH|LIST|GET|SEARCH|THREADS?|MESSAGES?|EMAILS?|LABELS?'), act: W('DRAFTS?|REPLY'), avoid: W('FILTERS?|SETTINGS?|DELEGATES?|FORWARDING|VACATION') },
  { id: 'calendar', lookLabel: 'See your calendar', actLabel: 'Add and move jobs', title: 'Book jobs on your calendar', line: 'Find free times and put jobs on your calendar.',
    apps: ['googlecalendar', 'outlook', 'calendly'], look: W('EVENTS?|FREE|BUSY|FREEBUSY|AVAILABILITY|FIND|LIST|GET|CALENDARS?'), act: W('CREATE_EVENT|QUICK_ADD|UPDATE_EVENT|PATCH_EVENT'), avoid: W('ACL|SETTINGS?|WATCH') },
  { id: 'customers', lookLabel: 'Look up customers', actLabel: 'Add and update customers', title: 'Keep customer records up to date', line: 'Look up customers and add or update their details.',
    apps: ['hubspot', 'salesforce', 'pipedrive', 'googlesheets', 'airtable', 'zoho'], look: W('CONTACTS?|COMPANY|COMPANIES|DEALS?|ROWS?|RECORDS?|SEARCH|LIST|GET|VALUES|SHEETS?'),
    act: W('CREATE_CONTACT|UPDATE_CONTACT|CREATE_DEAL|UPDATE_DEAL|APPEND|ADD_ROW|UPDATE_ROW|CREATE_RECORD|UPDATE_RECORD|UPDATE_VALUES|BATCH_UPDATE'), avoid: W('OWNERS?|USERS?|PROPERTIES|SCHEMA|WEBHOOKS?') },
  { id: 'money', lookLabel: 'Look up customers and prices', actLabel: 'Make quotes and invoices', title: 'Send quotes and invoices', line: 'Look up customers and prices, and prepare quotes and invoices.',
    apps: ['quickbooks', 'square', 'stripe', 'xero', 'freshbooks', 'wave'], look: W('CUSTOMERS?|INVOICES?|ESTIMATES?|QUOTES?|ITEMS?|PRODUCTS?|CATALOG|LIST|GET|SEARCH'),
    act: W('CREATE_INVOICE|CREATE_ESTIMATE|CREATE_QUOTE|SEND_INVOICE|UPDATE_INVOICE'), avoid: W('REFUNDS?|PAYOUTS?|TRANSFERS?|CHARGES?|GIFT|LOYALTY|SUBSCRIPTIONS?') },
  { id: 'catchup', lookLabel: 'Read your messages', title: 'Catch you up on messages', line: 'Read your messages and tell you what needs you. Changes nothing.',
    apps: ['slack', 'gmail', 'outlook', 'microsoft_teams', 'discord'], look: W('FETCH|LIST|GET|SEARCH|HISTORY|THREADS?|MESSAGES?|CHANNELS?|CONVERSATIONS?|EMAILS?'), act: null, avoid: W('ADMIN|USERS?|SETTINGS?') },
  { id: 'files', lookLabel: 'Search and read your files', title: 'Find files and documents', line: 'Search your files and read them to answer questions. Changes nothing.',
    apps: ['googledrive', 'dropbox', 'one_drive', 'notion', 'googledocs'], look: W('FIND|SEARCH|LIST|GET|READ|DOWNLOAD|FILES?|FOLDERS?|PAGES?|DOCUMENTS?|EXPORT'), act: null, avoid: W('PERMISSIONS?|SHARING|SHARE') },
  { id: 'posts', lookLabel: 'See your pages and channels', actLabel: 'Write posts', title: 'Post updates for you', line: 'Write posts and messages that wait for your OK.',
    apps: ['slack', 'facebook', 'instagram', 'linkedin', 'twitter'], look: W('LIST|GET|CHANNELS?|PAGES?|POSTS?'), act: W('POST|SEND_MESSAGE|CREATE_POST|PUBLISH'), avoid: W('ADMIN|USERS?|ADS?|DELETE') },
];

export const jobById = id => JOBS.find(j => j.id === id) ?? null;

// Which calls of the owner's connected apps fit a job, without the AI. Never deletes, never admin or permission calls,
// never risky calls as freely allowed: the same floor as everywhere else.
export function jobCalls(job, apps, core) {
  const out = [];
  for (const a of apps.filter(x => x.tools && job.apps.includes(x.toolkit))) {
    const fine = a.tools.filter(t => t.kind !== 'delete' && !core.admin(t) && !(job.avoid && job.avoid.test(t.slug)));
    const look = fine.filter(t => t.kind === 'read' && job.look.test(t.slug)).slice(0, 25);
    const act = job.act ? fine.filter(t => t.kind !== 'read' && job.act.test(t.slug)).slice(0, 10) : [];
    if (look.length) out.push({ toolkit: a.toolkit, tools: look.map(t => t.slug), mode: 'allow', label: job.lookLabel });
    if (act.length) out.push({ toolkit: a.toolkit, tools: act.map(t => t.slug), mode: 'ask', label: job.actLabel });
  }
  return out;
}
