// The section's list of accounts with Satori on (in place of the site's Wallets card): the one in use marked; a tap on
// an address copies it, and the round button switches to another. Turning Satori on or off is the wallet's own screen.
import { Pressable, View } from 'react-native';
import { shortHash } from '../parts/format.js';
import { Card } from '../parts/kit.js';
import { useAppState } from '../parts/state.js';
import { TAP, useColors } from '../parts/style.js';
import { T } from '../parts/text.js';
import { TURN_ON_AT } from '../parts/turnOn.js';

function Row({ a, w }) {
  const c = useColors();
  const { copied } = useAppState();
  const address = shortHash(w.address);
  return (
    <View testID="wallet-row" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, borderTopWidth: 1, borderTopColor: c.line }}>
      <Pressable accessibilityRole="button" onPress={() => a.copy(`wallet-${w.id}`, w.address)}
        style={{ flex: 1, minHeight: TAP, justifyContent: 'center', paddingVertical: 8 }}>
        {w.name ? <T style={{ fontWeight: '500' }}>{w.name}</T> : null}
        <T mono small muted={!!w.name}>{copied === `wallet-${w.id}` ? 'Copied' : address}</T>
      </Pressable>
      <Pressable accessibilityRole="radio" accessibilityState={{ checked: !!w.active }}
        accessibilityLabel={`${w.name ? `${w.name}, ` : ''}${address}: ${w.active ? 'In use' : 'Switch to this wallet'}`}
        onPress={() => { if (!w.active) a.switchWallet(w.id); }}
        style={{ width: TAP, height: TAP, alignItems: 'flex-end', justifyContent: 'center' }}>
        <View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: w.active ? c.accent : c.btnLine, alignItems: 'center', justifyContent: 'center' }}>
          {w.active ? <View testID="wallet-in-use" style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.accent }} /> : null}
        </View>
      </Pressable>
    </View>
  );
}

export function Accounts({ a }) {
  const s = useAppState();
  return (
    <Card title="Wallets" testID="wallets">
      <T muted small style={{ marginBottom: 8 }}>Each wallet keeps its own data in this app. One runs at a time.</T>
      {s.wallets.wallets.map((w) => <Row key={w.id} a={a} w={w} />)}
      {s.walletsError ? <T testID="wallets-error" error small accessibilityRole="alert" style={{ marginTop: 8 }}>{s.walletsError}</T> : null}
      <T muted small style={{ marginTop: 10 }}>{`To add a wallet, turn Satori on for another account in the wallet: ${TURN_ON_AT}.`}</T>
    </Card>
  );
}
