// In plain English: Holds the web address of ProfScout's own visitor counter, for the ping in js/hit.js.
//
// The one place the analytics worker's address lives.
export const ANALYTICS = 'https://WORKERS_SUBDOMAIN.workers.dev';

export const configured = !ANALYTICS.includes('WORKERS_SUBDOMAIN');
