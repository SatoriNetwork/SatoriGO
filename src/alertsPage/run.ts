// One run of the check in the page with no screen: the shell says what to look at and what was
// already told, the check reads, and each account's answer goes back to the shell as it comes.

import type { CheckState, Report, Shown, Watch } from '../services/alerts';
import type { AlertsBridge } from './bridge';

export type Check = (watch: Watch, state: CheckState, report: Report, opts: { shown: Record<string, Shown> }) => Promise<void>;

export async function run(bridge: AlertsBridge, check: Check): Promise<void> {
  try {
    const { watch, state, shown } = JSON.parse(bridge.input()) as { watch: Watch; state: CheckState; shown: Record<string, Shown> };
    const report: Report = async (accountKey, alerts, accountState) => {
      // Not kept: the account is not done with, and the next run reads it again.
      if (!bridge.report(accountKey, JSON.stringify(alerts), JSON.stringify(accountState))) throw new Error('not kept');
    };
    await check(watch, state, report, { shown });
  } finally {
    bridge.done();
  }
}
