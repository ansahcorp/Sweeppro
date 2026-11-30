import { createContext, useContext, useEffect, useState, ReactNode } from 'react';
import type { User } from '@sweeppro/shared';
import { api, getToken, clearToken } from './api';

interface AuthState {
  user: User | null;
  loading: boolean;
  logout: () => void;
}

const AuthContext = createContext<AuthState>({ user: null, loading: true, logout: () => {} });

/** Role claim from the JWT payload (unverified — /auth/me is the authority;
 *  this only steers a speculative chunk prefetch). */
function jwtRole(token: string): string | null {
  try {
    const payload = JSON.parse(atob(token.split('.')[1])) as { role?: string };
    return payload.role ?? null;
  } catch {
    return null;
  }
}

/** Landing-page chunk per role — warmed while /auth/me is in flight so the
 *  lazy route render reuses the in-flight download instead of starting it
 *  after auth resolves. Dynamic import is deduped by the module loader. */
function prefetchPortalChunk(role: string | null) {
  if (role === 'admin') void import('./pages/admin/Dashboard');
  else if (role === 'liquidity_manager') void import('./pages/manager/Dashboard');
  else void import('./pages/user/Dashboard');
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = getToken();
    if (!token) {
      setLoading(false);
      return;
    }
    prefetchPortalChunk(jwtRole(token));
    api
      .me()
      .then(setUser)
      .catch(() => clearToken())
      .finally(() => setLoading(false));
  }, []);

  const logout = () => {
    clearToken();
    setUser(null);
  };

  return <AuthContext.Provider value={{ user, loading, logout }}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
