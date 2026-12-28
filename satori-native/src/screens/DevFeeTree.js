// The Dev Fee page's picture of the splitters (the site's ui/devfeetree.js): the lines drawn, the boxes, dots and words
// over them where parts/devfeetree.js puts them. Wider than the card, it scrolls sideways.
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { treeLayout } from '../parts/devfeetree.js';
import { Curves } from '../parts/draw.js';
import { Card } from '../parts/kit.js';
import { useColors } from '../parts/style.js';
import { P, T } from '../parts/text.js';

const DOT = 82; // a payee's words
const WIDE = 120; // room to centre a word on its line

const tiny = { fontSize: 10.5, lineHeight: 14.2 };

function Item({ n, width }) {
  const c = useColors();
  const x = (n.x * width) / 100;
  if (n.kind === 'box') {
    const w = Math.min((n.w * width) / 100 - 8, 230);
    return (
      <View testID="devfee-tree-box" style={{ position: 'absolute', left: x - w / 2, top: n.y, width: w, paddingVertical: 5, paddingHorizontal: 4, gap: 1,
        alignItems: 'center', borderWidth: 1.5, borderRadius: 10, borderColor: n.mine ? c.ok : c.accent, backgroundColor: n.mine ? c.okSoft : c.accentSoft }}>
        <T bold numberOfLines={1} style={{ fontSize: 11, lineHeight: 15 }}>{n.title}</T>
        {n.lines.map((l) => (
          <T key={l.text} center numberOfLines={1} muted={l.muted} color={l.me ? c.ok : undefined} bold={l.me} style={tiny}>{l.text}</T>
        ))}
      </View>
    );
  }
  if (n.kind === 'dot') {
    return (
      <View testID="devfee-tree-member" style={{ position: 'absolute', left: x - DOT / 2, top: n.y, width: DOT, alignItems: 'center' }}>
        <View style={{ width: 14, height: 14, borderRadius: 7, marginBottom: 3, backgroundColor: n.me ? c.ok : c.btnLine,
          boxShadow: n.me ? `0 0 0 4px ${c.okSoft}` : undefined }} />
        <T numberOfLines={1} bold={n.me} color={n.me ? c.ok : undefined} style={tiny}>{n.name}</T>
        <T muted num numberOfLines={1} style={tiny}>{n.amount}</T>
      </View>
    );
  }
  const word = n.kind === 'word';
  return (
    <View style={{ position: 'absolute', left: x - WIDE / 2, top: n.y - 8, width: WIDE, alignItems: 'center' }}>
      <T testID={`devfee-tree-${n.kind}`} bold color={word ? c.ok : undefined}
        style={{ fontSize: 11, lineHeight: 12, paddingVertical: 2, paddingHorizontal: 4, borderRadius: 6, overflow: 'hidden', backgroundColor: word ? c.okSoft : c.card }}>
        {n.text}
      </T>
    </View>
  );
}

export function DevFeeTree({ tree }) {
  const c = useColors();
  const [room, setRoom] = useState(0);
  const L = treeLayout(tree);
  if (!L) return null;
  const width = Math.max(room, L.minWidth);
  return (
    <Card title="How it splits" testID="devfee-tree">
      <P muted small>Each splitter&apos;s share on its line; under each address, the SATORI it has not claimed yet. You are in green.</P>
      <View testID="devfee-tree-picture" onLayout={(e) => setRoom(e.nativeEvent.layout.width)} style={{ marginTop: 12 }}>
        <ScrollView horizontal>
          <View style={{ width, height: L.height }}>
            <Curves testID="devfee-line" d={L.plain} width={width} color={c.btnLine} thick={1.5} />
            <Curves testID="devfee-line-mine" d={L.mine} width={width} color={c.ok} thick={2.5} />
            {L.items.map((n) => <Item key={`${n.id}:${n.kind}`} n={n} width={width} />)}
          </View>
        </ScrollView>
      </View>
      {L.legend.length ? (
        <View testID="devfee-tree-legend" style={{ marginTop: 10, gap: 8 }}>
          {L.legend.map((l) => (
            <T key={l.text} small>
              <T small bold color={c.ok} style={{ backgroundColor: c.okSoft }}>{` ${l.word} `}</T>
              {` ${l.text}`}
            </T>
          ))}
        </View>
      ) : null}
    </Card>
  );
}
