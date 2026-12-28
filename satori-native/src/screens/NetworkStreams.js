// The relays' streams to discover (the site's ui/streams.js network): folded; opening it asks the relays when nothing is
// read yet. A priced stream sold on the Satori contract shows its price and no button: buying is left out.
import { View } from 'react-native';
import { formatEther } from 'viem';
import { listingOf } from '../neuron/market.js';
import { catalogMatch, catalogTitle, countsFresh, fmtCadence, shortKey } from '../parts/format.js';
import { Button, Field, Fold } from '../parts/kit.js';
import { state, useAppState } from '../parts/state.js';
import { CATALOG_SHOWN } from '../parts/streams.js';
import { useColors } from '../parts/style.js';
import { T } from '../parts/text.js';

/** Our subscription to a relay stream, if any: { predict } says whether we predict it. */
const subOf = (s, row) => s.nostr.subscriptions.find((x) => x.provider === row.pubkey && x.stream === row.stream_name);

/** Shown: the streams to subscribe to, and the ones sold on the Satori contract (prediction streams too). */
const listed = (row) => !row.pred || !!listingOf(row);

const wordOf = (s) => (s.catalogCounts?.whole ? `Network Streams · ${s.catalogCounts.announced}`
  : s.catalog.length ? `Network Streams · ${s.catalogCounts ? 'the newest ' : ''}${s.catalog.length}` : "Network Streams · search the relays' streams");

function summaryOf(s, hits) {
  const k = countsFresh(s.catalogCounts, s.catalogQuery) ? s.catalogCounts : null; // the last read's, not yet this search's: not shown
  if (s.catalogCounts && !k && !s.discovering) return 'Searching the relays…';
  if (k && !k.whole && !s.discovering) {
    return s.catalogQuery.trim() ? `The newest ${s.catalog.length} streams matching, checked and shown · the search stopped there`
      : `The newest ${s.catalog.length} streams announced, checked and shown · a search finds more`;
  }
  if (k && !s.discovering) {
    return `${k.announced} announced, not checked (${k.hidden} prediction streams hidden) · ${k.matching} match`
      + (k.matching > CATALOG_SHOWN ? `, the first ${CATALOG_SHOWN} checked and shown` : ', checked and shown');
  }
  if (!s.catalog.length) return s.discovering ? 'Asking the relays…' : 'Discover the streams the relays announce.';
  const total = s.catalog.filter(listed).length;
  return `${total} streams (${s.catalog.length - total} prediction streams hidden) · ${hits} match`
    + (hits > CATALOG_SHOWN ? `, the first ${CATALOG_SHOWN} shown` : '');
}

function Row({ a, s, row }) {
  const c = useColors();
  const l = listingOf(row);
  const paid = !l && (row.price_per_obs > 0 || row.encrypted || row.approval_required);
  const predicting = !!subOf(s, row)?.predict;
  const { title, desc } = catalogTitle(row);
  return (
    <View testID="catalog-row" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, borderTopWidth: 1, borderTopColor: c.line, paddingVertical: 8 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <T testID="catalog-title" numberOfLines={2} style={{ fontWeight: '500' }}>{title}</T>
        <T muted small>
          {`${row.stream_name} · ${fmtCadence(row.cadence_seconds)} · ${shortKey(row.pubkey)}${paid ? ' · paid or gated (later)' : ''}`}
          {l ? <T testID="catalog-price" bold>{` · ${formatEther(l.price)} SATORI each`}</T> : null}
        </T>
        {desc ? <T muted small numberOfLines={1}>{desc}</T> : null}
      </View>
      {l ? null : <Button small testID="catalog-action" pressed={predicting} disabled={paid || !!s.subscribing}
        label={s.subscribing === `${row.pubkey}:${row.stream_name}` ? '…' : predicting ? 'Stop predicting' : 'Predict'}
        onPress={() => a.predictStream(row.pubkey, row.stream_name, !predicting)} />}
    </View>
  );
}

export function NetworkStreams({ a }) {
  const s = useAppState();
  const hits = s.catalog.filter((row) => listed(row) && catalogMatch(row, s.catalogQuery));
  const search = (text) => {
    state.catalogQuery = text;
    a.search();
  };
  return (
    <Fold kind="card" testID="network" summary={wordOf(s)} onToggle={(open) => open && !s.catalog.length && !s.discovering && a.discover()}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 12, marginBottom: 12 }}>
        <View style={{ flex: 1 }}>
          <Field top={0} style={{ marginTop: 0 }} accessibilityLabel="Search streams" placeholder="Search: bitcoin, weather, …" returnKeyType="search"
            value={s.catalogQuery} onChangeText={search} onSubmitEditing={() => a.discover()} />
        </View>
        <Button disabled={s.discovering} label={s.discovering ? 'Discovering…' : s.catalog.length ? 'Refresh' : 'Discover'} onPress={() => a.discover()} />
      </View>
      <T testID="catalog-summary" muted small style={{ marginBottom: 8 }}>{s.networkLine || summaryOf(s, hits.length)}</T>
      {s.networkError ? <T testID="network-error" error small accessibilityRole="alert">{s.networkError}</T> : null}
      {hits.slice(0, CATALOG_SHOWN).map((row) => <Row key={`${row.pubkey}:${row.stream_name}`} a={a} s={s} row={row} />)}
    </Fold>
  );
}
