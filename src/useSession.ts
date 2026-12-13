import { useEffect, useState } from 'react';
import { data } from './data/index.ts';
import type { SessionUser } from '../shared/types.ts';

/** undefined = loading, null = not logged in */
export function useSession() {
  const [user, setUser] = useState<SessionUser | null | undefined>(undefined);
  useEffect(() => {
    data.me().then(setUser, () => setUser(null));
  }, []);
  return [user, setUser] as const;
}
