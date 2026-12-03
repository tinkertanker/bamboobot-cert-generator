import type { GetServerSidePropsContext } from 'next';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/pages/api/auth/[...nextauth]';
import { prisma } from '@/lib/server/prisma';
import { getTierLimits, type UserTier } from '@/types/user';

export const redirectHome = { redirect: { destination: '/', permanent: false } } as const;

/**
 * The signed-in user for an admin page, by their stored tier, or null when the
 * page must redirect home.
 */
export async function getPageAdmin(
  context: GetServerSidePropsContext
): Promise<{ id: string; tier: UserTier } | null> {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session?.user?.id) return null;
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { tier: true } });
  const tier = (user?.tier as UserTier) || 'free';
  return getTierLimits(tier).canAccessAdmin ? { id: session.user.id, tier } : null;
}
