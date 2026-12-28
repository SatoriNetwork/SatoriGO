// The top of the section, as the site's header: its name (to Home), the account in use and Share. The frame puts it above
// every page.
import { Pressable, View } from 'react-native';
import { BrandMark, Icon } from '../parts/draw.js';
import { shortHash } from '../parts/format.js';
import { state, useAppState } from '../parts/state.js';
import { SIZE, useColors } from '../parts/style.js';
import { T } from '../parts/text.js';
import { HEADING_FONT } from '../shell/frame.js';

function IconButton({ id, label, words, icon, onPress }) {
  const c = useColors();
  return (
    <Pressable testID={id} accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}>
      {words ? <T center color={c.muted} style={{ fontSize: 11, lineHeight: 13, width: 40 }}>{words}</T> : <Icon name={icon} size={20} color={c.muted} />}
    </Pressable>
  );
}

export function Header({ a, top }) {
  const s = useAppState();
  const c = useColors();
  const home = s.screen === 'home';
  const wallet = s.wallets.wallets.find((w) => w.active) ?? (s.wallet ? { address: s.wallet } : null);
  const name = wallet?.name || (wallet?.address ? shortHash(wallet.address) : '');
  return (
    <View testID="header" style={{ paddingTop: top, paddingLeft: 16, paddingRight: 4, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Pressable testID="brand" accessibilityRole="button" onPress={() => { if (state.screen === 'home') a.go('home'); }}
        style={{ minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 8, marginRight: 'auto' }}>
        <BrandMark color={c.text} />
        <T testID="brand-name" color={c.text} style={{ ...HEADING_FONT, fontSize: 23.7, lineHeight: 30, letterSpacing: 0.24 }}>
          Satori <T color={c.muted} style={HEADING_FONT}>app</T>
        </T>
      </Pressable>
      {home && name ? (
        <Pressable testID="app-wallet" accessibilityRole="button" onPress={() => a.go('wallet')}
          style={{ minHeight: 44, justifyContent: 'center', flexShrink: 1, maxWidth: 8.5 * SIZE.small }}>
          <T small color={c.muted} numberOfLines={1}>{name}</T>
        </Pressable>
      ) : null}
      {home && s.base.inviteLink ? (
        <IconButton id="share" label="Share your invite link" onPress={a.share}
          icon="share" words={s.copied === 'share' ? 'Invite link copied' : ''} />
      ) : null}
    </View>
  );
}
