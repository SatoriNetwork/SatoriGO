// Generates the iOS app's icon and launch image.
//
// Icon: the white Satori mark (src/assets/satori-mark-white.svg, the enso ring
// and the seated figure, a vector so 1024 px stays sharp) centred on the app's
// own background colour, #0d0d0d. Apple wants a square, fully opaque 1024 px
// image and rounds the corners itself, so there is no transparency and no
// rounding here.
//
// Launch image: the background of the launch animation (LaunchView.swift), a
// faint indigo light above the centre fading to the app's #0d0d0d, so iOS's
// launch image and the animation's first frame are the same picture. The image
// is square and iOS fills the screen with it (aspect fill), cropping the sides:
// the light is drawn for a phone about 0.46 as wide as tall (iPhone 12 to 17),
// as an ellipse 80% of the screen's width and 62% of its height across, at 44%
// down, as LaunchView draws it.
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
const ASPECT = 0.46;
const light = `<svg xmlns="http://www.w3.org/2000/svg" width="${SPLASH}" height="${SPLASH}">
  <defs>
    <radialGradient id="g" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1"
      gradientTransform="translate(${SPLASH / 2} ${SPLASH * 0.44}) scale(${SPLASH * ASPECT * 0.8} ${SPLASH * 0.62})">
      <stop offset="0" stop-color="#171b30"/>
      <stop offset="0.6" stop-color="#0d0d0d"/>
      <stop offset="1" stop-color="#080808"/>
    </radialGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#g)"/>
</svg>`;
for (const name of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) {
  await sharp(Buffer.from(light)).removeAlpha().png().toFile(path.join(assets, 'Splash.imageset', name));
}
console.log('launch images written (the launch animation background)');
