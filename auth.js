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
  // Pinned Supabase JS bundle + subresource integrity hash. Update both
  // together (scripts/check_web_assets.mjs verifies the fetch of the URL
  // matches the hash when online).
  var SUPABASE_JS_URL = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0/dist/umd/supabase.js";
  var SUPABASE_JS_SRI = "sha384-8iyj9fdzaHyaEbnrpV+/XO7DfQDpyCLUCXjvf8ZUSCdo2V6Tl2aFEkgp+PKsaN+p";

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
        // Pin an exact version and require a matching SRI hash (W4-16); the
        // version is bumped deliberately in review, never floated by a CDN.
        s.src = SUPABASE_JS_URL;
        s.integrity = SUPABASE_JS_SRI;
        s.crossOrigin = "anonymous";
        s.onload = function () {
          if (SUPABASE_JS_SRI && typeof window.supabase === "undefined") { resolve(null); return; }
          init();
        };
        s.onerror = function () { resolve(null); };
        document.head.appendChild(s);
      });
    }
    return readyPromise;
  }

  // The caller's own profile (including private columns) comes from
  // get_my_profile(); the direct select is only the pre-migration fallback.
  function loadOwnProfile(c, user) {
    return c.rpc("get_my_profile").then(function (r) {
      if (!r.error) return { data: r.data || null, error: null };
      return c.from("profiles").select(
        "id,username,display_name,avatar_url,bio,created_at,updated_at,role,email_verified,contact_email,age_range,crumb_balance,crumb_streak,crumb_lifetime_earned,last_daily_claim,terminated_at"
      ).eq("id", user.id).maybeSingle();
    }).catch(function () { return { data: null, error: true }; });
  }

  function authState() {
    return ready().then(function (c) {
      if (!c) return { user: null, profile: null };
      return c.auth.getSession().then(function (r) {
        var user = (r && r.data && r.data.session && r.data.session.user) || null;
        if (!user) return { user: null, profile: null };
        return loadOwnProfile(c, user)
          .then(function (p) {
            var profile = (p && p.data) || null;
            // Enforce punishments: banned/suspended accounts are
            // signed out on the web (supervisor/native enforcement
            // layers on the same table later).
            if (profile && profile.role === "owner") return { user: user, profile: profile };
            return checkPunishment(c).then(function (pun) {
              if (!pun) return { user: user, profile: profile };
              try { sessionStorage.setItem(PUNISH_KEY, JSON.stringify(pun)); } catch (e) {}
              try { localStorage.setItem(PUNISH_KEY, JSON.stringify(pun)); } catch (e) {}
              return c.auth.signOut().then(function () { return { user: null, profile: null, punishment: pun }; })
                .catch(function () { return { user: null, profile: null, punishment: pun }; });
            }).catch(function () {
              // Punishment status unknown: fail closed (sign out, do not
              // present the account as signed in).
              return c.auth.signOut().then(function () { return { user: null, profile: null, unavailable: true }; })
                .catch(function () { return { user: null, profile: null, unavailable: true }; });
            });
          })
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
  // Canonical account username rule (matches guard_profile_fields() in
  // security_hardening_patch.sql): 3-24 lowercase letters, numbers, underscore.
  // The login lookup still accepts legacy dot/dash usernames server-side.
  function isUsernameIdentifier(idf) {
    var v = String(idf || "").trim().toLowerCase();
    return /^[a-z0-9_]{3,24}$/.test(v);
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
  // identity, so a bare username must resolve to it instead of the synthetic
  // address. The RPC only returns the address after verifying the password,
  // so contact_email is not anonymously harvestable. Username-only accounts
  // have a synthetic Auth address (or no contact_email) and fall back to it.
  function resolveLoginEmailForClient(client, identifier, password) {
    var v = String(identifier || "").trim();
    if (v.indexOf("@") !== -1 || !client || !password) return Promise.resolve(resolveLoginEmail(v));
    return client.rpc("resolve_login_email", {
      p_username: normalizeUsername(v),
      p_password: String(password)
    }).then(function (r) {
      if (!r.error) {
        var c = r.data ? String(r.data).trim().toLowerCase() : "";
        // The RPC only returns a row after the password verifies; use the
        // address it verified, including a synthetic username address.
        return c || resolveLoginEmail(v);
      }
      // Pre-migration fallback: the RPC is not deployed yet.
      return client.from("profiles").select("contact_email")
        .eq("username", normalizeUsername(v)).maybeSingle()
        .then(function (old) {
          var contact = old && old.data && old.data.contact_email;
          var c2 = contact ? String(contact).trim().toLowerCase() : "";
          return (c2 && !isSyntheticEmail(c2)) ? c2 : resolveLoginEmail(v);
        });
    }).catch(function () { return resolveLoginEmail(v); });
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


  // Punishment enforcement (web): if the signed-in account is banned
  // or suspended, sign them out and remember why, so the login page
  // can show the notice. Runs once per page load; failures (RPC not
  // deployed yet, offline) never block a normal login.
  var PUNISH_KEY = "crumblt-punishment-notice";
  function punishmentNotice(p) {
    if (!p) return "";
    var when = "";
    if (p.expires_at) {
      var d = new Date(p.expires_at);
      when = isNaN(d) ? "" : " until " + d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    }
    var base = p.kind === "ban"
      ? "This account is banned from Crumblt" + (p.expires_at ? when : " permanently")
      : "This account is suspended" + when;
    if (p.reason) base += ": " + p.reason;
    return base + ". You have been signed out.";
  }
  // Missing RPC = pre-migration schema; every other error is an unknown
  // punishment status and must fail CLOSED.
  function isMissingRpcError(err) {
    var msg = String((err && err.message) || err || "");
    return (err && err.code === "PGRST202") ||
      /could not find the function|does not exist/i.test(msg);
  }
  function checkPunishment(client) {
    if (!client) return Promise.resolve(null);
    return client.rpc("my_active_punishment").then(function (r) {
      if (r.error) {
        if (isMissingRpcError(r.error)) return null;
        throw new Error("punishment_lookup_failed");
      }
      if (!r.data || !r.data.length) return null;
      return r.data[0];
    });
  }
  function enforcePunishment() {
    return ready().then(function (c) {
      if (!c) return null;
      return c.auth.getSession().then(function (r) {
        var user = (r && r.data && r.data.session && r.data.session.user) || null;
        if (!user) return null;
        return checkPunishment(c).then(function (p) {
          if (!p) return null;
          try { sessionStorage.setItem(PUNISH_KEY, JSON.stringify(p)); } catch (e) {}
          try { localStorage.setItem(PUNISH_KEY, JSON.stringify(p)); } catch (e) {}
          return c.auth.signOut().then(function () { return p; }).catch(function () { return p; });
        }).catch(function () {
          // Unknown status: sign out and report unavailable.
          return c.auth.signOut().then(function () { return { unavailable: true }; })
            .catch(function () { return { unavailable: true }; });
        });
      }).catch(function () { return null; });
    });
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
    realContactEmail: realContactEmail,
    checkPunishment: checkPunishment,
    punishmentNotice: punishmentNotice,
    punishmentStorageKey: PUNISH_KEY
  };

  // Global side menu: anchored to the very left edge on every page that
  // loads auth.js. Same menu everywhere - site links up top, and (when
  // signed in) your identity chip + Dashboard/Account/Log out. The
  // dashboard page adds its own in-page section links via its script.
  var SIDE_ID = "crumblt-side";
  function buildSide() {
    if (document.getElementById(SIDE_ID)) return;
    var bar = document.createElement("aside");
    bar.id = SIDE_ID;
    bar.className = "crumblt-side";
    bar.setAttribute("aria-label", "Site menu");
    bar.innerHTML =
      '<div class="cs-chip" id="cs-chip" style="display:none;">' +
        '<a class="cs-avatar" id="cs-avatar" href="/dashboard.html" title="Dashboard">C</a>' +
        '<a class="cs-who" id="cs-who" href="/dashboard.html" title="Dashboard"><span id="cs-name">Player</span><small id="cs-handle">@player</small></a>' +
      '</div>' +
      '<nav class="cs-nav" aria-label="Site">' +
        '<a href="/" data-page="index.html">Home</a>' +
        '<a href="/download.html" data-page="download.html">Download</a>' +
        '<a href="/docs.html" data-page="docs.html">Scripting</a>' +
        '<a href="https://github.com/ORB-I/Crumblt_V3" target="_blank" rel="noopener">GitHub</a>' +
      '</nav>' +
      '<div class="cs-sep"></div>' +
      '<nav class="cs-nav" id="cs-account-nav" aria-label="Account">' +
        '<a href="/login.html" id="cs-login">Log in</a>' +
        '<a href="/dashboard.html" data-page="dashboard.html" id="cs-dash" style="display:none;">Dashboard</a>' +
        '<a href="/login.html" data-page="login.html" id="cs-account" style="display:none;">Account</a>' +
        '<span id="cs-dash-sections"></span>' +
        '<a href="" id="cs-profile" style="display:none;">Public profile</a>' +
        '<a href="/dashboard.html#sec-wallet" id="cs-coins" class="cs-coins" style="display:none;" title="Your Crumbl Coins wallet">\u25CF 0 Crumbl Coins</a>' +
        '<a href="/admin.html" data-page="admin.html" id="cs-admin" style="display:none;">Admin</a>' +
        '<button id="cs-logout" type="button" style="display:none;">Log out</button>' +
        '<button id="cs-panic" type="button" title="Close this tab (with the XP error sound)">&#9888; Panic</button>' +
      '</nav>';
    document.body.insertBefore(bar, document.body.firstChild);
    document.body.classList.add("has-side");
    var here = (location.pathname.split("/").pop() || "index.html");
    bar.querySelectorAll("a[data-page]").forEach(function (a) {
      if (a.getAttribute("data-page") === here) a.classList.add("active");
    });
    var logout = document.getElementById("cs-logout");
    if (logout) logout.addEventListener("click", function () {
      ready().then(function (c) { return c ? c.auth.signOut() : null; })
        .then(function () { location.href = "/login.html"; });
    });
    // Panic: play Crumblt's error tone, then close the tab. Browsers
    // only let scripts close tabs they opened, so on an entrenched tab we
    // navigate away to about:blank instead - history/back still show
    // Crumblt, but the page (and its URL) is gone from view.
    var panic = document.getElementById("cs-panic");
    if (panic) panic.addEventListener("click", function () {
      var done = false;
      function bail() {
        if (done) return;
        done = true;
        window.open("", "_self");
        window.close();
        location.replace("about:blank");
      }
      try {
        var snd = new Audio("/sfx/crumblt-error.wav");
        snd.volume = 1;
        var p = snd.play();
        if (p && p.then) {
          p.then(function () { setTimeout(bail, 650); }).catch(bail);
        } else {
          setTimeout(bail, 650);
        }
      } catch (e) { bail(); }
      setTimeout(bail, 1800); // never leave the user hanging if audio stalls
    });
    authState().then(function (st) {
      if (!st.user) return;
      var chip = document.getElementById("cs-chip");
      var dash = document.getElementById("cs-dash");
      var acct = document.getElementById("cs-account");
      var login = document.getElementById("cs-login");
      var prof = document.getElementById("cs-profile");
      var coinEl = document.getElementById("cs-coins");
      var out = document.getElementById("cs-logout");
    var adminLink = document.getElementById("cs-admin");
      var name = displayNameFor(st.user, st.profile);
      var p = st.profile || {};
      if (chip) chip.style.display = "";
      if (dash) dash.style.display = "";
      if (acct) acct.style.display = "";
      if (login) login.style.display = "none";
      if (out) out.style.display = "";
      var nameEl = document.getElementById("cs-name");
      if (nameEl) nameEl.textContent = p.display_name || name;
      var handleEl = document.getElementById("cs-handle");
      if (handleEl) handleEl.textContent = "@" + (p.username || name);
      var av = document.getElementById("cs-avatar");
      if (av && p.avatar_url) {
        ready().then(function (c) { paintAvatar(av, avatarUrl(c, p.avatar_url), (name || "C").charAt(0).toUpperCase()); });
      } else if (av) {
        av.textContent = (name || "C").charAt(0).toUpperCase();
      }
      if (prof && p.username) { prof.href = "/profile.html?u=" + encodeURIComponent(p.username); prof.style.display = ""; }
      if (coinEl && typeof p.crumb_balance === "number") { coinEl.textContent = "\u25CF " + p.crumb_balance.toLocaleString() + " Crumbl Coins"; coinEl.href = "/dashboard.html#sec-wallet"; coinEl.style.display = ""; }
      if (p.username) {
        var pub = "/profile.html?u=" + encodeURIComponent(p.username);
        var who = document.getElementById("cs-who");
        if (av) { av.href = pub; av.title = "Public profile"; }
        if (who) { who.href = pub; who.title = "Public profile"; }
      }
      if (adminLink && (p.role === "owner" || p.role === "admin" || p.role === "moderator" || p.role === "tester")) adminLink.style.display = "";
    });
  }
  document.addEventListener("DOMContentLoaded", buildSide);

  document.addEventListener("DOMContentLoaded", paintNav);
})();