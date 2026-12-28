// The relay streams this app follows and predicts (the site's ui/streams.js nostrCard): folded.
import { View } from 'react-native';
import { fmtWhen, obsText, predText } from '../parts/format.js';
import { Button, Fold } from '../parts/kit.js';
import { useAppState } from '../parts/state.js';
import { StackRow } from '../parts/table.js';
import { T } from '../parts/text.js';

function Row({ a, s, sub }) {
  const p = sub.prediction;
  const busy = !!s.subscribing;
  return (
    <StackRow
      testID="sub"
      title={sub.name || sub.stream}
      cells={[
        { label: 'Latest', value: obsText(sub.observation) },
        { label: 'Observed', value: fmtWhen(sub.observation?.ts) },
        { label: 'Our _pred', value: <T small num accent numberOfLines={1}>{predText(p?.value)}</T> },
        { label: 'Seq', value: `${p?.seq ?? '–'}` },
        { label: 'Relays', value: p ? `${p.relays} relay${p.relays === 1 ? '' : 's'}` : '–' },
      ]}
      corner={(
        <View style={{ width: '33.33%', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 6 }}>
          <Button small testID="sub-predict" pressed={!!sub.predict} disabled={busy} label={sub.predict ? 'Stop predicting' : 'Predict'}
            onPress={() => a.setPredict(sub.provider, sub.stream, !sub.predict)} />
          <Button small kind="link" testID="unsubscribe" disabled={busy} label="Unsubscribe" onPress={() => a.subscribe(sub.provider, sub.stream, false)} />
        </View>
      )}
    />
  );
}

export function PublishedStreams({ a }) {
  const s = useAppState();
  const subs = s.nostr.subscriptions;
  return (
    <Fold kind="card" testID="relay-streams" summary={`Published Network Streams · ${subs.length || 'none yet'}`}>
      {subs.length ? subs.map((sub) => <Row key={sub.uuid} a={a} s={s} sub={sub} />)
        : <T muted>Not yet publishing any streams to the relays.</T>}
    </Fold>
  );
}
