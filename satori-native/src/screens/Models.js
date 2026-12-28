// The Models page (the site's ui/models.js): how the engine is doing, then every model, each named for the stream it
// predicts; a tap opens it (ModelDetail.js). What each part says comes from parts/drill.js; this places it. The models
// themselves are in parts/models.js's box: state.modelsRev says they changed.
import { useContext, useEffect } from 'react';
import { Pressable, View } from 'react-native';
import { engineStatus, filterModels, sortModels, summaryOf } from '../neuron/models.js';
import { rowView, statusView } from '../parts/drill.js';
import { Icon } from '../parts/draw.js';
import { Badge, Button, Tile } from '../parts/kit.js';
import { box } from '../parts/models.js';
import { Mark, steady } from '../parts/parts.js';
import { state, useAppState } from '../parts/state.js';
import { TAP, toneOf, useColors } from '../parts/style.js';
import { T } from '../parts/text.js';
import { ShownContext, useBack } from '../shell/frame.js';
import { ModelDetail } from './ModelDetail.js';
import { markColor, MarkPill } from './ModelMark.js';

// where predictions go, by the words people see: the Satori Service, the Satori contract, the Satori Network
const TO = { network: 'Service', contract: 'Contract', relays: 'Network' };
const SORTS = [['quality', 'Quality'], ['name', 'Name']];

function Status() {
  const s = useAppState();
  const c = useColors();
  const summary = summaryOf(box.list);
  const st = engineStatus({ summary, central: s.central, work: s.engineWork, now: s.now });
  const sv = statusView(summary);
  return (
    <Tile testID="engine" style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Mark tone={st.tone} size={36} />
        <View style={{ flex: 1 }}>
          <T testID="engine-title" bold color={toneOf(c, { tone: st.tone }).ink} style={{ fontSize: 17.6 }}>{st.title}</T>
          <T testID="engine-line" style={{ fontSize: 14.4 }}>{st.line}</T>
        </View>
      </View>
      <View style={{ gap: 5 }}>
        <T label>Models</T>
        <T testID="engine-kinds" num style={{ fontSize: 14.1 }}>{sv.kinds}</T>
      </View>
      {summary.total ? (
        <View style={{ gap: 5 }}>
          <T label>Against no change</T>
          <View accessible={false} style={{ flexDirection: 'row', height: 10, borderRadius: 4, overflow: 'hidden', gap: 2 }}>
            {sv.bar.map((x) => <View key={x.mark} testID={`quality-bar-${x.mark}`} style={{ flex: x.pct, backgroundColor: markColor(c, x.mark).bar }} />)}
          </View>
          <View testID="engine-quality" accessible accessibilityLabel={sv.marks} style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 2 }}>
            {sv.legend.map((x) => (
              <View key={x.mark} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: markColor(c, x.mark).bar }} />
                <T style={{ fontSize: 14.1 }}>{x.text}</T>
              </View>
            ))}
          </View>
        </View>
      ) : null}
    </Tile>
  );
}

/** The filters on where predictions go (all on at each visit) and the Sort menu, a view inside the page. */
function Controls({ a }) {
  const s = useAppState();
  const shown = useContext(ShownContext);
  const open = !!s.sortOpen;
  const close = () => void (state.sortOpen = false);
  useBack(open, close);
  useEffect(() => {
    if (!shown) state.sortOpen = false; // left behind, as a tap elsewhere would
  }, [shown]);
  const current = SORTS.find(([k]) => k === s.modelSort)?.[1] ?? SORTS[0][1];
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 12 }}>
      {Object.entries(TO).map(([k, word]) => (
        <Button key={k} small label={word} pressed={s.modelTo.includes(k)} onPress={() => { close(); a.setModelView({ to: k }); }} />
      ))}
      <Button testID="models-sort" kind="link" expanded={open} onPress={() => void (state.sortOpen = !open)} style={{ marginLeft: 'auto' }} icon={<Icon name="sort" size={16} />}
        label={`Sort: ${current}`}>
        <T bold style={{ fontSize: 14.1 }}>{'Sort: '}<T muted style={{ fontWeight: '500' }}>{current}</T></T>
      </Button>
    </View>
  );
}

// The menu lies over the top of the list, inside it: Android gives a touch to nothing outside its parent's box.
const MENU_ROOM = SORTS.length * TAP + 10;

function SortMenu({ a }) {
  const s = useAppState();
  const c = useColors();
  return (
    <View testID="models-sort-menu" accessibilityRole="menu" accessibilityLabel="Sort the models by" style={{
      position: 'absolute', right: 0, top: 0, minWidth: 170, padding: 4, backgroundColor: c.card, borderColor: c.line, borderWidth: 1, borderRadius: 12, elevation: 8,
    }}>
      {SORTS.map(([k, word]) => {
        const on = s.modelSort === k;
        return (
          <Pressable key={k} testID={`models-sort-${k}`} accessibilityRole="menuitem" accessibilityState={{ checked: on }}
            onPress={() => { a.setModelView({ sort: k }); state.sortOpen = false; }}
            style={{ minHeight: TAP, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, borderRadius: 8 }}>
            <View style={{ width: 16 }}>{on ? <Icon name="check" size={16} color={c.accent} /> : null}</View>
            <T bold={on} style={{ fontSize: 14.7 }}>{word}</T>
          </Pressable>
        );
      })}
    </View>
  );
}

const Chip = ({ children }) => {
  const c = useColors();
  return (
    <View style={{ maxWidth: '100%', borderColor: c.line, borderWidth: 1, borderRadius: 99, paddingHorizontal: 7, backgroundColor: c.bg }}>
      <T muted numberOfLines={1} style={{ fontSize: 11.5, lineHeight: 18 }}>{children}</T>
    </View>
  );
};

/** A model, in the phone's two lines: its name and where it goes; its mark, kind, inputs and latest → forecast. */
const Row = steady(({ a, v }) => {
  const c = useColors();
  const onPress = () => { state.sortOpen = false; a.openModel(v.id); };
  return (
    <Pressable testID="model-row" accessibilityRole="button" onPress={onPress} style={{ paddingVertical: 10, gap: 6, borderTopWidth: 1, borderColor: c.line }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <T testID="model-name" bold numberOfLines={1}>{v.name}</T>
          {v.as ? <T muted numberOfLines={1} style={{ fontSize: 12.2 }}>{`publishes ${v.as}`}</T> : null}
        </View>
        <View testID="model-to" style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 4 }}>
          {v.dests.map((to) => <Badge key={to}>{TO[to]}</Badge>)}
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
        <MarkPill mark={v.mark}>{v.markShort}</MarkPill>
        <View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', columnGap: 6, rowGap: 4 }}>
          <Badge kind={v.kind === 'bvar' ? 'chip' : 'chipOff'}>{v.kind}</Badge>
          {v.chips.length ? <T muted style={{ fontSize: 12.8 }}>reads</T> : null}
          {v.chips.map((chip) => <Chip key={chip}>{chip}</Chip>)}
          <View style={{ marginLeft: 'auto', alignItems: 'flex-end' }}>
            {v.horizon ? <T num small><T muted>Now </T>{v.latest}</T> : null}
            <T num small>
              {v.horizon ? <T muted>{`in ${v.horizon} `}</T> : null}
              <T bold>{v.forecast}</T>
              <T muted>{v.arrow ? ` ${v.arrow}` : ''}</T>
            </T>
          </View>
        </View>
      </View>
    </Pressable>
  );
});

function List({ a }) {
  const s = useAppState();
  const views = sortModels(filterModels(box.list, s.modelTo), s.modelSort).map(rowView);
  return (
    <View>
      <Status />
      <Controls a={a} />
      <View style={{ minHeight: s.sortOpen ? MENU_ROOM : 0 }}>
        <Tile testID="models" style={{ paddingVertical: 4 }}>
          {views.map((v) => <Row key={v.id} a={a} v={v} />)}
          {views.length ? null : (
            <T testID="models-empty" muted small style={{ paddingVertical: 10 }}>
              {box.list.length ? 'No model sends its predictions there yet.' : 'No models yet: the first poll builds one for each stream the Satori Service serves.'}
            </T>
          )}
        </Tile>
        {s.sortOpen ? (
          <Pressable testID="sort-away" accessibilityLabel="Close the menu" onPress={() => void (state.sortOpen = false)}
            style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }} />
        ) : null}
        {s.sortOpen ? <SortMenu a={a} /> : null}
      </View>
    </View>
  );
}

export default function Models({ a }) {
  const s = useAppState();
  return <View testID="models-tab">{s.modelOpen ? <ModelDetail a={a} /> : <List a={a} />}</View>;
}
