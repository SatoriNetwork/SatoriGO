// The section's way to its wallet, as the logic's signer uses it: keys/connect.js over shell/walletProvider.js, the
// Kotlin module stood in for. A refusal of the Kotlin's or the wallet's comes as React Native gives a rejected promise:
// an Error whose code is a string.
import { NativeModules } from 'react-native';
import { createWalletClient, custom } from 'viem';
import { base } from 'viem/chains';
import { DECLINED, errorText, toAccount } from '../chain/index.js';
import { connectedWallet } from '../keys/connect.js';
import { walletProvider } from './walletProvider.js';

const ME = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const TO = '0x6Fac4D18c912343BF86fa7049364Dd4E424Ab9C0';
const no = (code) => Object.assign(new Error('No.'), { code: String(code) });
let ask;
beforeEach(() => {
  ask = jest.fn(async () => '0xfeed');
  NativeModules.SatoriFrame = { ask };
});
const signer = () => connectedWallet({ address: ME, name: 'Your wallet', provider: walletProvider(ME) });

test('the account and the chain are answered in the section, with nothing asked of the wallet', async () => {
  const provider = walletProvider(ME);
  expect(await provider.request({ method: 'eth_requestAccounts' })).toEqual([ME]);
  expect(await provider.request({ method: 'eth_chainId' })).toBe('0x2105');
  expect(ask).not.toHaveBeenCalled();
});

test.each(['eth_sendTransaction', 'eth_signTypedData_v4', 'personal_sign'])(
  '%s goes to the wallet for the account the section is on, and its answer comes back', async (method) => {
    const params = [{ from: ME, to: TO }, 'more'];
    expect(await walletProvider(ME).request({ method, params })).toBe('0xfeed');
    expect(ask.mock.calls).toEqual([[ME, method, JSON.stringify(params)]]);
  });

test.each(['wallet_switchEthereumChain', 'wallet_addEthereumChain', 'wallet_sendTransaction', 'eth_sendRawTransaction',
  'eth_signTransaction', 'eth_sign', 'eth_signTypedData', 'eth_accounts'])(
  '%s is refused in the section and never reaches the wallet', async (method) => {
    await expect(walletProvider(ME).request({ method, params: [] })).rejects.toMatchObject({ code: -32601 });
    expect(ask).not.toHaveBeenCalled();
  });

test('a no on the Sign screen reads in the site\'s own words, and the wallet is asked once', async () => {
  ask.mockRejectedValue(no(4001));
  await expect(toAccount(signer()).signMessage({ message: 'hello' })).rejects.toThrow(DECLINED);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask.mock.calls[0].slice(0, 2)).toEqual([ME, 'personal_sign']);
});

test('any other refusal is told on the page in the words it came with', async () => {
  const said = 'Another request is waiting in your wallet.';
  ask.mockRejectedValue(Object.assign(new Error(said), { code: '-32002' }));
  expect(errorText(await toAccount(signer()).signMessage({ message: 'hello' }).catch((e) => e))).toBe(said);
  const app = createWalletClient({ account: ME, chain: base, transport: custom(signer().provider) });
  expect(errorText(await app.sendTransaction({ to: TO, value: 1n }).catch((e) => e))).toBe(said);
});

// viem asks again by itself where it takes an error for a passing one, and tries a second method for a transaction
// after some: either would put the same payment before the person twice.
test.each([4001, 4900, -32002, -32600, -32601, -32602, -32603, -32000, -32004, -32005, -1])(
  'a transaction refused with %s is put to the wallet once, and fails', async (code) => {
    ask.mockRejectedValue(no(code));
    const app = createWalletClient({ account: ME, chain: base, transport: custom(signer().provider) });
    await expect(app.sendTransaction({ to: TO, value: 1n })).rejects.toThrow();
    expect(ask.mock.calls.map(([, method]) => method)).toEqual(['eth_sendTransaction']);
  });
