/**
 * Famba — Auth Store (Zustand)
 * Global client-side authentication state with SSR hydration tracking
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { apiClient } from '@/lib/api';

export type CustomerPersona = 'PASSENGER' | 'IMPORTER' | 'ALL';

const PERSONA_MAP_KEY = 'famba_customer_personas_v1';

export function getSavedPersonaForEmail(email?: string): CustomerPersona | undefined {
  if (typeof window === 'undefined' || !email) return undefined;
  try {
    const map = JSON.parse(localStorage.getItem(PERSONA_MAP_KEY) || '{}');
    const val = map[email.toLowerCase().trim()];
    if (val === 'PASSENGER' || val === 'IMPORTER' || val === 'ALL') return val;
  } catch {
    return undefined;
  }
  return undefined;
}

export function savePersonaForEmail(email: string | undefined, persona: CustomerPersona): void {
  if (typeof window === 'undefined' || !email) return;
  try {
    const map = JSON.parse(localStorage.getItem(PERSONA_MAP_KEY) || '{}');
    map[email.toLowerCase().trim()] = persona;
    localStorage.setItem(PERSONA_MAP_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

export function getRoleHome(role?: string, customerPersona?: CustomerPersona): string {
  switch (role) {
    case 'ADMIN':
      return '/admin';
    case 'COMPANY_OWNER':
      return '/company/transit';
    case 'INSURANCE_AGENT':
      return '/insurance/dashboard';
    case 'BUS_OPERATOR':
      return '/bus-ops';
    case 'BUS_CONDUCTOR':
      return '/bus/scanner';
    case 'CUSTOMER':
      if (customerPersona === 'IMPORTER') return '/import-cover';
      if (customerPersona === 'PASSENGER') return '/buses';
      return '/dashboard';
    default:
      return '/auth/login';
  }
}

export interface AuthUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: 'CUSTOMER' | 'COMPANY_OWNER' | 'ADMIN' | 'INSURANCE_AGENT' | 'BUS_OPERATOR' | 'BUS_CONDUCTOR';
  customerPersona?: CustomerPersona;
  avatar?: string;
  phone?: string;
  phoneNumber?: string;
  isEmailVerified: boolean;
  loyaltyPoints: number;
  company?: {
    id: string;
    name: string;
    slug: string;
    status: string;
    logo?: string;
  };
}

interface AuthState {
  user: AuthUser | null;
  accessToken: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  isHydrated: boolean;

  // Actions
  setAuth: (user: AuthUser, accessToken: string) => void;
  setUser: (user: AuthUser) => void;
  setHydrated: (hydrated: boolean) => void;
  updateUser: (user: Partial<AuthUser>) => void;
  setCustomerPersona: (persona: CustomerPersona) => void;
  logout: () => Promise<void>;
  refreshAuth: () => Promise<void>;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      accessToken: null,
      isAuthenticated: false,
      isLoading: false,
      isHydrated: false,

      setAuth: (user, accessToken) => {
        const resolvedPersona =
          user.role === 'CUSTOMER'
            ? user.customerPersona || getSavedPersonaForEmail(user.email) || 'PASSENGER'
            : undefined;
        const enrichedUser: AuthUser = resolvedPersona ? { ...user, customerPersona: resolvedPersona } : user;
        if (resolvedPersona) savePersonaForEmail(user.email, resolvedPersona);
        set({ user: enrichedUser, accessToken, isAuthenticated: true, isHydrated: true });
        apiClient.defaults.headers.common['Authorization'] = `Bearer ${accessToken}`;
      },

      setUser: (user) => {
        const current = get().user;
        const resolvedPersona =
          user.role === 'CUSTOMER'
            ? user.customerPersona || current?.customerPersona || getSavedPersonaForEmail(user.email) || 'PASSENGER'
            : undefined;
        set({ user: resolvedPersona ? { ...user, customerPersona: resolvedPersona } : user });
      },

      setHydrated: (hydrated: boolean) => {
        set({ isHydrated: hydrated });
      },

      updateUser: (partialUser) => {
        const current = get().user;
        if (current) {
          set({ user: { ...current, ...partialUser } });
        }
      },

      setCustomerPersona: (persona) => {
        const current = get().user;
        if (!current) return;
        savePersonaForEmail(current.email, persona);
        set({ user: { ...current, customerPersona: persona } });
      },

      logout: async () => {
        try {
          await apiClient.post('/auth/logout');
        } catch {
          // Ignore errors on logout
        }
        delete apiClient.defaults.headers.common['Authorization'];
        set({ user: null, accessToken: null, isAuthenticated: false, isHydrated: true });
      },

      refreshAuth: async () => {
        try {
          set({ isLoading: true });
          const res = await apiClient.post('/auth/refresh');
          const { accessToken } = res.data.data;
          apiClient.defaults.headers.common['Authorization'] = `Bearer ${accessToken}`;
          set({ accessToken, isLoading: false, isHydrated: true });

          const meRes = await apiClient.get('/auth/me');
          set({ user: meRes.data.data, isAuthenticated: true, isHydrated: true });
        } catch {
          delete apiClient.defaults.headers.common['Authorization'];
          set({ user: null, accessToken: null, isAuthenticated: false, isLoading: false, isHydrated: true });
        }
      },
    }),
    {
      name: 'famba-auth',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        user: state.user,
        accessToken: state.accessToken,
        isAuthenticated: state.isAuthenticated,
      }),
      onRehydrateStorage: () => (state) => {
        if (state?.accessToken) {
          apiClient.defaults.headers.common['Authorization'] = `Bearer ${state.accessToken}`;
        }
        state?.setHydrated(true);
      },
    }
  )
);
