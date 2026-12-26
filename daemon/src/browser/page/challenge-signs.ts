/** The frames of the known services that ask whether somebody is a person. What none of them shows is no challenge. */
const FRAMES: readonly RegExp[] = [
  /^https:\/\/challenges\.cloudflare\.com\//,
  /^https:\/\/(?:[\w-]+\.)*hcaptcha\.com\/.*(?:frame=(?:checkbox|challenge)|checkbox|challenge)/,
  /^https:\/\/(?:www\.)?(?:google\.com|recaptcha\.net)\/recaptcha\/(?:api2|enterprise)\/(?:anchor|bframe)/,
  /^https:\/\/(?:geo|interstitial)\.captcha-delivery\.com\//,
  /^https:\/\/(?:[\w-]+\.)*(?:arkoselabs|funcaptcha)\.com\//,
  /^https:\/\/(?:[\w-]+\.)*(?:geetest|friendlycaptcha|px-cdn|px-captcha)\.\w+\//,
];
/** The check that runs in the page without anybody seeing it. It asks nobody for anything. */
const INVISIBLE = /[?&](?:size=invisible|execution=invisible)/;

export const isChallengeFrame = (url: string): boolean =>
  FRAMES.some((f) => f.test(url)) && !INVISIBLE.test(url);
/** The answers that a wall gives in place of the page. */
export const WALL_STATUS: ReadonlySet<number> = new Set([403, 429, 503]);
