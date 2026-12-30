import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { ADMIN_EMAIL, auth, googleProvider } from '../firebase/config';
import { syncUserProfile } from '../firebase/syncService';

interface FirebaseContextValue {
  authReady: boolean;
  firebaseUser: User | null;
  isFirebaseAdmin: boolean;
  signingIn: boolean;
  firebaseError: string;
  signInWithGoogle: () => Promise<User | null>;
  signOutFirebase: () => Promise<void>;
}

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

export function FirebaseProvider({ children }: { children: React.ReactNode }) {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [firebaseError, setFirebaseError] = useState('');

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setSigningIn(true);
    setFirebaseError('');
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      if (cred.user?.emailVerified) {
        try {
          await syncUserProfile(cred.user);
        } catch {
          // Profile sync error is logged by handleFirestoreError; keep user signed in
        }
      }
      return cred.user;
    } catch (err: any) {
      const msg = err?.message || 'Could not sign in with Google.';
      setFirebaseError(msg);
      return null;
    } finally {
      setSigningIn(false);
    }
  }, []);

  const signOutFirebase = useCallback(async () => {
    setFirebaseError('');
    await signOut(auth);
  }, []);

  const isFirebaseAdmin = Boolean(
    firebaseUser?.emailVerified &&
      firebaseUser.email?.toLowerCase() === ADMIN_EMAIL.toLowerCase()
  );

  return (
    <FirebaseContext.Provider
      value={{
        authReady,
        firebaseUser,
        isFirebaseAdmin,
        signingIn,
        firebaseError,
        signInWithGoogle,
        signOutFirebase,
      }}
    >
      {children}
    </FirebaseContext.Provider>
  );
}

export function useFirebase(): FirebaseContextValue {
  const ctx = useContext(FirebaseContext);
  if (!ctx) {
    throw new Error('useFirebase must be used inside FirebaseProvider');
  }
  return ctx;
}
