// The Safe page (the site's ui/safe.js), only for an owner of the Safe that holds the token's keys: the Safe (its address
// and how many must sign), its waiting transactions (Sign, Execute), then for each key it holds, what it is and a folded
// card per action, which proposes it to the Safe. Drawn from neuron/safe.js's SAFE_KEYS. Everything wants the wallet's
// signature, asked on the wallet's own Sign screen; a no or a failure is said in the card it was asked from.
import { useState } from 'react';
import { View } from 'react-native';
import { SAFE_KEYS } from '../neuron/safe.js';
import { shortHash } from '../parts/format.js';
import { Actions, Button, Card, Fold, Segmented } from '../parts/kit.js';
import { Fact, Facts, Note } from '../parts/parts.js';
import { useAppState } from '../parts/state.js';
import { P, T } from '../parts/text.js';
import { Form, Head, Input, Outcome, Send } from './Forms.js';

function Waiting({ a }) {
  const s = useAppState();
  const safe = s.safe.safes?.[0];
  const pending = safe?.pending ?? [];
  const busy = !!s.safeBusy;
  return (
    <Card title="Waiting" testID="safe-waiting">
      {pending.length ? null : <P muted small>Nothing is waiting for signatures.</P>}
      {pending.map((t) => (
        <View key={t.safeTxHash} testID="safe-tx" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 }}>
          <View style={{ flex: 1 }}>
            <T bold>{t.description}</T>
            <T muted small>{`Transaction ${t.nonce} · ${t.confirmations.length} of ${safe.threshold} signed${t.signedByMe ? ', you too' : ''}`}</T>
          </View>
          {t.signedByMe ? null : <Button small testID="safe-sign" label="Sign" disabled={busy} onPress={() => a.safeWaiting('sign', t.safeTxHash)} />}
          {t.enough && t.next ? <Button small kind="primary" testID="safe-execute" label="Execute" disabled={busy} onPress={() => a.safeWaiting('execute', t.safeTxHash)} /> : null}
        </View>
      ))}
      {pending.length ? <Note>Signing is free. Execute sends the transaction from this wallet (it pays the gas) once enough owners signed; they run in order.</Note> : null}
      <Outcome d={s.safe} card="waiting" test="safe" />
    </Card>
  );
}

// What is proposed, as neuron/safe.js takes it: a picked contract goes before what is typed.
function ActionCard({ a, k, x }) {
  const s = useAppState();
  const v = s.safe.safes?.[0]?.keys[k.id];
  const card = `${k.id}:${x.id}`;
  const f = x.field;
  const [contract, setContract] = useState(f?.kind.choose?.[0][0]);
  const [typed, setTyped] = useState('');
  const [again, setAgain] = useState('');
  if (!v || (x.show && !x.show(v))) return null;
  const busy = !!s.safeBusy;
  const propose = () => {
    const pre = f?.kind.choose ? `${contract} ` : '';
    a.safe(k.id, x.id, f?.kind.choose && !typed ? contract : `${pre}${typed}`, x.twice ? `${pre}${again}` : undefined);
  };
  const send = () => { if (!busy) propose(); };
  const fields = f ? (
    <>
      {f.kind.choose ? <Segmented style={{ marginTop: 0, marginBottom: 0 }} options={f.kind.choose.map(([value, label]) => ({ value, label }))} value={contract} onChange={setContract} /> : null}
      {f.kind.lines ? <Input label={f.label} value={typed} onChangeText={setTyped} multiline numberOfLines={4} textAlignVertical="top" />
        : f.kind.choose && !x.twice ? null : <Input label={f.label} value={typed} onChangeText={setTyped} onSubmitEditing={send} />}
      {x.twice ? <Input label="The same again" value={again} onChangeText={setAgain} onSubmitEditing={send} /> : null}
    </>
  ) : null;
  return (
    <Fold kind="card" testID={`safe-card-${k.id}-${x.id}`} summary={x.title}>
      {x.now ? <Facts><Fact label="Now" test={`safe-now-${x.id}`}>{x.now(v)}</Fact></Facts> : null}
      <Note>{x.text}</Note>
      {x.asks && s.safe.ask !== card ? (
        <Actions style={{ marginTop: 8 }}><Button testID="safe-ask" label={x.title} disabled={busy} onPress={() => a.safeAsk(card)} /></Actions>
      ) : (
        <Form>
          {x.asks ? <T small>{`${x.asks} The other owners sign it too before it runs.`}</T> : null}
          {fields}
          {x.asks ? (
            <Actions style={{ marginTop: 0 }}>
              <Button testID="safe-propose" label="Propose" disabled={busy} onPress={propose} />
              <Button label="Cancel" onPress={() => a.safeAsk('')} />
            </Actions>
          ) : <Send testID="safe-propose" label="Propose" disabled={busy} onPress={propose} />}
        </Form>
      )}
      <Outcome d={s.safe} card={card} test="safe" />
    </Fold>
  );
}

function Key({ a, k }) {
  const s = useAppState();
  const v = s.safe.safes?.[0]?.keys[k.id];
  if (!v) return null;
  return (
    <View testID={`safe-key-${k.id}`}>
      <Card title={k.name} style={{ marginTop: 8 }}>
        <P muted small>{k.intro}</P>
        <Facts>{k.facts(v).map(([label, text]) => <Fact key={label} label={label} test="safe-fact">{text}</Fact>)}</Facts>
      </Card>
      {k.actions.map((x) => <ActionCard key={x.id} a={a} k={k} x={x} />)}
    </View>
  );
}

export default function Safe({ a }) {
  const s = useAppState();
  const safe = s.safe.safes?.[0];
  return (
    <View testID="safe-tab">
      <Head title="Safe" test="safe" busy={!!s.safeBusy} onRefresh={() => a.safeRefresh()} error={s.safe.error} failed="Could not read the Safe">
        <P muted small>This wallet is an owner of the Safe that holds the token&apos;s keys. A change here is proposed to the Safe with your signature; it runs once enough owners sign, and any of them executes it. Proposals made here show in Safe&apos;s own app (app.safe.global), and the other way round.</P>
        <Facts>
          <Fact label="Safe" test="safe-address">{shortHash(safe?.address ?? '')}</Fact>
          <Fact label="Signatures needed" test="safe-threshold">{safe ? `${safe.threshold} of ${safe.owners.length} owners` : ''}</Fact>
        </Facts>
      </Head>
      <Waiting a={a} />
      {SAFE_KEYS.map((k) => <Key key={k.id} a={a} k={k} />)}
    </View>
  );
}
