// The Satori Service's streams (the site's ui/streams.js streamsCard): folded; open, central's line and Refresh, its facts
// under Details, then each stream with its latest value and its forecast in 24 h; on a tap, in place, its trend, the
// forecast in 12 h, its model and its predictions.
import { Pressable, View } from 'react-native';
import { Spark } from '../parts/draw.js';
import {
  fmtNum, fmtWhen, historyText, mismatchText, modelText, modelTitle, networkLine, pollText, registrationText, submitText,
} from '../parts/format.js';
import { Badge, Button, CardHead, Fold } from '../parts/kit.js';
import { Fact, Facts } from '../parts/parts.js';
import { useAppState } from '../parts/state.js';
import { StackRow } from '../parts/table.js';
import { TAP, useColors } from '../parts/style.js';
import { T } from '../parts/text.js';

/** An open stream, under its row. */
function Detail({ a, s, row, names }) {
  return (
    <View testID="stream-detail" style={{ paddingVertical: 8 }}>
      <CardHead title={row.name} level={3}>
        <Button small label="Close" onPress={() => a.openStream('')} />
      </CardHead>
      <Spark values={s.sparks[row.uuid]} width="100%" height={48} />
      <Facts>
        <Fact label="In 12 h" test="t1">{fmtNum(row.t1)}</Fact>
        <Fact label="Model" test="model">{modelText(row, names)}</Fact>
      </Facts>
      <T muted small>{modelTitle(row, names) || 'No model yet'}</T>
      {s.streamPreds.map((p) => (
        <View key={`${p.id}:${p.status}`} testID="stream-prediction" style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 10, paddingVertical: 2 }}>
          <T small num>{fmtWhen(p.made_at)}</T>
          <T small>{p.model}</T>
          <T small num>{`in 24 h ${fmtNum(p.t2)}`}</T>
          <T small muted>{p.status === 'sent' ? 'Sent' : 'Pending'}</T>
        </View>
      ))}
    </View>
  );
}

function Row({ a, s, row, names }) {
  const c = useColors();
  const open = s.streamOpen === row.uuid;
  return (
    <StackRow
      testID="stream"
      title={(
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => a.openStream(open ? '' : row.uuid)}
          style={{ flex: 1, minHeight: TAP, justifyContent: 'center' }}>
          <T numberOfLines={1} color={c.accent} style={{ fontWeight: '500' }}>{row.name}</T>
        </Pressable>
      )}
      corner={row.status ? <Badge kind={row.status === 'sent' ? 'on' : ''}>{row.status === 'sent' ? 'Sent' : 'Pending'}</Badge> : <T muted>–</T>}
      cells={[{ label: 'Latest', value: fmtNum(row.obs_value) }, { label: 'Observed', value: fmtWhen(row.obs_ts) }, { label: 'In 24 h', value: fmtNum(row.t2) }]}
      below={open ? <Detail a={a} s={s} row={row} names={names} /> : null}
    />
  );
}

export function ServiceStreams({ a }) {
  const s = useAppState();
  const c = s.central;
  const failing = (c.registration && !c.registration.ok) || !!c.lastSubmit?.error || c.lastSubmit?.successful === 0;
  const names = new Map(s.streams.map((r) => [r.uuid, r.name]));
  return (
    <Fold kind="card" testID="streams" summary={`Service Streams · ${s.streams.length || 'none yet'}`}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6 }}>
        <T testID="network-line" error={failing} style={{ flex: 1 }}>{networkLine(c)}</T>
        <Button small testID="poll-now" disabled={!!(c.polling || c.paused)} label={c.polling ? 'Refreshing…' : 'Refresh'} onPress={() => a.pollNow()} />
      </View>
      {mismatchText(c.registration) ? <T testID="mismatch" error small accessibilityRole="alert">{mismatchText(c.registration)}</T> : null}
      <Fold summary="Details" testID="network-details">
        <Facts style={{ marginTop: 4 }}>
          <Fact label="Registered" test="registered">{registrationText(c.registration)}</Fact>
          <Fact label="Last poll" test="last-poll">{pollText(c.lastPoll)}</Fact>
          <Fact label="Next poll" test="next-poll">{fmtWhen(c.nextPoll)}</Fact>
          <Fact label="Last submission" test="last-submit">{submitText(c.lastSubmit)}</Fact>
          <Fact label="Pending" test="pending">{String(c.pending)}</Fact>
          <Fact label="History" test="history">{historyText(c.history)}</Fact>
        </Facts>
      </Fold>
      {s.streams.length
        ? s.streams.map((row) => <Row key={row.uuid} a={a} s={s} row={row} names={names} />)
        : <T muted small>Streams: none yet. They arrive with the first poll.</T>}
    </Fold>
  );
}
