// Writes the numbers of the Android app's launch animation from the iPhone's own drawing,
// platforms/ios/App/App/LaunchView.swift, which is where they are changed.
//
// Run: npm run launch:android   (outputs LaunchDrawing.kt beside the Android view)

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** LaunchDrawing.kt as `swift` (LaunchView.swift's text) has it. */
export function launchDrawing(swift) {
  // The one place in the file a pattern is found, its groups.
  const one = (pattern) => {
    const found = [...swift.matchAll(new RegExp(pattern, 'g'))];
    if (found.length !== 1) throw new Error(`LaunchView.swift: found ${found.length} times, not once: ${pattern}`);
    return found[0].slice(1);
  };
  const n = String.raw`([\d.]+)`; // a number
  const hex = String.raw`0x([0-9a-fA-F]{6})`;
  const d = (text) => (text.trim().includes('.') ? text.trim() : `${text.trim()}.0`);
  const list = (text) => text.split(',').map(d).join(', ');
  const doubles = (text) => `doubleArrayOf(${list(text)})`;
  const floats = (text) => `floatArrayOf(${text.split(',').map((t) => `${d(t)}f`).join(', ')})`;
  const argb = (rgb, alpha = '1') => `0x${Math.round(Number(alpha) * 255).toString(16).padStart(2, '0')}${rgb.toLowerCase()}.toInt()`;
  const ints = (colours) => `intArrayOf(${colours.join(', ')})`;

  const [shortest] = one(`shortest: CFTimeInterval = ${n}`);
  const [still] = one(String.raw`reduced \? ${n} : Self\.shortest`);
  const [longest] = one(`longest: CFTimeInterval = ${n}`);
  const [fade] = one(`fade: TimeInterval = ${n}`);

  const [red, green, blue] = one(String.raw`glow = UIColor\(red: (\d+) / 255, green: (\d+) / 255, blue: 1, alpha: 1\)`).concat('255');
  const glow = [red, green, blue].map((v) => Number(v).toString(16).padStart(2, '0')).join('');

  const backdrop = one(String.raw`backdrop\.colors = \[Self\.rgb\(${hex}\), Self\.rgb\(${hex}\), Self\.rgb\(${hex}\)\]`);
  const [backdropAt] = one(String.raw`backdrop\.locations = \[([^\]]+)\]`);
  const [centreX, centreY] = one(String.raw`backdrop\.startPoint = CGPoint\(x: ${n}, y: ${n}\)`);
  const [across, down] = one(String.raw`backdrop\.endPoint = CGPoint\(x: ${centreX} \+ ${n}, y: ${centreY} \+ ${n}\)`);

  const [least, share, most] = one(
    String.raw`let m = min\(max\(${n}, min\(size\.width, size\.height\) \* ${n}\), ${n}\)`,
  );
  const [markY] = one(String.raw`mark\.position = CGPoint\(x: size\.width / 2, y: size\.height \* ${n}\)`);

  const [lightSize] = one(String.raw`nimbus\.bounds = CGRect\(x: 0, y: 0, width: m \* ${n},`);
  const [lightY] = one(String.raw`nimbus\.position = CGPoint\(x: m / 2, y: m \* ${n}\)`);
  const faded = String.raw`Self\.glow\.withAlphaComponent\(${n}\)\.cgColor`;
  const [lightCore, a1, a2, a3] = one(
    String.raw`nimbus\.colors = \[Self\.rgb\(${hex}\), ${faded},\s*${faded}, ${faded}\]`,
  );
  const [lightAt] = one(String.raw`nimbus\.locations = \[([^\]]+)\]`);
  const [lightAlpha] = one(String.raw`nimbus\.opacity = ${n}`);

  const [rings] = one(String.raw`for _ in 0\.\.<(\d+)`);
  const [ringRadius] = one(String.raw`let r = m \* ${n}`);
  const [ringColour] = one(String.raw`ring\.strokeColor = Self\.rgb\(${hex}\)`);
  const [ringWidth] = one(String.raw`ring\.lineWidth = ${n}`);

  const [square] = one(String.raw`let k = m / ${n}`);
  const [glowAlpha] = one(String.raw`enso\.shadowOpacity = ${n}`);
  const [glowRadius] = one(String.raw`enso\.shadowRadius = m \* ${n}`);
  const arc = String.raw`UIBezierPath\(arcCenter: CGPoint\(x: ${n} \* k, y: \1 \* k\), radius: ${n} \* k`;
  const [middle, outside] = one(String.raw`outsidePath\.append\(${arc}`);
  const [, inside] = one(String.raw`inside\.path = ${arc}`);
  const [figureX, figureY] = one(String.raw`figure\.anchorPoint = CGPoint\(x: ${n}, y: ${n}\)`);

  const [bristleList] = one(String.raw`let bristles: \[\(CGFloat, Double, Double\)\] = \[([\s\S]*?),?\s*\]`);
  const bristles = [...bristleList.matchAll(new RegExp(String.raw`\(${n}, ${n}, ${n}\)`, 'g'))].map(
    ([, radius, delay, duration]) => `doubleArrayOf(${d(radius)}, ${d(delay)}, ${d(duration)})`,
  );
  if (!bristles.length) throw new Error('LaunchView.swift: no bristle read');
  const [bristleFrom] = one(String.raw`let start = ${n} \* CGFloat\.pi / 180`);
  const [bristleWidth] = one(String.raw`b\.lineWidth = ${n} \* k`);

  const curve = String.raw`curve: \(([^)]+)\)`;
  const [brushAt, brushCurve] = one(
    String.raw`"strokeEnd", from: 0, to: 1, at: t0 \+ ${n} \+ delay, for: duration, ${curve}`,
  );
  const [settleAt, settleFor, settleCurve] = one(
    String.raw`settle\.add\(Self\.anim\("opacity", from: 0, to: 1, at: t0 \+ ${n}, for: ${n}, ${curve}`,
  );
  const [arrive] = one(String.raw`let arrive: \(Float, Float, Float, Float\) = \(([^)]+)\)`);
  // The figure's fade and its growth are one movement: the same start and length.
  const [figureAt, figureFor, figureFrom] = one(
    String.raw`figure\.add\(Self\.anim\("opacity", from: 0, to: 1, at: t0 \+ ${n}, for: ${n}, curve: arrive\), forKey: "arrive"\)\s*` +
      String.raw`figure\.add\(Self\.anim\("transform\.scale", from: ${n}, to: 1, at: t0 \+ \1, for: \2, curve: arrive\)`,
  );
  const [riseAt, riseFor, riseCurve, riseFrom] = one(
    String.raw`nimbus\.add\(Self\.anim\("opacity", from: 0, to: ${lightAlpha}, at: t0 \+ ${n}, for: ${n}, ${curve}\), forKey: "rise"\)\s*` +
      String.raw`nimbus\.add\(Self\.anim\("transform\.scale", from: ${n}, to: 1, at: t0 \+ \1, for: \2, curve: \(\3\)`,
  );
  const [breathAlpha] = one(String.raw`breatheOpacity\.fromValue = ${lightAlpha}\s*breatheOpacity\.toValue = ${n}`);
  const [breathScale] = one(String.raw`breatheScale\.fromValue = 1\s*breatheScale\.toValue = ${n}`);
  const [breathFor] = one(String.raw`breathe\.duration = ${n}\s*breathe\.autoreverses = true`);
  one(String.raw`breathe\.timingFunction = CAMediaTimingFunction\(name: \.easeInEaseOut\)`);
  const [breathAt] = one(String.raw`breathe\.beginTime = t0 \+ ${n}`);

  const [ringCurve] = one(String.raw`let out = CAMediaTimingFunction\(controlPoints: ([^)]+)\)`);
  const [ringAlphas] = one(String.raw`fade\.values = \[([^\]]+)\]`);
  const [ringAlphaAt] = one(String.raw`fade\.keyTimes = \[([^\]]+)\]`);
  const [ringScales] = one(String.raw`grow\.values = \[([^\]]+)\]`);
  const [ringScaleAt] = one(String.raw`grow\.keyTimes = \[([^\]]+)\]`);
  const [ringEvery] = one(String.raw`group\.duration = ${n}`);
  const [ringFirst, ringSecond] = one(String.raw`group\.beginTime = t0 \+ \(i == 0 \? ${n} : ${n}\)`);

  const [inkFoot] = one(String.raw`ink\.colors = \[UIColor\.white\.cgColor, rgb\(${hex}\)\]`);
  const [inkAt] = one(String.raw`ink\.locations = \[([^\]]+)\]`);

  // The traced outline, its lines as they are there.
  const [traced] = one(String.raw`outlinePoints = """\r?\n([\s\S]*?)"""`);
  const outline = `"""\n        ${traced.trim().split(/\s*\n\s*/).join('\n        ')}\n    """`;

  const fields = {
    // How long it stays, in seconds: at the least, at the least with animations off, at the most, and its fade.
    SHORTEST: d(shortest), SHORTEST_STILL: d(still), LONGEST: d(longest), FADE: d(fade),
    // The backdrop, a radial light: its centre and its radii as shares of the window.
    BACKDROP: ints(backdrop.map((c) => argb(c))), BACKDROP_AT: floats(backdropAt),
    BACKDROP_X: d(centreX), BACKDROP_Y: d(centreY), BACKDROP_ACROSS: d(across), BACKDROP_DOWN: d(down),
    // The mark's square: a share of the window's short side, held between two sizes (dp), and how far down.
    MARK_SHARE: d(share), MARK_LEAST: d(least), MARK_MOST: d(most), MARK_Y: d(markY),
    // The square the outline is traced in, and its middle.
    SQUARE: d(square), MIDDLE: d(middle),
    // The light behind the sitter: its size and height as shares of the mark.
    LIGHT_SIZE: d(lightSize), LIGHT_Y: d(lightY),
    LIGHT: ints([argb(lightCore), argb(glow, a1), argb(glow, a2), argb(glow, a3)]), LIGHT_AT: floats(lightAt),
    LIGHT_ALPHA: d(lightAlpha),
    LIGHT_RISE_AT: d(riseAt), LIGHT_RISE_FOR: d(riseFor), LIGHT_RISE_FROM: d(riseFrom), LIGHT_RISE_CURVE: doubles(riseCurve),
    BREATH_AT: d(breathAt), BREATH_FOR: d(breathFor), BREATH_ALPHA: d(breathAlpha), BREATH_SCALE: d(breathScale),
    // The rings the circle lets go: radius a share of the mark, width in dp.
    RINGS: rings, RING_RADIUS: d(ringRadius), RING_COLOUR: argb(ringColour), RING_WIDTH: d(ringWidth),
    RING_FIRST: d(ringFirst), RING_SECOND: d(ringSecond), RING_EVERY: d(ringEvery), RING_CURVE: doubles(ringCurve),
    RING_ALPHAS: doubles(ringAlphas), RING_ALPHA_AT: doubles(ringAlphaAt),
    RING_SCALES: doubles(ringScales), RING_SCALE_AT: doubles(ringScaleAt),
    // The glow round the ink: its radius a share of the mark.
    GLOW: argb(glow), GLOW_ALPHA: d(glowAlpha), GLOW_RADIUS: d(glowRadius),
    INK: ints([argb('ffffff'), argb(inkFoot)]), INK_AT: floats(inkAt),
    // The circle is the outline outside one radius, the figure what lies inside another (in the square).
    OUTSIDE: d(outside), INSIDE: d(inside), FIGURE_X: d(figureX), FIGURE_Y: d(figureY),
    FIGURE_AT: d(figureAt), FIGURE_FOR: d(figureFor), FIGURE_FROM: d(figureFrom), FIGURE_CURVE: doubles(arrive),
    // Each bristle of the brush: radius in the square, delay and duration. From its angle in degrees, clockwise.
    BRISTLES: `arrayOf(\n        ${bristles.join(',\n        ')},\n    )`,
    BRISTLE_FROM: d(bristleFrom), BRISTLE_WIDTH: d(bristleWidth),
    BRUSH_AT: d(brushAt), BRUSH_CURVE: doubles(brushCurve),
    SETTLE_AT: d(settleAt), SETTLE_FOR: d(settleFor), SETTLE_CURVE: doubles(settleCurve),
    // The mark, traced in the square: x,y of each point in turn.
    OUTLINE: outline,
  };
  const lines = Object.entries(fields).map(
    ([name, value]) => `    ${/^([\d.]+$|""")/.test(value) ? 'const val' : 'val'} ${name} = ${value}`,
  );
  return [
    '// Written by `npm run launch:android` from platforms/ios/App/App/LaunchView.swift: a number is changed there.',
    '// Times in seconds, colours 0xAARRGGBB, curves as cubic-bezier(x1, y1, x2, y2).',
    'package com.satori.wallet.launch',
    '',
    'object LaunchDrawing {',
    ...lines,
    '}',
    '',
  ].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = new URL('..', import.meta.url);
  const swift = readFileSync(new URL('platforms/ios/App/App/LaunchView.swift', root), 'utf8');
  const out = new URL('platforms/android/app/src/main/java/com/satori/wallet/launch/LaunchDrawing.kt', root);
  writeFileSync(out, launchDrawing(swift));
  console.log(`${fileURLToPath(out)} written`);
}
