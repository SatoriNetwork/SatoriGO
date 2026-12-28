// The relay streams this app follows and predicts (the site's ui/streams.js nostrCard): folded.
import { View } from 'react-native';
import { fmtWhen, obsText, predText } from '../parts/format.js';
import { Button, Fold } from '../parts/kit.js';
import { steady } from '../parts/parts.js';
import { useAppState } from '../parts/state.js';
import { StackRow } from '../parts/table.js';
import { T } from '../parts/text.js';

/** What a subscription's row says. */
function rowOf(sub) {
  const p = sub.prediction;
  return {
    title: sub.name || sub.stream, provider: sub.provider, stream: sub.stream, predict: !!sub.predict,
    latest: obsText(sub.observation), observed: fmtWhen(sub.observation?.ts), pred: predText(p?.value),
    seq: `${p?.seq ?? '–'}`, relays: p ? `${p.relays} relay${p.relays === 1 ? '' : 's'}` : '–',
  };
}

const Row = steady(({ a, v, busy }) => (
    <StackRow
      testID="sub"
      title={v.title}
      cells={[
        { label: 'Latest', value: v.latest },
        { label: 'Observed', value: v.observed },
        { label: 'Our _pred', value: <T small num accent numberOfLines={1}>{v.pred}</T> },
        { label: 'Seq', value: v.seq },
        { label: 'Relays', value: v.relays },
      ]}
      corner={(
        <View style={{ width: '33.33%', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 6 }}>
          <Button small testID="sub-predict" pressed={v.predict} disabled={busy} label={v.predict ? 'Stop predicting' : 'Predict'}
            onPress={() => a.setPredict(v.provider, v.stream, !v.predict)} />
          <Button small kind="link" testID="unsubscribe" disabled={busy} label="Unsubscribe" onPress={() => a.subscribe(v.provider, v.stream, false)} />
        </View>
      )}
    />
));

export function PublishedStreams({ a }) {
  const s = useAppState();
  const subs = s.nostr.subscriptions;
  return (
    <Fold kind="card" testID="relay-streams" summary={`Published Network Streams · ${subs.length || 'none yet'}`}>
      {subs.length ? subs.map((sub) => <Row key={sub.uuid} a={a} v={rowOf(sub)} busy={!!s.subscribing} />)
        : <T muted>Not yet publishing any streams to the relays.</T>}
    </Fold>
  );
}
