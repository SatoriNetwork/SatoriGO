// Home's chip cards (the site's ui/contract.js): a chip opens its card under the chips. Each says what its channel is for,
// as a picture (this app, an arrow green while it works, where the data goes) and in words, and what has to be in place,
// each a check with its fix. The checks are parts/contractflow.js's.
import { useState, useEffect } from 'react';
import { Animated, View } from 'react-native';
import { SERVICE_STAKE } from '../central/index.js';
import { contractChecks, networkChecks, networkSent, predictedToday, relayChecks, relaysOn } from '../parts/contractflow.js';
import { Icon, Qr } from '../parts/draw.js';
import { Actions, Button, Card, Checks, CodeBlock, Segmented } from '../parts/kit.js';
import { ServicePause } from '../parts/parts.js';
import { useAppState } from '../parts/state.js';
import { useColors } from '../parts/style.js';
import { T } from '../parts/text.js';

const nowS = () => Date.now() / 1000;
const MODES = [{ value: 'auto', label: 'Automatic', testID: 'contract-play-auto' }, { value: 'manual', label: 'By hand', testID: 'contract-play-manual' }];

/** The picture: this app, an arrow (green while it works), where the data goes. */
function Flow({ name, on, from, word, to, place }) {
  const c = useColors();
  const color = on ? c.sky : c.cellOff;
  const node = (icon, words) => (
    <View style={{ width: 92, alignItems: 'center', gap: 4 }}>
      <Icon name={icon} size={40} />
      <T muted center style={{ fontSize: 12, lineHeight: 16 }}>{words}</T>
    </View>
  );
  return (
    <View testID={`${name}-arrow`} style={{ flexDirection: 'row', justifyContent: 'center', gap: 8, paddingVertical: 4 }}>
      {node('phone', from)}
      <View style={{ flex: 1, maxWidth: 160, alignItems: 'center', gap: 6, paddingTop: 16 }}>
        <View style={{ alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center' }}>
          <View testID={`${name}-arrow-line`} style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: color }} />
          <View style={{ width: 0, height: 0, borderTopWidth: 7, borderBottomWidth: 7, borderLeftWidth: 10, borderTopColor: 'transparent', borderBottomColor: 'transparent', borderLeftColor: color }} />
        </View>
        <T center bold={on} color={on ? c.skyInk : c.muted} style={{ fontSize: 12, lineHeight: 16 }}>{word}</T>
      </View>
      {node(to, place)}
    </View>
  );
}

const IconButton = ({ icon, label, ...props }) => <Button small label={label} icon={<Icon name={icon} size={18} />} {...props} />;

/** An address to send Base ETH to: in full, Copy, and a QR code on a tap. */
function FundRow({ a, check }) {
  const s = useAppState();
  const shown = s.contractQr === check.address;
  return (
    <View testID="contract-fund" style={{ gap: 6, alignSelf: 'stretch' }}>
      <T small>{`Send a little Base ETH (on Base, not Ethereum) to ${check.who === 'alias' ? "this app's address" : 'your wallet'}:`}</T>
      <CodeBlock testID="contract-fund-address">{check.address}</CodeBlock>
      <Actions style={{ marginTop: 4 }}>
        <Button small label={s.copied === 'contract-fund' ? 'Copied' : 'Copy'} onPress={() => a.copy('contract-fund', check.address)} />
        <Button small testID="contract-qr-toggle" label={shown ? 'Hide QR code' : 'QR code'} onPress={() => a.toggleContractQr(check.address)} />
      </Actions>
      {shown ? <Qr text={check.address} size={180} testID="contract-qr" /> : null}
    </View>
  );
}

function fixOf(a, s, check) {
  switch (check.fix) {
    case 'poll': return <Button small testID="network-poll" disabled={!!s.central.polling} label={s.central.polling ? 'Polling…' : 'Poll now'} onPress={() => a.pollNow()} />;
    case 'streams': return <IconButton testID="relays-streams" icon="streams" label="Streams" onPress={() => a.go('streams')} />;
    case 'stake': return <Button small kind="primary" testID="contract-stake" disabled={!!s.baseBusy} label={s.baseBusy === 'stake' ? 'Staking…' : 'Stake with this app'} onPress={() => a.walletAction('contract', 'baseDelegate')} />;
    case 'game': return <IconButton testID="contract-play" icon="game" label="Game" onPress={() => a.go('game')} />;
    case 'fund': return <FundRow a={a} check={check} />;
    default: return null;
  }
}
const CheckList = ({ a, s, checks }) => <Checks items={checks.map((c) => ({ ...c, fix: fixOf(a, s, c) }))} />;

const Words = ({ children }) => <T muted small>{children}</T>;

function NetworkCard({ a, s }) {
  const sent = networkSent(s.central, nowS());
  return (
    <Card testID="network-card" style={{ gap: 12 }}>
      <Flow name="network" on={sent} from="This app" word={s.central.paused ? 'Paused' : sent ? 'Sent today' : 'Nothing sent lately'} to="server" place="Satori Service" />
      <Words>{`The app reads each data stream's latest values from the network, predicts the next ones with its own models, and sends the predictions back. Doing so costs no gas: those predictions are scored off-chain, and a wallet holding ${SERVICE_STAKE} SATORI or more on Base is rewarded on-chain for them. With less, stake with a pool (Service › Pool) to share its rewards.`}</Words>
      <CheckList a={a} s={s} checks={networkChecks(s.central, nowS())} />
      <ServicePause a={a} test="network-pause" />
    </Card>
  );
}

function ContractCard({ a, s }) {
  const b = s.base;
  const today = predictedToday(b);
  return (
    <Card testID="contract-card" style={{ gap: 12 }}>
      <Flow name="contract" on={today} from={b.play === 'manual' ? 'You, by hand' : 'This app'} word={today ? 'Predicted today' : 'Not yet today'} to="block" place="Satori contract" />
      <Words>Each day, predictions are sent directly to the Satori smart contract on Base. They are automatically scored on-chain and earn SATORI.</Words>
      <Segmented options={MODES} value={b.play} disabled={!b.play} onChange={(mode) => a.setPlay(mode)} />
      <CheckList a={a} s={s} checks={contractChecks(b)} />
      {s.baseDid === 'stake' && s.baseError ? <T error small accessibilityRole="alert">{s.baseError}</T> : null}
    </Card>
  );
}

function RelaysCard({ a, s }) {
  const on = relaysOn(s.nostr);
  return (
    <Card testID="relays-card" style={{ gap: 12 }}>
      <Flow name="relays" on={on} from="This app" word={on ? 'Connected' : 'Not connected'} to="tower" place="Satori Network" />
      <Words>The Satori Network carries prediction streams from anyone. This app watches them and scores each one against no change, and it publishes its own predictions for the streams you subscribe to. It&apos;s free.</Words>
      <CheckList a={a} s={s} checks={relayChecks(s.nostr)} />
    </Card>
  );
}

const CARDS = { network: NetworkCard, contract: ContractCard, relays: RelaysCard };

function FadeIn({ children }) {
  const [opacity] = useState(() => new Animated.Value(0));
  useEffect(() => Animated.timing(opacity, { toValue: 1, duration: 250, useNativeDriver: true }).start(), [opacity]);
  return <Animated.View style={{ opacity }}>{children}</Animated.View>;
}

/** The open chip's card (state.chipOpen), or nothing. `a`: the app's actions. */
export function ChipCard({ a }) {
  const s = useAppState();
  const Open = CARDS[s.chipOpen];
  return Open ? <FadeIn key={s.chipOpen}><Open a={a} s={s} /></FadeIn> : null;
}
