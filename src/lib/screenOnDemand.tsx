import React, { lazy } from 'react';

const serverAnswers = () => fetch('/api/version', { cache: 'no-store', signal: AbortSignal.timeout?.(8000) }).then((r) => r.ok, () => false);

/**
 * A screen whose code is downloaded the first time it is opened. When that fails because a new
 * version was installed in the meantime (its files have new names), the page reloads once. The
 * reload is remembered per screen: another screen that opens fine must not make it start again.
 * Without a connection it does not reload: that would end on the error page of the browser.
 */
export function screenOnDemand<M, K extends keyof M>(load: () => Promise<M>, name: K): M[K] {
  const RELOADED = `screen-reloaded:${String(name)}`;
  return lazy(async () => {
    try {
      const screen = (await load())[name] as React.ComponentType<any>;
      try { sessionStorage.removeItem(RELOADED); } catch { /* private mode */ }
      return { default: screen };
    } catch (err) {
      console.error('Could not load a screen:', err);
      if (await serverAnswers()) {
        let reloaded = true;
        try {
          reloaded = sessionStorage.getItem(RELOADED) !== null;
          sessionStorage.setItem(RELOADED, '1');
        } catch { /* private mode: show the button instead of reloading again and again */ }
        if (!reloaded) {
          window.location.reload();
          return new Promise<never>(() => {});
        }
      }
      return {
        default: () => (
          <div className="p-10 text-center text-sm font-semibold text-slate-600">
            This page could not be loaded. Please check the connection.
            <button type="button" onClick={async () => { if (await serverAnswers()) window.location.reload(); }} className="ml-3 rounded-lg bg-slate-900 px-4 py-2 text-white">Try again</button>
          </div>
        ),
      };
    }
  }) as unknown as M[K];
}
