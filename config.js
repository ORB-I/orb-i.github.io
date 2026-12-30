// Crumblt web config - public values only (anon key is browser-safe; RLS
// protects data). NEVER add the service_role key to this file.
window.CRUMBLT_SUPABASE = {
  url: "https://dnygccxutlpgzifpfkso.supabase.co",
  anonKey: "sb_publishable_xYtVngC4OlZNGE3OzQBGPA_SGBphwGq"
};

// Public Crumblt supervisor endpoint used by the Admin -> Servers pane.
// Staff sign in with their Supabase account; the supervisor mints a
// short-lived in-memory bearer (never stored in the browser).
window.CRUMBLT_SUPERVISOR_URL = "https://crumblt-dev.tuzy.dev";