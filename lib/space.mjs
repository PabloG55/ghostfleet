// lib/space.mjs: whether this ghostfleet runs in a person's space on a Team server
// (docs/ghosts-team.md §3), for the few things of the core that mean something else there.
//
// The mark is a file of the image, on a root filesystem nothing in the space can write, so a
// ghost cannot take it away. GHOSTFLEET_SPACE=1 says yes too, for a check; nothing says no.
//   ~/.ghostfleet-space is not this: it is entry.sh's note of which image last prepared the home,
// it sits in the person's own volume, and its content is a stamp.
import fs from 'node:fs';

export const SPACE_MARK = '/etc/ghostfleet-space';
export const inSpace = ({ env = process.env, exists = fs.existsSync } = {}) => env.GHOSTFLEET_SPACE === '1' || exists(SPACE_MARK);
