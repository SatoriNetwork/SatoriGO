// One page on the screen, and how it scrolls. A page left is kept, hidden, so what was typed in it and where it was
// scrolled to are there on the way back.
/* global requestAnimationFrame, cancelAnimationFrame */ // React Native's
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { ScrollView, View } from 'react-native';
import { useAppState } from '../parts/state.js';
import { GUTTER } from '../parts/style.js';
import { Heading } from '../parts/text.js';
import { Boundary, Failed } from './Failed.js';
import { ScrollContext, ShownContext } from './frame.js';

function Content({ page, a }) {
  const Screen = page.screen?.();
  return Screen ? <Screen a={a} /> : <Heading>{page.label}</Heading>;
}

export function PageView({ page, shown, a, frame }) {
  const scroller = useRef(null);
  const offset = useRef(0);
  const list = useRef(0); // where the Models list was when a model was opened from it
  const { modelOpen } = useAppState();
  const model = page.id === 'models' ? modelOpen : '';
  const before = useRef(model);

  const scrollTo = useCallback((view) => view.measureLayout(scroller.current.getInnerViewRef(),
    (_x, y) => scroller.current.scrollTo({ y, animated: false })), []);

  // A page comes onto the screen from its top. A layout effect, so it is before the sections' own effects: one asked
  // for on the page is scrolled to after.
  useLayoutEffect(() => {
    if (shown && frame.fresh()) scroller.current.scrollTo({ y: 0, animated: false });
  }, [shown, frame]);

  // A model opens from its top; shut, its list is where it was left.
  useEffect(() => {
    const was = before.current;
    before.current = model;
    if (!model === !was) return undefined;
    if (model) list.current = offset.current;
    const y = model ? 0 : list.current;
    const next = requestAnimationFrame(() => scroller.current.scrollTo({ y, animated: false }));
    return () => cancelAnimationFrame(next);
  }, [model]);

  return (
    <View testID={shown ? `page-${page.id}` : undefined} style={{ flex: 1, display: shown ? 'flex' : 'none' }}>
      <ScrollView ref={scroller} keyboardShouldPersistTaps="handled" scrollEventThrottle={32}
        onScroll={(e) => { offset.current = e.nativeEvent.contentOffset.y; }}
        contentContainerStyle={{ flexGrow: 1, paddingHorizontal: GUTTER, paddingBottom: GUTTER }}>
        <ShownContext.Provider value={shown}>
          <ScrollContext.Provider value={scrollTo}>
            <Boundary fallback={(error, again) => <Failed title="This page could not be shown" message={error.message} onAgain={again} />}>
              <Content page={page} a={a} />
            </Boundary>
          </ScrollContext.Provider>
        </ShownContext.Provider>
      </ScrollView>
    </View>
  );
}
