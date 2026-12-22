// One run of the check in the page with no screen: the shell says what to look at and what was
// already told, the check reads, and each account's answer goes back to the shell as it comes.

import type { AlertsBridge } from './bridge';
import type { Check } from './standIn';

export async function run(bridge: AlertsBridge, check: Check): Promise<void> {
  try {
    const { watch, state } = JSON.parse(bridge.input()) as { watch: Parameters<Check>[0]; state: Parameters<Check>[1] };
    await check(watch, state, async (accountKey, alerts, accountState) => {
      // Not kept: the account is not done with, and the next run reads it again.
      if (!bridge.report(accountKey, JSON.stringify(alerts), JSON.stringify(accountState))) throw new Error('not kept');
    });
  } finally {
    bridge.done();
  }
}
