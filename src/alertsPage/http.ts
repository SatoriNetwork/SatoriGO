// The page's requests to the gateway and the relay, made by the phone: neither answers a web
// origin (../platform/nativeFetch.ts). The answer comes back by the request's number.

import type { NativeHttp } from '../platform/nativeFetch';
import type { AlertsBridge } from './bridge';

interface Answer {
  error?: string;
  status: number;
  headers: Record<string, string>;
  data: string;
}

export function bridgeHttp(bridge: AlertsBridge, page: Pick<Window, '__alertsHttp'>): NativeHttp {
  const waiting = new Map<number, (answer: Answer) => void>();
  let last = 0;
  page.__alertsHttp = (id, answer) => {
    waiting.get(id)?.(JSON.parse(answer) as Answer);
    waiting.delete(id);
  };
  return (request) =>
    new Promise((resolve, reject) => {
      const id = ++last;
      waiting.set(id, ({ error, status, headers, data }) => {
        // As `fetch` says that there was no answer.
        if (error !== undefined) reject(new TypeError(error));
        else resolve({ status, headers, data });
      });
      bridge.http(id, JSON.stringify(request));
    });
}
