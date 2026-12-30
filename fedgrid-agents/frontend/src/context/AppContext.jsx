import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { getEnvironment } from '../api/client';

const AppContext = createContext(null);

export function AppProvider({ children }) {
  const [environment, setEnvironment] = useState(null);
  const [loadingEnv, setLoadingEnv] = useState(true);
  const [toasts, setToasts] = useState([]);
  const [reducedMotion, setReducedMotion] = useState(() => {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
    return false;
  });

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const addToast = useCallback(
    (type, title, message = '') => {
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, type, title, message }]);
      setTimeout(() => {
        dismissToast(id);
      }, 4500);
    },
    [dismissToast]
  );

  const refreshEnvironment = useCallback(async () => {
    setLoadingEnv(true);
    try {
      const data = await getEnvironment();
      setEnvironment(data);
    } catch (_err) {
      setEnvironment({
        initialized: false,
        nodes: [],
        total_rows: 0,
        grid_capacity_kwh: 0,
        time_range: { start: '', end: '' },
        playback_frames: [],
      });
    } finally {
      setLoadingEnv(false);
    }
  }, []);

  useEffect(() => {
    refreshEnvironment();
  }, [refreshEnvironment]);

  useEffect(() => {
    if (reducedMotion) {
      document.documentElement.classList.add('reduced-motion');
    } else {
      document.documentElement.classList.remove('reduced-motion');
    }
  }, [reducedMotion]);

  return (
    <AppContext.Provider
      value={{
        environment,
        setEnvironment,
        loadingEnv,
        refreshEnvironment,
        toasts,
        addToast,
        dismissToast,
        reducedMotion,
        setReducedMotion,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useApp must be used inside AppProvider');
  }
  return ctx;
}
