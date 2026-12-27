# satori-native

The React Native part of the Android app: the Satori section, as native screens. It is being built, and the app does not use it yet. The wallet is the rest of this repository and is not changed by anything here.

## The source it is copied from

Logic is copied as code from the Satori website (app.satorinet.io) at its source commit `cb8bd21`: the same file names and tests, under `src/`. A copied file changes only where it leans on a browser feature, and that feature goes behind `src/platform/`.

Files that differ from the source, and why:

- `src/parts/phone.js`: this is the phone app, always, and it runs the daily job
- `src/parts/theme.js`: the choice is set on React Native's Appearance (`src/parts/appearance*.js`), not on the page
- `src/parts/state.js`: ArrowJS `reactive` is `src/parts/reactive.js`, and `useAppState()` draws a screen again
- `src/parts/{market,streams,settings,models}.js`: only what the logic and other screens use of those screens
- `src/parts/parts.js`: the site's `ui/parts.js` as components; the passphrase prompt, the word list and the backup panel left out
- `src/parts/{style,text,draw,kit,table}.js`: new here, the look of the site's `style.css` and the pieces the screens share
- `src/parts/*.test.js`: jest; where a test said a browser's words it says the app's

## Folders

- `src/{central,chain,engine,neuron,nostr}`: the site's logic
- `src/db`: the database
- `src/keys`: the Satori keys the section is given
- `src/platform`: what the logic needs from the phone in place of a browser
- `src/screens`, `src/parts`: the screens and what they are made of
- `src/shell`: what ties the section into the app

## Testing

```
npm ci
npm test
```

`npm test` runs both kinds:

- vitest, in Node, for every `src/**/*.test.js` outside `screens`, `parts` and `shell`
- jest, with React Native's preset and Testing Library, for the tests in `screens`, `parts` and `shell`

`npm run lint` runs eslint.
