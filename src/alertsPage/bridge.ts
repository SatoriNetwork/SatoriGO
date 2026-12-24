/** `window.AlertsBridge`, the Android shell's (platforms/android/.../alerts/CheckPage.kt). */
export interface AlertsBridge {
  /** `{watch, state, shown}`: what to look at, what was already told and what the app has shown, as JSON. */
  input(): string;
  /** One account read: its notices posted, then its state kept. False where they were not. */
  report(accountKey: string, alerts: string, accountState: string): boolean;
  /** One account that could not be read: its state kept, with no word that a server answered. */
  tried(accountKey: string, accountState: string): boolean;
  /** One request made by the phone; answered by `window.__alertsHttp(id, answer)`. */
  http(id: number, request: string): void;
  /** Nothing more to read. */
  done(): void;
}

declare global {
  interface Window {
    AlertsBridge: AlertsBridge;
    __alertsHttp?: (id: number, answer: string) => void;
  }
}
