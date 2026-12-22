// Stands where the check will: two accounts, a payment each, told once. The check itself
// (src/services/alerts/) takes its place.

interface Account {
  key: string;
  walletId: string;
  /** How long its server takes to answer, so that a run can be cut off between two accounts. */
  pauseMs?: number;
}

type Alert = { id: string; walletId: string; title: string; text: string };

export type Check = (
  watch: { accounts: Account[] },
  state: Record<string, unknown>,
  report: (accountKey: string, alerts: Alert[], accountState: unknown) => Promise<void>,
) => Promise<void>;

export const standIn: Check = async (watch, state, report) => {
  for (const { key, walletId, pauseMs } of watch.accounts) {
    if (pauseMs) await new Promise((done) => setTimeout(done, pauseMs));
    const alerts = state[key] ? [] : [{ id: `${key}|stand-in`, walletId, title: 'Money received', text: key }];
    await report(key, alerts, { told: true });
  }
};
