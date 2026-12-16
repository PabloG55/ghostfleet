// 1PASSWORD, through its own CLI: `op read <op://vault/item/field>`, signed in by a service
// account whose token is a ghostfleet secret (SOURCE_1PASSWORD_TOKEN). The token reaches op in
// its environment only, never in argv, where any process can read it.
const fail = (status, text) => Object.assign(new Error(text), { status });

// op://<vault>/<item>/<field> or op://<vault>/<item>/<section>/<field>, with an optional query
// (`?attribute=otp`, the field's current code). A segment is anything but a separator or a control
// character; spaces are allowed, since vault and item names have them. The reference is always
// op's last word, after `read`, and it starts `op://`, so it can never be read as an option.
const SEG = /^[^/?#\0-\x1f\x7f]+$/;
const QUERY = /^[a-z_]+=[A-Za-z0-9_-]+(&[a-z_]+=[A-Za-z0-9_-]+)*$/;
export function validRef(item) {
  if (typeof item !== 'string' || item.length > 512 || !item.startsWith('op://')) return false;
  const parts = item.slice(5).split('?');
  if (parts.length > 2 || (parts.length === 2 && !QUERY.test(parts[1]))) return false;
  const segs = parts[0].split('/');
  return segs.length >= 3 && segs.length <= 4 && segs.every(s => SEG.test(s));
}

export default {
  id: '1password',
  label: '1Password',
  fields: ['token'],
  command: 'op',
  validItem: validRef,
  async resolve(item, config, { secret, run }) {
    if (!validRef(item)) throw fail(409, 'that is not an op:// reference');
    return run(['read', item], { OP_SERVICE_ACCOUNT_TOKEN: secret('token') });
  },
};
