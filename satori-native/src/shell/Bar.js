// The one bar, along the bottom, as the site's on a phone: Game, Home, Menu with the other pages, and Wallet, the way
// back to the wallet. Before Home only Wallet leads anywhere, so it stands alone.
import { NativeModules, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { state, useAppState } from '../parts/state.js';
import { useColors } from '../parts/style.js';
import { T } from '../parts/text.js';
import { isListed, PAGES } from './pages.js';

const BAR = ['game', 'home'];
const GLYPH = {
  game: '✜', home: '⌂', service: '≣', contract: '⬡', streams: '∿', models: '⊞', market: '⌸', wallet: '▭',
  devfee: '⑂', admin: '⛨', safe: '▣', settings: '⚙', split: '⚿', schedule: '⚿', publisher: '⚿', appoint: '⚿', wiring: '⚿',
};
const label = (id) => PAGES.find((page) => page.id === id).label;

function Item({ id, glyph, words, on, expanded, onPress }) {
  const c = useColors();
  const ink = on ? c.accent : c.muted;
  return (
    <Pressable testID={id} accessibilityRole="button" accessibilityState={{ selected: !!on, expanded }} onPress={onPress}
      style={{ flex: 1, minHeight: 56, alignItems: 'center', justifyContent: 'center' }}>
      <T center color={ink} style={{ fontSize: 22, lineHeight: 26 }}>{glyph}</T>
      <T center color={ink} bold={on} style={{ fontSize: 12, lineHeight: 16 }}>{words}</T>
    </Pressable>
  );
}

const go = (a, id) => () => {
  state.menuOpen = false;
  a.go(id);
};

/** `pages`: the pages can be opened (else only the way back to the wallet is there). */
export function Bar({ a, pages, edge }) {
  const s = useAppState();
  const c = useColors();
  return (
    <View testID="bar" style={{ flexDirection: 'row', backgroundColor: c.card, borderTopWidth: 1, borderColor: c.line, paddingTop: 4, paddingHorizontal: 4, paddingBottom: edge }}>
      {pages ? BAR.map((id) => <Item key={id} id={`tab-${id}`} glyph={GLYPH[id]} words={label(id)} on={s.tab === id} onPress={go(a, id)} />) : null}
      {pages ? (
        <Item id="tab-menu" glyph="☰" words="Menu" expanded={s.menuOpen} on={s.menuOpen || !BAR.includes(s.tab)}
          onPress={() => { state.menuOpen = !state.menuOpen; }} />
      ) : null}
      <Item id="tab-app-wallet" glyph={GLYPH.wallet} words="Wallet" onPress={() => NativeModules.SatoriFrame.wallet()} />
    </View>
  );
}

/** The menu, over the page and its header, above the bar: a tap beside it closes it. */
export function Menu({ a }) {
  const s = useAppState();
  const c = useColors();
  return (
    <View style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end', alignItems: 'flex-end' }]}>
      <Pressable testID="menu-away" accessibilityLabel="Close the menu" onPress={() => { state.menuOpen = false; }} style={StyleSheet.absoluteFill} />
      <ScrollView testID="tab-menu-list" style={{
        flexGrow: 0, minWidth: 200, maxHeight: '90%', margin: 8, padding: 6, borderRadius: 14, borderWidth: 1,
        backgroundColor: c.card, borderColor: c.line, elevation: 8,
      }}>
        {PAGES.filter((page) => !BAR.includes(page.id) && isListed(page, s)).map((page) => (
          <Pressable key={page.id} testID={`tab-${page.id}`} accessibilityRole="menuitem" accessibilityState={{ selected: s.tab === page.id }}
            onPress={go(a, page.id)} style={{ minHeight: 48, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 10, backgroundColor: s.tab === page.id ? c.accentSoft : 'transparent' }}>
            <T color={s.tab === page.id ? c.accent : c.text} style={{ width: 24, textAlign: 'center' }}>{GLYPH[page.id]}</T>
            <T color={s.tab === page.id ? c.accent : c.text}>{page.label}</T>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}
