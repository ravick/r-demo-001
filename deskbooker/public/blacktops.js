(function () {
  var PROJECT = 'h2a-walk-2-safe-to-delete-done-by-claude-code';
  function withBlackTop(fn, tries) {
    if (tries === undefined) tries = 100;
    if (window.BlackTop) return fn(window.BlackTop);
    if (tries > 0) setTimeout(function () { withBlackTop(fn, tries - 1); }, 100);
  }
  async function identity() {
    var r = await fetch('/api/blacktops/identify', { credentials: 'same-origin', cache: 'no-store' });
    if (r.status !== 200) return null;
    var d = await r.json();
    return Object.assign({}, d.user, { userHash: d.userHash });
  }
  withBlackTop(function (bt) {
    bt.init({ projectId: PROJECT, environment: 'production', identityProvider: identity });
  });
  if (document.body.hasAttribute('data-signed-in')) {
    identity().then(function (me) {
      if (!me) return;
      var hash = me.userHash; delete me.userHash;
      withBlackTop(function (bt) { bt.identify(me, hash); });
    }).catch(function () {});
  } else {
    withBlackTop(function (bt) { if (bt.reset) bt.reset(); });
  }
})();
