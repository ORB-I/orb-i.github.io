// Live version label. Fetches /latest.json (the launcher's manifest) and
// stamps the current version into any [data-version] element / known ids.
// One source of truth, so a release never needs an HTML edit + redeploy.
(function () {
  function stamp(ver) {
    if (!ver) return;
    document.querySelectorAll('[data-version]').forEach(function (el) {
      el.textContent = (el.getAttribute('data-version') || 'latest') === 'v' ? 'v' + ver : ver;
    });
    ['ver-badge', 'ver-footer', 'ver-h3'].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      el.textContent = id === 'ver-badge' ? 'v' + ver + ' - latest' : (id === 'ver-h3' ? 'v' + ver : 'v' + ver);
    });
    document.title = document.title.replace(/latest$/, 'latest');
  }
  function load() {
    fetch('/latest.json', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (j && j.version) stamp(j.version); })
      .catch(function () {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
  else load();
})();
