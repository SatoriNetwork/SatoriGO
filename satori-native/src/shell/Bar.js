// The one bar, along the bottom, as the site's on a phone: Game, Home, Menu with the other pages, and Wallet, the way
// back to the wallet. Before Home only Wallet leads anywhere, so it stands alone. While the keyboard is up there is no
// bar: on a small phone it would take the room of the box typed in and its button.
import { useSyncExternalStore } from 'react';
import { Keyboard, NativeModules, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Icon } from '../parts/draw.js';
import { state, useAppState } from '../parts/state.js';
import { useColors } from '../parts/style.js';
import { T } from '../parts/text.js';
import { isListed, PAGES } from './pages.js';

const BAR = ['game', 'home'];
const label = (id) => PAGES.find((page) => page.id === id).label;

function Item({ id, icon, words, on, expanded, onPress }) {
  const c = useColors();
  const ink = on ? c.accent : c.muted;
  return (
    <Pressable testID={id} accessibilityRole="button" accessibilityState={{ selected: !!on, expanded }} onPress={onPress}
      style={{ flex: 1, minHeight: 56, alignItems: 'center', justifyContent: 'center', gap: 2 }}>
      <Icon name={icon} size={24} color={ink} />
      <T center color={ink} bold={on} style={{ fontSize: 12, lineHeight: 16 }}>{words}</T>
    </Pressable>
  );
}

const go = (a, id) => () => {
  state.menuOpen = false;
  a.go(id);
};

const onKeyboard = (changed) => {
  const heard = ['keyboardDidShow', 'keyboardDidHide'].map((event) => Keyboard.addListener(event, changed));
  return () => heard.forEach((one) => one.remove());
};
const keyboardUp = () => Keyboard.isVisible();

/** `pages`: the pages can be opened (else only the way back to the wallet is there). */
export function Bar({ a, pages, edge }) {
  const s = useAppState();
  const c = useColors();
  if (useSyncExternalStore(onKeyboard, keyboardUp)) return null;
  return (
    <View testID="bar" style={{ flexDirection: 'row', backgroundColor: c.card, borderTopWidth: 1, borderColor: c.line, paddingTop: 4, paddingHorizontal: 4, paddingBottom: edge }}>
      {pages ? BAR.map((id) => <Item key={id} id={`tab-${id}`} icon={id} words={label(id)} on={s.tab === id} onPress={go(a, id)} />) : null}
      {pages ? (
        <Item id="tab-menu" icon="menu" words="Menu" expanded={s.menuOpen} on={s.menuOpen || !BAR.includes(s.tab)}
          onPress={() => { state.menuOpen = !state.menuOpen; }} />
      ) : null}
      <Item id="tab-app-wallet" icon="wallet" words="Wallet" onPress={() => {
        state.menuOpen = false; // or it is there on the way back
        NativeModules.SatoriFrame.wallet();
      }} />
    </View>
  );
}

/** The menu, over the page and its header, above the bar: a tap beside it closes it. */
export function Menu({ a }) {
  const s = useAppState();
  const c = useColors();
  // Padded as the bar is, so that a quarter of the row in from the right is where the Menu button ends, as the site's.
  // Below, the site's 8 above the button, less the bar's edge and padding over that button.
  return (
    <View style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end', alignItems: 'flex-end', paddingHorizontal: 4 }]}>
      <Pressable testID="menu-away" accessibilityLabel="Close the menu" onPress={() => { state.menuOpen = false; }} style={StyleSheet.absoluteFill} />
      <ScrollView testID="tab-menu-list" style={{
        flexGrow: 0, minWidth: 200, maxHeight: '90%', marginTop: 8, marginBottom: 3, marginRight: '25%', padding: 6, borderRadius: 14, borderWidth: 1,
        backgroundColor: c.card, borderColor: c.line, elevation: 8,
      }}>
        {PAGES.filter((page) => !BAR.includes(page.id) && isListed(page, s)).map((page) => (
          <Pressable key={page.id} testID={`tab-${page.id}`} accessibilityRole="menuitem" accessibilityState={{ selected: s.tab === page.id }}
            onPress={go(a, page.id)} style={{ minHeight: 48, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 10, backgroundColor: s.tab === page.id ? c.accentSoft : 'transparent' }}>
            <Icon name={page.id} size={24} color={s.tab === page.id ? c.accent : c.text} />
            <T color={s.tab === page.id ? c.accent : c.text} bold={s.tab === page.id}>{page.label}</T>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}
