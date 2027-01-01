// Copy this file to config.js and fill in your Supabase project values:
//   Supabase Dashboard -> Project Settings -> API
// The anon key is safe to ship in the browser (Row Level Security protects
// the data). NEVER put the service_role key here.
window.CRUMBLT_SUPABASE = {
  url: "https://YOUR-PROJECT-REF.supabase.co",
  anonKey: "YOUR-ANON-PUBLIC-KEY"
};

// Public Crumblt supervisor endpoint used by the Admin -> Servers pane.
window.CRUMBLT_SUPERVISOR_URL = "https://YOUR-SUPERVISOR-HOST";