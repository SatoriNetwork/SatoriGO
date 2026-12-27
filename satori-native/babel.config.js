// The version the section shows names the commit its bundle was built from, as the website's does (there vite's define).
const { execFileSync } = require('node:child_process');
const { version } = require('./package.json');

let sha = '';
try {
  sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
} catch {
  // built from a copy with no git: the version alone
}

/** `__SATORI_VERSION__` in the code is that string. */
const stamp = ({ types }) => ({
  visitor: {
    ReferencedIdentifier(path, { opts }) {
      if (path.node.name === '__SATORI_VERSION__') path.replaceWith(types.stringLiteral(opts.version));
    },
  },
});

module.exports = {
  presets: ['module:@react-native/babel-preset'],
  plugins: [[stamp, { version: `android-${version}${sha ? `+${sha}` : ''}` }]],
};
