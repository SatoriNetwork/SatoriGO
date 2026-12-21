// Generates the Android app's icon layers and splash icon.
//
// Icon: Android draws the icon from two layers it masks to the phone's own shape
// (circle, squircle...): a background, here the app's #0d0d0d as a colour
// (res/values/ic_launcher_background.xml), and a foreground, the white Satori mark
// (src/assets/satori-mark-white.svg, the same one the iOS icon uses) kept inside the
// 66 dp safe zone of the 108 dp canvas, so no mask cuts it. One PNG per density.
//
// Splash icon: what Android 12's launch screen shows in the middle of the same dark
// colour. Its canvas is 288 dp with only the middle 192 dp circle visible, so the mark
// is 160 dp across. xxhdpi (3x); Android scales it for the other densities.
//
// Run: npm run icons:android   (outputs into platforms/android/app/src/main/res)

import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const res = path.join(root, 'platforms', 'android', 'app', 'src', 'main', 'res');
const svg = path.join(root, 'src', 'assets', 'satori-mark-white.svg');
const clear = { r: 0, g: 0, b: 0, alpha: 0 };

async function layer(file, canvasPx, markPx) {
  const mark = await sharp(svg, { density: 600 }).resize(markPx, markPx, { fit: 'contain', background: clear }).png().toBuffer();
  mkdirSync(path.dirname(file), { recursive: true });
  await sharp({ create: { width: canvasPx, height: canvasPx, channels: 4, background: clear } })
    .composite([{ input: mark, left: Math.round((canvasPx - markPx) / 2), top: Math.round((canvasPx - markPx) / 2) }])
    .png()
    .toFile(file);
}

const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
for (const [name, scale] of Object.entries(DENSITIES)) {
  await layer(path.join(res, `mipmap-${name}`, 'ic_launcher_foreground.png'), Math.round(108 * scale), Math.round(60 * scale));
}
console.log('ic_launcher_foreground.png written for 5 densities');
await layer(path.join(res, 'drawable-xxhdpi', 'splash_icon.png'), 288 * 3, 160 * 3);
console.log('splash_icon.png written (xxhdpi)');
