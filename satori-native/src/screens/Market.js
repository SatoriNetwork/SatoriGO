// The Market page (the site's ui/market.js marketTab): data streams sold per value in SATORI through payment channels on
// Base. The totals; Selling: the streams this app predicts, a price on each, their buyers, Make free; and, for a channel
// already bought, Stop and Take back. Buying a stream is not here: it opens a payment channel from the wallet.
import { useState } from 'react';
import { View } from 'react-native';
import { NO_SIGNER } from '../neuron/base.js';
import { canSign } from '../parts/contractflow.js';
import { boughtText, buyerText, graceText, saleText, shortKey } from '../parts/format.js';
import { Badge, Button, Card, Field, Fold } from '../parts/kit.js';
import { DEFAULT_PRICE } from '../parts/market.js';
import { Alert, Note } from '../parts/parts.js';
import { state, useAppState } from '../parts/state.js';
import { useColors } from '../parts/style.js';
import { P, T } from '../parts/text.js';

const fmt = (n) => (Math.round(n * 1e8) / 1e8).toString();
const sum = (xs) => xs.reduce((n, x) => n + Number(x || 0), 0);

/** `act` awaited: true when it left no error, so its field is emptied. */
const done = async (act) => {
  await act();
  return !state.marketError;
};

/** A form's fields and button on one line, as on the website: each field narrow, wrapping where they don't fit. */
const Line = ({ children, center }) => (
  <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: center ? 'center' : 'flex-end', gap: 8, marginTop: center ? 4 : 0 }}>{children}</View>
);
const Input = (props) => <View style={{ width: 120 }}><Field {...props} /></View>;
/** Of a line that centres its pieces: no room above the field. */
const LEVEL = { top: 0, style: { marginTop: 0 } };

/** Where an act of the wallet's would stand, with no signer. */
function CannotSign() {
  return useAppState().base.signer === false ? <T muted small>{NO_SIGNER}</T> : null;
}

/** A channel's settings in place: its grace period, and for a buyer of ours where its payments go. */
function ChannelDetails({ a, channel, grace, payout }) {
  const s = useAppState();
  const busy = !!s.marketBusy;
  const may = canSign(s.base);
  const [address, setAddress] = useState('');
  const [days, setDays] = useState(() => String(Math.round((grace / 86_400) * 100) / 100));
  const setIt = async () => {
    if (await done(() => a.setPayout(channel, { payout: address }))) setAddress('');
  };
  const setGrace = () => a.setGrace(channel, { days });
  return (
    <Fold testID="channel-details" summary="Channel details">
      {payout && may ? (
        <Line center>
          <T muted small>Paid into</T>
          <Input {...LEVEL} accessibilityLabel="Address its payments go to" placeholder="0x…" value={address} onChangeText={setAddress} onSubmitEditing={() => { if (!busy && address) setIt(); }} />
          <Button small disabled={busy} needs={[address]} label={s.marketBusy === `payout:${channel}` ? '…' : 'Set'} onPress={setIt} />
        </Line>
      ) : null}
      <Line center>
        <T muted small>{`Grace period ${graceText(grace)}`}</T>
        {may ? <Input {...LEVEL} accessibilityLabel="Grace period, in days" keyboardType="decimal-pad" value={days} onChangeText={setDays} onSubmitEditing={() => { if (!busy && days) setGrace(); }} /> : null}
        {may ? <Button small disabled={busy} needs={[days]} label={s.marketBusy === `grace:${channel}` ? '…' : 'Set days'} onPress={setGrace} /> : null}
      </Line>
      <CannotSign />
      <Note>How long a stopped buyer waits before taking back what is left. Longer by the buyer, or shorter by the seller, applies at once; otherwise the other side is asked.</Note>
    </Fold>
  );
}

const Row = ({ testID, children }) => {
  const c = useColors();
  return <View testID={testID} style={{ borderTopWidth: 1, borderTopColor: c.line, paddingVertical: 10, gap: 4 }}>{children}</View>;
};

/** One of our `_pred`s: Free with a price to set, or its price, buyers and Make free. */
function SellingRow({ a, sub }) {
  const s = useAppState();
  const busy = !!s.marketBusy;
  const stream = `${sub.stream}_pred`;
  const sale = s.nostr.market?.selling.find((x) => x.stream === stream);
  const buyers = (sale?.buyers ?? []).filter((x) => !x.closing);
  const running = s.marketBusy === `sell:${stream}`;
  const [price, setPrice] = useState('');
  const sell = async () => {
    if (await done(() => a.sell(stream, { price }))) setPrice('');
  };
  return (
    <Row testID="selling-row">
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <T style={{ fontWeight: '500', flexShrink: 1 }}>{`Predictions for ${sub.name || sub.stream}`}</T>
        <Badge testID="sell-state" kind={sale ? 'on' : ''} style={{ alignSelf: 'center' }}>{saleText(sale)}</Badge>
      </View>
      {sale && !buyers.length ? <T muted small>No buyers yet</T> : null}
      {buyers.map((x) => (
        <View key={x.channel} testID="buyer">
          <T small>{shortKey(x.pubkey)} · <T testID="buyer-text" small>{buyerText(x)}</T></T>
          <ChannelDetails key={x.grace} a={a} channel={x.channel} grace={x.grace} payout />
        </View>
      ))}
      {sale ? (
        <Button small disabled={busy} style={{ alignSelf: 'flex-start', marginTop: 8 }} label={running ? '…' : 'Make free'} onPress={() => a.unsell(stream)} />
      ) : (
        <Line>
          <Input accessibilityLabel={`Price per value of ${stream}, in SATORI (empty: ${DEFAULT_PRICE})`} placeholder={DEFAULT_PRICE} keyboardType="decimal-pad" value={price} onChangeText={setPrice} onSubmitEditing={() => { if (!busy) sell(); }} />
          <Button small kind="primary" disabled={busy} label={running ? '…' : 'Sell'} onPress={sell} />
        </Line>
      )}
    </Row>
  );
}

/** What is left of a stopped channel, to the wallet or an address. */
function TakeBack({ a, b }) {
  const s = useAppState();
  const [amount, setAmount] = useState(String(b.refundable));
  const [to, setTo] = useState('');
  const take = async () => {
    if (await done(() => a.takeBack(b.channel, { amount, to }))) setTo('');
  };
  const busy = !!s.marketBusy;
  const send = () => { if (!busy && amount) take(); };
  if (!canSign(s.base)) return <CannotSign />;
  return (
    <Line>
      <Input accessibilityLabel={`SATORI to take back from ${b.stream}`} keyboardType="decimal-pad" value={amount} onChangeText={setAmount} onSubmitEditing={send} />
      <Input accessibilityLabel="Address to send it to (the wallet if empty)" placeholder="To: the wallet" value={to} onChangeText={setTo} onSubmitEditing={send} />
      <Button small disabled={busy} needs={[amount]} label={s.marketBusy === `take:${b.channel}` ? '…' : 'Take back'} onPress={take} />
    </Line>
  );
}

function BoughtRow({ a, b }) {
  const s = useAppState();
  return (
    <Row testID="bought-row">
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 4 }}>
        <T style={{ fontWeight: '500', flexShrink: 1 }}>{b.name || b.stream}</T>
        <T muted small>{`${shortKey(b.pubkey)} · ${b.price} SATORI each`}</T>
      </View>
      <T testID="bought-left" small>{boughtText(b)}</T>
      {b.status === 'stopped' && Number(b.refundable) > 0 ? <TakeBack key={b.refundable} a={a} b={b} /> : null}
      <ChannelDetails key={b.grace} a={a} channel={b.channel} grace={b.grace} />
      {b.status === 'open' ? (
        <Button small disabled={!!s.marketBusy} style={{ alignSelf: 'flex-start', marginTop: 8 }}
          label={s.marketBusy === `stop:${b.pubkey}:${b.stream}` ? '…' : 'Stop'} onPress={() => a.stop(b.pubkey, b.stream)} />
      ) : null}
    </Row>
  );
}

/** A total: its number larger than the words for it, which are muted. */
function Total({ n, what }) {
  const c = useColors();
  return <T muted style={{ fontSize: 14.4 }}><T num color={c.text} style={{ fontSize: 17.6, fontWeight: '700' }}>{String(n)}</T>{` ${what}`}</T>;
}

export default function Market({ a }) {
  const s = useAppState();
  const m = s.nostr.market ?? { selling: [], bought: [], error: null };
  const predicted = s.nostr.subscriptions.filter((x) => x.predict);
  const buyers = m.selling.flatMap((x) => x.buyers);
  const error = s.marketError || m.error;
  return (
    <View testID="market-tab">
      <Card title="Market">
        <P muted small>The Satori marketplace allows agents to make instantaneous microtransactions in order to buy and sell data streams.</P>
        <View testID="market-totals" style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 6, marginTop: 10 }}>
          <Total n={fmt(sum(buyers.map((b) => b.paid)))} what="SATORI earned" />
          <Total n={fmt(sum(buyers.map((b) => b.settled)))} what="collected" />
          <Total n={m.selling.length} what="selling" />
          {m.bought.length ? <Total n={m.bought.filter((b) => b.status === 'open').length} what="buying" /> : null}
        </View>
        {error ? <Alert testID="market-error">{error}</Alert> : null}
      </Card>
      <Card title="Selling" testID="market-sales">
        {predicted.length ? null : <P muted small>Predict a stream on the Streams tab, then sell its predictions here.</P>}
        {predicted.map((x) => <SellingRow key={x.uuid} a={a} sub={x} />)}
      </Card>
      {m.bought.length ? (
        <Card title="Buying" testID="market-bought">
          {m.bought.map((b) => <BoughtRow key={b.channel} a={a} b={b} />)}
        </Card>
      ) : null}
    </View>
  );
}
