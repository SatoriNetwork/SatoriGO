// The Wallet page (the site's ui/wallet.js walletTab): the address to receive at, the Base balances, Preload gas, Staking,
// Claimable, Details, and the accounts. Send is the wallet's own screen, so a line says so where the form was.
import { Linking, Pressable, View } from 'react-native';
import { BUY_URL, DEFAULTS, SATORI_DAILY_URL } from '../chain/config.js';
import { MAINNET, SATORI_OLD_TOKEN_ADDRESS } from '../chain/mainnet.js';
import { OUT_OF_SYNC } from '../neuron/base.js';
import { Qr } from '../parts/draw.js';
import { amountText, claimParts, delegationText, figure, gasText, playNote, referralNote, rpcText, shortHash } from '../parts/format.js';
import { Actions, Button, Card, CardHead, CodeBlock, Fold } from '../parts/kit.js';
import { Beside, Fact, PreloadNow } from '../parts/parts.js';
import { useAppState } from '../parts/state.js';
import { useColors } from '../parts/style.js';
import { T } from '../parts/text.js';
import { Section } from '../shell/frame.js';
import { Accounts } from './Accounts.js';
import { TxLink } from './TxLink.js';

const BUSY = { stake: 'Staking…', unstake: 'Unstaking…', claim: 'Claiming…' };
const daysText = (n) => (!n ? '' : `about ${n >= 1000 ? '1,000+' : n} day${n === 1 ? '' : 's'}`);
const Alert = ({ testID, children }) => <T testID={testID} error small accessibilityRole="alert" style={{ marginTop: 8 }}>{children}</T>;
const Note = ({ children, testID }) => <T testID={testID} muted small style={{ marginTop: 8 }}>{children}</T>;

function OldContract({ test }) {
  return (
    <T testID={test} muted small style={{ marginTop: 8 }}>
      <T small accent accessibilityRole="link" onPress={() => Linking.openURL(`${MAINNET.explorerUrl}/token/${SATORI_OLD_TOKEN_ADDRESS}`)}>{shortHash(SATORI_OLD_TOKEN_ADDRESS)}</T>
      {" is SATORI's old contract. Some price sites still show it, at a price that is not SATORI's. Do not buy it."}
    </T>
  );
}

/** The sentence on playing by hand, with Satori Daily as the site's chip among its words. A tappable box inside a Text is
 * unreliable on Android, so the words are laid out one by one, each with its space, and the chip is one more of them. */
function PlayNote({ play: [before, after] }) {
  const c = useColors();
  const words = (text) => text.match(/\s*\S+\s*/g).map((word, i) => <T key={i} muted small>{word}</T>);
  return (
    <View testID="base-play" accessible style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', marginTop: 12 }}>
      {words(before)}
      <Pressable accessibilityRole="link" accessibilityLabel="Satori Daily ↗" onPress={() => Linking.openURL(SATORI_DAILY_URL)}
        style={{ borderWidth: 1, borderColor: c.btnLine, borderRadius: 99, paddingHorizontal: 9, backgroundColor: c.card }}>
        <T small bold color={c.text} style={{ lineHeight: 18 }}>Satori Daily ↗</T>
      </Pressable>
      {words(after)}
    </View>
  );
}

/** An action's outcome in the card it was done in: Claim, Stake and Unstake; the rest in the first. */
function Outcome({ a, card }) {
  const s = useAppState();
  const here = ({ claim: 'claim', stake: 'stake', unstake: 'stake' }[s.baseDid] ?? 'base') === card;
  if (!here) return null;
  const line = s.actionLine || s.baseResult;
  return (
    <View>
      {line ? <T testID="base-result" small accessibilityLiveRegion="polite" style={{ marginTop: 8 }}>{line}</T> : null}
      {s.baseTxs.length ? (
        <View testID="base-txs" style={{ alignItems: 'flex-start' }}>
          {s.baseTxs.map((t) => <TxLink key={t.hash} hash={t.hash} label={t.label} />)}
        </View>
      ) : null}
      {s.baseError ? <Alert testID="base-action-error">{s.baseError}</Alert> : null}
      {card === 'stake' ? <PreloadNow a={a} /> : null}
    </View>
  );
}

function Receive({ a }) {
  const s = useAppState();
  const open = !!s.wallet && s.contractQr === s.wallet;
  const name = s.wallets.wallets.find((w) => w.active)?.name;
  const copy = () => a.copy('base-receive', s.wallet);
  return (
    <Fold kind="card" testID="wallet-receive-card" summary="Show address and QR code" open={open} onToggle={() => a.toggleContractQr(s.wallet)}>
      <Note>Add Base ETH or SATORI: send it on Base to your wallet&apos;s address.</Note>
      <Note testID="base-receive-exchange">No crypto yet? Buy ETH at an exchange, then withdraw it to this address and pick the Base network there, not Ethereum.</Note>
      <OldContract test="base-receive-old-contract" />
      <Pressable accessibilityRole="button" accessibilityLabel="QR code of your wallet's address (tap to copy the address)" onPress={copy} style={{ alignSelf: 'center', marginTop: 10 }}>
        <Qr text={s.wallet ?? ''} testID="base-qr" />
      </Pressable>
      <Pressable testID="base-receive-copy" accessibilityRole="button" onPress={copy}>
        <CodeBlock center testID="base-receive-address">{s.copied === 'base-receive' ? 'Copied' : s.wallet ?? ''}</CodeBlock>
      </Pressable>
      {name ? <T testID="base-receive-name" muted small center style={{ marginTop: 6 }}>{name}</T> : null}
      <T muted small center style={{ marginTop: 6 }}>Tap the address or the QR code to copy it.</T>
    </Fold>
  );
}

const Balance = ({ label, test, value, note }) => (
  <View style={{ maxWidth: '100%' }}>
    <T muted style={{ fontSize: 12.8, lineHeight: 18 }}>{label}</T>
    <T big testID={test} numberOfLines={1} adjustsFontSizeToFit>{figure(value)}</T>
    {note ? <T testID={`${test}-days`} muted small>{note}</T> : null}
  </View>
);

function BaseCard({ a }) {
  const s = useAppState();
  const b = s.base;
  return (
    <Card testID="base-card">
      <CardHead title="Base">
        <Button small testID="base-refresh" disabled={!!s.baseBusy} label={s.baseBusy === 'refresh' ? 'Reading…' : 'Refresh'} onPress={() => a.baseRefresh()} />
      </CardHead>
      {b.error ? <Alert testID="base-error">{`The chain did not answer: ${b.error}`}</Alert> : null}
      {b.wallet.inSync === false ? <Alert testID="base-sync">{`Staking is out of sync. ${OUT_OF_SYNC}`}</Alert> : null}
      <View testID="base-balance" style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 28, rowGap: 8, marginTop: 8 }}>
        <Balance label="SATORI" test="base-wallet-satori" value={b.wallet.satori} />
        <Balance label="ETH" test="base-wallet-eth" value={b.wallet.eth} />
        <Balance label="Preloaded" test="base-preloaded" value={b.alias.eth} note={daysText(b.alias.batchesLeft)} />
      </View>
      {BUY_URL ? (
        <View style={{ marginTop: 12, gap: 6, alignItems: 'flex-start' }}>
          <Button testID="base-buy" role="link" label="Buy SATORI on Uniswap ↗" onPress={() => Linking.openURL(BUY_URL)} />
          <T testID="base-buy-note" muted small>Buy with any wallet app there, then send it to this wallet: Show address and QR code, above.</T>
        </View>
      ) : null}
      <OldContract test="base-buy-old-contract" />
      <T testID="send-in-wallet" style={{ marginTop: 12 }}>Send from the wallet: Send</T>
      <Outcome a={a} card="base" />
    </Card>
  );
}

function PreloadCard({ a }) {
  const s = useAppState();
  const b = s.base;
  const { address, preload, lowEth } = b.alias;
  const shown = !!address && s.contractQr === address;
  return (
    <Card testID="wallet-preload-card">
      {lowEth && b.wallet.staked === 'alias' ? <Alert testID="base-low-gas">{`The alias is low on Base ETH for the daily batch: ${gasText(b.alias)}. Preload gas, below.`}</Alert> : null}
      <T muted small>Preload gas so this app can make predictions on your behalf: it sends Base ETH from your wallet to this app.</T>
      <T small style={{ marginTop: 8 }}>{preload ? `Send ${preload} ETH on Base to this address from the wallet.` : 'Send a little Base ETH to this address from the wallet.'}</T>
      <CodeBlock testID="preload-address">{address}</CodeBlock>
      <Actions style={{ marginTop: 8 }}>
        <Button small testID="preload-copy" label={s.copied === 'preload' ? 'Copied' : 'Copy'} onPress={() => a.copy('preload', address)} />
        <Button small testID="preload-qr-toggle" label={shown ? 'Hide QR code' : 'QR code'} onPress={() => a.toggleContractQr(address)} />
      </Actions>
      {shown ? <View style={{ alignSelf: 'center', marginTop: 10 }}><Qr text={address} testID="preload-qr" /></View> : null}
    </Card>
  );
}

// "Stake with this app" goes on two lines, so the words beside it are wide enough
const STAKE = { maxWidth: 136 };

function StakeCard({ a }) {
  const s = useAppState();
  const b = s.base;
  const staked = b.wallet.staked === 'alias';
  const notStaked = b.wallet.staked === 'none';
  const play = playNote(b.wallet.staked);
  const busy = !!s.baseBusy;
  return (
    <Card testID="wallet-stake-card">
      <Fact label="Staking" test="base-staking">{notStaked ? 'Not staked: Stake with this app, below' : delegationText(b)}</Fact>
      <Beside style={{ marginTop: 6 }} side={staked
        ? <Button testID="base-unstake" style={STAKE} disabled={busy} label={s.baseBusy === 'unstake' ? BUSY.unstake : 'Unstake'} onPress={() => a.walletAction('wallet-stake', 'baseUndelegate')} />
        : <Button kind="primary" testID="base-stake" style={STAKE} disabled={busy} label={s.baseBusy === 'stake' ? BUSY.stake : 'Stake with this app'} onPress={() => a.walletAction('wallet-stake', 'baseDelegate')} />}>
        <T testID="base-stake-note" muted small>Staking lets this app predict with your wallet&apos;s SATORI every round. The SATORI stays in the wallet and earns.</T>
      </Beside>
      {play ? <PlayNote play={play} /> : null}
      {b.pendingReferrer && !b.wallet.referral && !staked ? <Note testID="base-referral-note">{referralNote(shortHash(b.pendingReferrer))}</Note> : null}
      <Outcome a={a} card="stake" />
    </Card>
  );
}

function ClaimCard({ a }) {
  const s = useAppState();
  const c = s.base.claimable;
  return (
    <Card testID="wallet-claim-card">
      <T label>Claimable</T>
      <Beside side={Number(c?.total) > 0
        ? <Button kind="primary" testID="base-claim" disabled={!!s.baseBusy} label={s.baseBusy === 'claim' ? BUSY.claim : 'Claim'} onPress={() => a.walletAction('wallet-claim', 'baseClaim')} />
        : null}>
        <View testID="base-claimable">
          {claimParts(c).map(([what, x]) => <T key={what} num>{`${amountText(x, 'SATORI')} ${what}`}</T>)}
        </View>
      </Beside>
      <Outcome a={a} card="claim" />
    </Card>
  );
}

export default function Wallet({ a }) {
  const b = useAppState().base;
  return (
    <View testID="wallet-tab">
      <Section id="receive"><Receive a={a} /></Section>
      <BaseCard a={a} />
      <Section id="preload"><PreloadCard a={a} /></Section>
      <StakeCard a={a} />
      <ClaimCard a={a} />
      <Fold kind="card" testID="base-details" summary="Details">
        <T testID="base-chain" muted small>{b.config ? `${DEFAULTS.chainName} · round ${b.round ?? '–'}` : 'Reading the chain…'}</T>
        <Fact label="RPC" test="base-rpc">{rpcText(b)}</Fact>
      </Fold>
      <Accounts a={a} />
    </View>
  );
}
