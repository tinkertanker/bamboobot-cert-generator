// User tier and authentication types

export type UserTier = 'free' | 'plus' | 'admin' | 'super_admin';

export const TIER_LABELS: Record<UserTier, string> = {
  free: 'Free',
  plus: 'Plus',
  admin: 'Admin',
  super_admin: 'Super Admin',
};

export interface TierLimits {
  dailyPdfLimit: number | null;    // null = unlimited
  dailyEmailLimit: number | null;  // null = unlimited  
  projectLimit: number | null;     // null = unlimited
  canAccessAdmin: boolean;
  canManageUsers: boolean;
  canViewAllProjects: boolean;
  canDeleteAnyProject: boolean;
  canImpersonate: boolean;
}

const TIER_LIMITS: Record<UserTier, TierLimits> = {
  free: {
    dailyPdfLimit: 10,
    dailyEmailLimit: 0,
    projectLimit: 1,
    canAccessAdmin: false,
    canManageUsers: false,
    canViewAllProjects: false,
    canDeleteAnyProject: false,
    canImpersonate: false,
  },
  plus: {
    dailyPdfLimit: null, // unlimited
    dailyEmailLimit: 100,
    projectLimit: 10,
    canAccessAdmin: false,
    canManageUsers: false,
    canViewAllProjects: false,
    canDeleteAnyProject: false,
    canImpersonate: false,
  },
  admin: {
    dailyPdfLimit: null,
    dailyEmailLimit: null,
    projectLimit: null,
    canAccessAdmin: true,
    canManageUsers: true,
    canViewAllProjects: true,
    canDeleteAnyProject: true,
    canImpersonate: false,
  },
  super_admin: {
    dailyPdfLimit: null,
    dailyEmailLimit: null,
    projectLimit: null,
    canAccessAdmin: true,
    canManageUsers: true,
    canViewAllProjects: true,
    canDeleteAnyProject: true,
    canImpersonate: true,
  },
};

export interface UserWithTier {
  id: string;
  email: string | null;
  name: string | null;
  tier: UserTier;
  dailyPdfCount: number;
  dailyEmailCount: number;
  lastUsageReset: Date;
  lifetimePdfCount: number;
  lifetimeEmailCount: number;
}

// Helper functions
export function getTierLimits(tier: UserTier): TierLimits {
  return TIER_LIMITS[tier];
}
