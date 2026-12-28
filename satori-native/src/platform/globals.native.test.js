// React Native runs no timer while its app is away (the host paused, no task of its own going), so long work that takes
// its turns by one would stop there until the person came back: a publish begun in front, left for Home.
jest.mock('react-native-url-polyfill/auto', () => ({})); // ships untransformed, and no URL is read here
jest.mock('../db/device.js', () => ({ get: () => null, set: () => {} }));

test('a turn of long work is taken with the app away, when no timer runs', async () => {
  const had = globalThis.MessageChannel;
  globalThis.MessageChannel = undefined; // as the phone's engine
  const taken = [];
  globalThis.nativeRuntimeScheduler = {
    unstable_NormalPriority: 3,
    unstable_scheduleCallback: (priority, run) => { taken.push(priority); Promise.resolve().then(run); },
  };
  jest.useFakeTimers(); // and none is ever run
  try {
    require('./globals.native.js');
    await require('../util.js').turn();
    expect(taken).toEqual([3]);
  } finally {
    jest.useRealTimers();
    globalThis.MessageChannel = had;
    delete globalThis.nativeRuntimeScheduler;
    delete globalThis.scheduler;
  }
});
