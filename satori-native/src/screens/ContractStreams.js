// The Satori contract's streams and their votes (the site's ui/streams.js votesCard): folded, read when it opens; a game
// open for votes has Vote, its composer in place under its row. A vote is signed by the wallet: where there is none to
// sign with, the logic refuses and says so in the composer's line.
import { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { figure, unitText, valueText, votesText } from '../parts/format.js';
import { Actions, Button, Field, Fold } from '../parts/kit.js';
import { useEase } from '../parts/motion.js';
import { state, useAppState } from '../parts/state.js';
import { useColors } from '../parts/style.js';
import { T } from '../parts/text.js';

const latestOf = (s) => (s.latest == null ? '–' : `${valueText(s.latest, s.display)}${unitText(s.display) ? ` ${unitText(s.display)}` : ''}`);

const headOf = (v) => {
  if (!v.loaded) return v.error ? '' : "Reading the Satori contract's streams…";
  return `Each round's SATORI is split across these games by their votes. ${Number(v.burned) > 0 ? `${figure(v.burned)} SATORI voted in all.` : 'No votes yet.'}`;
};

const wordOf = (v) => {
  const games = new Set(v.streams.map((s) => s.gameId)).size;
  return `Contract Streams · ${v.loaded ? `${games} game${games === 1 ? '' : 's'}` : 'open to read'}`;
};

/** The amount typed (never a default), what a vote does said before the button, then one line: the step, what it did, why not. */
function Composer({ a, s, id }) {
  const c = useColors();
  const [amount, setAmount] = useState('');
  const busy = s.baseBusy === 'vote';
  const line = s.voteLine || s.voteDone || s.voteError;
  useEase(!!line);
  const burn = async () => {
    await a.vote(id, { amount });
    if (state.voteDone) setAmount(''); // burned: the field is empty, so a second tap burns nothing
  };
  const send = () => { if (!busy && amount) burn(); };
  return (
    <View testID="vote-panel" style={{ paddingBottom: 8 }}>
      <Field label="SATORI to burn" autoFocus keyboardType="decimal-pad" value={amount} onChangeText={(text) => { setAmount(text); a.voteTyped(); }} onSubmitEditing={send} />
      <T testID="vote-balance" muted small>{`Balance: ${figure(s.votes.balance)} SATORI`}</T>
      <T testID="vote-burn" small bold style={{ marginTop: 6 }}>Voting burns this SATORI for good: it is destroyed and can&apos;t be taken back.</T>
      <Actions style={{ marginTop: 10 }}>
        <Button kind="primary" testID="vote-send" disabled={busy} needs={[amount]} label={busy ? 'Voting…' : 'Burn and vote'} onPress={burn} />
        <Button testID="vote-cancel" disabled={busy} label="Cancel" onPress={() => a.openVote(0)} />
      </Actions>
      {line ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 }}>
          {s.voteLine ? <ActivityIndicator size="small" color={c.accent} /> : null}
          <T testID="vote-status" small error={!s.voteLine && !s.voteDone && !!s.voteError} accessibilityLiveRegion="polite" style={{ flexShrink: 1 }}>{line}</T>
        </View>
      ) : null}
    </View>
  );
}

function VoteRow({ a, s, stream }) {
  const c = useColors();
  const open = s.voteOpen === stream.streamId;
  const votable = stream.approved && !stream.isDefault;
  useEase(open); // the composer, in place under its row
  return (
    <View testID="vote-stream" style={{ borderTopWidth: 1, borderTopColor: c.line, paddingVertical: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <View style={{ flex: 1 }}>
          <T style={{ fontWeight: '500' }}>{stream.name}</T>
          <T muted small><T testID="vote-latest">{latestOf(stream)}</T>{' · '}<T testID="vote-weight">{votesText(stream)}</T></T>
        </View>
        {votable ? <Button small testID="vote-open" label="Vote" expanded={open} disabled={s.baseBusy === 'vote'} onPress={() => a.openVote(open ? 0 : stream.streamId)} /> : null}
      </View>
      {votable && open ? <Composer a={a} s={s} id={stream.streamId} /> : null}
    </View>
  );
}

export function ContractStreams({ a }) {
  const s = useAppState();
  const c = useColors();
  const v = s.votes;
  return (
    <Fold kind="card" testID="contract-streams" summary={wordOf(v)} onToggle={(open) => open && a.loadVotes()}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {v.loading ? <ActivityIndicator size="small" color={c.accent} /> : null}
        <T testID="votes-status" muted small style={{ flexShrink: 1 }}>{headOf(v)}</T>
      </View>
      {v.error ? (
        <View testID="votes-error" style={{ alignItems: 'flex-start', gap: 6, marginBottom: 8 }}>
          <T error small accessibilityRole="alert">{`The chain did not answer: ${v.error}`}</T>
          <Button small testID="votes-again" label="Try again" disabled={v.loading} onPress={() => a.loadVotes()} />
        </View>
      ) : null}
      {v.streams.map((stream) => <VoteRow key={`${stream.streamId}:${stream.gameId}`} a={a} s={s} stream={stream} />)}
    </Fold>
  );
}
