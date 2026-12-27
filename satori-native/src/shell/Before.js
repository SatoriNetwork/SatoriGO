// What shows in place of the pages until the app is at Home, as the site's screens before it: opening, could not
// start, a database that will not open, and no account on.
import { View } from 'react-native';
import { openingText, WHAT_IS } from '../parts/format.js';
import { Actions, Button, Card } from '../parts/kit.js';
import { useAppState } from '../parts/state.js';
import { T } from '../parts/text.js';
import { TURN_ON_AT } from '../parts/turnOn.js';
import { Failed } from './Failed.js';
import { FIRST } from './pages.js';

export function Before({ a, onAgain }) {
  const s = useAppState();
  if (s.screen === 'fatal') {
    return (
      <Failed message={s.fatal} onAgain={onAgain}
        note={s.keyGone ? `Turn Satori off and on again for this account (${TURN_ON_AT}): the same keys come back.`
          : 'Nothing was deleted: your data stays in this app on this phone, and your keys come back with the wallet.'} />
    );
  }
  if (s.screen === 'damaged') {
    return (
      <Failed title="Satori's database can't be opened" message={s.fatal} onAgain={onAgain}
        note={s.setAsideError || 'It may be damaged. You can set it aside and start again: the file is kept on this phone under another name, never deleted. Your keys are not in it.'}>
        <Button kind="primary" testID="set-aside" disabled={s.busy === 'setAside'} onPress={a.setAside}
          label={s.busy === 'setAside' ? 'Setting aside…' : 'Set aside and start again'} />
      </Failed>
    );
  }
  if (s.screen === 'setup') {
    const First = FIRST?.();
    return First ? <First a={a} /> : (
      <Card title="Set up Satori" style={{ margin: 16 }}>
        <T>{WHAT_IS}</T>
        <Actions><T>{`Turn Satori on for an account in the wallet: ${TURN_ON_AT}.`}</T></Actions>
      </Card>
    );
  }
  return <View style={{ padding: 16 }}><T muted center testID="opening">{openingText(s.engine)}</T></View>;
}
