// Home (the site's ui/home.js at phone width): the health, the one action card, the last 14 days, the three
// connections, the wallet and the claimable rewards, How Satori Works and the activity. The desktop's streams tile,
// headers and legend are not the phone's.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Animated, Easing, LayoutAnimation, Pressable, View } from 'react-native';
import { fmtAgo, CHIP_OF } from '../neuron/health.js';
import { subscribe } from '../traffic.js';
import { Chevron, Icon } from '../parts/draw.js';
import { fmtNum, figure, amountText, daysText, claimParts, claimableText, openingText } from '../parts/format.js';
import { createGlow } from '../parts/glow.js';
import { Button, Fold, Tile } from '../parts/kit.js';
import { useReducedMotion } from '../parts/motion.js';
import { Mark, PreloadNow } from '../parts/parts.js';
import { useAppState } from '../parts/state.js';
import { toneOf, useColors } from '../parts/style.js';
import { T } from '../parts/text.js';
import { ChipCard } from './ChipCard.js';
import { HowCard } from './HowCard.js';

const EMPTY = { status: 'idle', tone: 'idle', title: 'Starting', line: '', action: null, days: [], reasons: [], feed: [], notices: [],
  channels: { network: { state: 'idle', tone: 'idle', text: '–' }, contract: { state: 'idle', tone: 'idle', text: '–' },
    relays: { state: 'idle', tone: 'idle', text: '–' } } };

/** The last visit's Home is on screen: a revisit, until the neuron's own arrives. */
const cachedNow = (s) => !!s.cached && s.screen !== 'home';
const healthNow = (s) => s.health ?? (cachedNow(s) ? { ...EMPTY, ...s.cached.health } : EMPTY);

/** What the wallet and claim tiles read: the chain's status, or the last visit's. */
function baseNow(s) {
  if (!cachedNow(s)) return s.base;
  const c = s.cached.base;
  return { ...s.base, ...c, alias: { ...s.base.alias, ...c?.alias }, wallet: { ...s.base.wallet, ...c?.wallet } };
}

/** The hero: the health, or the step the neuron is on; the last visit's waits, its ring turning. */
function heroNow(s) {
  if (cachedNow(s)) {
    const c = healthNow(s);
    const tone = c.status === 'warn' || c.status === 'bad' ? c.status : 'idle';
    return { status: c.status, tone, title: c.title, key: 'open', working: true, line: openingText(s.engine) };
  }
  return s.hero ?? { ...healthNow(s), key: 'idle', working: false };
}

/** The live card's level (bad, warn, advice). */
const liveLevel = (s) => healthNow(s).reasons.find((r) => r.id === healthNow(s).action?.id)?.status;
/** The card is the last visit's, its buttons waiting, until Base has answers for its own, unless that one is a warning. */
const held = (s) => s.lastCard !== undefined
  && (cachedNow(s) || !(s.base.round != null || !!s.base.error || ['bad', 'warn'].includes(liveLevel(s))));

/** A change of height eases rather than snapping the page under it. */
function useEase(key, reduced) {
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) first.current = false;
    else if (!reduced) LayoutAnimation.configureNext(LayoutAnimation.create(250, 'easeInEaseOut', 'opacity'));
  }, [key, reduced]);
}

/** A short arc of light turning around the ring while the neuron works. */
function Turning({ color }) {
  const [turn] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const run = Animated.loop(Animated.timing(turn, { toValue: 1, duration: 1800, easing: Easing.linear, useNativeDriver: true }));
    run.start();
    return () => run.stop();
  }, [turn]);
  return (
    <Animated.View testID="ring-turning" style={{
      position: 'absolute', width: 56, height: 56, borderRadius: 28, borderWidth: 5, borderColor: 'transparent', borderTopColor: color,
      transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }],
    }} />
  );
}

function Hero({ a, s }) {
  const c = useColors();
  const reduced = useReducedMotion();
  const v = heroNow(s);
  const h = healthNow(s);
  const look = toneOf(c, { s: v.status, tone: v.tone });
  const stale = cachedNow(s);
  const checkIn = !stale && !v.working && !!h.checkIn;
  const notices = h.notices ?? [];
  // Its colours ease over from the tone before: at rest to its sky, and from one tone to another.
  const [tones, setTones] = useState({ was: v.tone, is: v.tone });
  if (tones.is !== v.tone) setTones({ was: tones.is, is: v.tone });
  const from = (v.tone === 'idle' && v.from) || (tones.was !== v.tone ? tones.was : null);
  const before = from ? toneOf(c, { tone: from }) : look;
  const [rest] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (!from) return void rest.setValue(1);
    rest.setValue(0);
    const duration = v.tone === 'idle' && (from === 'working' || from === 'critical') ? 1000 : 300;
    const run = Animated.timing(rest, { toValue: 1, duration, easing: Easing.out(Easing.ease), useNativeDriver: false });
    run.start();
    return () => run.stop();
  }, [from, v.tone, rest]);
  const fade = (x, y) => (from ? rest.interpolate({ inputRange: [0, 1], outputRange: [x, y] }) : y);
  useEase(`${v.title}|${v.line}|${stale}|${notices.length}`, reduced);
  const ink = fade(before.ink, look.ink);
  return (
    <Animated.View testID="health" accessibilityState={{ busy: !!v.working }} style={{
      flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 20, borderWidth: 1, marginBottom: 12,
      backgroundColor: fade(before.soft, look.soft), borderColor: fade(`${before.tone}40`, `${look.tone}40`),
    }}>
      <Animated.View testID="ring" importantForAccessibility="no-hide-descendants" style={{
        width: 56, height: 56, borderRadius: 28, borderWidth: 5, borderColor: fade(before.tone, look.tone), backgroundColor: c.card, alignItems: 'center', justifyContent: 'center',
      }}>
        <Icon name={v.working && reduced ? 'dots' : look.icon} size={26} color={look.ink} />
        {v.working && !reduced ? <View style={{ position: 'absolute' }}><Turning color={c.card} /></View> : null}
      </Animated.View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Animated.Text testID="health-title" accessibilityRole="header" numberOfLines={checkIn ? 1 : undefined} adjustsFontSizeToFit={checkIn}
          style={{ fontSize: 24, lineHeight: 28, fontWeight: '700', color: ink }}>{v.title}</Animated.Text>
        <T testID="health-line" style={{ fontSize: 14.7, lineHeight: 21, marginTop: 3 }}>{v.line}</T>
        {stale ? <T testID="health-stale" style={{ fontSize: 12.8, lineHeight: 18, opacity: 0.8 }}>{`From your last visit, ${fmtAgo(Date.now() / 1000 - s.cached.at / 1000)}`}</T> : null}
        {notices.map((n) => (
          <T key={`${n.at}:${n.text}`} testID="notice-line" muted small style={{ marginTop: 4 }}>{`${n.text} · ${fmtAgo(s.now - n.at)}`}</T>
        ))}
      </View>
      {checkIn ? (
        <Button small testID="health-check-in" label={'Check in\nnow'} disabled={!!s.central.polling} onPress={() => a.pollNow()} />
      ) : null}
    </Animated.View>
  );
}

function ActionCard({ a, s }) {
  const c = useColors();
  const waiting = held(s);
  const card = waiting ? s.lastCard : healthNow(s).action;
  if (!card) return null;
  const level = (waiting ? s.lastCard?.level : liveLevel(s)) ?? healthNow(s).status;
  const tone = toneOf(c, { tone: level === 'warn' || level === 'bad' ? level : 'idle' }).tone;
  const busy = card.do === 'stake' && s.baseBusy === 'stake' ? 'Staking…' : card.do === 'relink' && s.baseBusy === 'link' ? 'Linking…' : card.button;
  return (
    <View testID="action" style={{
      flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between', paddingVertical: 12, paddingHorizontal: 14,
      borderRadius: 16, borderWidth: 1, borderColor: c.line, borderLeftWidth: 4, borderLeftColor: tone, backgroundColor: c.card, marginBottom: 12, opacity: waiting ? 0.6 : 1,
    }}>
      <T testID="action-text" style={{ flexGrow: 1, flexBasis: 180, fontSize: 14.4, lineHeight: 21 }}>{card.text}</T>
      {card.button ? <Button kind="primary" testID="action-button" label={busy} disabled={!!s.baseBusy || waiting} onPress={() => a.act(card)} /> : null}
      {card.dismiss ? <Button testID="action-dismiss" label={card.dismiss} disabled={waiting} onPress={() => a.dismissAdvice(card.id)} /> : null}
      {['stake', 'link'].includes(s.baseDid) && s.baseError ? <T error small accessibilityRole="alert" style={{ width: '100%' }}>{s.baseError}</T> : null}
      <PreloadNow a={a} />
    </View>
  );
}

const HALF_WORDS = { ok: 'predicted', error: 'errors only', none: 'nothing' };
const DAY_WORDS = { full: 'Predicted', part: 'Part of the day', error: 'Only failures', closed: 'App closed', before: 'Before this app' };

/** What a day's cell is called. */
function dayTitle(d) {
  const when = new Date(`${d.date}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const word = d.code === 'closed' && d.ran ? 'Nothing due' : DAY_WORDS[d.code];
  const halves = d.code === 'before' || !d.network ? '' : `. Satori Service: ${HALF_WORDS[d.network]}; Satori contract: ${HALF_WORDS[d.contract]}`;
  return `${when}${d.today ? ' (today)' : ''}: ${word}${halves}`;
}

const clock = (at) => new Date(at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function networkDay(n) {
  if (!n.sent) return 'No predictions sent.';
  const m = n.marks;
  const scored = m.better + m.tie + m.worse;
  const when = clock(n.first) === clock(n.last) ? `at ${clock(n.first)}` : `${clock(n.first)} to ${clock(n.last)}`;
  const parts = [`Sent ${plural(n.sent, 'prediction')}, ${when}.`];
  if (scored) parts.push(`Against no change: ${m.better} better, ${m.tie} the same, ${m.worse} worse.`);
  return parts.join(' ');
}

const RESULT = { right: 'right', wrong: 'wrong' };
const callText = (c) => `${c.named ? 'Sentiment stream' : 'Stream'} ${c.streamId}: ${c.direction}, ${RESULT[c.result] ?? 'not scored yet'}`;

function contractDay(c) {
  if (!c.batches.length) return [c.skipped ? `Not sent: ${c.skipped.split(':')[0].replace(/\.$/, '')}.` : 'Not sent.'];
  return c.batches.flatMap((b) => [`Sent at ${clock(b.at)}: ${plural(b.games, 'game')}.`, ...(b.calls ?? []).map(callText)]);
}

function DayBody({ day }) {
  if (day.error) return <T error small style={{ paddingTop: 12 }}>{day.error}</T>;
  const title = new Date(`${day.date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
  return (
    <View testID="day-body" style={{ paddingTop: 12 }}>
      <T bold>{title}</T>
      <View style={{ marginTop: 6 }}>
        <T label>Satori Service</T>
        <T testID="day-network" style={{ fontSize: 14.4, lineHeight: 21, marginBottom: 6 }}>{networkDay(day.network)}</T>
        <T label>Satori contract</T>
        <T testID="day-contract" style={{ fontSize: 14.4, lineHeight: 21 }}>{contractDay(day.contract).join('\n')}</T>
      </View>
      {!day.open && !day.network.sent ? <T muted small style={{ marginTop: 6 }}>The app wasn’t open this day.</T> : null}
    </View>
  );
}

function Cell({ a, s, d }) {
  const c = useColors();
  const before = d.code === 'before';
  const open = s.dayOpen === d.date;
  const fill = (half) => (before ? 'transparent' : half === 'ok' ? c.sky : half === 'error' ? c.bad : c.cellOff);
  return (
    <Pressable testID={`day-${d.date}`} accessibilityRole="button" accessibilityLabel={dayTitle(d)} accessibilityState={{ selected: open, disabled: before || cachedNow(s) }}
      disabled={before || cachedNow(s)} onPress={() => a.openDay(d.date)} style={{ flex: 1, aspectRatio: 1 / 2.4 }}>
      {open ? <View style={{ position: 'absolute', top: -3, bottom: -3, left: -3, right: -3, borderWidth: 2, borderColor: c.accent, borderRadius: 6 }} /> : null}
      <View style={[{ flex: 1, gap: 2 }, before && { borderWidth: 1, borderStyle: 'dashed', borderColor: c.muted, borderRadius: 4, opacity: 0.5 }]}>
        <View testID={`day-${d.date}-service`} style={{ flex: 1, borderRadius: 3, backgroundColor: fill(d.network) }} />
        <View testID={`day-${d.date}-contract`} style={{ flex: 1, borderRadius: 3, backgroundColor: fill(d.contract) }} />
      </View>
    </Pressable>
  );
}

function Days({ a, s }) {
  const days = healthNow(s).days.slice(-14);
  const day = s.dayOpen && s.day ? s.day : null;
  const reduced = useReducedMotion();
  useEase(day ? day.date : '', reduced);
  return (
    <Tile title="Last 14 days" aside={daysText(days)}>
      <View testID="days" style={{ flexDirection: 'row', gap: 8 }}>
        {days.map((d) => <Cell key={d.date} a={a} s={s} d={d} />)}
      </View>
      {day ? <DayBody day={day} /> : null}
    </Tile>
  );
}

/** Which chips glow: the ones whose channel has real traffic. */
function useGlow(reduced) {
  const [live, setLive] = useState({});
  const still = useRef(reduced);
  useEffect(() => void (still.current = reduced), [reduced]);
  useEffect(() => {
    const timers = new Set(); // the glow's, ended with the page
    const off = subscribe(createGlow({
      reduced: () => still.current,
      apply: (channel, on) => setLive((was) => ({ ...was, [CHIP_OF[channel]]: on })),
      later: (fn, ms) => {
        const timer = setTimeout(() => {
          timers.delete(timer);
          fn();
        }, ms);
        timers.add(timer);
      },
    }));
    return () => {
      off();
      for (const timer of timers) clearTimeout(timer);
    };
  }, []);
  return live;
}

function Glow({ on, still }) {
  const c = useColors();
  const [seen] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (still) return void seen.setValue(on ? 1 : 0);
    const run = Animated.timing(seen, { toValue: on ? 1 : 0, duration: on ? 150 : 600, easing: Easing.out(Easing.ease), useNativeDriver: true });
    run.start();
    return () => run.stop();
  }, [on, still, seen]);
  return (
    <Animated.View pointerEvents="none" testID={on ? 'chip-live' : undefined} style={{
      position: 'absolute', top: -1, bottom: -1, left: -1, right: -1, borderRadius: 14, borderWidth: 1, opacity: seen,
      borderColor: c.live, backgroundColor: still ? c.liveTint : 'transparent',
    }} />
  );
}

function Chip({ a, s, id, name, live, reduced }) {
  const c = useColors();
  const channel = healthNow(s).channels[id];
  const look = toneOf(c, { s: channel.state, tone: channel.tone });
  const open = s.chipOpen === id;
  return (
    <Pressable testID={`chip-${id}`} accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => cachedNow(s) || a.toggleChip(id)}
      style={{ flex: 1, minWidth: 0, backgroundColor: c.card, borderColor: c.line, borderWidth: 1, borderRadius: 14, padding: 10, gap: 4, justifyContent: 'space-between' }}>
      <Glow on={!!live} still={reduced} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <View testID={`chip-mark-${id}`} style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: look.tone, alignItems: 'center', justifyContent: 'center' }}>
          {look.icon ? <Icon name={look.icon} size={11} color={look.on} /> : null}
        </View>
        <T bold numberOfLines={1} style={{ flexShrink: 1, fontSize: 13.6 }}>{name}</T>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }}>
        <T testID={`chip-text-${id}`} muted num style={{ flexShrink: 1, fontSize: 12.2, lineHeight: 17 }}>{channel.text}</T>
        <Chevron open={open} />
      </View>
    </Pressable>
  );
}

function Chips({ a, s }) {
  const reduced = useReducedMotion();
  useEase(s.chipOpen, reduced);
  const live = useGlow(reduced);
  const chip = (id, name) => <Chip a={a} s={s} id={id} name={name} live={live[id]} reduced={reduced} />;
  return (
    <View testID="channels" style={{ marginBottom: 12, gap: 8 }}>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {chip('network', 'Service')}
        {chip('contract', 'Contract')}
        {chip('relays', 'Network')}
      </View>
      <ChipCard a={a} />
    </View>
  );
}

const Figure = ({ test, value }) => (
  <T big testID={test}>{value}<T muted style={{ fontSize: 12.8, fontWeight: '500' }}>{' SATORI'}</T></T>
);

function Money({ a, s }) {
  const c = useColors();
  const b = baseNow(s);
  const cached = cachedNow(s);
  const staked = b.wallet.staked === 'alias';
  const canStake = ['none', 'other'].includes(b.wallet.staked) && Number(b.wallet.satori) > 0;
  const parts = claimParts(b.claimable).filter(([, x]) => Number(x) > 0).map(([what, x]) => `${fmtNum(Number(x))} ${what}`).join(' · ');
  const said = (did) => s.baseDid === did && (s.baseResult || s.baseError);
  const row = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 };
  return (
    <>
      <Tile testID="home-wallet-card">
        <View style={row}>
          <View>
            <T muted style={{ fontSize: 12.8 }}>Wallet</T>
            <Figure test="home-satori" value={figure(b.wallet.satori)} />
            <T testID="home-wallet" muted style={{ fontSize: 12.8 }}>{b.wallet.eth == null ? '–' : amountText(b.wallet.eth, 'ETH')}</T>
          </View>
          {staked ? <T testID="home-staked" color={c.skyInk} style={{ fontSize: 21.6, fontWeight: '800' }}>Staked</T> : null}
          {canStake ? <Button kind="primary" testID="home-stake" label={s.baseBusy === 'stake' ? 'Staking…' : 'Stake'} disabled={!!s.baseBusy || cached} onPress={() => a.walletAction('home-stake', 'baseDelegate')} /> : null}
        </View>
        {said('stake') ? <T small testID="home-stake-result" accessibilityLiveRegion="polite" style={{ marginTop: 10 }}>{s.baseResult || s.baseError}</T> : null}
        <PreloadNow a={a} />
      </Tile>
      <Tile testID="claimable">
        <View style={row}>
          <View style={{ flexShrink: 1 }}>
            <T muted style={{ fontSize: 12.8 }}>Claimable rewards</T>
            <View accessible accessibilityLabel={claimableText(b.claimable)}>
              <Figure test="claimable-amount" value={b.claimable?.total == null ? '–' : fmtNum(Number(b.claimable.total))} />
            </View>
            {parts ? <T testID="claimable-parts" muted style={{ fontSize: 12.8 }}>{parts}</T> : null}
          </View>
          <Button kind="soft" testID="claim" label={s.baseBusy === 'claim' ? 'Claiming…' : 'Claim'} disabled={!!s.baseBusy || cached} onPress={() => a.walletAction('claim', 'baseClaim')} />
        </View>
        {said('claim') ? <T small testID="claim-result" accessibilityLiveRegion="polite" style={{ marginTop: 10 }}>{s.baseResult || s.baseError}</T> : null}
      </Tile>
    </>
  );
}

function Activity({ s }) {
  const c = useColors();
  const feed = healthNow(s).feed;
  return (
    <Fold kind="tile" summary="Activity" testID="activity">
      {feed.map((f, i) => (
        <View key={`${f.at}:${f.text}`} testID="feed-item" style={{ flexDirection: 'row', gap: 10, alignItems: 'center', paddingVertical: 8, borderTopWidth: i ? 1 : 0, borderTopColor: c.line }}>
          <Mark s={f.level} />
          <T style={{ flex: 1, fontSize: 13.6, lineHeight: 20 }}>{f.text}</T>
          <T muted num style={{ fontSize: 12.5 }}>{fmtAgo(s.now - f.at)}</T>
        </View>
      ))}
      {feed.length ? null : <T muted small>Nothing yet.</T>}
    </Fold>
  );
}

export default function Home({ a }) {
  const s = useAppState();
  const faded = cachedNow(s) ? { opacity: 0.6 } : null;
  return (
    <View testID="home">
      <Hero a={a} s={s} />
      <View style={faded}>
        <ActionCard a={a} s={s} />
        <Days a={a} s={s} />
        <Chips a={a} s={s} />
        <Money a={a} s={s} />
        <HowCard />
        <Activity s={s} />
      </View>
    </View>
  );
}
