// With Satori on for no account: what Satori is (the site's Setup, its first step) and where an account is turned on.
import { Linking, ScrollView } from 'react-native';
import { SERVICE_STAKE } from '../central/index.js';
import { invitedNote, WHAT_IS } from '../parts/format.js';
import { Button, Card } from '../parts/kit.js';
import { runsText } from '../parts/settings.js';
import { useAppState } from '../parts/state.js';
import { P, T } from '../parts/text.js';
import { TURN_ON_AT } from '../parts/turnOn.js';
import { EXPLAIN_URL } from './HowCard.js';

export default function FirstAccount() {
  const s = useAppState();
  return (
    <ScrollView contentContainerStyle={{ padding: 16 }}>
      <Card title="Set up Satori" testID="first-account">
        <P>{WHAT_IS}</P>
        <Button kind="link" role="link" label="What is Satori?" style={{ alignSelf: 'flex-start' }} onPress={() => Linking.openURL(EXPLAIN_URL)} />
        {s.invitedBy ? <T testID="setup-invited" style={{ marginTop: 8 }}>{invitedNote(s.invitedBy)}</T> : null}
        <T muted style={{ marginTop: 8 }}>Your wallet holds your funds. Satori signs its own work with keys made for it, so it runs on its own.</T>
        <T muted testID="runs-while-open" style={{ marginTop: 8 }}>{runsText()}</T>
        <T style={{ marginTop: 12, fontWeight: '600' }}>{`Turn Satori on for an account in the wallet: ${TURN_ON_AT}.`}</T>
        <T muted small testID="create-free" style={{ marginTop: 12 }}>{`Turning it on is free: no deposit. To earn, the account then holds SATORI: 1 or more for the Satori contract (and a little ETH for its fees), ${SERVICE_STAKE} or more for the Satori Service.`}</T>
      </Card>
    </ScrollView>
  );
}
