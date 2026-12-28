/* Crumblt Phase 3 auth client.
   Uses the official Supabase JS client over CDN; config comes from
   /config.js (window.CRUMBLT_SUPABASE). With no keys configured the
   site runs in demo mode: nav shows "Log in (demo)" and the login
   page explains the one-time Supabase setup instead of erroring. */
(function () {
  var cfg = window.CRUMBLT_SUPABASE || {};
  var configured = !!(cfg.url && cfg.anonKey && cfg.anonKey.indexOf("YOUR-") !== 0);
  var client = null;
  var readyPromise = null;

  function ready() {
    if (!configured) return Promise.resolve(null);
    if (client) return Promise.resolve(client);
    if (!readyPromise) {
      readyPromise = new Promise(function (resolve) {
        function init() {
          try {
            client = window.supabase.createClient(cfg.url, cfg.anonKey);
          } catch (e) {
            client = null;
          }
          resolve(client);
        }
        if (window.supabase) { init(); return; }
        var s = document.createElement("script");
        s.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2";
        s.onload = init;
        s.onerror = function () { resolve(null); };
        document.head.appendChild(s);
      });
    }
    return readyPromise;
  }

  function authState() {
    return ready().then(function (c) {
      if (!c) return { user: null, profile: null };
      return c.auth.getSession().then(function (r) {
        var user = (r && r.data && r.data.session && r.data.session.user) || null;
        if (!user) return { user: null, profile: null };
        return c.from("profiles").select("*").eq("id", user.id).maybeSingle()
          .then(function (p) { return { user: user, profile: (p && p.data) || null }; })
          .catch(function () { return { user: user, profile: null }; });
      });
    });
  }

  function paintNav() {
    var nodes = document.querySelectorAll("[data-auth-nav]");
    if (!nodes.length) return;
    authState().then(function (st) {
      nodes.forEach(function (el) {
        if (st.user) {
          var name = displayNameFor(st.user, st.profile);
          el.innerHTML = "";
          var span = document.createElement("span");
          span.className = "nav-user";
          span.textContent = name + " ";
          var dash = document.createElement("a");
          dash.href = "/dashboard.html";
          dash.textContent = "Dashboard";
          span.appendChild(dash);
          span.appendChild(document.createTextNode(" "));
          var a = document.createElement("a");
          a.href = "/login.html";
          a.textContent = "Account";
          span.appendChild(a);
          el.appendChild(span);
        } else {
          el.innerHTML = '<a href="/login.html">' + (configured ? "Log in" : "Log in (demo)") + "</a>";
        }
      });
    });
  }

  // Username-only accounts: Supabase Auth is email-based, so a username is
  // mapped deterministically to a reserved synthetic address. It is never
  // mailed to; real benefits (e.g. Crumbl Coins) require a verified real
  // contact email added later (profiles.email_verified).
  var SYNTHETIC_DOMAIN = "@users.crumblt.com";
  function normalizeUsername(u) {
    return String(u || "").trim().toLowerCase();
  }
  function isUsernameIdentifier(idf) {
    var v = String(idf || "").trim();
    return v.length >= 3 && v.indexOf("@") === -1 && /^[a-z0-9_][a-z0-9_.\-]*$/.test(v.toLowerCase());
  }
  function syntheticEmailForUsername(u) {
    return normalizeUsername(u) + SYNTHETIC_DOMAIN;
  }
  function resolveLoginEmail(identifier) {
    var v = String(identifier || "").trim();
    if (v.indexOf("@") !== -1) return v;
    return syntheticEmailForUsername(v);
  }
  // Accounts created with a real email keep that email as the Auth
  // identity, so a bare username must resolve to it (via the public
  // profiles row) instead of the synthetic address. Username-only
  // accounts have no contact_email and fall back to the synthetic one.
  function resolveLoginEmailForClient(client, identifier) {
    var v = String(identifier || "").trim();
    if (v.indexOf("@") !== -1 || !client) return Promise.resolve(resolveLoginEmail(v));
    return client.from("profiles").select("contact_email")
      .eq("username", normalizeUsername(v)).maybeSingle()
      .then(function (r) {
        var contact = r && r.data && r.data.contact_email;
        var c = contact ? String(contact).trim().toLowerCase() : "";
        return (c && !isSyntheticEmail(c)) ? c : resolveLoginEmail(v);
      })
      .catch(function () { return resolveLoginEmail(v); });
  }
  function realContactEmail(profile, user) {
    var c = (profile && profile.contact_email) || "";
    if (c && !isSyntheticEmail(c)) return c;
    if (user && !isSyntheticEmail(user.email)) return user.email;
    return "";
  }
  function isSyntheticEmail(email) {
    return !!email && email.slice(-SYNTHETIC_DOMAIN.length) === SYNTHETIC_DOMAIN;
  }
  function benefitsEligible(profile, user) {
    // Synthetic addresses (@users.crumblt.com) are never real mailboxes:
    // Supabase auto-confirms them when email confirmation is off, which
    // would otherwise flip profiles.email_verified and unlock benefits.
    if (user && isSyntheticEmail(user.email)) return false;
    // A profile row is required: a leftover Auth user whose profile was
    // deleted ("ghost" account) must never inherit verified benefits
    // from its raw Auth timestamps.
    if (!profile) return false;
    if (typeof profile.email_verified === "boolean") return profile.email_verified;
    if (!user) return false;
    return !!(user.email_confirmed_at || user.confirmed_at);
  }
  function displayNameFor(user, profile) {
    if (profile && (profile.display_name || profile.username)) return profile.display_name || profile.username;
    if (!user) return "Account";
    if (user.user_metadata && user.user_metadata.username) return user.user_metadata.username;
    if (isSyntheticEmail(user.email)) return user.email.slice(0, -SYNTHETIC_DOMAIN.length);
    return user.email || "Account";
  }

  // Avatars: images live in the public 'avatars' storage bucket under
  // <uid>/<file>; profiles.avatar_url stores that path. Returns the
  // public URL for a stored path (or a full http(s) URL unchanged).
  function avatarUrl(client, path) {
    if (!path || !client) return null;
    var p = String(path);
    if (/^https?:\/\//.test(p)) return p;
    try {
      var r = client.storage.from("avatars").getPublicUrl(p);
      return (r && r.data && r.data.publicUrl) || null;
    } catch (e) { return null; }
  }
  // Paints an <img class="avatar-img"> into el when a URL is available;
  // otherwise leaves the initial-letter fallback untouched.
  function paintAvatar(el, url, fallbackText) {
    if (!el) return;
    if (!url) { el.textContent = fallbackText || el.textContent; return; }
    var img = document.createElement("img");
    img.className = "avatar-img";
    img.alt = "";
    img.src = url;
    img.onerror = function () { el.textContent = fallbackText || "C"; };
    el.innerHTML = "";
    el.appendChild(img);
  }

  window.CRUMBLT_AUTH = {
    configured: configured,
    client: ready,
    state: authState,
    normalizeUsername: normalizeUsername,
    isUsernameIdentifier: isUsernameIdentifier,
    syntheticEmailForUsername: syntheticEmailForUsername,
    resolveLoginEmail: resolveLoginEmail,
    resolveLoginEmailForClient: resolveLoginEmailForClient,
    isSyntheticEmail: isSyntheticEmail,
    benefitsEligible: benefitsEligible,
    displayNameFor: displayNameFor,
    avatarUrl: avatarUrl,
    paintAvatar: paintAvatar,
    realContactEmail: realContactEmail
  };

  document.addEventListener("DOMContentLoaded", paintNav);
})();