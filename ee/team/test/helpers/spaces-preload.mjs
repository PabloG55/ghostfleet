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
const isSpaces = (specifier, parent) => specifier === './spaces.mjs' && String(parent || '').endsWith('/ee/team/server/index.mjs');

if (process.env.TEST_SPACES_REAL === '1') {
  // nothing to swap
} else if (typeof nodeModule.registerHooks === 'function') {
  nodeModule.registerHooks({
    resolve(specifier, context, next) {
      return isSpaces(specifier, context.parentURL) ? { url: FAKE, format: 'module', shortCircuit: true } : next(specifier, context);
    },
  });
} else {
  const hooks = `export async function resolve(specifier, context, next) {
    if (!(${isSpaces.toString()})(specifier, context.parentURL)) return next(specifier, context);
    return { url: ${JSON.stringify(FAKE)}, format: 'module', shortCircuit: true };
  }`;
  nodeModule.register(`data:text/javascript,${encodeURIComponent(hooks)}`);
}

if (process.env.TEST_CLOCK) {
  const realNow = Date.now;
  Date.now = () => realNow() + Number(fs.readFileSync(process.env.TEST_CLOCK, 'utf8') || 0);
}
