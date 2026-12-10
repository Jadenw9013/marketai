'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** Re-render the server page while work is running. Pauses when the tab is hidden. */
export function AutoRefresh({ everyMs = 4000 }: { everyMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh();
    }, everyMs);
    return () => clearInterval(t);
  }, [router, everyMs]);
  return (
    <p className="muted no-print" aria-live="polite">
      This page updates automatically while research runs. You can close it; work continues on the server.
    </p>
  );
}
