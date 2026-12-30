import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, authFetch, logOut, signInWithGoogle } from '../lib/firebase';

interface CloudAuthContextValue {
  authReady: boolean;
  user: User | null;
  signingIn: boolean;
  authError: string;
  signIn: () => Promise<User | null>;
  signOut: () => Promise<void>;
  authedFetch: typeof authFetch;
}

const CloudAuthContext = createContext<CloudAuthContextValue | null>(null);

export function CloudAuthProvider({ children }: { children: React.ReactNode }) {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState('');

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  const signIn = useCallback(async () => {
    setSigningIn(true);
    setAuthError('');
    try {
      const cred = await signInWithGoogle();
      try {
        await authFetch('/api/cloud/sync-user', { method: 'POST' });
      } catch {
        // Keep user signed in even if profile sync retries later
      }
      return cred.user;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Could not sign in with Google.';
      setAuthError(msg);
      return null;
    } finally {
      setSigningIn(false);
    }
  }, []);

  const signOutUser = useCallback(async () => {
    setAuthError('');
    await logOut();
  }, []);

  return (
    <CloudAuthContext.Provider
      value={{
        authReady,
        user,
        signingIn,
        authError,
        signIn,
        signOut: signOutUser,
        authedFetch: authFetch,
      }}
    >
      {children}
    </CloudAuthContext.Provider>
  );
}

export function useCloudAuth(): CloudAuthContextValue {
  const ctx = useContext(CloudAuthContext);
  if (!ctx) {
    throw new Error('useCloudAuth must be used inside CloudAuthProvider');
  }
  return ctx;
}
