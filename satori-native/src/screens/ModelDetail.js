// One model, top to bottom as the neuron works (the site's ui/models.js drill): In, the Model, Out, each output with its
// chart and where it goes. The model is parts/models.js's box.detail: state.modelRev says it changed.
import { useMemo, useRef } from 'react';
import { Linking, View } from 'react-native';
import { ForecastChart, TwoLines } from '../parts/draw.js';
import { chartOf, drillView, numText, retrainView } from '../parts/drill.js';
import { fmtWhen } from '../parts/format.js';
import { Badge, Button, Fold, Segmented, Tile } from '../parts/kit.js';
import { box } from '../parts/models.js';
import { Fact, Facts, Mark } from '../parts/parts.js';
import { state, useAppState } from '../parts/state.js';
import { useColors } from '../parts/style.js';
import { Heading, T } from '../parts/text.js';
import { MarkPill } from './ModelMark.js';

const CHART_H = 160;

/** Retrain in the header: the open model's runner status (box.retrains), or why it could not start. */
function retrainOf(d, error) {
  const uuid = d.source === 'central' ? d.id.slice('central:'.length) : null;
  const view = retrainView(d, uuid ? box.retrains[uuid] : null);
  return error ? { ...view, line: error, tone: 'bad' } : view;
}

function Header({ d, v, a }) {
  const s = useAppState();
  const c = useColors();
  const r = retrainOf(d, s.retrainError);
  const tone = r.tone === 'bad' ? c.bad : r.tone === 'ok' ? c.ok : c.text;
  return (
    <View style={{ marginBottom: 12 }}>
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
        <View style={{ flex: 1 }}>
          <Heading testID="model-title" style={{ fontSize: 26, lineHeight: 33, marginBottom: 2 }}>{v.title}</Heading>
          <T testID="model-kind-label" bold style={{ fontSize: 15.2 }}>{v.kindLabel}</T>
          <T muted small>{v.sub}</T>
        </View>
        <View style={{ alignItems: 'flex-end', gap: 8 }}>
          <MarkPill testID="model-quality" big mark={v.quality.mark} label={`vs no change: ${v.quality.text}`}>{v.quality.short}</MarkPill>
          {r.button ? <Button kind={r.button.primary ? 'primary' : ''} label={r.button.label} onPress={() => a.retrainModel(r.button.action)} /> : null}
        </View>
      </View>
      {r.line ? (
        <View testID="model-retrain-line" accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 }}>
          {r.tone === 'working' ? <Mark tone="working" /> : null}
          <T num color={tone} style={{ flex: 1, fontSize: 14.7 }}>{r.line}</T>
        </View>
      ) : null}
      {r.note ? <T testID="model-retrain-note" muted small>{r.note}</T> : null}
    </View>
  );
}

const Stage = ({ title, aside, children, testID }) => (
  <Tile testID={testID} style={{ gap: 10, marginBottom: 0 }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 12, rowGap: 6 }}>
      <T accent bold style={{ fontSize: 12, letterSpacing: 0.96, textTransform: 'uppercase' }}>{title}</T>
      {aside}
    </View>
    {children}
  </Tile>
);

/** The line down from one stage to the next. */
function Flow() {
  const c = useColors();
  return (
    <View importantForAccessibility="no-hide-descendants" style={{ alignItems: 'center' }}>
      <View style={{ width: 2, height: 20, backgroundColor: c.line }} />
      <View style={{ borderLeftWidth: 6, borderRightWidth: 6, borderTopWidth: 6, borderLeftColor: 'transparent', borderRightColor: 'transparent', borderTopColor: c.line }} />
    </View>
  );
}

/** An input, its name and its share of the forecast. */
function Input({ x }) {
  const c = useColors();
  return (
    <View testID="model-input" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <T numberOfLines={1} style={{ width: 120, fontSize: 14.1 }}>{x.name}{x.own ? <T muted small> (itself)</T> : null}</T>
      <View style={{ flex: 1, height: 12, backgroundColor: c.accentSoft }}>
        <View style={{ width: `${x.share ? Math.max(x.share * 100, 0.5) : 0}%`, height: 12, backgroundColor: c.accent, borderTopRightRadius: 6, borderBottomRightRadius: 6 }} />
      </View>
      <T bold num style={{ width: 46, textAlign: 'right', fontSize: 14.1 }}>{x.pct}</T>
    </View>
  );
}

/** The chart at the block's width, and under it the point under the finger, else the forecast's end. */
function Chart({ output, view, i }) {
  const s = useAppState();
  const w = s.modelWidth;
  const chart = useMemo(() => chartOf(output, { w: Math.max(240, w), h: CHART_H }), [output, w]);
  const hot = s.modelHover?.out === i ? chart.hover[s.modelHover.i] : null;
  const end = chart.points.at(-1);
  const readout = hot ? `${hot.ahead ? 'Forecast for ' : ''}${fmtWhen(hot.ts)} · ${numText(hot.value)}`
    : end ? `Forecast for ${fmtWhen(end.ts)} · ${numText(end.value)}` : view.latestWhen ? `Latest ${view.latestWhen}` : '';
  const under = ({ nativeEvent }) => {
    if (!chart.hover.length) return;
    const x = nativeEvent.locationX;
    let best = 0;
    chart.hover.forEach((p, k) => { if (Math.abs(p.x - x) < Math.abs(chart.hover[best].x - x)) best = k; });
    state.modelHover = { out: i, i: best };
  };
  const away = () => void (state.modelHover = null);
  // Once the finger goes sideways the scrub is the chart's: else the page's scroll takes it at the first drift up or
  // down. Up or down from the start still scrolls (the site's touch-action: pan-y).
  const from = useRef({ x: 0, y: 0 });
  const across = {
    onStartShouldSetResponderCapture: ({ nativeEvent: e }) => {
      from.current = { x: e.pageX, y: e.pageY };
      return false;
    },
    onMoveShouldSetResponderCapture: ({ nativeEvent: e }) => {
      const x = Math.abs(e.pageX - from.current.x);
      return x > 4 && x > Math.abs(e.pageY - from.current.y);
    },
    onResponderGrant: (e) => {
      under(e);
      return true;
    },
    onResponderTerminationRequest: () => false,
    onResponderMove: under,
    onResponderRelease: away,
    onResponderTerminate: away,
  };
  return (
    <View>
      <View testID="model-chart-across" collapsable={false} {...across}>
        <ForecastChart testID="model-chart" chart={chart} hot={hot}
          label={`${view.name}: recent history and the forecast. Latest ${view.latest}; ${view.forecast}.`}
          onLayout={(e) => {
            const wide = Math.round(e.nativeEvent.layout.width);
            if (wide > 0 && Math.abs(wide - state.modelWidth) > 4) state.modelWidth = wide;
          }}
          onStartShouldSetResponder={() => true} onResponderTerminationRequest={() => true}
          onResponderGrant={under} onResponderMove={under} onResponderRelease={away} onResponderTerminate={away} />
      </View>
      <T testID="model-readout" muted small num style={{ marginTop: 2 }}>{readout}</T>
    </View>
  );
}

/** How it did: what it forecast for each of the last outcomes and what came. */
function Outcomes({ view, pairs }) {
  const c = useColors();
  return (
    <View testID="model-outcomes" style={{ marginTop: 10, gap: 6 }}>
      <T bold small>How it did</T>
      {view.actual ? (
        <>
          <TwoLines first={pairs.map((x) => x.actual)} second={pairs.map((x) => x.predicted)} height={96}
            label={`The last ${view.n} outcomes and what this model forecast for each, from ${view.bottom} to ${view.top}`} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 4 }}>
            <T small color={c.text}>Actual</T>
            <T small color={c.accent}>Predicted</T>
            <T small muted>{view.caption}</T>
          </View>
        </>
      ) : <T testID="model-outcomes-note" muted small>{view.note}</T>}
    </View>
  );
}

function Destination({ d }) {
  return (
    <View testID="model-destination" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 4, minHeight: 30 }}>
      <Badge>{d.label}</Badge>
      {d.href ? <Button kind="link" role="link" label={d.text} onPress={() => Linking.openURL(d.href)} style={{ flexShrink: 1 }} />
        : <T style={{ flexShrink: 1, fontSize: 14.1 }}>{d.text}</T>}
    </View>
  );
}

function Output({ output, view, i }) {
  const c = useColors();
  return (
    <View testID="model-output" style={i ? { borderTopWidth: 1, borderColor: c.line, paddingTop: 14 } : null}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 10 }}>
        <T bold>{view.name}</T>
        {view.as ? <T muted small>{`published as ${view.as}`}</T> : null}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', columnGap: 16, marginTop: 4, marginBottom: 8 }}>
        <T num>Latest <T bold>{view.latest}</T>{view.latestWhen ? <T muted small>{` · ${view.latestWhen}`}</T> : null}</T>
        <T testID="model-output-forecast" num>{view.forecast}<T muted>{view.arrow ? ` ${view.arrow}` : ''}</T></T>
      </View>
      <Chart output={output} view={view} i={i} />
      {view.outcomes ? <Outcomes view={view.outcomes} pairs={output.outcomes ?? []} /> : null}
      <View style={{ marginTop: 6, gap: 2 }}>
        {view.destinations.map((d, k) => <Destination key={k} d={d} />)}
      </View>
    </View>
  );
}

function Stages({ d, v, a }) {
  return (
    <View>
      <Header d={d} v={v} a={a} />
      <Stage testID="model-in" title="In" aside={v.note ? <T muted small>{v.note}</T> : null}>
        {v.choose ? <Segmented style={{ margin: 0, marginTop: 0, marginBottom: 0 }} value={v.output} onChange={(k) => void (state.modelOutput = k)}
          options={v.choose.map((label, value) => ({ label, value }))} /> : null}
        {v.inputs.map((x) => <Input key={x.stream} x={x} />)}
      </Stage>
      <Flow />
      <Stage testID="model-model" title="Model" aside={<Badge kind={v.kind === 'bvar' ? 'chip' : 'chipOff'}>{v.kind}</Badge>}>
        <View style={{ gap: 3 }}>
          {v.model.lines.map((line) => <T key={line} testID="model-line" style={{ fontSize: 14.7 }}>{line}</T>)}
        </View>
        {v.model.details.length ? (
          <Fold key={d.id} summary="Details">
            <Facts style={{ marginTop: 4 }}>
              {v.model.details.map(([k, x]) => <Fact key={k} label={k}>{x}</Fact>)}
            </Facts>
          </Fold>
        ) : null}
      </Stage>
      <Flow />
      <Stage testID="model-out" title="Out">
        {v.outputs.map((view, i) => <Output key={`${d.id}:${view.key}`} output={d.outputs[i]} view={view} i={i} />)}
      </Stage>
    </View>
  );
}

export function ModelDetail({ a }) {
  const s = useAppState();
  const d = box.detail;
  const { modelRev, modelOutput, base: { explorer } } = s;
  const now = Math.floor(s.now / 60) * 60;
  // modelRev: the logic may write into the same model
  const v = useMemo(() => (d ? drillView(d, { now, explorer, output: modelOutput }) : null), [d, modelRev, now, explorer, modelOutput]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <View testID="model-detail">
      <Button kind="link" label="← Models" onPress={() => a.closeModel()} style={{ alignSelf: 'flex-start' }} />
      {!v && !s.modelError ? <T muted>Opening the model…</T> : null}
      {s.modelError ? <T testID="model-error" error accessibilityRole="alert">{s.modelError}</T> : null}
      {v ? <Stages d={d} v={v} a={a} /> : null}
    </View>
  );
}
