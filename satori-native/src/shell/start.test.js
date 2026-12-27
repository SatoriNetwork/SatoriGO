import { createStart } from './start.js';

const app = (start = () => {}) => ({ actions: {}, start: jest.fn(start) });

test('the app is made when first asked for, once, and started once', async () => {
  const made = app();
  const make = jest.fn(() => made);
  const section = createStart(make);
  expect(make).not.toHaveBeenCalled();
  await section.start();
  await section.start();
  expect(section.app()).toBe(made);
  expect(make).toHaveBeenCalledTimes(1);
  expect(made.start).toHaveBeenCalledTimes(1);
});

test('a start that failed is made again at the next one, on the same app', async () => {
  let fails = true;
  const made = app(async () => { if (fails) throw new Error('no database'); });
  const section = createStart(() => made);
  await expect(section.start()).rejects.toThrow('no database');
  fails = false;
  await section.start();
  expect(made.start).toHaveBeenCalledTimes(2);
});

test('a start asked for again runs again', async () => {
  const made = app();
  const section = createStart(() => made);
  await section.start();
  section.again();
  await section.start();
  expect(made.start).toHaveBeenCalledTimes(2);
});
