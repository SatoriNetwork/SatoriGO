// The daily run's row in Settings (the site's ui/settings.js dailyRow, where the phone app runs the job): its switch,
// what it does and when, and what the last run did for each wallet. The words are parts/dailyrow.js's.
import { useLayoutEffect, useRef } from 'react';
import { LayoutAnimation, View } from 'react-native';
import { dailySentence, dailyWhen, dailyRows } from '../parts/dailyrow.js';
import { Segmented } from '../parts/kit.js';
import { useReducedMotion } from '../parts/motion.js';
import { useAppState } from '../parts/state.js';
import { T } from '../parts/text.js';

const SWITCH = [{ value: false, label: 'Off', testID: 'daily-off' }, { value: true, label: 'On', testID: 'daily-on' }];

/** The last run's list eases open rather than snapping the page under it. */
function useEase(open) {
  const reduced = useReducedMotion();
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) first.current = false;
    else if (!reduced) LayoutAnimation.configureNext(LayoutAnimation.create(250, 'easeInEaseOut', 'opacity'));
  }, [open, reduced]);
}

/** `a`: the app's actions. */
export function DailyRow({ a }) {
  const s = useAppState();
  const d = s.daily;
  const rows = dailyRows(d, s.wallets.wallets);
  useEase(rows.length > 0);
  return (
    <View testID="daily" style={{ marginTop: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <T bold style={{ flex: 1 }}>Daily predictions</T>
        <Segmented options={SWITCH} value={d?.on} disabled={!d} onChange={(on) => a.setDaily(on)} style={{ marginTop: 0, marginBottom: 0 }} />
      </View>
      <T muted small testID="daily-text" style={{ marginTop: 6 }}>{dailySentence(d)}</T>
      <T small testID="daily-when" accessibilityLiveRegion="polite" style={{ marginTop: 6 }}>{dailyWhen(d)}</T>
      {rows.length ? (
        <View testID="daily-wallets" style={{ paddingTop: 8, gap: 8 }}>
          {rows.map((w) => (
            <View key={w.id} style={{ gap: 2 }}>
              <T bold small>{w.name}</T>
              {w.lines.map((line) => <T key={line} muted small>{line}</T>)}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
