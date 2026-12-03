// Annotate Capture bridge, in the extension's isolated world on the top frame
// of the origins listed in manifest.json. The page's Annotate widget talks to
// it over window.postMessage:
//   page → bridge  {type:'annotate:capture-hello'}          bridge → page  {type:'annotate:capture-ready', version}
//   page → bridge  {type:'annotate:capture', id}             bridge → page  {type:'annotate:captured', id, dataUrl|null, error?}
// Both directions stay inside this one window, so the '*' target reaches no
// other frame or origin.
window.addEventListener('message', (e) => {
	if (e.source !== window || !e.data || typeof e.data !== 'object') return;
	if (e.data.type === 'annotate:capture-hello') {
		window.postMessage({ type: 'annotate:capture-ready', version: chrome.runtime.getManifest().version }, '*');
		return;
	}
	if (e.data.type !== 'annotate:capture' || typeof e.data.id !== 'string') return;
	const id = e.data.id;
	const reply = (dataUrl, error) => window.postMessage({ type: 'annotate:captured', id, dataUrl, error }, '*');
	try {
		chrome.runtime.sendMessage({ type: 'capture' }).then(
			(res) => reply(res?.dataUrl ?? null, res?.error),
			(err) => reply(null, String(err?.message ?? err))
		);
	} catch (err) {
		// Extension reloaded or removed since this page loaded.
		reply(null, String(err?.message ?? err));
	}
});
