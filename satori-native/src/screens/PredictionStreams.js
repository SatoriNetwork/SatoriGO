// Every prediction stream on the relays with its verified track record (the site's ui/streams.js recordsCard): folded;
// groups by source, best first; a tap on a row opens its record in place. The words are parts/record.js's.
import { ActivityIndicator, Pressable, View } from 'react-native';
import { ChartKey, Chevron, TwoLines } from '../parts/draw.js';
import { Badge, Button, CardHead, Detail, Fold } from '../parts/kit.js';
import { firstRows, recordDetail, recordGroups, SHOWN, watchText } from '../parts/record.js';
import { state, useAppState } from '../parts/state.js';
import { TAP, useColors } from '../parts/style.js';
import { T } from '../parts/text.js';

/** Against no change, as a pill: better, the same, worse, or not scored yet (dashed). */
function MarkPill({ mark, children }) {
  const c = useColors();
  const [back, ink] = { better: [c.okSoft, c.ok], tie: [c.idleSoft, c.idle], worse: [c.warnSoft, c.warn] }[mark] ?? ['transparent', c.muted];
  return (
    <View testID="record-mark" style={{ backgroundColor: back, borderRadius: 99, borderWidth: 1, borderStyle: mark === 'none' ? 'dashed' : 'solid', borderColor: mark === 'none' ? c.line : back, paddingHorizontal: 8, paddingVertical: 1 }}>
      <T color={ink} bold num style={{ fontSize: 12.5, lineHeight: 18 }}>{children}</T>
    </View>
  );
}

function Open({ a, s }) {
  const d = s.recordDetail ? recordDetail(s.recordDetail) : null;
  const chart = d?.chart;
  const pairs = chart ? s.recordDetail.pairs : [];
  return (
    <Detail testID="record-detail">
      <View style={{ gap: 4 }}>
      <CardHead title={d?.title ?? ''} level={3}>
        <Button small label="Close" onPress={() => a.openRecord('')} />
      </CardHead>
      <T muted small>{d?.sub ?? (s.recordError || 'Reading its record…')}</T>
      {d ? <T testID="record-source-line" muted small>{d.source}</T> : null}
      {(d?.lines ?? []).map((line) => <T key={line}>{line}</T>)}
      {chart ? (
        <View style={{ marginTop: 6 }}>
          <TwoLines testID="record-chart" first={pairs.map((x) => x.actual)} second={pairs.map((x) => x.predicted)}
            label={`The last ${chart.n} outcomes and what was predicted for each, from ${chart.bottom} to ${chart.top}`} />
          <View style={{ marginTop: 6 }}>
            <ChartKey caption={`the last ${chart.n} outcomes, from ${chart.bottom} to ${chart.top}`} />
          </View>
        </View>
      ) : null}
      {d ? <T testID="record-note" muted small>{d.note}</T> : null}
      </View>
    </Detail>
  );
}

function Row({ a, s, v }) {
  const c = useColors();
  const open = s.recordOpen === v.key;
  return (
    <View testID="record" style={{ marginLeft: 10, borderTopWidth: 1, borderTopColor: c.line }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => a.openRecord(open ? '' : v.key)}
        style={{ minHeight: TAP, paddingVertical: 9, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1, gap: 4 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <T bold color={open ? c.accent : c.text}>{v.by}</T>
            {v.own ? <Badge kind="warn">{v.own}</Badge> : null}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <MarkPill mark={v.mark}>{v.markShort}</MarkPill>
            <T muted small>{v.from}</T>
            <T muted small style={{ flexShrink: 1 }}>{v.cadence}</T>
          </View>
        </View>
        <Chevron open={open} />
      </Pressable>
      {open ? <Open a={a} s={s} /> : null}
    </View>
  );
}

function Group({ a, s, group }) {
  const c = useColors();
  return (
    <View testID="record-source" style={{ marginTop: 6, borderTopWidth: 1, borderTopColor: c.line, paddingBottom: 4 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingTop: 10, paddingBottom: 2 }}>
        <T bold>{group.name}</T>
        <T muted small>{`by ${group.by}`}</T>
        {group.note ? <Badge kind="warn">{group.note}</Badge> : null}
      </View>
      {group.rows.map((v) => <Row key={v.key} a={a} s={s} v={v} />)}
    </View>
  );
}

export function PredictionStreams({ a }) {
  const s = useAppState();
  const c = useColors();
  const groups = recordGroups(s.records);
  const shown = s.recordsAll ? groups : firstRows(groups, SHOWN);
  return (
    <Fold kind="card" testID="records" summary={`Prediction Streams · ${s.records.length || 'none yet'}`}>
      <View testID="records-status" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {s.watchLine ? <ActivityIndicator testID="records-spin" size="small" color={c.accent} /> : null}
        <T muted small style={{ flexShrink: 1 }}>{s.watchLine || watchText(s.nostr.watching, s.records)}</T>
      </View>
      {shown.map((group) => <Group key={group.key} a={a} s={s} group={group} />)}
      {!s.recordsAll && s.records.length > SHOWN ? (
        <View style={{ alignItems: 'flex-start', marginTop: 8 }}>
          <Button small testID="records-all" label={`Show all ${s.records.length}`} onPress={() => { state.recordsAll = true; }} />
        </View>
      ) : null}
    </Fold>
  );
}
