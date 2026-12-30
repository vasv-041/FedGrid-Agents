import React, { createContext, useCallback, useContext, useState } from 'react';
import {
  loginAccount,
  logoutAccount,
  registerAccount,
  setAuthToken,
  updateProfile as apiUpdateProfile,
  addVehicle as apiAddVehicle,
  updateVehicle as apiUpdateVehicle,
  deleteVehicle as apiDeleteVehicle,
} from '../api/appClient';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [vehicles, setVehicles] = useState([]);
  const [theme, setTheme] = useState(() => {
    if (typeof window === 'undefined') return 'light';
    return window.localStorage.getItem('fedgrid-theme') === 'dark' ? 'dark' : 'light';
  });

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('fedgrid-theme', next);
      }
      return next;
    });
  }, []);

  const signIn = useCallback(async (email, password) => {
    const data = await loginAccount({ email, password });
    setAuthToken(data.token);
    setUser(data.user);
    setVehicles(data.vehicles || []);
    return data.user;
  }, []);

  const signUp = useCallback(async (payload) => {
    const data = await registerAccount(payload);
    setAuthToken(data.token);
    setUser(data.user);
    setVehicles(data.vehicles || []);
    return data.user;
  }, []);

  const signOut = useCallback(async () => {
    try {
      await logoutAccount();
    } catch {
      // Clear local session regardless of network outcome.
    }
    setAuthToken('');
    setUser(null);
    setVehicles([]);
  }, []);

  const saveProfile = useCallback(async (payload) => {
    const data = await apiUpdateProfile(payload);
    setUser(data.user);
    return data.user;
  }, []);

  const createVehicle = useCallback(async (payload) => {
    const data = await apiAddVehicle(payload);
    setVehicles(data.vehicles || []);
    return data.vehicles;
  }, []);

  const editVehicle = useCallback(async (id, payload) => {
    const data = await apiUpdateVehicle(id, payload);
    setVehicles(data.vehicles || []);
    return data.vehicles;
  }, []);

  const removeVehicle = useCallback(async (id) => {
    const data = await apiDeleteVehicle(id);
    setVehicles(data.vehicles || []);
    return data.vehicles;
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        vehicles,
        isAuthenticated: Boolean(user),
        theme,
        toggleTheme,
        signIn,
        signUp,
        signOut,
        saveProfile,
        createVehicle,
        editVehicle,
        removeVehicle,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
