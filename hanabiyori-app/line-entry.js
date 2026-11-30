(function () {
  window.hbLineAuth = (async function () {
    try {
      var loaded = await new Promise(function (resolve) {
        var script = document.createElement('script');
        var timer = setTimeout(function () { finish(false); }, 10000);
        function finish(success) {
          clearTimeout(timer);
          script.onload = script.onerror = null;
          resolve(success);
        }
        script.onload = function () { finish(true); };
        script.onerror = function () { finish(false); };
        script.src = 'https://static.line-scdn.net/liff/edge/2/sdk.js';
        document.head.appendChild(script);
      });
      if (!loaded || !window.liff) return null;
      try {
        await window.liff.init({ liffId: '2012844120-zRF0rIW0' });
      } catch (_) {
        await window.liff.init({ liffId: '2012718957-z5i5pyPU' });
      }
      if (!window.liff.isLoggedIn()) return null;
      var idToken = window.liff.getIDToken();
      return typeof idToken === 'string' ? { idToken: idToken } : null;
    } catch (_) {
      return null;
    }
  })();
})();
