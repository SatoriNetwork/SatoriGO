// One run of the check in the page with no screen: the shell says what to look at and what was
// already told, the check reads, and each account's answer goes back to the shell as it comes.

import type { CheckState, Report, Watch } from '../services/alerts';
import type { AlertsBridge } from './bridge';

/** What the open app has shown the person, one entry per account key: the check's own text. */
export type Shown = Record<string, unknown>;

export type Check = (watch: Watch, state: CheckState, report: Report, opts: { shown: Shown }) => Promise<void>;

export async function run(bridge: AlertsBridge, check: Check): Promise<void> {
  try {
    const { watch, state, shown } = JSON.parse(bridge.input()) as { watch: Watch; state: CheckState; shown: Shown };
    const report: Report = async (accountKey, alerts, accountState) => {
      // Not kept: the account is not done with, and the next run reads it again.
      if (!bridge.report(accountKey, JSON.stringify(alerts), JSON.stringify(accountState))) throw new Error('not kept');
    };
    await check(watch, state, report, { shown });
  } finally {
    bridge.done();
  }
}
