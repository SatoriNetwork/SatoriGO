// What the pages for the wallet's own powers share (Dev Fee, Admin, the special keys, the Safe): the first card with
// Refresh, their notes and warnings, an action's outcome, a field with its button under it, and an address typed twice.
import { useState } from 'react';
import { View } from 'react-native';
import { Button, Card, Field } from '../parts/kit.js';
import { T } from '../parts/text.js';
import { TxLink } from './TxLink.js';

export const Note = ({ children, testID }) => <T testID={testID} muted small style={{ marginTop: 8 }}>{children}</T>;
export const Warning = ({ lead, children }) => <T small style={{ marginTop: 8 }}><T small bold>{lead}</T>{` ${children}`}</T>;

/**
 * A page's first card: its name with Refresh, what it is (`children`), what a read that failed said (`error`, after
 * `failed`), and `reading` while nothing has been read yet. `test`: the testIDs' first word.
 */
export function Head({ title, test, busy, onRefresh, error, failed = 'The chain did not answer', reading, children }) {
  return (
    <Card title={title} right={<Button small testID={`${test}-refresh`} label="Refresh" disabled={busy} onPress={onRefresh} />}>
      {children}
      {error ? <T testID={`${test}-read-error`} error small accessibilityRole="alert" style={{ marginTop: 8 }}>{`${failed}: ${error}`}</T> : null}
      {reading ? <Note>{reading}</Note> : null}
    </Card>
  );
}

/** What the action asked from `card` did, in that card: `d` the page's state slice, `test` the testIDs' first word. */
export function Outcome({ d, card, test }) {
  if (d.did !== card) return null;
  return (
    <View>
      {d.result ? <T testID={`${test}-result`} small accessibilityLiveRegion="polite" style={{ marginTop: 8 }}>{d.result}</T> : null}
      {d.txs.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 4 }}>
          {d.txs.map((t) => <TxLink key={t.hash} hash={t.hash} label={t.label} />)}
        </View>
      ) : null}
      {d.actionError ? <T testID={`${test}-error`} error small accessibilityRole="alert" style={{ marginTop: 8 }}>{d.actionError}</T> : null}
    </View>
  );
}

/** Fields over their button. */
export const Form = ({ children, testID }) => <View testID={testID} style={{ marginTop: 8, marginBottom: 8, gap: 8 }}>{children}</View>;

/**
 * A form's field, with no words over it: its placeholder says what goes in, `label` to a screen reader. With no words,
 * the form's gap alone parts it from the field above, as the site's does.
 */
export const Input = ({ label, placeholder = label, ...input }) => <Field top={0} accessibilityLabel={label} placeholder={placeholder} {...input} />;

export const Send = (props) => <Button {...props} style={{ alignSelf: 'flex-start' }} />;

/** An address typed twice, then the action (one that can't be undone): the keyboard's Go only with both and the button on. */
export function Twice({ label, button, testID, buttonTestID, disabled, onSend }) {
  const [to, setTo] = useState('');
  const [again, setAgain] = useState('');
  const send = () => { if (!disabled && to && again) onSend(to, again); };
  return (
    <Form testID={testID}>
      <Input label={label} placeholder={`${label}: 0x…`} value={to} onChangeText={setTo} onSubmitEditing={send} />
      <Input label="The same address again" value={again} onChangeText={setAgain} onSubmitEditing={send} />
      <Send testID={buttonTestID} label={button} disabled={disabled} needs={[to, again]} onPress={send} />
    </Form>
  );
}
