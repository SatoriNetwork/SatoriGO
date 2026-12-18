// Generates the iOS app's icon and launch image.
//
// Icon: the white Satori mark (src/assets/satori-mark-white.svg, the enso ring
// and the seated figure, a vector so 1024 px stays sharp) centred on the app's
// own background colour, #0d0d0d. Apple wants a square, fully opaque 1024 px
// image and rounds the corners itself, so there is no transparency and no
// rounding here.
//
// Launch image: the plain background colour. The web view paints the same
// colour (capacitor.config.ts) and the lock screen draws the mark itself, so
// the app opens without a flash or a jump.
//
// Run: npm run icons:ios   (outputs into platforms/ios/App/App/Assets.xcassets)

import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const assets = path.join(root, 'platforms', 'ios', 'App', 'App', 'Assets.xcassets');
const background = { r: 13, g: 13, b: 13 };

const ICON = 1024;
const MARK = 700; // the ring's diameter: clear of the rounded corners, room around it
const mark = await sharp(path.join(root, 'src', 'assets', 'satori-mark-white.svg'), { density: 600 })
  .resize(MARK, MARK, { fit: 'contain', background: { ...background, alpha: 0 } })
  .png()
  .toBuffer();
await sharp({ create: { width: ICON, height: ICON, channels: 3, background } })
  .composite([{ input: mark, left: (ICON - MARK) / 2, top: (ICON - MARK) / 2 }])
  .removeAlpha()
  .png()
  .toFile(path.join(assets, 'AppIcon.appiconset', 'AppIcon-512@2x.png'));
console.log('AppIcon-512@2x.png written (1024 px, opaque)');

const SPLASH = 2732;
for (const name of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) {
  await sharp({ create: { width: SPLASH, height: SPLASH, channels: 3, background } })
    .png()
    .toFile(path.join(assets, 'Splash.imageset', name));
}
console.log('launch images written (plain background)');
