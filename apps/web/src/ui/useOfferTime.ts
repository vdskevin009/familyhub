import { useEffect, useState } from 'react';

/** Refresh evidence age when the app stays open or returns to the foreground. */
export function useOfferTime() {
  const [at, setAt] = useState(Date.now);
  useEffect(() => {
    const refresh = () => setAt(Date.now());
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  return at;
}
