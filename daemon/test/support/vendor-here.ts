/**
 * Loaded before a daemon that a test starts as a process of its own: the scripted server on this Mac stands for a vendor
 * that is far away. The program that ships has no switch for it, so the one line that would say so is changed as it is
 * loaded, in the source and in the bundle alike.
 */
import { registerHooks } from 'node:module';

const LINE = /(#vendorHere\s*=\s*)vendorHere\w*;/;

registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    if (!/\/(models\/policy-filter\.ts|(xinud|world)\.mjs)$/.test(url)) return loaded;
    const { source } = loaded;
    const text = typeof source === 'string' ? source : Buffer.from(source as Uint8Array).toString();
    if (!LINE.test(text)) throw new Error('the filter of the models is written in another way now');
    return { ...loaded, source: text.replace(LINE, '$1() => true;') };
  },
});
