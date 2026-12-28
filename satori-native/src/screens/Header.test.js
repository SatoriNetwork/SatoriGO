// The section's header (the site's ui/view.js): its name, the account in use and Share, and no choice of light or dark.
import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { state } from '../parts/state.js';
import { DARK } from '../parts/style.js';
import { DarkContext } from '../shell/frame.js';
import { Header } from './Header.js';

const fresh = JSON.stringify(state);
beforeEach(() => Object.assign(state, JSON.parse(fresh), { screen: 'home' }));
const show = async (values, options) => {
  Object.assign(state, values);
  const a = { go: jest.fn(), share: jest.fn() };
  await render(<Header a={a} top={0} />, options);
  return a;
};
const tap = (id) => fireEvent.press(screen.getByTestId(id));
const account = (more) => ({ wallets: { active: 1, wallets: [{ id: 1, active: true, address: '0x52908400098527886E0F7030069857D2E4169EE7', ...more }] } });

test('its name leads Home', async () => {
  const a = await show();
  expect(screen.getByText('app')).toBeTruthy();
  await tap('brand');
  expect(a.go).toHaveBeenCalledWith('home');
});

test("the account's name, or its short address, opens the Wallet page", async () => {
  const a = await show(account({ name: 'Savings' }));
  expect(screen.getByText('Savings')).toBeTruthy();
  await tap('app-wallet');
  expect(a.go).toHaveBeenCalledWith('wallet');
});

test('a long name is cut short of the brand, as on the website', async () => {
  await show(account({ name: 'My long term savings wallet for the family' }));
  expect(StyleSheet.flatten(screen.getByTestId('app-wallet').props.style).maxWidth).toBeLessThanOrEqual(120);
});

test('an account with no name is its short address', async () => {
  await show(account());
  expect(screen.getByTestId('app-wallet')).toHaveTextContent(/^0x5290…9EE7$/);
});

test('Share is there with an invite link, and says when it copied it', async () => {
  const a = await show({ base: { ...state.base, inviteLink: 'https://app.satorinet.io/?ref=1' } });
  await tap('share');
  expect(a.share).toHaveBeenCalledTimes(1);
  await show({ copied: 'share', base: { ...state.base, inviteLink: 'https://app.satorinet.io/?ref=1' } });
  expect(screen.getByText('Invite link copied')).toBeTruthy();
});

test('with no invite link there is no Share', async () => {
  await show(account({ name: 'Savings' }));
  expect(screen.queryByTestId('share')).toBeNull();
});

test('of several accounts, the one in use is named', async () => {
  const address = '0x52908400098527886E0F7030069857D2E4169EE7';
  await show({ wallets: { active: 2, wallets: [{ id: 1, address, name: 'Savings' }, { id: 2, active: true, address, name: 'Spare' }] } });
  expect(screen.getByTestId('app-wallet')).toHaveTextContent('Spare', { exact: true });
});

test('before Home: the name alone, which leads nowhere', async () => {
  const a = await show({ ...account({ name: 'Savings' }), screen: 'setup', base: { ...state.base, inviteLink: 'x' } });
  expect(screen.queryByTestId('app-wallet')).toBeNull();
  expect(screen.queryByTestId('share')).toBeNull();
  await tap('brand');
  expect(a.go).not.toHaveBeenCalled();
});

test('no choice of light or dark: it wears the wallet\'s', async () => {
  await show({}, { wrapper: ({ children }) => <DarkContext.Provider value>{children}</DarkContext.Provider> });
  expect(screen.queryByTestId('theme-toggle')).toBeNull();
  expect(StyleSheet.flatten(screen.getByText('app').props.style).color).toBe(DARK.muted);
});

test("the header is the site's: its mark, its name in the logo's face, its share drawing", async () => {
  state.base = { ...state.base, inviteLink: 'https://app.satorinet.io/?ref=1' };
  await render(<Header a={{ go: () => {}, share: () => {} }} top={0} />);
  expect(screen.getByTestId('brand-mark', { includeHiddenElements: true })).toBeTruthy();
  expect(StyleSheet.flatten(screen.getByTestId('brand-name').props.style).fontFamily).toBe('ZenMaruGothic');
  expect(screen.getByTestId('icon-share', { includeHiddenElements: true })).toBeTruthy();
});
