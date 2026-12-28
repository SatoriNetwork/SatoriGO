// The Dev Fee, Admin, special keys' and Safe pages over the section as it runs (testApp.js), with a person who presses
// Reject on the wallet's Sign screen: what they show is what the logic read, every button that would sign asks the wallet,
// says the no and can be pressed again, and a chain that does not answer is said.
import { ONE, address, draw, go, hex, me, standUp, takeDown, until } from './testApp.js';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { encodeFunctionData, getAddress, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { DECLINED } from '../chain/index.js';
import { DEFAULTS as CHAIN } from '../chain/config.js';
import { safeTx, safeTxHash } from '../chain/safe.js';
import { state } from '../parts/state.js';
import { SAFE, SPLIT_B } from '../../test/fake-satori.js';

afterEach(takeDown);

/** Three of the Safe's other owners, with keys made for this test. */
const OTHERS = ['51', '52', '53'].map((b) => privateKeyToAccount(`0x${hex(b)}`));
/** Every power at once, and a Safe transaction signed by three others, waiting. */
const everything = (s) => {
  Object.assign(s, { admin: me, appoint: me, wiring: me, publisher: me });
  s.safe.owners.splice(0, 4, me, ...OTHERS.map((o) => o.address.toLowerCase()));
  Object.assign(s.splitters[SPLIT_B], { authority: me });
  s.splitters[SPLIT_B].slots[0].payee = me;
  s.balance[SPLIT_B] = 10n ** 20n;
  s.streams[2] = { game: 2, named: false, cadence: 1440, history: [], name: 'btc' };
};
const waiting = async () => {
  const data = encodeFunctionData({ abi: parseAbi(['function freezeController()']), functionName: 'freezeController' });
  const tx = safeTx({ safe: SAFE, to: CHAIN.token, data, nonce: 0n });
  return { safe: getAddress(SAFE), safeTxHash: safeTxHash(84532, tx), nonce: '0', to: tx.to, value: '0', data, operation: 0, isExecuted: false,
    confirmations: await Promise.all(OTHERS.map(async (o) => ({ owner: o.address, signature: await o.sign({ hash: safeTxHash(84532, tx) }) }))) };
};

const PAGES = { devfee: 'devfee-tab', admin: 'admin-tab', split: 'tab-page-split', schedule: 'tab-page-schedule', publisher: 'tab-page-publisher',
  appoint: 'tab-page-appoint', wiring: 'tab-page-wiring', safe: 'safe-tab' };
const allRead = () => until(() => expect([state.admin.shown, state.devFee.shown, !!state.roles.of, state.safe.safes?.length]).toEqual([true, true, true, 1]));

const said = (node, out = []) => {
  if (typeof node === 'string') out.push(node);
  else for (const child of node?.children ?? []) said(child, out);
  return out.join(' ');
};
const within_ = (page, test) => screen.getByTestId(PAGES[page]).queryAll(test);
const buttons = (page) => within_(page, (n) => n.props.accessibilityRole === 'button' && !!n.props.onClick);
const openFolds = async (page) => {
  for (let shut; (shut = buttons(page).find((b) => b.props.accessibilityState?.expanded === false));) await fireEvent.press(shut);
};
/** The numbers the curve's fields take, within their bounds. */
const CURVE = { 'Floor,': '2', 'Top gradient,': '1', 'Bottom gradient,': '64', 'Top shift,': '1' };
/** An address in every field, but where one says it takes something else; "again" repeats the field above. */
const fill = async (page) => {
  let last = ONE;
  for (const field of within_(page, (n) => n.type === 'TextInput')) {
    const label = field.props.accessibilityLabel;
    if (!/again/.test(label)) {
      // a slot is moved to an address that holds none
      const curve = Object.keys(CURVE).find((k) => label.startsWith(k));
      last = curve ? CURVE[curve] : /New address/.test(label) ? address('77') : /one row/i.test(label) ? `${ONE}, 1` : /percent|per registration|multiplier|curve/i.test(label) ? '1'
        : /root \(0x/i.test(label) ? `0x${'12'.repeat(32)}` : ONE;
    }
    await fireEvent.changeText(field, last);
  }
};
/** What only shows, picks or asks first: everything else signs. */
const SIGNS_NOTHING = /^(Refresh|Cancel|Check|Stream adapter|Game adapter|Rewards|Engine|Hub|Voting|Registry|Games|Merkle|Give up the (authority|root)|Give up upgrades for a contract|Close loading|Freeze the .+)$/;

/** Each button of the page pressed once: → the labels of those that asked the wallet, and said its no. */
async function pressAll(page, ask) {
  const pressed = new Set();
  const answered = [];
  for (;;) {
    const seen = {};
    const next = buttons(page).filter((b) => b.props.accessibilityState.expanded === undefined && !b.props.accessibilityState.disabled)
      .map((b) => ({ b, label: said(b), nth: (seen[said(b)] = (seen[said(b)] ?? 0) + 1) })).find((x) => !pressed.has(`${x.label}#${x.nth}`));
    if (!next) return answered;
    pressed.add(`${next.label}#${next.nth}`);
    const slice = state[{ devfee: 'devFee', admin: 'admin', safe: 'safe' }[page] ?? 'roles'];
    await act(async () => { Object.assign(slice, { did: '', actionError: '' }); });
    const before = ask.mock.calls.length;
    await fireEvent.press(next.b);
    if (SIGNS_NOTHING.test(next.label)) continue;
    await until(() => expect([next.label, slice.actionError]).toEqual([next.label, DECLINED]));
    expect([next.label, ask.mock.calls.length - before, ask.mock.calls.at(-1)[0]]).toEqual([next.label, 1, ONE]);
    const test = { devfee: 'devfee', admin: 'admin', safe: 'safe' }[page] ?? 'role';
    expect(screen.getByTestId(`${test}-error`)).toHaveTextContent(DECLINED);
    await until(() => expect(state.devFeeBusy || state.adminBusy || state.rolesBusy || state.safeBusy).toBe(''));
    answered.push(next.label);
  }
}

test('each page shows what the logic read, and every button that would sign asks the wallet and says its no', async () => {
  const x = standUp({ arrange: everything });
  x.answer();
  x.safe.txs.push(await waiting());
  await draw(x.app);
  await allRead();
  const shows = {
    devfee: ['Splitter 0xc082…F5f7', '50% of this splitter · 20% of the whole dev fee', '50 SATORI'],
    admin: ['btc', 'Not approved', '0.001 SATORI'],
    split: ['Off-chain share', '50%'],
    schedule: ['847 SATORI a round', '2,116 SATORI'],
    publisher: ['0x1212…1212'],
    appoint: ['Curve operator'],
    wiring: ['0xC7C7…c7C7'],
    safe: ['3 of 5 owners', 'Freeze the controller, for good', 'Transaction 0 · 3 of 3 signed', '0 SATORI of 1,100,000 SATORI'],
  };
  for (const [page, words] of Object.entries(shows)) {
    await go(x.app, page);
    const text = said(screen.getByTestId(PAGES[page]));
    for (const w of words) expect([page, text]).toEqual([page, expect.stringContaining(w)]);
    if (page === 'safe') expect(screen.getByTestId('safe-execute')).toBeTruthy(); // signed enough and next to run
    await openFolds(page);
    await fill(page);
    expect([page, (await pressAll(page, x.ask)).length > 0]).toEqual([page, true]);
  }
  expect(x.errors.filter((e) => e.startsWith('[satori]'))).toEqual([]);
}, 240_000);

test('a chain that does not answer is said on each page, and nothing breaks', async () => {
  const x = standUp({ down: true });
  x.answer();
  await draw(x.app);
  for (const page of ['devfee', 'admin', 'wiring', 'safe']) {
    await go(x.app, page);
    await until(() => expect(said(screen.getByTestId(PAGES[page]))).toMatch(/(The chain did not answer|Could not read the Safe): HTTP request failed/));
  }
});
