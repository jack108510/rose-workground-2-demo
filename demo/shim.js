// Public demo only. Answers the page's server calls inside the browser; loaded before anything else on the page.
(() => {
  const real = window.fetch.bind(window);
  const backend = new URL('backend.mjs', document.currentScript.src).href;
  window.fetch = async (input, options = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.origin !== location.origin || !/\/(api|agent-api)\//.test(url.pathname)) return real(input, options);
    const { answer } = await import(backend);
    return answer(url.pathname, options);
  };
  addEventListener('DOMContentLoaded', () => {
    const email = document.getElementById('email');
    if (!email || !document.getElementById('loginForm')) return;
    email.value = 'owner@rose.test';
    document.getElementById('password').value = 'demo-only-password';
    document.getElementById('message').textContent = 'Demo: press Sign in. Nothing is checked or sent.';
  });
})();
