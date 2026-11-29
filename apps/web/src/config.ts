// Full-site maintenance switch. When true, App renders the waitlist screen
// for every route instead of the portals. Flip via apps/web/.env
// (VITE_MAINTENANCE_MODE) and restart the dev server / rebuild.
export const MAINTENANCE_MODE = ['1', 'true', 'yes'].includes(
  (import.meta.env.VITE_MAINTENANCE_MODE ?? '').trim().toLowerCase(),
);
