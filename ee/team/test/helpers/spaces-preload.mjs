// Only loaded by the spaces-mode rows (node --import). The server imports ./spaces.mjs, the
// provisioner's client, when GFW_SPACES=1; this hands it test/helpers/spaces-fake.mjs instead, by
// RESOLVING the name elsewhere rather than replacing its source, so it works whether or not the
// real file is in the checkout. Nothing in the product reads TEST_*; the swap exists only in a
// process started with this preload.
//   TEST_CLOCK (optional): a file holding milliseconds to add to Date.now, so a row can move the
// server's clock past an invite's seven days without waiting for them.
//   TEST_SPACES_REAL=1: the clock only, and the REAL spaces.mjs (the share rows, which need both a
// real relay to real gates and an offer's seven days to pass).
//   registerHooks where node has it; register() for the node 20 the package still supports.
import fs from 'node:fs';
import * as nodeModule from 'node:module';

const FAKE = new URL('./spaces-fake.mjs', import.meta.url).href;
const FAST = new URL('./app-door-fast.mjs', import.meta.url).href;
// → the file to load instead, or null. (people.mjs's app-door.mjs: the same one, with short waits.)
const swapFor = (specifier, parent, FAKE, FAST) => (specifier === './spaces.mjs' && String(parent || '').endsWith('/ee/team/server/index.mjs') ? FAKE
  : specifier === './app-door.mjs' && String(parent || '').endsWith('/ee/team/server/people.mjs') ? FAST : null);

if (process.env.TEST_SPACES_REAL === '1') {
  // nothing to swap
} else if (typeof nodeModule.registerHooks === 'function') {
  nodeModule.registerHooks({
    resolve(specifier, context, next) {
      const url = swapFor(specifier, context.parentURL, FAKE, FAST);
      return url ? { url, format: 'module', shortCircuit: true } : next(specifier, context);
    },
  });
} else {
  const hooks = `export async function resolve(specifier, context, next) {
    const url = (${swapFor.toString()})(specifier, context.parentURL, ${JSON.stringify(FAKE)}, ${JSON.stringify(FAST)});
    return url ? { url, format: 'module', shortCircuit: true } : next(specifier, context);
  }`;
  nodeModule.register(`data:text/javascript,${encodeURIComponent(hooks)}`);
}

if (process.env.TEST_CLOCK) {
  const realNow = Date.now;
  Date.now = () => realNow() + Number(fs.readFileSync(process.env.TEST_CLOCK, 'utf8') || 0);
}
