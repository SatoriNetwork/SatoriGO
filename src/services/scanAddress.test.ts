import { describe, expect, it } from 'vitest';
import { addressFromScan } from './scanAddress';

describe('addressFromScan', () => {
  it('keeps a bare address as it is', () => {
    expect(addressFromScan('  EMc6LdHE1234X2D9Ew ')).toBe('EMc6LdHE1234X2D9Ew');
    expect(addressFromScan('0xAbC0000000000000000000000000000000000001')).toBe('0xAbC0000000000000000000000000000000000001');
  });

  it('drops the scheme and the amount of a payment link', () => {
    expect(addressFromScan('bitcoin:bc1qxyz?amount=0.1&label=x')).toBe('bc1qxyz');
    expect(addressFromScan('EVRMORE:EMc6LdHE')).toBe('EMc6LdHE');
    expect(addressFromScan('monero:4AdUndX?tx_amount=1')).toBe('4AdUndX');
  });

  it('reads an EIP-681 link: chain suffix, pay- prefix, and the recipient of a token transfer', () => {
    expect(addressFromScan('ethereum:0xAbC@8453?value=1e18')).toBe('0xAbC');
    expect(addressFromScan('ethereum:pay-0xAbC@1')).toBe('0xAbC');
    expect(addressFromScan('ethereum:0xToken@8453/transfer?address=0xRecipient&uint256=1')).toBe('0xRecipient');
  });

  it('leaves a web link alone instead of turning it into an address', () => {
    expect(addressFromScan('https://example.com/a')).toBe('https://example.com/a');
  });
});
