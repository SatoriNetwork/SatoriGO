// The top of the section, as the site's header: its name (to Home), the account in use, Share and light or dark.
import { Pressable, View } from 'react-native';
import { shortHash } from '../parts/format.js';
import { state, useAppState } from '../parts/state.js';
import { useColors } from '../parts/style.js';
import { T } from '../parts/text.js';

function IconButton({ id, label, glyph, small, onPress }) {
  const c = useColors();
  return (
    <Pressable testID={id} accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}>
      <T center color={c.muted} style={small ? { fontSize: 11, lineHeight: 13, width: 40 } : { fontSize: 20 }}>{glyph}</T>
    </Pressable>
  );
}

export function Header({ a, dark, top }) {
  const s = useAppState();
  const c = useColors();
  const home = s.screen === 'home';
  const wallet = s.wallets.wallets.find((w) => w.active) ?? (s.wallet ? { address: s.wallet } : null);
  const name = wallet?.name || (wallet?.address ? shortHash(wallet.address) : '');
  return (
    <View testID="header" style={{ paddingTop: top, paddingLeft: 16, paddingRight: 4, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Pressable testID="brand" accessibilityRole="button" onPress={() => { if (state.screen === 'home') a.go('home'); }}
        style={{ minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 8, marginRight: 'auto' }}>
        <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 4, borderColor: c.text }} />
        <T color={c.text} style={{ fontSize: 20, lineHeight: 26, fontWeight: '900' }}>
          Satori <T color={c.muted} style={{ fontWeight: '900' }}>app</T>
        </T>
      </Pressable>
      {home && name ? (
        <Pressable testID="app-wallet" accessibilityRole="button" onPress={() => a.go('wallet')}
          style={{ minHeight: 44, justifyContent: 'center', flexShrink: 1 }}>
          <T small color={c.muted} numberOfLines={1}>{name}</T>
        </Pressable>
      ) : null}
      {home && s.base.inviteLink ? (
        <IconButton id="share" label="Share your invite link" onPress={a.share}
          small={s.copied === 'share'} glyph={s.copied === 'share' ? 'Invite link copied' : '↗'} />
      ) : null}
      <IconButton id="theme-toggle" label={dark ? 'Light mode' : 'Dark mode'} glyph={dark ? '☀' : '☾'}
        onPress={() => a.setTheme(dark ? 'light' : 'dark')} />
    </View>
  );
}
