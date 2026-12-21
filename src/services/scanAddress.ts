// What a scanned QR code puts in a recipient field. A wallet's receive code is
// often a payment link rather than a bare address: `bitcoin:bc1q...?amount=1`,
// `evrmore:E...`, `monero:4...?tx_amount=1`, or an EIP-681 link such as
// `ethereum:0xToken@8453/transfer?address=0xRecipient&uint256=1`. Only the
// recipient is taken; an amount in the link is ignored, so nothing but the
// address is ever filled in without the user typing it. The send screen
// validates the result as it validates anything typed.

export function addressFromScan(scanned: string): string {
  let text = scanned.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):(?!\/\/)/i.exec(text);
  if (!scheme) return text;
  // A bare 0x address never carries a scheme; this only strips real ones.
  text = text.slice(scheme[0].length);
  const [path, query = ''] = text.split('?', 2);
  // EIP-681 token transfer: the link's target is the TOKEN, the recipient is
  // its `address` parameter.
  if (/\/transfer$/i.test(path)) {
    const recipient = new URLSearchParams(query).get('address');
    if (recipient) return recipient.trim();
  }
  // EIP-681 also allows `0xabc@<chainId>` and `pay-0xabc`.
  return path.replace(/^pay-/i, '').split('@')[0].split('/')[0].trim();
}
