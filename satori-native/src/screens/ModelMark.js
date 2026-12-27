// A model's mark against no change, in its colour (the site's [data-q]): better, the same, worse, or not scored yet.
import { View } from 'react-native';
import { useColors } from '../parts/style.js';
import { T } from '../parts/text.js';

/** → { bar, soft, ink } of 'better' | 'tie' | 'worse' | anything else (not scored). */
export const markColor = (c, mark) => ({
  better: { bar: c.ok, soft: c.okSoft, ink: c.ok },
  tie: { bar: c.idle, soft: c.idleSoft, ink: c.idle },
  worse: { bar: c.warn, soft: c.warnSoft, ink: c.warn },
}[mark] ?? { bar: c.cellOff, soft: 'transparent', ink: c.muted });

/** The mark's words as a pill, dashed while there is no score. */
export function MarkPill({ mark, children, big, testID, label }) {
  const c = useColors();
  const { soft, ink } = markColor(c, mark);
  const none = !['better', 'tie', 'worse'].includes(mark);
  return (
    <View testID={testID} accessibilityLabel={label} style={{ alignSelf: 'flex-start', backgroundColor: soft, borderRadius: 99,
      paddingHorizontal: big ? 12 : 8, paddingVertical: big ? 4 : 2, borderWidth: 1, borderStyle: none ? 'dashed' : 'solid', borderColor: none ? c.line : soft }}>
      <T num color={ink} bold={!none} style={{ fontSize: big ? 15.2 : 12.5, lineHeight: big ? 20 : 17 }}>{children}</T>
    </View>
  );
}
