import { useEffect, useState } from 'react';

type Change = 'skills' | 'connectors' | 'source';

// The assistant's detail panel can remain mounted behind Settings. Refresh only after a relevant write.
const changes = new EventTarget();
export function marketChanged(change: Change) {
  changes.dispatchEvent(new Event(change));
  if (change === 'connectors') changes.dispatchEvent(new Event('source'));
}

export function useMarketRevision(change: Change) {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const advance = () => setRevision(previous => previous + 1);
    changes.addEventListener(change, advance);
    return () => changes.removeEventListener(change, advance);
  }, [change]);
  return revision;
}
