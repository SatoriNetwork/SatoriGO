// The special keys' pages (the site's ui/roles.js), one for each entry of neuron/roles.js's ROLES, only for its holder or
// the one it was offered to: what the key is and its values now, then a card per action (its value now, a field, typed
// twice for the ones that can't be taken back, or one button). All its words are ROLES'. Every action wants the wallet's
// signature, asked on the wallet's own Sign screen; a no or a failure is said in the card it was asked from.
import { useState } from 'react';
import { View } from 'react-native';
import { ROLES } from '../neuron/roles.js';
import { Actions, Button, Card, Fold } from '../parts/kit.js';
import { Fact, Facts } from '../parts/parts.js';
import { useAppState } from '../parts/state.js';
import { P, T } from '../parts/text.js';
import { Form, Head, Input, Outcome, Send } from './Forms.js';

function ActionCard({ a, role, x }) {
  const s = useAppState();
  const st = s.roles.of?.[role.id];
  const v = st?.values;
  const card = `${role.id}:${x.id}`;
  const [typed, setTyped] = useState('');
  const [again, setAgain] = useState('');
  if (!v || !(x.show ? x.show(v, st) : st.isHolder)) return null;
  const busy = !!s.rolesBusy;
  const frozen = !!x.frozen?.(v);
  const run = () => a.role(role.id, x.id);
  const save = () => { if (!busy && !frozen) a.role(role.id, x.id, typed, x.twice ? again : undefined); };
  const body = (
    <>
      {x.now ? <Facts><Fact label="Now" test={`role-now-${x.id}`}>{x.now(v)}</Fact></Facts> : null}
      <T muted small>{x.text}</T>
      {x.field ? (
        <Form>
          <Input label={x.field.label} value={typed} onChangeText={setTyped} editable={!frozen} onSubmitEditing={save} />
          {x.twice ? <Input label="The same again" value={again} onChangeText={setAgain} editable={!frozen} onSubmitEditing={save} /> : null}
          <Send label={frozen ? 'Frozen' : 'Save'} disabled={busy || frozen} onPress={save} />
        </Form>
      ) : x.asks && s.roles.ask === card ? (
        <View>
          <T small style={{ marginTop: 8 }}>{x.asks}</T>
          <Actions style={{ marginTop: 8 }}>
            <Button label={x.title} disabled={busy} onPress={run} />
            <Button label="Cancel" onPress={() => a.roleAsk('')} />
          </Actions>
        </View>
      ) : (
        <Actions style={{ marginTop: 8 }}>
          <Button kind={x.asks ? '' : 'primary'} label={x.title} disabled={busy} onPress={x.asks ? () => a.roleAsk(card) : run} />
        </Actions>
      )}
      <Outcome d={s.roles} card={card} test="role" />
    </>
  );
  return x.folded
    ? <Fold kind="card" testID={`role-card-${x.id}`} summary={x.title}>{body}</Fold>
    : <Card title={x.title} testID={`role-card-${x.id}`}>{body}</Card>;
}

export function RolePage({ a, role }) {
  const s = useAppState();
  const v = s.roles.of?.[role.id]?.values;
  return (
    <View testID={`tab-page-${role.id}`}>
      <Head title={role.label} test="role" busy={!!s.rolesBusy} onRefresh={() => a.rolesRefresh()} error={s.roles.error}>
        <P muted small>{role.intro}</P>
        {v ? <Facts>{role.facts(v).map(([label, text]) => <Fact key={label} label={label} test="role-fact">{text}</Fact>)}</Facts> : null}
      </Head>
      {role.actions.map((x) => <ActionCard key={x.id} a={a} role={role} x={x} />)}
    </View>
  );
}

export default Object.fromEntries(ROLES.map((role) => [role.id, function Page({ a }) { return <RolePage a={a} role={role} />; }]));
