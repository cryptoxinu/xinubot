// One gesture, one main-frame document and one native port. Never look up the active tab again.
let sharing;
function stop(one, failed = false) {
  if (one !== sharing) return;
  sharing = undefined;
  one.page?.disconnect();
  one.native?.disconnect();
  chrome.action.setBadgeText({ text: failed ? '!' : '' });
  chrome.action.setTitle({
    title: failed ? 'Check the Chrome connection on this Mac and try again' : 'Share this tab with Xinu',
  });
}
chrome.action.onClicked.addListener(async (tab) => {
  if (sharing) {
    stop(sharing);
    return;
  }
  if (!tab.id || !/^https?:\/\//.test(tab.url ?? '')) return;
  const one = { id: tab.id, nonce: crypto.randomUUID() };
  sharing = one;
  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId: one.id },
      func: page,
      args: [one.nonce, tab.url],
    });
    if (!injection?.result) stop(one, true);
  } catch {
    stop(one, true);
  }
});
chrome.runtime.onConnect.addListener((pagePort) => {
  const one = sharing;
  const sender = pagePort.sender;
  if (!one || one.page || pagePort.name !== one.nonce || sender?.tab?.id !== one.id || sender.frameId !== 0) {
    pagePort.disconnect();
    return;
  }
  one.page = pagePort;
  pagePort.onDisconnect.addListener(() => stop(one));
  const native = chrome.runtime.connectNative('org.xinu.tab');
  one.native = native;
  native.onDisconnect.addListener(() => stop(one, Boolean(chrome.runtime.lastError)));
  native.onMessage.addListener((m) => {
    if (sharing !== one) return;
    if (m.ready) {
      chrome.action.setBadgeBackgroundColor({ color: '#9c222a' });
      chrome.action.setBadgeText({ text: 'STOP' });
      chrome.action.setTitle({ title: 'Sharing one page with Xinu. Click to stop.' });
    } else pagePort.postMessage(m);
  });
  pagePort.onMessage.addListener((m) => {
    if (sharing === one) native.postMessage(m);
  });
  native.postMessage({ start: true });
});

// Injected in the extension's isolated world. No page event can give this port a command.
function page(nonce, expected) {
  if (location.href !== expected) return;
  const port = chrome.runtime.connect({ name: nonce });
  let controls = new Map();
  const close = () => {
    controls.clear();
    port.disconnect();
  };
  window.addEventListener('pagehide', close, { once: true });
  port.onDisconnect.addListener(() => {
    controls.clear();
    window.removeEventListener('pagehide', close);
  });
  const label = (e) =>
    (e.getAttribute('aria-label') || e.innerText || e.placeholder || e.title || e.tagName)
      .trim()
      .slice(0, 90);
  const visible = (e) =>
    e.isConnected &&
    e.getClientRects().length > 0 &&
    getComputedStyle(e).visibility === 'visible' &&
    !e.closest('[hidden],[inert],[aria-hidden=true]') &&
    !e.disabled;
  const eligible = (e) =>
    visible(e) &&
    !e.matches(
      'input:not([type=text],[type=search],[type=email],[type=tel],[type=url],:not([type])),[autocomplete*=password],[autocomplete*=one-time-code],[autocomplete^=cc-]',
    );
  const fingerprint = (e) =>
    [
      location.href,
      e.type,
      label(e),
      e.innerText,
      e.href,
      e.target,
      e.formAction,
      e.form?.action,
      e.form?.target,
    ].join('\n');
  // Keep the page's own wording, including the payee and timing around a sum.
  function paymentLines() {
    const lines = document.body.innerText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const relevant = new Set();
    lines.forEach((line, i) => {
      if (
        /\p{Sc}|\b(?:total|amount|payee|pay to|payment|pay by|charge|due|subtotal|currency|tax|shipping)\b|\b[A-Z]{3}\s*\d|\d[\d.,]*\s*[A-Z]{3}\b/iu.test(
          line,
        )
      ) {
        for (let j = Math.max(0, i - 1); j <= Math.min(i + 1, lines.length - 1); j++) relevant.add(j);
      }
    });
    return [...relevant].map((i) => lines[i]).join('\n');
  }
  function read() {
    controls.clear();
    const items = [];
    const money = paymentLines();
    for (const e of document.querySelectorAll('a[href],button,[role=button],input,textarea')) {
      if (!eligible(e)) continue;
      const name = label(e);
      const ref = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
        n.toString(16).padStart(2, '0'),
      ).join('');
      controls.set(ref, { e, version: fingerprint(e), money });
      items.push({
        ref,
        name,
        kind: e.type || e.tagName,
        tag: e.tagName.toLowerCase(),
        visible: (e.innerText ?? '').trim().slice(0, 90),
      });
      if (items.length >= 100) break;
    }
    return {
      site: location.origin,
      money: money.length <= 4000 ? money : '…\n' + money.slice(-4000),
      title: document.title.slice(0, 256),
      items,
      text: document.body.innerText.slice(0, 16000),
    };
  }
  function act({ op, ref, text }) {
    if (document.visibilityState !== 'visible') return { stopped: 'Bring the shared tab to the front.' };
    if (op === 'read') return read();
    const seen = controls.get(ref);
    if (seen && op === 'click' && seen.money !== paymentLines())
      return { stopped: 'Payment details changed. Ask for approval again with the new control.', ...read() };
    if (!seen || !eligible(seen.e) || seen.version !== fingerprint(seen.e))
      return { stopped: 'Read the page again.' };
    const e = seen.e;
    controls.clear();
    if (op === 'click') {
      const target =
        e.target || e.formTarget || e.form?.target || document.querySelector('base[target]')?.target;
      if (
        (target && target !== '_self') ||
        e.hasAttribute('download') ||
        (e.href && !/^https?:\/\//.test(e.href))
      )
        return { stopped: 'This control leaves the shared page.' };
      e.click();
    } else if (op === 'type' && typeof text === 'string' && e.matches('input,textarea') && !e.readOnly) {
      e.value = text;
      e.dispatchEvent(new Event('input', { bubbles: true }));
      e.dispatchEvent(new Event('change', { bubbles: true }));
    } else return { stopped: 'Choose a text field.' };
    return { done: true };
  }
  port.onMessage.addListener((m) => {
    let result;
    try {
      result = act(m);
    } catch {
      result = { stopped: 'Read the page again.' };
    }
    port.postMessage({ request: m.request, result });
  });
  return true;
}
