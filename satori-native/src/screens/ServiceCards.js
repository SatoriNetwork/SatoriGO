// The Satori Service page's cards (the site's ui/settings.js): predictions paused or running, the reward address, the
// pool, the pool that lists this app as its worker, and the Service's address. What a form sends is the site's inputs by
// name; a field is emptied only once its action has left no error. The keyboard's Go sends a form as its button does.
import { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { offered } from '../neuron/pool.js';
import { shortHash } from '../util.js';
import { Actions, Badge, Button, Card, Field } from '../parts/kit.js';
import { Beside, ServicePause } from '../parts/parts.js';
import { state, useAppState } from '../parts/state.js';
import { useColors } from '../parts/style.js';
import { P, T } from '../parts/text.js';

export function ServicePredictionsCard({ a }) {
  const s = useAppState();
  return (
    <Card title="Satori Service predictions" testID="service-setting">
      <P muted small>{s.central.paused
        ? "Paused: the app doesn't read the Satori Service's streams, predict them or send it predictions. The Satori contract and the Satori Network carry on."
        : "The app reads the Satori Service's streams, predicts them and sends the predictions back."}</P>
      <ServicePause a={a} test="service-pause" />
    </Card>
  );
}

const Spin = ({ testID }) => {
  const c = useColors();
  return <ActivityIndicator testID={testID} size="small" color={c.accent} />;
};

/** "Now" and what it is, in a row that wraps, its button at the row's right end. */
const Now = ({ label, side, testID, children }) => (
  <View style={{ marginTop: 10 }}>
    <T label>{label}</T>
    <Beside side={side}>
      <View testID={testID} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>{children}</View>
    </Beside>
  </View>
);

const Alert = ({ testID, children }) => <T testID={testID} error small accessibilityRole="alert" style={{ marginTop: 8 }}>{children}</T>;

function rewardWhen(r) {
  if (r.address) return '';
  if (r.at != null) return 'Not set · rewards go to your wallet';
  return r.reading || !r.error ? 'Reading it from the Satori Service…' : "Couldn't read it from the Satori Service.";
}
const WHOSE = { wallet: 'your wallet', alias: 'your alias' };

export function RewardCard({ a }) {
  const s = useAppState();
  const r = s.reward;
  const busy = !!s.rewardBusy;
  const [address, setAddress] = useState('');
  const save = async () => {
    await a.saveReward({ address });
    if (!state.rewardError) setAddress('');
  };
  const send = () => { if (!busy && address) save(); };
  return (
    <Card title="Reward address" testID="service-reward">
      <P muted small>Where the Satori Service sends this app&apos;s rewards. Not set, they go to your wallet.</P>
      <Now label="Now" testID="reward-value" side={r.address ? <Button small testID="reward-copy" label={s.copied === 'reward-address' ? 'Copied' : 'Copy'} onPress={() => a.copy('reward-address', r.address)} /> : null}>
        {r.address ? <T testID="reward-address" mono>{shortHash(r.address)}</T> : null}
        {r.whose ? <Badge testID="reward-whose" style={{ alignSelf: 'center' }}>{WHOSE[r.whose] ?? ''}</Badge> : null}
        {r.address ? null : <T testID="reward-none" style={{ flexShrink: 1 }}>{rewardWhen(r)}</T>}
        {r.reading && !busy ? <Spin testID="reward-reading" /> : null}
      </Now>
      {r.whose === 'alias' ? <T testID="reward-alias" error small style={{ marginTop: 8 }}>That is this app&apos;s alias: this app claims rewards only from the wallet, so rewards sent there aren&apos;t claimed here. Save another address, or Clear to send them to your wallet.</T> : null}
      {r.error ? (
        <View style={{ marginTop: 8, alignItems: 'flex-start', gap: 6 }}>
          <T testID="reward-read-error" error small accessibilityRole="alert">{r.error}</T>
          <Button small testID="reward-retry" label="Try again" disabled={r.reading} onPress={() => a.readReward()} />
        </View>
      ) : null}
      <Field label="New reward address" placeholder="0x…" value={address} onChangeText={setAddress} onSubmitEditing={send} />
      {s.rewardLine || s.rewardDone ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 }}>
          {busy ? <Spin testID="reward-saving" /> : null}
          <T testID="reward-line" small style={{ flexShrink: 1 }}>{s.rewardLine || s.rewardDone}</T>
        </View>
      ) : null}
      {s.rewardError ? <Alert testID="reward-error">{s.rewardError}</Alert> : null}
      <Actions>
        <Button kind="primary" testID="reward-save" disabled={busy} needs={[address]} label={s.rewardBusy === 'save' ? 'Saving…' : 'Save'} onPress={save} />
        {r.address ? <Button testID="reward-clear" disabled={busy} label={s.rewardBusy === 'clear' ? 'Clearing…' : 'Clear'} onPress={() => a.clearReward()} /> : null}
      </Actions>
    </Card>
  );
}

const feeText = (x) => (x.commission == null ? '' : `${x.commission}% fee`);
const named = (x, address) => `${x.name ? `${x.name} · ` : ''}${shortHash(address)}`;

export function PoolCard({ a }) {
  const s = useAppState();
  const p = s.pool;
  const busy = !!s.poolBusy;
  const [address, setAddress] = useState('');
  const open = offered(p.open);
  const stake = async () => {
    await a.stakeWithPool({ address });
    if (!state.poolError) setAddress('');
  };
  const send = () => { if (!busy && address) stake(); };
  const now = p.reading && !p.at ? 'Reading…'
    : p.address ? `${named(p, p.address)}${p.commission != null ? ` · ${feeText(p)}` : ''}` : 'No pool';
  return (
    <Card title="Pool" testID="pool-card">
      <P muted small>Stake with a pool for the Satori Service: it counts your stake toward the pool and shares the pool&apos;s rewards with you. Nothing moves on chain.</P>
      <Now label="Now"><T testID="pool-now">{now}</T></Now>
      {p.isPool ? <T testID="pool-is-pool" muted small>This wallet runs a pool, so it can&apos;t stake with another.</T> : null}
      {p.error ? (
        <View style={{ marginTop: 8, alignItems: 'flex-start', gap: 6 }}>
          <T testID="pool-read-error" error small accessibilityRole="alert">{p.error}</T>
          <Button small label="Try again" disabled={p.reading} onPress={() => a.readPool()} />
        </View>
      ) : null}
      {open.length ? (
        <View testID="pool-open" style={{ marginTop: 10, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <T label>Open pools</T>
          {open.map((x) => <Button small key={x.address} testID="pool-pick" label={`${x.name || shortHash(x.address)} · ${feeText(x)}`} onPress={() => setAddress(x.address)} />)}
        </View>
      ) : null}
      <Field label="Pool address" placeholder="0x… or pick one above" value={address} onChangeText={setAddress} onSubmitEditing={send} />
      {s.poolDone ? <T testID="pool-done" small style={{ marginTop: 8 }}>{s.poolDone}</T> : null}
      {s.poolError ? <Alert testID="pool-error">{s.poolError}</Alert> : null}
      <Actions>
        <Button kind="primary" testID="pool-stake" disabled={busy} needs={[address]} label={s.poolBusy === 'stake' ? 'Staking…' : 'Stake with pool'} onPress={stake} />
        {p.address ? <Button testID="pool-unstake" disabled={busy} label={s.poolBusy === 'unstake' ? 'Unstaking…' : 'Unstake'} onPress={() => a.unstakeFromPool()} /> : null}
      </Actions>
    </Card>
  );
}

export function WorkerPoolCard({ a }) {
  const s = useAppState();
  const p = s.pool;
  const now = p.reading && !p.at ? 'Reading…' : p.worker ? named(p.worker, p.worker.address) : p.workerError ? 'Unknown' : 'None';
  return (
    <Card title="Worker" testID="worker-pool-card">
      <P muted small>A pool can list this app as one of its workers without asking. If that pool isn&apos;t yours, leave it.</P>
      <Now label="Pool" side={p.worker ? <Button small testID="worker-pool-leave" disabled={!!s.poolBusy} label={s.poolBusy === 'leave' ? 'Leaving…' : 'Leave pool'} onPress={() => a.leaveWorkerPool()} /> : null}>
        <T testID="worker-pool-now">{now}</T>
      </Now>
      {s.workerPoolError ? <Alert testID="worker-pool-error">{s.workerPoolError}</Alert> : null}
    </Card>
  );
}

export function CentralCard({ a }) {
  const s = useAppState();
  const [url, setUrl] = useState('');
  const save = async () => {
    await a.saveCentral({ url });
    if (!state.settingsError) setUrl('');
  };
  return (
    <Card title="Satori Service address" testID="service-central">
      <P muted small>Where the app gets its streams and sends its predictions.</P>
      <Field label="Satori Service address" placeholder={s.centralDefault} keyboardType="url" value={url} onChangeText={setUrl} onSubmitEditing={save} />
      <T muted small selectable style={{ marginTop: 8 }}>
        {'Now: '}<T testID="central-url" mono>{s.central.url}</T>{`. Empty: the default, ${s.centralDefault}.`}
      </T>
      {s.settingsError ? <Alert testID="central-error">{s.settingsError}</Alert> : null}
      <Actions><Button kind="primary" testID="central-save" label="Save" onPress={save} /></Actions>
    </Card>
  );
}
