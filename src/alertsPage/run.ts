// One run of the check in the page with no screen: the shell says what to look at and what was
// already told, the check reads, and each account's answer goes back to the shell as it comes.

import type { CheckState, Report, Shown, Watch, runCheck } from '../services/alerts';
import type { AlertsBridge } from './bridge';

export type Check = typeof runCheck;

export async function run(bridge: AlertsBridge, check: Check): Promise<void> {
  try {
    const { watch, state, shown } = JSON.parse(bridge.input()) as { watch: Watch; state: CheckState; shown: Record<string, Shown> };
    const report: Report = async (accountKey, alerts, accountState, failed) => {
      const next = JSON.stringify(accountState);
      const kept = failed ? bridge.tried(accountKey, next) : bridge.report(accountKey, JSON.stringify(alerts), next);
      // Not kept: the account is not done with, and the next run reads it again.
      if (!kept) throw new Error('not kept');
    };
    await check(watch, state, report, { shown });
  } finally {
    bridge.done();
  }
}
