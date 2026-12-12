import { useEffect, useState } from 'react';

/** True while the browser tab is visible. Live polling pauses when it is hidden. */
export const useTabVisible = (): boolean => {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  useEffect(() => {
    const onChange = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return visible;
};
