// In plain English: Holds the web address of ProfScout's own visitor counter, so the page and the stats page agree on it.
//
// The one place the analytics worker's address lives. Both the beacon and the
// stats page read it from here.
export const ANALYTICS = 'https://WORKERS_SUBDOMAIN.workers.dev';

export const configured = !ANALYTICS.includes('WORKERS_SUBDOMAIN');
