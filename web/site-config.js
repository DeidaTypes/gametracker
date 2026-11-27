/*
 * Checkpoint web — the one place to fill in values.
 *
 * Every page reads from here. Leave a value empty and whatever needs it is
 * hidden (App Store button) or shows a "not set yet" note on the Draft pages
 * (contact email), so nothing here is ever faked.
 *
 * SUPPORT_EMAIL  Contact address shown on /privacy, /terms and /support.
 *                Use the same address as VITE_SUPPORT_EMAIL in the app's .env.
 * APP_STORE_ID   Digits only, e.g. 1234567890. Turns on "Get the app".
 * TESTFLIGHT_URL Public TestFlight join link. Turns on "Join the beta" until
 *                APP_STORE_ID is set (must match testflight.apple.com/join/…).
 * SUPABASE_URL / SUPABASE_ANON_KEY
 *                Used only by /reset-password to save a new password. These
 *                are the same PUBLIC values the app ships with
 *                (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY). Never put a
 *                service-role or secret key here.
 */
window.CHECKPOINT_SITE = {
  SUPPORT_EMAIL: 'support@getcheckpoint.app',
  APP_STORE_ID: '',
  TESTFLIGHT_URL: '',
  SUPABASE_URL: 'https://kxypykesyicetabrksfs.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imt4eXB5a2VzeWljZXRhYnJrc2ZzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc4NTgyNjUsImV4cCI6MjA5MzQzNDI2NX0.1ZMi2MFoEPNXqhvDNz9KROyiI_73dKjoYCzeuont0cU',
}
