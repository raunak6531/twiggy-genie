'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { AddressInput, Diet } from '@twiggy/shared';
import { api, getStoredToken, setStoredToken } from './api';
import type { ConversationRecord, UserProfile } from './types';

interface AuthContextValue {
  user: UserProfile | null;
  token: string | null;
  loading: boolean;
  conversations: ConversationRecord[];
  refreshProfile: () => Promise<void>;
  refreshConversations: () => Promise<void>;
  login: (email: string, password: string) => Promise<UserProfile>;
  register: (input: {
    email: string;
    password: string;
    full_name: string;
    diet: Diet;
    allergens: string[];
    city: string;
    budget_limit?: number | null;
    address?: AddressInput;
  }) => Promise<UserProfile>;
  logout: () => Promise<void>;
  setUser: (user: UserProfile) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);

  const refreshConversations = useCallback(async () => {
    try {
      const res = await api.listConversations();
      setConversations(res.conversations);
    } catch {
      // Non-fatal sidebar fetch failure.
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    try {
      const stored = getStoredToken();
      const res = await api.getProfile(stored);
      setUser(res.user);
      setToken(stored);
      await refreshConversations();
    } catch {
      setStoredToken(null);
      setUser(null);
      setToken(null);
      setConversations([]);
    }
  }, [refreshConversations]);

  useEffect(() => {
    void (async () => {
      try {
        const stored = getStoredToken();
        if (!stored) {
          setLoading(false);
          return;
        }
        const res = await api.getProfile(stored);
        setUser(res.user);
        setToken(stored);
        try {
          const convs = await api.listConversations();
          setConversations(convs.conversations);
        } catch {
          // Ignore sidebar conversation errors during boot.
        }
      } catch {
        setStoredToken(null);
        setUser(null);
        setToken(null);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await api.login({ email, password });
      setStoredToken(res.token);
      setToken(res.token);
      setUser(res.user);
      await refreshConversations();
      return res.user;
    },
    [refreshConversations],
  );

  const register = useCallback(
    async (input: {
      email: string;
      password: string;
      full_name: string;
      diet: Diet;
      allergens: string[];
      city: string;
      budget_limit?: number | null;
      address?: AddressInput;
    }) => {
      const res = await api.register(input);
      setStoredToken(res.token);
      setToken(res.token);
      setUser(res.user);
      setConversations([]);
      return res.user;
    },
    [],
  );

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Clear local state regardless of network status.
    }
    setStoredToken(null);
    setToken(null);
    setUser(null);
    setConversations([]);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      token,
      loading,
      conversations,
      refreshProfile,
      refreshConversations,
      login,
      register,
      logout,
      setUser,
    }),
    [
      user,
      token,
      loading,
      conversations,
      refreshProfile,
      refreshConversations,
      login,
      register,
      logout,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
