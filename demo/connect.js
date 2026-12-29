// Test copy only: "Connect" adds a pretend connection instead of opening the tool's own sign-in.
{
  const backend = new URL('backend.mjs', document.currentScript.src).href;
  window.needsWebsiteStarter = () => false; // the first-visit setup box needs the real server
  window.startComposioConnect = async meta => {
    const { connect } = await import(backend);
    if (await connect(meta.slug)) return refreshBackendConnections();
    alert('This test copy has Gmail, Google Calendar, Google Sheets, Slack, Notion and HubSpot.');
  };
}
