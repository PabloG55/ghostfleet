// THE GHOSTFLEET STORE (lib/secrets.mjs): `item` is a name in this profile's store, and the owner
// typed its value once, in the sign-in's sheet. Read by the server's own fill and nothing else.
// A source's own token (SOURCE_…) is never a sign-in's item: typing a password manager's token into
// a page is the one fill that would hand over every other secret at once.
import { NAME } from '../secrets.mjs';

export default {
  id: 'ghostfleet',
  label: 'ghostfleet',
  fields: [],
  command: null,
  validItem: (item) => typeof item === 'string' && NAME.test(item) && !item.startsWith('SOURCE_'),
  async resolve(item, config, { secret }) { return secret(item); },
};
