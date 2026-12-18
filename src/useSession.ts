import { useEffect, useState } from 'react';
import { data } from './data/index.ts';
import type { Role, SessionUser } from '../shared/types.ts';

/** undefined = loading, null = not logged in. Pass the portal ('admin' | 'volunteer' | 'vendor')
 *  so simultaneous sign-ins to other portals in the same browser don't disturb this page. */
export function useSession(portal?: Role) {
  const [user, setUser] = useState<SessionUser | null | undefined>(undefined);
  useEffect(() => {
    data.me(portal).then(setUser, () => setUser(null));
  }, [portal]);
  return [user, setUser] as const;
}
