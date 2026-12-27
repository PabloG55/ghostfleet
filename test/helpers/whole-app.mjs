// test/helpers/whole-app.mjs — the client on its fixtures, opened as somebody who chose Ghostfleet:
//
//     browser = await wholeApp(launch({ … }));
//
// The fixtures are what a new person sees, and a new person has chosen nothing, so the client opens on them in Ghosts
// (lib/ui-mode.mjs). A check about any other page is about the whole app, and says so here. In every document, before the
// client's own code, and only where nothing is set: a check that chooses for itself, or clears what is kept and loads the
// page again, gets what it asked for.
export async function wholeApp(launching) {
  const b = await launching;
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `try { if (!localStorage.getItem('gf.fixture.uimode')) localStorage.setItem('gf.fixture.uimode', 'ghostfleet'); } catch {}` });
  return b;
}
