// The picture build's entry registers the picture screen, under the name the Kotlin asks for.
import { AppRegistry } from 'react-native';

jest.mock('../platform/store.js', () => {
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  return {};
});
jest.mock('react-native-url-polyfill/auto', () => ({})); // published as import syntax, which jest does not transform here
jest.mock('./picture.js', () => ({ Picture: () => null }));

test('the picture build registers the picture screen', () => {
  const registered = jest.spyOn(AppRegistry, 'registerComponent').mockImplementation(() => '');
  require('./pictureEntry.js');
  expect(registered.mock.calls.map((c) => c[0])).toEqual(['SatoriPicture']);
  expect(registered.mock.calls[0][1]()).toBe(require('./picture.js').Picture);
});
