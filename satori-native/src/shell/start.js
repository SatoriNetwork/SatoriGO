/** The section's app (src/app.js): made once in this JavaScript runtime, and started when the section first opens. */
export function createStart(make) {
  let made;
  let started;
  return {
    app: () => (made ??= make()),
    start() {
      started ??= (async () => this.app().start())().catch((err) => {
        started = undefined;
        throw err;
      });
      return started;
    },
    /** The next start() runs again: a start that left the app failed. */
    again() {
      started = undefined;
    },
  };
}
