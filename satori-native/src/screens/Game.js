// The Game (the site's ui/game.js): the Satori contract played by hand. One stream at a time, filling the screen: its
// name with a star, its latest value, its line, and two big buttons, down and up. A swipe left skips, right goes back;
// every move slides, the screen following the finger. Then the submit screen, and Sent. While the app plays on its own
// the game is greyed out under the switch to play by hand. The flow is parts/gameflow.js, the swipe parts/swipe.js.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Animated, Dimensions, Easing, LayoutAnimation, Linking, Pressable, ScrollView, View } from 'react-native';
import { SATORI_DAILY_URL } from '../chain/config.js';
import { DOWN, UP } from '../chain/index.js';
import { NO_SIGNER } from '../neuron/base.js';
import { cannotStake, cannotStakeText, canSign, gameNeeds, SENDS_NONE } from '../parts/contractflow.js';
import { CHART_PAD, Icon, LineChart } from '../parts/draw.js';
import { figure } from '../parts/format.js';
import { againText, latestText, linePoints, nothingText, opensAgain, pointAt, shownHistory, shownPlay, stepOf, submitEarly } from '../parts/gameflow.js';
import { Actions, Button, Card } from '../parts/kit.js';
import { useReducedMotion } from '../parts/motion.js';
import { state, useAppState } from '../parts/state.js';
import { GUTTER, useColors } from '../parts/style.js';
import { chartFlick, swipeProps, trailed } from '../parts/swipe.js';
import { Heading, P, T } from '../parts/text.js';

const SLIDE_MS = 300;

/** Which of the game's screens is up. */
function viewOf(g) {
  if (g.error) return 'error';
  if (!g.loaded) return 'loading';
  if (g.sent && !(g.sent.again && g.rest)) return 'sent';
  if (!g.queue.length) return 'nothing';
  return g.screen === 'submit' ? 'submit' : 'play';
}

/** Played today, its Sent screen dismissed: the streams to look at, no buttons. */
const restingIn = (g) => !!(g.rest && g.sent?.again);

/** Where a move leads (dir 1: on, -1: back), or null. Played today, there is no submit screen to go to. */
function leadsTo(g, dir) {
  const t = stepOf({ screen: g.screen, index: g.index, length: g.queue.length, split: g.split }, dir);
  return restingIn(g) && t?.screen === 'submit' ? null : t;
}

/** SUBMIT is offered where the app can send the calls: from the alias when the wallet is staked with it, else the wallet's to sign. */
const sends = (b) => b.wallet.staked === 'alias' || canSign(b);

/** What the play screen shows, as plain values: the one sliding off is drawn from these. */
function playData(s) {
  const g = s.game;
  const stream = g.queue[g.index] ?? null;
  const claimable = Number(s.base.claimable?.total ?? 0);
  // the claim done; a new amount after it (the next rewards, or a part that failed) can be claimed again
  const claimed = s.baseDid === 'claim' && !!s.baseResult && !s.baseError && [0, g.claimAmount].includes(claimable);
  return {
    need: gameNeeds(s.base),
    sends: sends(s.base),
    claim: claimable > 0 || (claimed && g.claimAmount > 0) ? { amount: claimable, claimed, busy: s.baseBusy } : null,
    claimError: s.baseDid === 'claim' ? s.baseError : '',
    balance: figure(s.base.wallet.satori),
    stream,
    starred: !!stream && g.favorites.includes(stream.streamId),
    scrub: stream && s.gameScrub?.streamId === stream.streamId ? s.gameScrub : null,
    picked: stream ? g.picks[stream.streamId] : undefined,
    resting: restingIn(g),
    early: submitEarly({ index: g.index, favorites: g.favs, picks: Object.keys(g.picks).length, split: g.split }),
  };
}

function submitData(s) {
  const g = s.game;
  return {
    calls: g.queue.filter((x) => g.picks[x.streamId]).map((x) => ({ streamId: x.streamId, name: x.name, direction: g.picks[x.streamId] })),
    error: g.sendError,
    sending: g.sending,
    sends: sends(s.base),
    why: s.base.signer === false ? NO_SIGNER : '',
  };
}

// a call in the list: its arrow, as on the buttons, the way it was pressed
function Calls({ calls, testID }) {
  const c = useColors();
  return (
    <View testID={testID} style={{ gap: 8, alignSelf: 'stretch' }}>
      {calls.map((x) => (
        <View key={x.streamId} style={{
          flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 10, paddingHorizontal: 14,
          borderWidth: 1, borderColor: c.line, borderRadius: 14, backgroundColor: c.card,
        }}>
          <T bold style={{ flexShrink: 1, fontSize: 16.8 }}>{x.name}</T>
          <View accessible accessibilityRole="image" accessibilityLabel={x.direction === UP ? 'up' : 'down'}>
            <Icon name={x.direction === UP ? 'rise' : 'fall'} size={30} color={x.direction === UP ? '#1f8a4c' : '#c0362e'} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** A button the shape of a card, or SUBMIT's bar. */
function Big({ testID, label, name, tone, soft, pressed, disabled, onPress, style, children }) {
  const c = useColors();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={name} disabled={!!disabled} onPress={onPress}
      accessibilityState={{ disabled: !!disabled, selected: pressed }}
      style={({ pressed: held }) => [{
        borderRadius: 10, borderWidth: 1, borderColor: tone, backgroundColor: soft, alignItems: 'center', justifyContent: 'center', minHeight: 44,
        opacity: disabled ? 0.6 : held ? 0.85 : 1,
      }, pressed && { outlineWidth: 3, outlineColor: c.text, outlineOffset: 3 }, style]}>
      {children ?? <T color={tone} style={{ fontSize: 21.6, lineHeight: 28, fontWeight: '800', letterSpacing: 3 }}>{label}</T>}
    </Pressable>
  );
}

/** The wallet on top: what SUBMIT lacks, and what can be claimed, with CLAIM, while there is some. */
function Wallet({ d, on }) {
  const c = useColors();
  const claim = d.claim;
  return (
    <View style={{ gap: 10, marginBottom: 6 }}>
      {d.need ? <T testID="game-need" muted small>{d.need}</T> : null}
      {claim ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <T testID="game-claimable" num bold style={{ flex: 1, fontSize: 25.6, lineHeight: 34 }}>{figure(claim.amount)}</T>
          <Big testID="game-claim" name={claim.claimed ? 'Claimed' : 'Claim'} tone={c.ok} soft={c.okSoft} style={{ flex: 1, aspectRatio: 85.6 / 54 }}
            label={claim.claimed ? 'CLAIMED' : claim.busy === 'claim' ? 'CLAIMING…' : 'CLAIM'} disabled={claim.claimed || !!claim.busy} onPress={on?.claim} />
        </View>
      ) : null}
      {d.claimError ? <T testID="game-claim-error" error small accessibilityRole="alert">{d.claimError}</T> : null}
    </View>
  );
}

/** The stream: the balance and the streak, the star, the name, the latest value and the line. */
function Stream({ d, on }) {
  const c = useColors();
  const s = d.stream;
  if (!s) return null;
  const k = s.streak; // { streak, bar }: at or above the bar, the streak earns on the S-curve's top
  const above = !!k && k.streak >= k.bar;
  const streakColor = above ? c.ok : c.streakShort;
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 6 }}>
        <View testID="game-balance" style={{ flex: 1, flexDirection: 'row', justifyContent: 'space-between', gap: 8, paddingVertical: 6, paddingHorizontal: 12, backgroundColor: c.card, borderWidth: 1, borderColor: c.line, borderRadius: 10 }}>
          <T muted num style={{ fontSize: 16.8 }}>Balance:</T>
          <T bold num numberOfLines={1} style={{ fontSize: 16.8, fontWeight: '800' }}>{d.balance}</T>
        </View>
        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          {k ? (
            <>
              <View testID="game-streak-dots" importantForAccessibility="no-hide-descendants" style={{ flex: 1, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', height: 12 }}>
                {Array.from({ length: k.streak }, (_, i) => <View key={i} style={{ flex: 1, maxWidth: 12, aspectRatio: 1, borderRadius: 6, backgroundColor: streakColor, transform: [{ scale: 0.7 }] }} />)}
              </View>
              <T muted>Streak</T>
              <T testID="game-streak" num accessibilityLabel={`Streak ${k.streak}`} color={streakColor} style={{ fontSize: 18.4, fontWeight: '800' }}>{String(k.streak)}</T>
            </>
          ) : null}
        </View>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <Pressable testID="game-star" accessibilityRole="button" accessibilityLabel={d.starred ? 'Unstar' : 'Star'} accessibilityState={{ selected: d.starred }}
          onPress={on && (() => on.star(s.streamId))} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', marginLeft: -9 }}>
          <Icon name={d.starred ? 'star' : 'unstar'} size={28} color={d.starred ? '#f5c518' : c.muted} />
        </Pressable>
        <T testID="game-name" bold numberOfLines={1} style={{ flexShrink: 1, fontSize: 19.2 }}>{s.name}</T>
        <T testID="game-latest" muted num numberOfLines={1} style={{ marginLeft: 'auto', paddingLeft: 8 }}>{latestText(s, d.scrub ? d.scrub.i : null)}</T>
      </View>
      <LineChart testID="game-chart" style={{ flex: 1, minHeight: 80 }} points={linePoints(shownHistory(s))} mark={d.scrub} {...on?.chart(s)} />
    </View>
  );
}

function Play({ d, on, streamShift, leaving }) {
  const c = useColors();
  const still = d.resting;
  return (
    <View style={{ flex: 1 }}>
      <Wallet d={d} on={on} />
      <View style={{ flex: 1 }}>
        <Animated.View style={{ flex: 1, transform: [{ translateX: streamShift ?? 0 }] }}>
          <Stream key={d.stream?.streamId} d={d} on={on} />
        </Animated.View>
        {leaving}
      </View>
      <View>
        <View pointerEvents={still ? 'none' : 'auto'} importantForAccessibility={still ? 'no-hide-descendants' : 'auto'}
          style={{ flexDirection: 'row', gap: 12, opacity: still ? 0 : 1 }}>
          {[[DOWN, 'game-down', 'Down', 'fall', c.bad, c.badSoft], [UP, 'game-up', 'Up', 'rise', c.ok, c.okSoft]].map(([dir, id, name, icon, tone, soft]) => (
            <Big key={id} testID={id} name={name} tone={tone} soft={soft} pressed={d.picked === dir} onPress={on && (() => on.pick(dir))} style={{ flex: 1, aspectRatio: 85.6 / 54 }}>
              <Icon name={icon} size={83} color={tone} />
            </Big>
          ))}
        </View>
        {still ? (
          <View style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 }}>
            <T muted center style={{ fontSize: 15.2 }}>Come back tomorrow to see how your predictions were scored.</T>
          </View>
        ) : null}
      </View>
      {d.early && !d.resting && d.sends ? (
        <Big testID="game-submit" name="Submit" label="SUBMIT" tone={c.gameBlue} soft={c.gameBlueSoft} onPress={on?.submitNow} style={{ height: 56, marginTop: 12, marginBottom: 8 }} />
      ) : null}
    </View>
  );
}

/** Satori Daily on top, the calls about to be sent (scrolling when long), SUBMIT at the bottom. */
function Submit({ d, on }) {
  const c = useColors();
  return (
    <View style={{ flex: 1, gap: 12, paddingBottom: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 4 }}>
        <T muted style={{ flex: 1, fontSize: 13.6, lineHeight: 20 }}>For a more detailed experience of the Satori daily prediction game, use the full-featured game:</T>
        <Button testID="game-daily" role="link" onPress={on?.daily} style={{ minHeight: 48 }}>
          <T>Satori Daily</T>
          <Icon name="newtab" size={18} />
        </Button>
      </View>
      <ScrollView nestedScrollEnabled style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}>
        {d.calls.length ? <Calls testID="game-calls" calls={d.calls} /> : <T muted center>No predictions yet. Swipe back to make some.</T>}
      </ScrollView>
      {d.error ? <T testID="game-send-error" error small accessibilityRole="alert">{d.error}</T> : null}
      {d.calls.length && d.sends ? (
        <Big testID="game-send" name="Submit" label={d.sending ? 'SENDING…' : 'SUBMIT'} tone={c.gameBlue} soft={c.gameBlueSoft} disabled={d.sending} onPress={on?.send} style={{ height: 56 }} />
      ) : null}
      {d.calls.length && !d.sends && d.why ? <T testID="game-cannot" muted center>{d.why}</T> : null}
    </View>
  );
}

function Sent({ a, s }) {
  const g = s.game;
  const one = g.sent.count === 1;
  const calls = shownPlay(g.sent, g.streams)?.calls ?? [];
  return (
    <View testID="game-sent" style={{ flex: 1, alignItems: 'center', paddingTop: 24, paddingBottom: 16 }}>
      <View style={{ alignItems: 'center', gap: 12 }}>
        <Heading center style={{ marginBottom: 0 }}>{`${g.sent.count ?? 0} Prediction${one ? '' : 's'} submitted`}</Heading>
        <T muted small center>{one ? 'It will be scored in 24 hours.' : 'They will be scored in 24 hours.'}</T>
        <T testID="game-again-in" muted small center>{againText(opensAgain(g.sent), s.now)}</T>
      </View>
      {calls.length ? (
        <ScrollView nestedScrollEnabled style={{ alignSelf: 'stretch', flexGrow: 0, flexShrink: 1, marginTop: 56 }}>
          <Calls testID="game-sent-calls" calls={calls} />
        </ScrollView>
      ) : null}
      <Button testID="game-dismiss" label="Dismiss" onPress={() => a.gameRest()} style={{ marginTop: 56 }} />
    </View>
  );
}

/** While the app plays on its own: the way to play by hand, over the greyed game. */
function Switch({ a, base }) {
  const none = cannotStake(base);
  return (
    <View testID="play-switch" style={{ position: 'absolute', top: '18%', left: 0, right: 0, paddingHorizontal: 16, alignItems: 'center' }}>
      <Card style={{ width: '100%', maxWidth: 420, elevation: 8 }}>
        <Heading>{none ? "The app can't play for you yet" : 'The app plays for you'}</Heading>
        <P muted>{none ? `${cannotStakeText(base)} ${SENDS_NONE}`
          : 'Each day it sends predictions to the Satori contract. Would you like to turn off automatic predictions and play the game yourself?'}</P>
        <Actions>
          <Button kind="primary" testID="play-manual" label="Play by hand" onPress={() => a.setPlay('manual')} />
          <Button testID="play-keep" label="Keep automatic" onPress={() => a.go('home')} />
        </Actions>
      </Card>
    </View>
  );
}

/**
 * The finger's moves and their slides: the whole screen when it changes (play ↔ submit), else the stream alone.
 * `change` makes the move; the screen left is drawn once more, from the values it had, while it slides off.
 */
function useMoves(a, width) {
  const reduced = useReducedMotion();
  const [streamShift] = useState(() => new Animated.Value(0));
  const [wholeShift] = useState(() => new Animated.Value(0));
  const [goneShift] = useState(() => new Animated.Value(0));
  const [leaving, setLeaving] = useState(null);
  const sliding = useRef(false);
  const finger = useRef({ left: 0, width: 0, x: 0, y: 0, trail: [] }); // on the chart
  const latest = useRef(null);

  useLayoutEffect(() => {
    if (!leaving) return undefined;
    const { dir, from, whole } = leaving;
    const incoming = whole ? wholeShift : streamShift;
    (whole ? streamShift : wholeShift).setValue(0);
    goneShift.setValue(from);
    incoming.setValue(dir * width.current + from);
    const opts = { duration: SLIDE_MS, easing: Easing.bezier(0.3, 0, 0.2, 1), useNativeDriver: true };
    const run = Animated.parallel([
      Animated.timing(goneShift, { ...opts, toValue: -dir * width.current }),
      Animated.timing(incoming, { ...opts, toValue: 0 }),
    ]);
    run.start();
    const timer = setTimeout(() => {
      sliding.current = false; // whatever happens to the animation, the next move is never blocked
      setLeaving(null);
    }, SLIDE_MS);
    return () => {
      clearTimeout(timer);
      run.stop();
    };
  }, [leaving, width, goneShift, streamShift, wholeShift]);

  const move = (dir, change, from = 0, to = leadsTo(state.game, dir)) => {
    const g = state.game;
    if (!to) return;
    if (sliding.current || reduced) {
      streamShift.setValue(0);
      wholeShift.setValue(0);
    } else {
      sliding.current = true;
      setLeaving({ dir, from, whole: to.screen !== g.screen, screen: g.screen, data: g.screen === 'submit' ? submitData(state) : playData(state) });
    }
    change();
  };
  const next = (from) => move(1, a.gameNext, from);
  const back = (from) => move(-1, a.gameBack, from);

  /** A finger on the chart reads the point under it; flicked across, it moves on or back. */
  const chart = (stream) => {
    const scrub = (e) => {
      const f = finger.current;
      f.trail = trailed(f.trail, e.nativeEvent.pageX, e.nativeEvent.timestamp);
      const p = pointAt(shownHistory(stream), f.width > 0 ? (e.nativeEvent.pageX - f.left) / f.width : 1);
      state.gameScrub = p ? { streamId: stream.streamId, ...p } : null;
    };
    return {
      onWidth: (w) => void (finger.current.width = w),
      onStartShouldSetResponder: () => true,
      onResponderTerminationRequest: () => false,
      onResponderGrant: (e) => {
        const { pageX, pageY, locationX } = e.nativeEvent;
        Object.assign(finger.current, { left: pageX - locationX + CHART_PAD.x, x: pageX, y: pageY, trail: [] });
        scrub(e);
        return true; // the page does not scroll under it
      },
      onResponderMove: scrub,
      onResponderRelease: (e) => {
        scrub(e);
        state.gameScrub = null;
        const f = finger.current;
        const dir = sliding.current ? 0 : chartFlick(e.nativeEvent.pageX - f.x, e.nativeEvent.pageY - f.y, f.trail);
        if (dir > 0) next();
        else if (dir < 0) back();
      },
      onResponderTerminate: () => void (state.gameScrub = null),
    };
  };

  // the swipe keeps its finger from one drawing to the next, and asks what holds now
  useLayoutEffect(() => {
    latest.current = {
      busy: () => sliding.current,
      can: (dir) => !!leadsTo(state.game, dir),
      drag: (dx) => {
        const t = leadsTo(state.game, dx < 0 ? 1 : -1);
        const whole = state.game.screen === 'submit' || (!!t && t.screen !== state.game.screen);
        (whole ? wholeShift : streamShift).setValue(dx);
        (whole ? streamShift : wholeShift).setValue(0); // turned back the other way: the other thing moves
      },
      go: (dir, from) => (dir > 0 ? next(from) : back(from)),
      settle: () => {
        for (const shift of [streamShift, wholeShift]) {
          Animated.timing(shift, { toValue: 0, duration: 200, easing: Easing.out(Easing.ease), useNativeDriver: true }).start();
        }
      },
    };
  });
  const [swipe] = useState(() => swipeProps(Object.fromEntries(['busy', 'can', 'drag', 'go', 'settle'].map((k) => [k, (...x) => latest.current[k](...x)]))));

  return {
    swipe, leaving, streamShift, wholeShift, goneShift,
    on: {
      star: (id) => a.gameStar(id),
      claim: () => a.gameClaim(),
      pick: (dir) => move(1, () => a.gamePick(dir)),
      submitNow: () => move(1, a.gameSubmitNow, 0, { screen: 'submit' }),
      send: () => a.gameSend(),
      daily: () => void Linking.openURL(SATORI_DAILY_URL),
      chart,
    },
  };
}

const FILL = { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 };

/** The screen that was left, sliding off: not to be touched or read. */
const Leaving = ({ shift, style, children }) => (
  <Animated.View testID="game-leaving" pointerEvents="none" importantForAccessibility="no-hide-descendants"
    style={[FILL, style, { transform: [{ translateX: shift }] }]}>{children}</Animated.View>
);

const Message = ({ children, testID }) => (
  <View testID={testID} style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>{children}</View>
);

export default function Game({ a }) {
  const s = useAppState();
  const g = s.game;
  const view = viewOf(g);
  const manual = s.base.play === 'manual';
  const [shade] = useState(() => new Animated.Value(manual ? 1 : 0.4)); // greyed while it is not yours to play
  useEffect(() => {
    const run = Animated.timing(shade, { toValue: manual ? 1 : 0.4, duration: 300, easing: Easing.out(Easing.ease), useNativeDriver: true });
    run.start();
    return () => run.stop();
  }, [manual, shade]);
  const reduced = useReducedMotion();
  const width = useRef(Dimensions.get('window').width);
  const m = useMoves(a, width);
  const play = view === 'play' ? playData(s) : null;
  const early = !!play?.early;
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) first.current = false;
    else if (!reduced) LayoutAnimation.configureNext(LayoutAnimation.create(SLIDE_MS, 'easeInEaseOut', 'opacity'));
  }, [early, reduced]);

  const left = m.leaving;
  const gone = left && (left.screen === 'submit' ? <Submit d={left.data} /> : left.whole ? <Play d={left.data} /> : <Stream d={left.data} />);
  return (
    <View testID="game-tab" style={{ flex: 1, minHeight: 380 }}>
      <Animated.View testID="game-board" pointerEvents={manual ? 'auto' : 'none'} importantForAccessibility={manual ? 'auto' : 'no-hide-descendants'}
        onLayout={(e) => void (width.current = e.nativeEvent.layout.width)}
        style={[{ flex: 1, marginHorizontal: -GUTTER, paddingHorizontal: GUTTER, paddingBottom: 8, overflow: 'hidden', opacity: shade }, !manual && { filter: [{ grayscale: 1 }] }]}>
        {view === 'loading' ? <Message><T muted center>Reading the games…</T></Message> : null}
        {view === 'error' ? (
          <Message>
            <T error center>{`The chain did not answer: ${g.error}`}</T>
            <Button label="Try again" onPress={() => a.loadGame()} />
          </Message>
        ) : null}
        {view === 'nothing' ? (
          <Message testID="game-nothing">
            <T center>{nothingText(g.streams, s.base.signer)}</T>
            <Button testID="game-again" label="Check again" onPress={() => a.loadGame()} />
          </Message>
        ) : null}
        {view === 'sent' ? <Sent a={a} s={s} /> : null}
        {view === 'play' || view === 'submit' ? (
          <Animated.View testID={view === 'play' ? 'game-play' : 'game-submit-screen'} style={{ flex: 1, transform: [{ translateX: m.wholeShift }] }} {...m.swipe}>
            {view === 'play'
              ? <Play d={play} on={m.on} streamShift={m.streamShift} leaving={left && !left.whole ? <Leaving shift={m.goneShift}>{gone}</Leaving> : null} />
              : <Submit d={submitData(s)} on={m.on} />}
          </Animated.View>
        ) : null}
        {left?.whole ? <Leaving shift={m.goneShift} style={{ paddingHorizontal: GUTTER, paddingBottom: 8 }}>{gone}</Leaving> : null}
      </Animated.View>
      {s.base.play === 'auto' ? <Switch a={a} base={s.base} /> : null}
    </View>
  );
}
