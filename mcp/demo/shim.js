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
  // No sign-in: the token is not real and only opens this copy.
  if (!localStorage.getItem('wildroseDashboardToken')) localStorage.setItem('wildroseDashboardToken', 'test');
  const tag = () => {
    if (!document.body || document.getElementById('test-copy')) return;
    const note = document.createElement('p');
    note.id = 'test-copy';
    note.textContent = 'Test copy. Connections are pretend and nothing is sent.';
    note.style.cssText = 'position:fixed;left:50%;bottom:6px;transform:translateX(-50%);margin:0;padding:3px 10px;z-index:99;font:12px system-ui,sans-serif;color:#5d5148;background:#fffaf5;border:1px solid #d8ccc0;border-radius:4px;pointer-events:none';
    document.body.append(note);
  };
  setInterval(tag, 500);
})();
