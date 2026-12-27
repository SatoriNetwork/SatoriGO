// The whole Satori section: its header, the page or the screen before Home, the menu and the one bar. The Kotlin that
// shows it says whether the wallet is dark and how much of the window the phone's own bars take.
import '../platform/store.js'; // first: the state reads this device's choices as it is made
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BackHandler, NativeModules, View } from 'react-native';
import { app } from '../app.js';
import { INVITE_EARNS } from '../parts/format.js';
import { Notice } from '../parts/kit.js';
import { state, useAppState } from '../parts/state.js';
import { useColors } from '../parts/style.js';
import { Bar, Menu } from './Bar.js';
import { Before } from './Before.js';
import { placeOf } from './back.js';
import { Boundary, Failed } from './Failed.js';
import { createFrame, DarkContext, FrameContext } from './frame.js';
import { Header } from './Header.js';
import { PageView } from './PageView.js';
import { PAGES } from './pages.js';
import { createStart } from './start.js';

const theSection = createStart(() => app());

const RECOVERED = 'Recovered the database: unsaved changes from the last session were set aside.';

function Frame({ dark: walletDark, top, edge, section }) {
  const s = useAppState();
  const c = useColors();
  const frame = useMemo(() => createFrame({ onSecret: (on) => NativeModules.SatoriFrame?.secret(on) }), []);
  const a = useMemo(() => frame.actions(section.app().actions), [frame, section]);
  const [failed, setFailed] = useState(null);
  const [opened, setOpened] = useState([]); // the pages drawn so far

  const begin = useCallback(() => {
    setFailed(null);
    section.start().catch((err) => {
      console.error('[satori] start', err);
      setFailed(err);
    });
  }, [section]);
  useEffect(begin, [begin]);
  const again = () => {
    section.again();
    begin();
  };

  // As the site: its own Light or Dark where one was chosen, else what it is shown in, here the wallet's theme.
  const dark = s.theme === 'system' ? walletDark : s.theme === 'dark';
  useEffect(() => void (state.systemDark = walletDark), [walletDark]);

  const pages = !failed && (s.screen === 'home' || (s.screen === 'loading' && !!s.cached));
  if (pages && !opened.includes(s.tab)) setOpened([...opened, s.tab]);
  const place = placeOf(s);
  useEffect(() => {
    if (pages) frame.at(place);
  }, [frame, pages, place]);
  useEffect(() => {
    const press = BackHandler.addEventListener('hardwareBackPress', () => frame.back(state, section.app().actions));
    return () => press.remove();
  }, [frame, section]);

  return (
    <FrameContext.Provider value={frame}>
      <DarkContext.Provider value={dark}>
        <View style={{ flex: 1, backgroundColor: c.bg }}>
          <View style={{ flex: 1 }}>
            <Header a={a} dark={dark} top={top} />
            <View style={{ paddingHorizontal: 16 }}>
              {s.shareSaid ? <Notice testID="share-said">{INVITE_EARNS}</Notice> : null}
              {s.recovered && !s.noticeDismissed ? <Notice action={{ label: 'Dismiss', onPress: a.dismissNotice }}>{RECOVERED}</Notice> : null}
            </View>
            {failed ? <Failed message={failed.message} onAgain={again} /> : null}
            {!failed && !pages ? <Before a={a} onAgain={again} /> : null}
            {PAGES.filter((page) => opened.includes(page.id)).map((page) => (
              <PageView key={page.id} page={page} a={a} frame={frame} shown={pages && s.tab === page.id} />
            ))}
            {pages && s.menuOpen ? <Menu a={a} /> : null}
          </View>
          <Bar a={a} pages={pages} edge={edge} />
        </View>
      </DarkContext.Provider>
    </FrameContext.Provider>
  );
}

export default function Root({ dark = false, top = 0, edge = 0, section = theSection }) {
  return (
    <Boundary fallback={(error, again) => (
      <View style={{ flex: 1, justifyContent: 'space-between', paddingTop: top }}>
        <Failed message={error.message} onAgain={again} />
        <Bar pages={false} edge={edge} />
      </View>
    )}>
      <Frame dark={dark} top={top} edge={edge} section={section} />
    </Boundary>
  );
}
