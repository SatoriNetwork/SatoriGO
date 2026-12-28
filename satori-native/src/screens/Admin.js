// The Admin page (the site's ui/admin.js), only for the Satori contract's admin: a card per lever: the capabilities, the
// games' approval, the official relayer, the registration fee, the off-chain reporter, an official adapter, and handing
// the admin on. Every change wants the wallet's signature: the logic refuses it, in the card it was asked from.
import { useState } from 'react';
import { Switch, View } from 'react-native';
import { formatEther, zeroAddress } from 'viem';
import { fmtNum, shortHash } from '../parts/format.js';
import { Actions, Badge, Button, Card, Fold, Segmented } from '../parts/kit.js';
import { Fact, Facts } from '../parts/parts.js';
import { useAppState } from '../parts/state.js';
import { useColors } from '../parts/style.js';
import { T } from '../parts/text.js';
import { Form, Head, Input, Note, Outcome, Send, Twice, Warning } from './Forms.js';

const who = (a) => (!a || a === zeroAddress ? 'None' : shortHash(a));
const KINDS = [{ value: 'stream', label: 'Stream adapter' }, { value: 'game', label: 'Game adapter' }];

// A row keeps its tick until the chain's value for that row changes (the site keys each row by it).
function Capabilities({ a, capabilities }) {
  const s = useAppState();
  const c = useColors();
  const card = 'admin-capabilities';
  const [seen, setSeen] = useState(capabilities);
  const [ticks, setTicks] = useState({}); // bit → as ticked here, where a person has
  if (seen !== capabilities) {
    const was = new Map(seen.map((x) => [x.bit, x.on]));
    setSeen(capabilities);
    setTicks((now) => Object.fromEntries(Object.entries(now).filter(([bit]) => capabilities.find((x) => x.bit === Number(bit))?.on === was.get(Number(bit)))));
  }
  const ticked = (x) => ticks[x.bit] ?? x.on;
  const save = () => a.admin(card, 'capabilities', [capabilities.filter(ticked).map((x) => x.bit)]);
  return (
    <Card title="Capabilities" testID={card}>
      <T muted small>What everyone may do. Off means only the admin may: the admin can always do all of them.</T>
      <View style={{ marginTop: 10, gap: 10 }}>
        {capabilities.map((x) => (
          <View key={x.bit} testID="admin-cap" style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
            <Switch accessibilityLabel={x.name} value={ticked(x)} trackColor={{ true: c.accent, false: c.line }}
              onValueChange={(v) => setTicks((now) => ({ ...now, [x.bit]: v }))} />
            <View style={{ flex: 1 }}>
              <T bold>{x.name}</T>
              <T muted small>{x.text}</T>
            </View>
          </View>
        ))}
      </View>
      <Actions><Button kind="primary" testID="admin-caps-save" label="Save" disabled={!!s.adminBusy} onPress={save} /></Actions>
      <Outcome d={s.admin} card={card} test="admin" />
    </Card>
  );
}

function Games({ a, games }) {
  const s = useAppState();
  const card = 'admin-games';
  return (
    <Card title="Games" testID={card}>
      <T muted small>A game earns nothing until it is approved (the default game always is). Disapproving one stops it earning; its voters keep their weight and can move it to another game. Either way can be undone.</T>
      <View style={{ marginTop: 10, gap: 10 }}>
        {games.map((g) => (
          <View key={g.gameId} testID="admin-game" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <T bold>{g.name}</T>
              <T muted small>{`stream ${g.streamId} · game ${g.gameId}`}</T>
            </View>
            <Badge kind={g.approved ? 'chip' : 'chipOff'} style={{ alignSelf: 'center' }}>{g.isDefault ? 'Always approved' : g.approved ? 'Approved' : 'Not approved'}</Badge>
            {g.isDefault ? null : (
              <Button small label={g.approved ? 'Disapprove' : 'Approve'} disabled={!!s.adminBusy} onPress={() => a.admin(card, 'game', [g.gameId, !g.approved])} />
            )}
          </View>
        ))}
      </View>
      <Outcome d={s.admin} card={card} test="admin" />
    </Card>
  );
}

/** A card of one address-or-amount lever: what it is now, a field, Save. */
function Setting({ a, card, title, op, now, field, text }) {
  const s = useAppState();
  const [to, setTo] = useState('');
  const save = () => { if (!s.adminBusy) a.admin(card, op, [to]); };
  return (
    <Card title={title} testID={card}>
      <Facts><Fact label="Now" test={`${card}-now`}>{now}</Fact></Facts>
      <T muted small>{text}</T>
      <Form>
        <Input label={field} value={to} onChangeText={setTo} onSubmitEditing={save} />
        <Send testID={`${card}-save`} label="Save" disabled={!!s.adminBusy} onPress={save} />
      </Form>
      <Outcome d={s.admin} card={card} test="admin" />
    </Card>
  );
}

function Adapter({ a }) {
  const s = useAppState();
  const card = 'admin-adapter';
  const [kind, setKind] = useState('stream');
  const [impl, setImpl] = useState('');
  const [name, setName] = useState('');
  const register = () => { if (!s.adminBusy && impl && name) a.admin(card, 'registerAdapter', [kind, impl, name]); };
  return (
    <Fold kind="card" testID={card} summary="Register an official adapter">
      <Note>Adds a stream or game adapter as an official one, with no fee. Anyone else registering one needs the capability, and burns the registration fee.</Note>
      <Segmented testID="admin-adapter-kind" options={KINDS} value={kind} onChange={setKind} />
      <Form>
        <Input label="Its contract address" placeholder="Its contract address: 0x…" value={impl} onChangeText={setImpl} onSubmitEditing={register} />
        <Input label="Its name" value={name} onChangeText={setName} onSubmitEditing={register} />
        <Send testID="admin-adapter-save" label="Register" disabled={!!s.adminBusy} needs={[impl, name]} onPress={register} />
      </Form>
      <Outcome d={s.admin} card={card} test="admin" />
    </Fold>
  );
}

function Transfer({ a }) {
  const s = useAppState();
  const card = 'admin-transfer';
  return (
    <Fold kind="card" testID={card} summary="Hand the admin to another address">
      <Warning lead="This happens at once, and this wallet can't take it back.">The new address holds every lever on this page; the token&apos;s appoint authority can still replace the admin.</Warning>
      <Twice label="New admin" button="Hand it on" buttonTestID="admin-transfer-save" disabled={!!s.adminBusy} onSend={(to, again) => a.admin(card, 'transfer', [to], again)} />
      <Outcome d={s.admin} card={card} test="admin" />
    </Fold>
  );
}

export default function Admin({ a }) {
  const s = useAppState();
  const d = s.admin;
  const l = d.levers;
  return (
    <View testID="admin-tab">
      <Head title="Admin" test="admin" busy={!!s.adminBusy} onRefresh={() => a.adminRefresh()} error={d.error} reading={l ? '' : 'Reading the contracts…'}>
        <T muted small>This wallet is the Satori contract&apos;s admin. Each change here is a transaction from it, which the contracts take from no one else.</T>
      </Head>
      {l ? (
        <>
          <Capabilities a={a} capabilities={l.capabilities} />
          <Games a={a} games={l.games} />
          <Setting a={a} card="admin-relayer" title="Official relayer" op="relayer" now={who(l.relayer)} field="Relayer address (empty: none)"
            text="The one relayer that may be paid out of a person's unclaimed rewards after they predict. Anyone can still relay; this only decides who can be paid that way." />
          <Setting a={a} card="admin-fee" title="Registration fee" op="registrationFee" now={`${fmtNum(Number(formatEther(l.registrationFee)))} SATORI`} field="SATORI per registration"
            text="SATORI burned to register a community stream or game adapter. Raise it before switching those capabilities on: each registration takes one of a limited number of ids." />
          <Setting a={a} card="admin-reporter" title="Off-chain reporter" op="reporter" now={l.reporter && l.reporter !== zeroAddress ? shortHash(l.reporter) : 'Off'} field="Reporter address (empty: off)"
            text="The one key that may add off-chain predictions to the default stream's count, so it doesn't fall as predictors are paid off-chain." />
          <Adapter a={a} />
          <Transfer a={a} />
        </>
      ) : null}
    </View>
  );
}
