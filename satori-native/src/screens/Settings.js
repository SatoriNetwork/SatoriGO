// The Settings page (the site's ui/settings.js settingsTab): this device, backup, keys, help and the settings few change.
// No Appearance (the section wears the wallet's theme), and no key's secret: the wallet's own backup brings the keys back.
import { useEffect, useState } from 'react';
import { Linking, Switch, View } from 'react-native';
import { BLOCKED_NOTE, relayText, storageText } from '../parts/format.js';
import { Actions, Badge, Button, Card, Field, Fold } from '../parts/kit.js';
import { IdRow } from '../parts/parts.js';
import { runsText } from '../parts/settings.js';
import { state, useAppState } from '../parts/state.js';
import { useColors } from '../parts/style.js';
import { Heading, T } from '../parts/text.js';
import { TURN_ON_AT } from '../parts/turnOn.js';
import { Section, useFold } from '../shell/frame.js';
import { DailyRow } from './DailyRow.js';

const DISCORD_URL = 'https://discord.gg/va6FK77R3F'; // the one satorinet.io gives
const LOST = 'Lost a phone with this app? Its wallet stays locked behind the phone and your password, but whoever can open the app there can predict as you and change where your rewards go. If that phone had no lock, or the password is a weak one, move your SATORI to a new wallet.';
const LEAVING = [
  ['Stop.', `To stop, turn Satori off for each account in the wallet: ${TURN_ON_AT}. While it is on, the app goes on predicting once a day, even closed, unless Daily predictions is Off.`],
  ['Off this device.', "This app's Satori data goes when you uninstall the app or clear its storage, and the phone's wallet goes with it. First save the wallet's recovery phrase or private key, in the wallet's Settings. It brings back the alias and Nostr keys too. Without it, what a wallet holds is gone."],
  ['What stays.', 'Staking never moved your SATORI out of your wallet. What is on Base or on Nostr relays is public, and this app cannot take it back. The Satori Service keeps your addresses, your Nostr public key, your predictions and rewards, and server logs with your IP address. Nothing in Satori erases them on request.'],
];

const Note = ({ children, testID }) => <T testID={testID} muted small style={{ marginTop: 8 }}>{children}</T>;
const Alert = ({ testID, children }) => <T testID={testID} error small accessibilityRole="alert" style={{ marginTop: 8 }}>{children}</T>;

function Device({ a }) {
  const s = useAppState();
  return (
    <Card title="This device">
      {s.storage ? <T testID="storage" muted={!!s.storage.persisted} small>{storageText(s.storage)}</T> : null}
      <T small testID="runs-while-open">{runsText()}</T>
      <DailyRow a={a} />
      {s.version ? <Note testID="version">{`Version ${s.version}`}</Note> : null}
    </Card>
  );
}

function Backup() {
  const s = useAppState();
  return (
    <Card title="Backup">
      <T muted small>Back up the wallet in the wallet&apos;s Settings: its recovery phrase or private key.</T>
      <Note testID="keys-note">{s.keysFrom === 'random' ? 'The alias and the Nostr key are random.' : 'The alias and the Nostr key are derived from your wallet: no need to back them up.'}</Note>
    </Card>
  );
}

function Keys({ a }) {
  const s = useAppState();
  const name = s.wallets.wallets.find((w) => w.active)?.name;
  return (
    <Card title="Keys">
      <Heading level={3}>Wallet</Heading>
      <IdRow kind="Address" test="wallet" value={s.wallet} a={a} />
      {name ? <T testID="wallet-name-under" muted small>{name}</T> : null}
      <Note>Holds your funds. Satori has no key that can move them.</Note>
      <Heading level={3} style={{ marginTop: 14 }}>Nostr</Heading>
      <IdRow kind="Pubkey" test="nostr-pubkey" value={s.nostr.pubkey} a={a} />
      <Note>Signs the app&apos;s Nostr events on its own. Sealed by the phone.</Note>
    </Card>
  );
}

function Help() {
  return (
    <Card title="Help" testID="help">
      <T small>
        Ask a person on <T small accent accessibilityRole="link" onPress={() => Linking.openURL(DISCORD_URL)}>Satori&apos;s Discord</T>. Nobody from Satori will ever ask for your words or your passphrase.
      </T>
      <Note testID="help-lost">{LOST}</Note>
      <Fold testID="leaving" summary="Leaving Satori">
        {LEAVING.map(([lead, text]) => (
          <T key={lead} muted small style={{ marginTop: 8 }}><T muted small bold>{lead}</T>{` ${text}`}</T>
        ))}
      </Fold>
    </Card>
  );
}

/** A form's field as stored: filled again on each visit to the page and when what is stored changes. */
function useStored(stored) {
  const open = useAppState().tab === 'settings';
  const [value, setValue] = useState(stored);
  useEffect(() => setValue(stored), [stored, open]);
  return [value, setValue];
}

function Relays({ a }) {
  const s = useAppState();
  const c = useColors();
  const [relays, setRelays] = useStored(s.nostr.userRelays.join('\n'));
  const [centralWrite, setCentralWrite] = useStored(!!s.nostr.centralWrite);
  const save = async () => {
    await a.saveRelays({ relays, centralWrite });
    if (state.relaysError) return;
    setRelays(state.nostr.userRelays.join('\n'));
    setCentralWrite(!!state.nostr.centralWrite);
  };
  return (
    <View style={{ marginTop: 8 }}>
      <Heading level={3}>Satori Network</Heading>
      {s.nostr.relays.map((r) => (
        <View key={r.url} testID="relay" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 4 }}>
          <View style={{ flex: 1 }}>
            <T mono small>{r.url}</T>
            {r.for ? <T testID="relay-for" muted small>{`for ${r.for}`}</T> : null}
          </View>
          <Badge testID="relay-state" kind={r.state === 'open' ? 'on' : ''}>{relayText(r)}</Badge>
        </View>
      ))}
      {s.nostr.relays.some((r) => r.state === 'blocked') ? <Note testID="relays-blocked">{BLOCKED_NOTE}</Note> : null}
      <Field label="Your relays (Nostr; one per line, ws:// or wss://)" multiline numberOfLines={3} textAlignVertical="top" value={relays} onChangeText={setRelays} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10 }}>
        <Switch accessibilityLabel="Publish to the Satori Service's relays" value={centralWrite} onValueChange={setCentralWrite} trackColor={{ true: c.accent, false: c.line }} />
        <T small style={{ flex: 1 }}>Publish to the Satori Service&apos;s relays</T>
      </View>
      {s.relaysError ? <Alert testID="relays-error">{s.relaysError}</Alert> : null}
      <Actions><Button kind="primary" label="Save relays" onPress={save} /></Actions>
    </View>
  );
}

function BaseSettings({ a }) {
  const s = useAppState();
  const [rpc, setRpc] = useStored(s.base.rpcSetting ?? '');
  const [maxFee, setMaxFee] = useStored(String(s.base.maxFeeSetting ?? ''));
  const save = async () => {
    await a.saveBase({ rpc, maxFee });
    if (state.baseRpcError) return;
    setRpc(state.base.rpcSetting ?? '');
    setMaxFee(String(state.base.maxFeeSetting ?? ''));
  };
  return (
    <View style={{ marginTop: 20 }}>
      <Heading level={3}>Base</Heading>
      <T muted small>How the app reaches Base: the Satori contract&apos;s daily batch, Stake, Claim, Send and the Market&apos;s channels.</T>
      <Field label="Base RPC" placeholder="the default" value={rpc} onChangeText={setRpc} />
      <Note>An https:// URL. Empty: the default.</Note>
      <Field label="Max fee (gwei)" keyboardType="decimal-pad" placeholder="2" value={maxFee} onChangeText={setMaxFee} onSubmitEditing={save} />
      <Note>The most any transaction pays per gas. Above it the daily batch waits for the next check, and Stake, Claim and Send say so. Base&apos;s fees are about 0.01 gwei. Empty: 2 gwei.</Note>
      {s.baseRpcError ? <Alert testID="base-rpc-error">{s.baseRpcError}</Alert> : null}
      <Actions><Button kind="primary" label="Save Base settings" onPress={save} /></Actions>
    </View>
  );
}

export default function Settings({ a }) {
  const advanced = useFold('relays', 'base'); // Home's "Open Settings" asks for one of them
  return (
    <View testID="settings-tab">
      <Section id="device"><Device a={a} /></Section>
      <Section id="backup"><Backup /></Section>
      <Section id="keys"><Keys a={a} /></Section>
      <Section id="help"><Help /></Section>
      <Section id="advanced">
        <Fold {...advanced} kind="card" testID="settings-advanced" summary="Advanced" muted="relays, Base RPC and fee">
          <Section id="relays"><Relays a={a} /></Section>
          <Section id="base"><BaseSettings a={a} /></Section>
        </Fold>
      </Section>
    </View>
  );
}
