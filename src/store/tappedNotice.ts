// The wallet a tapped notice waits to lead to, asked by the store of whoever holds the tap (useAlertTap.ts).

let holder: () => Promise<string | undefined> = async () => undefined;

export function holdsNotice(asked: typeof holder): void {
  holder = asked;
}

export function noticeWallet(): Promise<string | undefined> {
  return holder();
}
