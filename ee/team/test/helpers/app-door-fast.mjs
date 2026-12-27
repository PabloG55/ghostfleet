// The app's door with its waits cut short, as spaces-preload.mjs hands it to people.mjs: a row that
// asks for a space that is not up yet gets its 202 at once, and a phone that paired is seen in
// milliseconds. Everything else is server/app-door.mjs.
import * as real from '../../server/app-door.mjs';
export * from '../../server/app-door.mjs';
export const createAppDoor = (o) => real.createAppDoor({ ...o, waitMs: 0, pollMs: Number(process.env.TEST_APP_POLL_MS) || 60 });
