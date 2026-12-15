// Isolated ChannelDo fixtures bypass OAuth. Register the verified home identity
// before a channel can claim a provider account, just as sign-in would.
import assert from 'node:assert/strict';
export async function seedOwner(mf, channel, accountId = 'account-' + channel) {
  const ns = await mf.getDurableObjectNamespace('DIRECTORY');
  const [platform, platformUserId] = channel.split(':');
  const res = await ns.get(ns.idFromName('directory')).fetch('https://directory.invalid/resolve', {
    method: 'POST', body: JSON.stringify({ platform, platformUserId, newAccountId: accountId }),
  });
  assert.ok(res.ok, 'Seed owner for ' + channel);
  await res.text();
}
