/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-explicit-any */
jest.mock('next-auth/next', () => ({ getServerSession: jest.fn() }));
jest.mock('next-auth', () => ({ __esModule: true, default: () => () => undefined, getServerSession: jest.fn() }));
jest.mock('@/lib/server/prisma', () => ({
  prisma: { user: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) } },
}));

import { getServerSideProps as storagePage } from '@/pages/admin/storage';
import { getServerSideProps as usersPage } from '@/pages/admin/users';

const { getServerSession } = require('next-auth/next');
const { prisma } = require('@/lib/server/prisma');

const ctx: any = { req: {}, res: {}, query: {} };
const home = { redirect: { destination: '/', permanent: false } };

describe('admin page access', () => {
  beforeEach(() => jest.clearAllMocks());

  it('redirects signed-out visitors without a user lookup', async () => {
    getServerSession.mockResolvedValue(null);
    expect(await storagePage(ctx)).toEqual(home);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it.each([[null], [{ tier: 'free' }], [{ tier: 'plus' }]])('redirects a user whose stored record is %p', async (row) => {
    getServerSession.mockResolvedValue({ user: { id: 'u1' } });
    prisma.user.findUnique.mockResolvedValue(row);
    expect(await storagePage(ctx)).toEqual(home);
  });

  it('admits admins by stored tier and passes their id and super-admin status', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u9' } });
    prisma.user.findUnique.mockResolvedValue({ tier: 'admin' });
    expect(await storagePage(ctx)).toEqual({ props: {} });
    expect(prisma.user.findUnique).toHaveBeenLastCalledWith({ where: { id: 'u9' }, select: { tier: true } });
    expect(((await usersPage(ctx)) as any).props).toMatchObject({ currentUserId: 'u9', isSuperAdmin: false });

    prisma.user.findUnique.mockResolvedValue({ tier: 'super_admin' });
    expect(((await usersPage(ctx)) as any).props).toMatchObject({ currentUserId: 'u9', isSuperAdmin: true });
  });
});
