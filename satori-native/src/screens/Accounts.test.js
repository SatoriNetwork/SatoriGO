// The list of accounts with Satori on, and the first screen when there is none.
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { SERVICE_STAKE } from '../central/index.js';
import { invitedNote, WHAT_IS } from '../parts/format.js';
import { state } from '../parts/state.js';
import { Accounts } from './Accounts.js';
import FirstAccount from './FirstAccount.js';

const ONE = '0x1111111111111111111111111111111111111111';
const TWO = '0x2222222222222222222222222222222222222222';
const wallets = { active: 1, wallets: [{ id: 1, address: ONE, name: 'Main', active: true }, { id: 2, address: TWO, name: null, active: false }] };
beforeEach(() => Object.assign(state, { wallets, copied: '', walletsError: '', invitedBy: null, daily: null }));
const set = (o) => act(async () => { Object.assign(state, o); });

test('each account by name and short address, the one in use marked; a tap on another switches', async () => {
  const a = { switchWallet: jest.fn() };
  await render(<Accounts a={a} />);
  expect(screen.getAllByTestId('wallet-row')).toHaveLength(2);
  const main = screen.getByRole('radio', { name: 'Main, 0x1111…1111: In use' });
  expect(main.props.accessibilityState.checked).toBe(true);
  await fireEvent.press(main);
  expect(a.switchWallet).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('radio', { name: '0x2222…2222: Switch to this wallet' }));
  expect(a.switchWallet).toHaveBeenCalledWith(2);
  expect(screen.getByText('Each wallet keeps its own data in this app. One runs at a time.')).toBeTruthy();
  expect(screen.getByText('To add a wallet, turn Satori on for another account in the wallet: Settings, then Satori.')).toBeTruthy();
});

test('a tap on an account’s address copies it and switches nothing, as on the website', async () => {
  const a = { switchWallet: jest.fn(), copy: jest.fn() };
  await render(<Accounts a={a} />);
  await fireEvent.press(screen.getByText('0x2222…2222'));
  expect(a.copy).toHaveBeenCalledWith('wallet-2', TWO);
  expect(a.switchWallet).not.toHaveBeenCalled();
  await set({ copied: 'wallet-2' });
  expect(screen.getByText('Copied')).toBeTruthy();
  expect(screen.queryByText('0x2222…2222')).toBeNull();
});

test('a switch that failed says why', async () => {
  await render(<Accounts a={{}} />);
  expect(screen.queryByTestId('wallets-error')).toBeNull();
  await set({ walletsError: 'Could not switch' });
  expect(screen.getByTestId('wallets-error')).toHaveTextContent('Could not switch', { exact: true });
});

test('with none on: what Satori is, where to turn one on, and what earning takes', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue();
  await render(<FirstAccount />);
  expect(screen.getByText('Set up Satori')).toBeTruthy();
  expect(screen.getByText(WHAT_IS)).toBeTruthy();
  await fireEvent.press(screen.getByRole('link', { name: 'What is Satori?' }));
  expect(open).toHaveBeenCalledWith('https://explain.satorinet.io');
  expect(screen.getByText('Turn Satori on for an account in the wallet: Settings, then Satori.')).toBeTruthy();
  expect(screen.getByTestId('runs-while-open')).toHaveTextContent(/Satori/);
  expect(screen.getByTestId('create-free')).toHaveTextContent(`${SERVICE_STAKE} or more for the Satori Service`, { exact: false });
  expect(screen.queryByTestId('setup-invited')).toBeNull();
  await set({ invitedBy: ONE });
  expect(screen.getByTestId('setup-invited')).toHaveTextContent(invitedNote(ONE), { exact: true });
});

test('a wallet’s address is above its name, as on the website', async () => {
  await render(<Accounts a={{}} />);
  const all = JSON.stringify(screen.toJSON());
  expect(all.indexOf('0x1111…1111"')).toBeGreaterThan(-1);
  expect(all.indexOf('0x1111…1111"')).toBeLessThan(all.indexOf('"Main"'));
});
