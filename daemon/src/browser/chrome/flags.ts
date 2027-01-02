/** Exactly what spike E3 found necessary (`docs/plan/spike-results/E3.md`). A test compares the command line with it. */

/** The library's defaults that weaken the browser, taken away. */
export const DROPPED = [
  '--disable-popup-blocking',
  '--disable-prompt-on-repost',
  '--unsafely-disable-devtools-self-xss-warnings',
  '--enable-unsafe-swiftshader',
  '--disable-ipc-flooding-protection',
  '--allow-pre-commit-input',
] as const;

/** Without them a page behind a locked screen is `hidden` and paints nothing. */
const RENDERING = [
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
] as const;

/**
 * In place of the library's list, for the last switch of a name wins. Theirs would also switch off the upgrade to HTTPS
 * and the partitioning of storage in frames.
 */
const FEATURES_OFF = [
  ...['AvoidUnnecessaryBeforeUnloadCheckSync', 'LensOverlay', 'MediaRouter', 'PaintHolding'],
  'SuppressFullscreenFromUnfocusedView',
  // With it a page can make Chrome ask the local network for a name of its choice, past the proxy.
  'WebRtcHideLocalIpsWithMdns',
  ...['AvoidCorsURLLoaderRestartOnRedirect', 'OptimizationHints', 'NetworkTimeServiceQuerying'],
  ...['AimEnabled', 'PreconnectToSearch'],
];

export const OURS = [
  '--disable-quic',
  // The older spelling with `force-` is accepted and does nothing.
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
  '--disable-session-crashed-bubble',
  // Many a sign-in is meant to last until the browser closes. The owner's does not close; this one rests and changes its
  // account all day. So Chrome keeps those in its own folder. The pages it would bring back too are taken away at each start.
  '--restore-last-session',
  '--force-device-scale-factor=1',
  '--window-size=1280,900',
  `--disable-features=${FEATURES_OFF.join(',')}`,
  ...RENDERING,
] as const;

/** Written into a new profile before its first start. */
export const PREFERENCES = {
  credentials_enable_service: false,
  profile: { password_manager_enabled: false, exit_type: 'Normal' },
  autofill: { profile_enabled: false, credit_card_enabled: false },
  signin: { allowed_on_next_startup: false },
  webrtc: {
    ...{ ip_handling_policy: 'disable_non_proxied_udp', multiple_routes_enabled: false },
    nonproxied_udp_enabled: false,
  },
  net: { network_prediction_options: 2 },
  search: { suggest_enabled: false },
  dns_over_https: { mode: 'off' },
  safebrowsing: { enabled: true, enhanced: false },
  // A document is a file to download and check, not a page of a viewer that no snapshot can read.
  plugins: { always_open_pdf_externally: true },
};

/**
 * The one script of ours in a page. The clipboard belongs to whoever sits at the Mac: a page that the bot presses in
 * could put its own words there, and the owner would paste them. Chrome already refuses the newer way, for no
 * permission is given; the older command needs none, so it answers `false`, as it does in a page nobody has pressed in.
 */
export const NO_COPY = `(() => {
  const real = Document.prototype.execCommand;
  Document.prototype.execCommand = function execCommand(name, ...more) {
    const what = String(name);
    return /^(?:copy|cut)$/i.test(what) ? false : real.call(this, what, ...more);
  };
})()`;

/**
 * What must never stand on the command line, whoever put it there: a way to drive the browser from outside, one past
 * the proxy, one that hides the automation or changes what the browser says of itself, and what loads foreign code.
 */
const NEVER = [
  /^--remote-debugging-(?:port|address|targets)/,
  /^--(?:proxy-pac-url|no-proxy-server|proxy-auto-detect)/,
  /^--(?:user-agent|disable-blink-features|load-extension|disable-extensions-except|lang-spoof)/,
  /^--(?:no-sandbox|disable-setuid-sandbox|disable-web-security|disable-site-isolation-trials)/,
  /^--ignore-certificate-errors/,
];

/** The flags of a command line that break rule 5 or rule 6. */
export const forbiddenIn = (args: readonly string[]): string[] =>
  args.filter((a) => NEVER.some((no) => no.test(a)));
