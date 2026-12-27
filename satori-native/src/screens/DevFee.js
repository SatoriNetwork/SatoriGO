// The Dev Fee page (the site's ui/devfee.js), only for a wallet in the dev fee's splitters: how it splits, a card for
// each of its slots (its share, what it can claim, Claim; folded: who can trigger its payout, Move your slot), Redirect
// for a branch it holds a slot in, and Authority for a splitter it holds or was offered. Every action wants the wallet's
// signature: the logic refuses it, in the card it was asked from.
import { useState } from 'react';
import { View } from 'react-native';
import { formatEther, zeroAddress } from 'viem';
import { fmtNum, shortHash } from '../parts/format.js';
import { Actions, Button, Card, Fold } from '../parts/kit.js';
import { Fact, Facts } from '../parts/parts.js';
import { state, useAppState } from '../parts/state.js';
import { Heading, T } from '../parts/text.js';
import { DevFeeTree } from './DevFeeTree.js';
import { Form, Input, Outcome, Send, Twice } from './Forms.js';

const same = (x, y) => !!x && !!y && x.toLowerCase() === y.toLowerCase();
const nodeAt = (address) => state.devFee.tree?.nodes.find((n) => same(n.address, address));
const pct = (bps) => `${fmtNum(Number(bps) / 100)}%`;
const satori = (wei) => `${fmtNum(Number(formatEther(wei ?? 0n)))} SATORI`;
const name = (address) => {
  const n = nodeAt(address);
  return n ? `${n.parent ? 'Splitter' : 'Top splitter'} ${shortHash(n.address)}` : shortHash(address);
};
const Note = ({ children, testID }) => <T testID={testID} muted small style={{ marginTop: 8 }}>{children}</T>;
const Warning = ({ lead, children }) => <T small style={{ marginTop: 8 }}><T small bold>{lead}</T>{` ${children}`}</T>;

function SlotCard({ a, address }) {
  const s = useAppState();
  const m = s.devFee.tree.mine.find((x) => same(x.node, address));
  const card = `devfee-slot-${address.toLowerCase()}`;
  const busy = !!s.devFeeBusy;
  const total = (m.claimable ?? 0n) + (m.waiting ?? 0n);
  const [caller, setCaller] = useState('');
  return (
    <Card title="Your share" testID="devfee-slot">
      <Facts>
        <Fact label="Splitter" test="devfee-splitter">{name(address)}</Fact>
        <Fact label="Share" test="devfee-share">{`${pct(m.shares)} of this splitter · ${pct(m.wholeBps)} of the whole dev fee`}</Fact>
        <Fact label="Claimable">
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <T testID="devfee-claimable" num style={{ flexShrink: 1 }}>{satori(total)}</T>
            {total > 0n ? (
              <Button kind="primary" testID="devfee-claim" disabled={busy} label={s.devFeeBusy === `claim:${address}` ? 'Claiming…' : 'Claim'}
                onPress={() => a.devFee(card, 'claim', address)} />
            ) : null}
          </View>
        </Fact>
      </Facts>
      {m.waiting > 0n ? <Note testID="devfee-waiting">{`${satori(m.waiting)} of it is still in the top splitter: Claim moves it down to yours first (two transactions).`}</Note> : null}
      <Note>Your share is fixed for good. It waits in the splitter until it is claimed, and it is always paid to you, whoever claims it.</Note>
      <Outcome d={s.devFee} card={card} test="devfee" />
      <Fold testID="devfee-trigger-card" style={{ marginTop: 12 }}
        summary={m.trigger !== zeroAddress ? `Only ${shortHash(m.trigger)} can trigger your payout` : 'Who can trigger your payout'}>
        <Note>By default anyone can, which is harmless: the SATORI always goes to you. Naming an address means only it (and you) can. You can change it any time; moving your slot clears it.</Note>
        <Form>
          <Input label="The address allowed to trigger it (empty: anyone)" placeholder="0x… (empty: anyone)" value={caller} onChangeText={setCaller} />
          <Send testID="devfee-trigger" label="Save" disabled={busy} onPress={() => a.devFee(card, 'trigger', address, caller)} />
        </Form>
      </Fold>
      <Fold testID="devfee-move-card" style={{ marginTop: 12 }} summary="Move your slot to another address">
        <Warning lead="This can't be undone from this wallet.">The new address takes the slot and every payment from now on, and only it can move the slot again. What you already claimed stays yours.</Warning>
        <Twice testID="devfee-move" label="New address" button="Move my slot" disabled={busy} onSend={(to, again) => a.devFee(card, 'moveSlot', address, to, again)} />
      </Fold>
    </Card>
  );
}

function RedirectCard({ a, address }) {
  const s = useAppState();
  const n = nodeAt(address);
  const card = `devfee-redirect-${address.toLowerCase()}`;
  const busy = !!s.devFeeBusy;
  const p = same(s.devFee.proposal?.splitter, address) ? s.devFee.proposal : null;
  const [to, setTo] = useState('');
  return (
    <Fold kind="card" testID="devfee-redirect" summary={`Redirect ${name(address)}`}>
      <Warning lead="This moves everyone's income, not just yours.">Every future payment the top splitter makes to this one goes to the new address instead. What is already in this splitter stays claimable, at the same shares.</Warning>
      <Note>{`It needs ${pct(n.thresholdBps)} of this splitter's shares to agree${n.authority !== zeroAddress ? ', or its authority acting alone' : ''}. Then anyone can carry it out.`}</Note>
      <Form>
        <Input label="Redirect it to" placeholder="Redirect it to: 0x…" value={to} onChangeText={setTo} />
        <Send testID="devfee-redirect-check" label="Check" onPress={() => { if (to) a.devFeeCheck(address, to); }} />
      </Form>
      {p ? (
        <View testID="devfee-tally">
          {p.error ? <T error small>{p.error}</T> : (
            <>
              <T small>{`${fmtNum(Number(p.agreedBps) / 100)}% agree of ${pct(p.thresholdBps)} needed. ${p.cleared ? 'Enough: anyone can carry it out now.' : 'Not enough yet.'} You have ${p.iAgreed ? '' : 'not '}agreed.`}</T>
              <Actions style={{ marginTop: 8 }}>
                <Button testID="devfee-vote" disabled={busy} label={p.iAgreed ? 'Take back my agreement' : 'Agree to this'}
                  onPress={() => a.devFee(card, p.iAgreed ? 'unvote' : 'vote', address, p.to)} />
              </Actions>
            </>
          )}
          {p.cleared ? <Twice testID="devfee-redirect-do" label="Carry it out to" button="Redirect it" disabled={busy} onSend={(x, again) => a.devFee(card, 'redirect', address, x, again)} /> : null}
        </View>
      ) : null}
      <Outcome d={s.devFee} card={card} test="devfee" />
    </Fold>
  );
}

function AuthorityCard({ a, address }) {
  const s = useAppState();
  const n = nodeAt(address);
  const card = `devfee-authority-${address.toLowerCase()}`;
  const busy = !!s.devFeeBusy;
  const offeredOn = n.pendingAuthority && n.pendingAuthority !== zeroAddress;
  return (
    <Card title={`Authority of ${name(address)}`} testID="devfee-authority">
      <T muted small>The authority can redirect this splitter on its own: every future payment the top splitter makes to it goes elsewhere. That is its only power: it can&apos;t change anyone&apos;s share or claim anyone&apos;s SATORI.</T>
      {n.isOffered ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 8 }}>
          <T small style={{ flex: 1 }}>{`${shortHash(n.authority)} offered this wallet the authority. It moves when you accept.`}</T>
          <Button kind="primary" testID="devfee-accept" label="Accept" disabled={busy} onPress={() => a.devFee(card, 'accept', address)} />
        </View>
      ) : null}
      {n.isAuthority ? (
        <View>
          <Heading level={3} style={{ marginTop: 16 }}>Redirect it alone</Heading>
          <Twice testID="devfee-authority-redirect" label="New address" button="Redirect it" disabled={busy} onSend={(to, again) => a.devFee(card, 'redirect', address, to, again)} />
          <Heading level={3} style={{ marginTop: 16 }}>Offer it to another address</Heading>
          {offeredOn ? <Note>{`Offered to ${shortHash(n.pendingAuthority)}; a new offer replaces it.`}</Note> : null}
          <Twice testID="devfee-offer" label="Offer it to" button="Offer" disabled={busy} onSend={(to, again) => a.devFee(card, 'offer', address, to, again)} />
          <Heading level={3} style={{ marginTop: 16 }}>Give it up</Heading>
          <T muted small>For good: then only its payees&apos; agreement can redirect it.</T>
          {s.devFeeGiveUp === address ? (
            <View>
              <T small style={{ marginTop: 8 }}>Give up this splitter&apos;s authority for good? No one can take it again.</T>
              <Actions style={{ marginTop: 8 }}>
                <Button testID="devfee-give-up-yes" label="Give it up" disabled={busy} onPress={() => { state.devFeeGiveUp = ''; a.devFee(card, 'giveUp', address); }} />
                <Button label="Cancel" onPress={() => { state.devFeeGiveUp = ''; }} />
              </Actions>
            </View>
          ) : (
            <Actions style={{ marginTop: 8 }}>
              <Button testID="devfee-give-up" label="Give up the authority" disabled={busy} onPress={() => { state.devFeeGiveUp = address; }} />
            </Actions>
          )}
        </View>
      ) : null}
      <Outcome d={s.devFee} card={card} test="devfee" />
    </Card>
  );
}

export default function DevFee({ a }) {
  const s = useAppState();
  const d = s.devFee;
  const nodes = d.tree?.nodes ?? [];
  return (
    <View testID="devfee-tab">
      <Card title="Dev Fee" right={<Button small testID="devfee-refresh" label="Refresh" disabled={!!s.devFeeBusy} onPress={() => a.devFeeRefresh()} />}>
        <T muted small>A share of every round goes to the dev fee&apos;s splitters, set in the Satori token for good. Each slot&apos;s share in them never changes, and nothing arrives on its own: it waits in its splitter until it is claimed.</T>
        {d.error ? <T testID="devfee-read-error" error small accessibilityRole="alert" style={{ marginTop: 8 }}>{`The chain did not answer: ${d.error}`}</T> : null}
        {d.tree ? null : <Note>Reading the splitters…</Note>}
      </Card>
      <DevFeeTree tree={d.tree} />
      {(d.tree?.mine ?? []).map((m) => <SlotCard key={`slot:${m.node}`} a={a} address={m.node} />)}
      {nodes.filter((n) => n.parent && n.mySlotId != null).map((n) => <RedirectCard key={`redirect:${n.address}`} a={a} address={n.address} />)}
      {nodes.filter((n) => n.isAuthority || n.isOffered).map((n) => <AuthorityCard key={`authority:${n.address}`} a={a} address={n.address} />)}
    </View>
  );
}
