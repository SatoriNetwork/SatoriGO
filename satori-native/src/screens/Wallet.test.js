// The Wallet page (the site's ui/wallet.js walletTab), in each state the site has, each control calling the action it
// calls there. Send is the wallet's own screen; the Wallets card is the list of accounts (Accounts.test.js).
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { OUT_OF_SYNC, NEED_ALIAS_GAS } from '../neuron/base.js';
import { state } from '../parts/state.js';
import { LIGHT } from '../parts/style.js';
import { look, sideBySide } from './testLayout.js';
import Wallet from './Wallet.js';

const WALLET = '0x1111111111111111111111111111111111111111';
const ALIAS = '0x2222222222222222222222222222222222222222';
const REF = '0x3333333333333333333333333333333333334444';
const actions = () => Object.fromEntries(['toggleContractQr', 'copy', 'baseRefresh', 'walletAction', 'preloadNow', 'switchWallet'].map((k) => [k, jest.fn()]));
const UNREAD = JSON.parse(JSON.stringify(state.base)); // parts/state.js's own, before any read
const base = (o = {}) => {
  const b = JSON.parse(JSON.stringify(state.base));
  return {
    ...b, signer: true, config: 'bundled', round: 7, rpc: ['https://rpc.example'], explorer: 'https://scan.test', error: '',
    alias: { ...b.alias, address: ALIAS, eth: '0.001', batchesLeft: 12, preload: '0.002' },
    wallet: { ...b.wallet, address: WALLET, eth: '0.5', satori: '20', staked: 'none' },
    claimable: { rewards: '0', drop: '0', airdrop: '0', total: '0' },
    ...o,
  };
};
const clean = () => ({ wallet: WALLET, contractQr: '', copied: '', baseBusy: '', baseDid: '', baseError: '', baseResult: '', baseTxs: [], actionLine: '', base: base(),
  wallets: { active: 1, wallets: [{ id: 1, address: WALLET, name: 'Main', active: true }] }, walletsError: '' });
beforeEach(() => Object.assign(state, clean()));

const draw = async (a = actions()) => {
  await render(<Wallet a={a} />);
  return a;
};
const set = (o) => act(async () => { Object.assign(state, o); });
const byId = (id) => screen.getByTestId(id);
const press = (name) => fireEvent.press(screen.getByRole('button', { name }));
const said = (node = screen.toJSON(), out = []) => {
  if (typeof node === 'string') out.push(node);
  else if (Array.isArray(node)) for (const n of node) said(n, out);
  else for (const child of node?.children ?? []) said(child, out);
  return out.join('');
};
const wallet = (o) => ({ ...base().wallet, ...o });

test('its cards in the site’s order, and nothing that sends from here', async () => {
  await draw();
  const all = said();
  const at = ['Show address and QR code', 'Base', 'Send from the wallet: Send', 'Preload gas so this app', 'Staking', 'Claimable', 'Details', 'Wallets']
    .map((w) => all.indexOf(w));
  expect(at).not.toContain(-1);
  expect([...at].sort((x, y) => x - y)).toEqual(at);
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
});

test('the address and its QR code open by the action; a tap on either copies', async () => {
  const a = await draw();
  expect(screen.queryByTestId('base-receive-address')).toBeNull();
  await press(/Show address and QR code/);
  expect(a.toggleContractQr).toHaveBeenLastCalledWith(WALLET);
  await set({ contractQr: WALLET });
  expect(byId('base-receive-address')).toHaveTextContent(WALLET, { exact: true });
  expect(byId('base-receive-name')).toHaveTextContent('Main', { exact: true });
  expect(screen.getByText('Add Base ETH or SATORI: send it on Base to your wallet\'s address.')).toBeTruthy();
  expect(screen.getByText(/pick the Base network there, not Ethereum/)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'QR code of your wallet\'s address (tap to copy the address)' }));
  await fireEvent.press(byId('base-receive-copy'));
  expect(a.copy.mock.calls).toEqual([['base-receive', WALLET], ['base-receive', WALLET]]);
  await set({ copied: 'base-receive' });
  expect(byId('base-receive-address')).toHaveTextContent('Copied', { exact: true });
});

test('the balances, the preload and how long it lasts; Refresh', async () => {
  const a = await draw();
  expect(byId('base-wallet-satori')).toHaveTextContent('20');
  expect(byId('base-wallet-eth')).toHaveTextContent('0.5');
  expect(byId('base-preloaded')).toHaveTextContent('0.001');
  expect(byId('base-preloaded-days')).toHaveTextContent('about 12 days', { exact: true });
  await press('Refresh');
  expect(a.baseRefresh).toHaveBeenCalled();
  await set({ baseBusy: 'refresh' });
  expect(screen.getByRole('button', { name: 'Reading…' }).props.accessibilityState.disabled).toBe(true);
  await set({ base: base({ alias: { ...base().alias, batchesLeft: 2000 } }) });
  expect(byId('base-preloaded-days')).toHaveTextContent('about 1,000+ days', { exact: true });
  await set({ base: base({ alias: { ...base().alias, batchesLeft: 1 } }) });
  expect(byId('base-preloaded-days')).toHaveTextContent('about 1 day', { exact: true });
});

test('a chain that did not answer, and staking out of sync', async () => {
  await draw();
  expect(screen.queryByTestId('base-error')).toBeNull();
  expect(screen.queryByTestId('base-sync')).toBeNull();
  await set({ base: base({ error: 'timeout', wallet: wallet({ inSync: false }) }) });
  expect(byId('base-error')).toHaveTextContent('The chain did not answer: timeout', { exact: true });
  expect(byId('base-sync')).toHaveTextContent(`Staking is out of sync. ${OUT_OF_SYNC}`, { exact: true });
});

test('SATORI’s old contract is named beside getting SATORI', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue();
  await draw();
  expect(byId('base-buy-old-contract')).toHaveTextContent('is SATORI\'s old contract', { exact: false });
  await fireEvent.press(screen.getByText('0xc1c3…4B2B'));
  expect(open).toHaveBeenCalledWith('https://basescan.org/token/0xc1c37473079884CbFCf4905a97de361FEd414B2B');
});

test('preload gas: the alias’s address, Copy, QR and the amount; low gas said when staked', async () => {
  const a = await draw();
  expect(byId('preload-address')).toHaveTextContent(ALIAS, { exact: true });
  expect(screen.getByText('Send 0.002 ETH on Base to this address from the wallet.')).toBeTruthy();
  await fireEvent.press(byId('preload-copy'));
  expect(a.copy).toHaveBeenLastCalledWith('preload', ALIAS);
  await fireEvent.press(byId('preload-qr-toggle'));
  expect(a.toggleContractQr).toHaveBeenLastCalledWith(ALIAS);
  expect(screen.queryByTestId('preload-qr')).toBeNull();
  await set({ contractQr: ALIAS });
  expect(byId('preload-qr')).toBeTruthy();
  expect(screen.queryByTestId('base-low-gas')).toBeNull();
  await set({ base: base({ alias: { ...base().alias, lowEth: true, preload: null }, wallet: wallet({ staked: 'alias' }) }) });
  expect(byId('base-low-gas')).toHaveTextContent('The alias is low on Base ETH for the daily batch:', { exact: false });
  expect(screen.getByText('Send a little Base ETH to this address from the wallet.')).toBeTruthy();
});

test('with no signer, an account not staked with the app is not told to preload gas', async () => {
  const of = (signer, staked) => base({ signer, wallet: wallet({ staked }) });
  state.base = of(false, 'none');
  await draw();
  expect(screen.queryByTestId('wallet-preload-card')).toBeNull();
  expect(byId('base-preloaded')).toHaveTextContent('0.001');
  await set({ base: of(false, 'other') });
  expect(screen.queryByTestId('wallet-preload-card')).toBeNull();
  await set({ base: of(false, 'alias') });
  expect(byId('wallet-preload-card')).toBeTruthy();
  await set({ base: of(true, 'none') });
  expect(byId('wallet-preload-card')).toBeTruthy();
});

test('not staked: Stake with this app, and playing by hand', async () => {
  const a = await draw();
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue();
  expect(byId('base-staking')).toHaveTextContent('Not staked: Stake with this app, below', { exact: true });
  expect(screen.queryByTestId('base-unstake')).toBeNull();
  await press('Stake with this app');
  expect(a.walletAction).toHaveBeenLastCalledWith('wallet-stake', 'baseDelegate');
  expect(byId('base-play')).toHaveTextContent('Stake with this app to let it predict every round, or play', { exact: false });
  await fireEvent.press(screen.getByText('Satori Daily ↗'));
  expect(open).toHaveBeenCalled();
  await set({ baseBusy: 'stake' });
  expect(screen.getByRole('button', { name: 'Staking…' }).props.accessibilityState.disabled).toBe(true);
});

test('staked: Unstake, and who invited is no longer said', async () => {
  state.base = base({ pendingReferrer: REF });
  const a = await draw();
  expect(byId('base-referral-note')).toBeTruthy();
  await set({ base: base({ pendingReferrer: REF, wallet: wallet({ staked: 'alias' }) }) });
  expect(screen.queryByTestId('base-stake')).toBeNull();
  expect(screen.queryByTestId('base-referral-note')).toBeNull();
  await press('Unstake');
  expect(a.walletAction).toHaveBeenLastCalledWith('wallet-stake', 'baseUndelegate');
  await set({ baseBusy: 'unstake' });
  expect(screen.getByRole('button', { name: 'Unstaking…' })).toBeTruthy();
});

test('claimable: its three lines, and Claim only when there is something', async () => {
  const a = await draw();
  expect(byId('base-claimable')).toHaveTextContent('0 SATORI', { exact: false });
  expect(screen.queryByTestId('base-claim')).toBeNull();
  await set({ base: base({ claimable: { rewards: '1.5', drop: '0', airdrop: '2', total: '3.5' } }) });
  expect(byId('base-claimable')).toHaveTextContent('1.5 SATORI', { exact: false });
  await press('Claim');
  expect(a.walletAction).toHaveBeenLastCalledWith('wallet-claim', 'baseClaim');
  await set({ baseBusy: 'claim' });
  expect(screen.getByRole('button', { name: 'Claiming…' }).props.accessibilityState.disabled).toBe(true);
});

test('an action’s outcome shows in its own card', async () => {
  const a = await draw();
  await set({ baseDid: 'stake', baseError: NEED_ALIAS_GAS });
  expect(screen.getAllByTestId('base-action-error')).toHaveLength(1);
  expect(byId('wallet-stake-card')).toContainElement(byId('base-action-error'));
  await press('Preload now');
  expect(a.preloadNow).toHaveBeenCalled();
  await set({ baseDid: 'claim', baseError: 'Unlock the wallet first' });
  expect(byId('wallet-claim-card')).toContainElement(byId('base-action-error'));
  expect(screen.queryByTestId('preload-now')).toBeNull();
  await set({ baseDid: 'claim', baseError: '', baseResult: 'Claimed', baseTxs: [{ label: 'claim', hash: `0x${'a'.repeat(64)}` }] });
  expect(byId('wallet-claim-card')).toContainElement(byId('base-result'));
  expect(byId('base-result')).toHaveTextContent('Claimed', { exact: true });
  expect(screen.getByRole('link', { name: /^claim 0x/ })).toBeTruthy();
  await set({ baseDid: 'refresh', actionLine: 'Reading…' });
  expect(byId('base-card')).toContainElement(byId('base-result'));
});

test('details: the chain, the round and the RPC', async () => {
  await draw();
  await press(/Details/);
  expect(byId('base-chain')).toHaveTextContent('· round 7', { exact: false });
  expect(byId('base-rpc')).toHaveTextContent('rpc.example (the default)', { exact: true });
  await set({ base: base({ config: null, rpc: [] }) });
  expect(byId('base-chain')).toHaveTextContent('Reading the chain…', { exact: true });
});

test('laid out as on the website: Preloaded as written; Stake and Claim beside their words', async () => {
  state.base = base({ claimable: { rewards: '1.5', drop: '0', airdrop: '0', total: '1.5' } });
  await draw();
  expect(look(screen.getByText('Preloaded')).textTransform).toBeUndefined();
  expect(sideBySide(byId('base-stake-note'), byId('base-stake'))).toBe(true);
  expect(sideBySide(byId('base-claimable'), byId('base-claim'))).toBe(true);
});

test('Satori Daily is a bordered chip in its sentence', async () => {
  await draw();
  const chip = screen.getByRole('link', { name: 'Satori Daily ↗' });
  expect(look(chip)).toMatchObject({ borderWidth: 1, borderColor: LIGHT.btnLine });
  expect(byId('base-play')).toContainElement(chip);
  // a tappable box inside a Text is unreliable on Android: nothing over the chip is one
  for (let n = chip.parent; n; n = n.parent) expect(n.type).not.toBe('Text');
});

test('the balances are packed to the left, as on the website', async () => {
  await draw();
  const row = look(byId('base-balance'));
  expect(row).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap', columnGap: 28 });
  for (const column of byId('base-balance').children) expect(look(column).flex).toBeUndefined();
});

test('with no signer, the Staking card offers no Stake and no Unstake, and says why as the Contract page does', async () => {
  state.base = base({ signer: false });
  await draw();
  expect(byId('base-staking')).toHaveTextContent('Not staked', { exact: true });
  expect(byId('base-stake-note')).toHaveTextContent("Not staked: staking can't be done in the app yet.", { exact: true });
  expect(screen.queryByTestId('base-stake')).toBeNull();
  expect(screen.queryByTestId('base-play')).toBeNull();
  await set({ base: base({ signer: false, wallet: wallet({ staked: 'other' }) }) });
  expect(byId('base-stake-note')).toHaveTextContent("Your wallet is staked with another address, and staking can't be done in the app yet.", { exact: true });
  expect(screen.queryByTestId('base-stake')).toBeNull();
  await set({ base: base({ signer: false, wallet: wallet({ staked: 'alias' }) }) });
  expect(screen.queryByTestId('base-unstake')).toBeNull();
  expect(byId('base-play')).toHaveTextContent("so it can't also play", { exact: false });
  expect(byId('base-play')).not.toHaveTextContent('Unstake', { exact: false });
});

test('before the first read says whether there is a signer, the Staking card offers nothing', async () => {
  state.base = UNREAD;
  await draw();
  expect(screen.queryByTestId('base-stake')).toBeNull();
  expect(screen.queryByTestId('base-unstake')).toBeNull();
  await set({ base: base() });
  expect(byId('base-stake')).toBeTruthy();
});
