// The Satori Service's streams (the site's ui/streams.js streamsCard): folded; open, central's line and Refresh, its facts
// under Details, then each stream with its latest value and its forecast in 24 h; on a tap, in place, its trend, the
// forecast in 12 h, its model and its predictions.
import { Pressable, View } from 'react-native';
import { Chevron, Spark } from '../parts/draw.js';
import {
  fmtNum, fmtWhen, historyText, mismatchText, modelText, modelTitle, networkLine, pollText, registrationText, submitText,
} from '../parts/format.js';
import { Badge, Button, CardHead, Detail, Fold } from '../parts/kit.js';
import { Fact, Facts, steady } from '../parts/parts.js';
import { useAppState } from '../parts/state.js';
import { SIZE, TAP, useColors } from '../parts/style.js';
import { T } from '../parts/text.js';

/** An open stream, under its row. */
function Open({ a, uuid }) {
  const c = useColors();
  const s = useAppState();
  const row = s.streams.find((r) => r.uuid === uuid);
  const names = new Map(s.streams.map((r) => [r.uuid, r.name]));
  return (
    <Detail testID="stream-detail">
      <CardHead title={row.name} level={3}>
        <Button small label="Close" onPress={() => a.openStream('')} />
      </CardHead>
      <Spark values={s.sparks[row.uuid]} width="100%" height={48} />
      <Facts>
        <Fact label="In 12 h" test="t1">{fmtNum(row.t1)}</Fact>
        <Fact label="Model" test="model">{modelText(row, names)}</Fact>
      </Facts>
      <T muted small style={{ marginVertical: SIZE.small }}>{modelTitle(row, names) || 'No model yet'}</T>
      {s.streamPreds.map((p) => (
        <View key={`${p.id}:${p.status}`} testID="stream-prediction"
          style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 10, paddingVertical: 4, borderTopWidth: 1, borderTopColor: c.line }}>
          <T small num>{fmtWhen(p.made_at)}</T>
          <T small>{p.model}</T>
          <T small num>{`in 24 h ${fmtNum(p.t2)}`}</T>
          <T small>{p.status === 'sent' ? 'Sent' : 'Pending'}</T>
        </View>
      ))}
    </Detail>
  );
}

// The site's row at phone width, one line: the name (cut), Latest, In 24 h, whether sent, the chevron.
const NUM = { width: 82, textAlign: 'right', fontSize: 14.7, lineHeight: 22 };
const STATUS = { width: 68, alignItems: 'flex-end' };
const CHEVRON = 20;

/** The columns' names, said once above the rows. */
function Columns() {
  const name = (words, style, rest) => <T label style={[{ fontSize: 11.2 }, style]} {...rest}>{words}</T>;
  return (
    <View style={{ flexDirection: 'row', gap: 8, paddingRight: CHEVRON, paddingBottom: 4, marginTop: 8 }}>
      {/* as narrow as the rows' names go, on a narrower phone its word runs into the gap, as the site's */}
      {name('Stream', { flex: 1, minWidth: TAP + 8, marginRight: -8 }, { numberOfLines: 1 })}
      {name('Latest', { width: NUM.width, textAlign: 'right' })}
      {name('In 24 h', { width: NUM.width, textAlign: 'right' })}
      <View style={{ width: STATUS.width }} />
    </View>
  );
}

const Row = steady(({ a, uuid, name, value, next, status, open }) => {
  const c = useColors();
  return (
    <View testID="stream" style={{ borderTopWidth: 1, borderTopColor: c.line }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 7 }}>
        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => a.openStream(open ? '' : uuid)}
            style={{ flex: 1, minWidth: TAP, minHeight: TAP, justifyContent: 'center' }}>
            <T numberOfLines={1} color={c.accent} style={{ fontSize: 14.7, fontWeight: '500' }}>{name}</T>
          </Pressable>
          <T num style={NUM}>{fmtNum(value)}</T>
          <T num accent style={NUM}>{fmtNum(next)}</T>
          <View style={STATUS}>
            {status ? <Badge kind={status === 'sent' ? 'on' : ''} style={{ alignSelf: 'flex-end' }}>{status === 'sent' ? 'Sent' : 'Pending'}</Badge> : <T muted>–</T>}
          </View>
        </View>
        <Chevron open={open} />
      </View>
      {open ? <Open a={a} uuid={uuid} /> : null}
    </View>
  );
});

export function ServiceStreams({ a }) {
  const s = useAppState();
  const c = s.central;
  const failing = (c.registration && !c.registration.ok) || !!c.lastSubmit?.error || c.lastSubmit?.successful === 0;
  const mismatch = mismatchText(c.registration, s.base.signer);
  return (
    <Fold kind="card" testID="streams" summary={`Service Streams · ${s.streams.length || 'none yet'}`}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6 }}>
        <T testID="network-line" error={failing} style={{ flex: 1 }}>{networkLine(c)}</T>
        <Button small testID="poll-now" disabled={!!(c.polling || c.paused)} label={c.polling ? 'Refreshing…' : 'Refresh'} onPress={() => a.pollNow()} />
      </View>
      {mismatch ? <T testID="mismatch" error small accessibilityRole="alert">{mismatch}</T> : null}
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
      {s.streams.length ? (
        <>
          <Columns />
          {s.streams.map((row) => (
            <Row key={row.uuid} a={a} uuid={row.uuid} name={row.name} value={row.obs_value} next={row.t2} status={row.status} open={s.streamOpen === row.uuid} />
          ))}
        </>
      ) : <T muted small>Streams: none yet. They arrive with the first poll.</T>}
    </Fold>
  );
}
