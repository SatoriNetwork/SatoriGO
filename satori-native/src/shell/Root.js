// The whole Satori section: its header, the page or the screen before Home, the menu and the one bar. The Kotlin that
// shows it says whether the wallet is dark and how much of the window the phone's own bars take.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BackHandler, Keyboard, useWindowDimensions, View } from 'react-native';
import { app } from '../app.js';
import { INVITE_EARNS } from '../parts/format.js';
import { Notice } from '../parts/kit.js';
import { state, useAppState } from '../parts/state.js';
import { useColors } from '../parts/style.js';
import { Header } from '../screens/Header.js';
import { Bar, Menu } from './Bar.js';
import { Before } from './Before.js';
import { placeOf } from './back.js';
import { Boundary, Failed } from './Failed.js';
import { createFrame, DarkContext, FrameContext } from './frame.js';
import { PageView } from './PageView.js';
import { PAGES } from './pages.js';
import { createStart } from './start.js';

const theSection = createStart(() => app());

// As heard since the frame was first drawn. Not Keyboard.isVisible(): that answer outlives the activity, and a view
// made anew is never told of a keyboard that went down before it.
function useKeyboardUp() {
  const [up, setUp] = useState(false);
  useEffect(() => {
    // A show with no height takes no room, and counts as down: with a hardware keyboard Android says one is shown
    // and draws none.
    const heard = [
      Keyboard.addListener('keyboardDidShow', (event) => setUp(event.endCoordinates.height > 0)),
      Keyboard.addListener('keyboardDidHide', () => setUp(false)),
    ];
    return () => heard.forEach((one) => one.remove());
  }, []);
  return up;
}

function Frame({ top, edge, section }) {
  const s = useAppState();
  const c = useColors();
  const { scale } = useWindowDimensions();
  const frame = useMemo(() => createFrame(), []);
  const { actions: a } = section.app();
  const [failed, setFailed] = useState(null);
  const [opened, setOpened] = useState([]); // the pages drawn so far
  const typing = useKeyboardUp();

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
      {/* Drawn anew at a new display size: Android leaves a text that has not changed at its old one. */}
      <View key={scale} style={{ flex: 1, backgroundColor: c.bg }}>
        <View style={{ flex: 1 }}>
          <Header a={a} top={top} />
          <View style={{ paddingHorizontal: 16 }}>
            {s.shareSaid ? <Notice testID="share-said">{INVITE_EARNS}</Notice> : null}
          </View>
          {failed ? <Failed message={failed.message} onAgain={again} /> : null}
          {!failed && !pages ? <Before a={a} onAgain={again} /> : null}
          {PAGES.filter((page) => opened.includes(page.id)).map((page) => (
            <PageView key={page.id} page={page} a={a} frame={frame} shown={pages && s.tab === page.id} />
          ))}
          {pages && s.menuOpen ? <Menu a={a} /> : null}
        </View>
        {typing ? null : <Bar a={a} pages={pages} edge={edge} />}
      </View>
    </FrameContext.Provider>
  );
}

export default function Root({ dark = false, top = 0, edge = 0, section = theSection }) {
  return (
    <DarkContext.Provider value={dark}>
      <Boundary fallback={(error, again) => (
        <View style={{ flex: 1, justifyContent: 'space-between', paddingTop: top }}>
          <Failed message={error.message} onAgain={again} />
          <Bar pages={false} edge={edge} />
        </View>
      )}>
        <Frame top={top} edge={edge} section={section} />
      </Boundary>
    </DarkContext.Provider>
  );
}
