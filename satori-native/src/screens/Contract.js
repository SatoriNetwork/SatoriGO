// The Satori Contract page (the site's ui/pages.js contractTab, and the cards it takes from settings.js and wallet.js):
// everything that is on-chain scoring only.
import { View } from 'react-native';
import { cannotStake, cannotStakeText, contractChecks, SENDS_NONE } from '../parts/contractflow.js';
import { batchText, checkText, gasText, INVITE_EARNS, referralText } from '../parts/format.js';
import { Actions, Button, Card, Segmented } from '../parts/kit.js';
import { Fact, Facts, IdRow } from '../parts/parts.js';
import { useAppState } from '../parts/state.js';
import { P, T } from '../parts/text.js';
import { workText } from '../neuron/work.js';
import { Section } from '../shell/frame.js';
import { PageStatus } from './PageStatus.js';
import { TxLink } from './TxLink.js';

const MODES = [{ value: 'auto', label: 'Automatic', testID: 'play-setting-auto' }, { value: 'manual', label: 'By hand', testID: 'play-setting-manual' }];

function PredictionsCard({ a }) {
  const { base } = useAppState();
  return (
    <Card title="Satori contract predictions" testID="play-setting">
      <Segmented options={MODES} value={base.play} disabled={!base.play} onChange={(mode) => a.setPlay(mode)} />
      <T muted small>{cannotStake(base) ? `${cannotStakeText(base)} ${SENDS_NONE}` : base.play === 'manual'
        ? "By hand: you play in the Game tab, and the app doesn't send its own daily predictions. Everything else carries on."
        : 'Automatic: the app sends its predictions each day. To play the Game tab yourself, choose By hand.'}</T>
    </Card>
  );
}

function GameCard({ a }) {
  const { base } = useAppState();
  return (
    <Card title="Game" testID="contract-game-card">
      <P muted small>{cannotStake(base) ? "The Satori contract's games are in the Game tab."
        : "Play the Satori contract's games yourself in the Game tab (choose By hand above first)."}</P>
      <Actions><Button testID="contract-go-game" label="Open the Game" onPress={() => a.go('game')} /></Actions>
    </Card>
  );
}

function BatchCard() {
  const s = useAppState();
  const b = s.base;
  const low = b.alias.lowEth && b.wallet.staked === 'alias';
  const check = b.checking ? workText(s.work.base) || 'Checking…'
    : b.wallet.staked === 'none' ? `${cannotStake(b) ? 'Not staked' : 'Waits until you stake'} · ${checkText(null, b.nextCheck)}` : checkText(b.lastCheck, b.nextCheck);
  return (
    <Card title="Daily batch" testID="contract-batch-card">
      {cannotStake(b) ? null : <P muted small>Each day the app sends its predictions to the Satori contract in one batch, from its alias, which pays the gas.</P>}
      <Facts>
        <Fact label="Daily batch gas" test="base-alias">
          <T testID="base-alias-words" error={low}>{`${gasText(b.alias)}${low ? ": low, send it a little Base ETH for the Satori contract's daily batch" : ''}`}</T>
        </Fact>
        <Fact label="Last contract batch" test="base-last-batch">
          <T>{batchText(b.lastBatch)}</T>
          {b.lastBatch ? <TxLink hash={b.lastBatch.hash} /> : null}
        </Fact>
        <Fact label="Contract batch check" test="base-check">{check}</Fact>
      </Facts>
    </Card>
  );
}

function ReferralCard({ a }) {
  const { base } = useAppState();
  return (
    <Card title="Referral" testID="contract-referral-card">
      <Facts><Fact label="Referral" test="base-referral">{referralText(base)}</Fact></Facts>
      {base.inviteLink ? (
        <View>
          <IdRow kind="Invite link" test="base-invite" value={base.inviteLink} a={a} />
          <T muted small>{INVITE_EARNS}</T>
        </View>
      ) : null}
    </Card>
  );
}

export default function Contract({ a }) {
  const s = useAppState();
  return (
    <View testID="contract-tab">
      <PageStatus testID="contract-status" title="Satori contract" checks={contractChecks(s.base)} />
      <Section id="predictions"><PredictionsCard a={a} /></Section>
      <Section id="game"><GameCard a={a} /></Section>
      <Section id="batch"><BatchCard /></Section>
      <Section id="alias">
        <Card title="Alias" testID="contract-alias-card">
          <IdRow kind="Alias" test="alias" value={s.contractAlias} a={a} />
          <T muted small>This app&apos;s own alias.</T>
        </Card>
      </Section>
      <Section id="referral"><ReferralCard a={a} /></Section>
    </View>
  );
}
