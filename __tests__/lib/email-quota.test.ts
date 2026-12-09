/** @jest-environment node */
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';
import type { PrismaClient } from '@prisma/client';

describe('atomic email and PDF quota reservation in SQLite', () => {
  const directory = mkdtempSync(join(tmpdir(), 'email-quota-'));
  const previousUrl = process.env.DATABASE_URL;
  let prisma: PrismaClient;
  let tiers: typeof import('@/lib/server/tiers');

  beforeAll(async () => {
    process.env.DATABASE_URL = `file:${join(directory, 'test.db')}`;
    execFileSync('node_modules/.bin/prisma', ['db', 'push', '--skip-generate'], { env: process.env, stdio: 'pipe' });
    prisma = require('@/lib/server/prisma').default;
    tiers = require('@/lib/server/tiers');
  }, 30000);

  beforeEach(async () => {
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
    rmSync(directory, { recursive: true, force: true });
  });

  function todayUtc(hour = 12) {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, 0, 0));
  }

  async function seedUser(overrides: Partial<{
    id: string;
    email: string | null;
    tier: string;
    tierSource: string;
    dailyEmailCount: number;
    lifetimeEmailCount: number;
    dailyPdfCount: number;
    lifetimePdfCount: number;
    lastUsageReset: Date;
  }> = {}) {
    return prisma.user.create({
      data: {
        id: overrides.id ?? 'u1',
        email: overrides.email ?? 'owner@example.test',
        tier: overrides.tier ?? 'plus',
        tierSource: overrides.tierSource ?? 'manual',
        dailyEmailCount: overrides.dailyEmailCount ?? 0,
        lifetimeEmailCount: overrides.lifetimeEmailCount ?? 0,
        dailyPdfCount: overrides.dailyPdfCount ?? 0,
        lifetimePdfCount: overrides.lifetimePdfCount ?? 0,
        lastUsageReset: overrides.lastUsageReset ?? todayUtc(),
      },
    });
  }

  it('reserves the actual recipient count atomically and returns the accounting epoch', async () => {
    const seeded = await seedUser({ dailyEmailCount: 95, lifetimeEmailCount: 200 });

    const result = await tiers.reserveEmailUsage('u1', 5);

    expect(result).toMatchObject({
      allowed: true,
      limit: 100,
      current: 100,
      reservationDay: seeded.lastUsageReset,
    });
    expect(await prisma.user.findUniqueOrThrow({
      where: { id: 'u1' },
      select: { dailyEmailCount: true, lifetimeEmailCount: true },
    })).toEqual({ dailyEmailCount: 100, lifetimeEmailCount: 205 });
  });

  it('admits only callers that fit within the remaining daily email quota under contention', async () => {
    await seedUser({ dailyEmailCount: 90, lifetimeEmailCount: 90 });

    const results = await Promise.all(
      Array.from({ length: 6 }, () => tiers.reserveEmailUsage('u1', 5))
    );

    expect(results.filter(r => r.allowed)).toHaveLength(2);
    expect(results.filter(r => !r.allowed)).toHaveLength(4);
    expect(await prisma.user.findUniqueOrThrow({
      where: { id: 'u1' },
      select: { dailyEmailCount: true, lifetimeEmailCount: true },
    })).toEqual({ dailyEmailCount: 100, lifetimeEmailCount: 100 });
  });

  it('cannot reserve email quota for the free tier', async () => {
    await seedUser({ tier: 'free', tierSource: 'env' });

    await expect(tiers.reserveEmailUsage('u1', 1)).resolves.toMatchObject({
      allowed: false,
      limit: 0,
      current: 0,
    });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: 'u1' } })).dailyEmailCount).toBe(0);
  });

  it('preflights capacity without incrementing usage', async () => {
    await seedUser({ dailyEmailCount: 99, lifetimeEmailCount: 99 });

    await expect(tiers.checkEmailUsageAvailability('u1', 2)).resolves.toMatchObject({
      allowed: false,
      limit: 100,
      current: 99,
    });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: 'u1' } })).dailyEmailCount).toBe(99);
  });

  it('rejects non-positive and non-integer recipient counts before touching the database', async () => {
    await seedUser();
    const findSpy = jest.spyOn(prisma.user, 'findUnique');
    const updateSpy = jest.spyOn(prisma.user, 'updateMany');
    try {
      for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        await expect(tiers.reserveEmailUsage('u1', bad)).rejects.toThrow('Recipient count must be a positive integer');
        await expect(tiers.checkEmailUsageAvailability('u1', bad)).rejects.toThrow('Recipient count must be a positive integer');
      }
      expect(findSpy).not.toHaveBeenCalled();
      expect(updateSpy).not.toHaveBeenCalled();
    } finally {
      findSpy.mockRestore();
      updateSpy.mockRestore();
    }
  });

  it('denies quota for an unknown user without throwing', async () => {
    await expect(tiers.reserveEmailUsage('ghost', 1)).resolves.toMatchObject({
      allowed: false,
      limit: 0,
      current: 0,
    });
  });

  it('rejects a single request larger than the whole daily cap without mutating counts', async () => {
    await seedUser({ dailyEmailCount: 0, lifetimeEmailCount: 10 });

    await expect(tiers.reserveEmailUsage('u1', 101)).resolves.toMatchObject({
      allowed: false,
      limit: 100,
      current: 0,
    });
    expect(await prisma.user.findUniqueOrThrow({
      where: { id: 'u1' },
      select: { dailyEmailCount: true, lifetimeEmailCount: true },
    })).toEqual({ dailyEmailCount: 0, lifetimeEmailCount: 10 });
  });

  it('reserves for an unlimited tier without a daily-count cap', async () => {
    await seedUser({ id: 'admin-1', tier: 'admin', tierSource: 'manual', dailyEmailCount: 5000, lifetimeEmailCount: 5000 });

    const result = await tiers.reserveEmailUsage('admin-1', 10_000);

    expect(result).toMatchObject({ allowed: true, limit: null, current: 15_000 });
    expect(await prisma.user.findUniqueOrThrow({
      where: { id: 'admin-1' },
      select: { dailyEmailCount: true, lifetimeEmailCount: true },
    })).toEqual({ dailyEmailCount: 15_000, lifetimeEmailCount: 15_000 });
  });

  it('resets stale daily counters at the UTC day boundary before reserving', async () => {
    const yesterday = new Date(todayUtc(0).getTime() - 60_000);
    await seedUser({ dailyEmailCount: 100, lifetimeEmailCount: 100, dailyPdfCount: 10, lastUsageReset: yesterday });

    const result = await tiers.reserveEmailUsage('u1', 3);

    expect(result).toMatchObject({ allowed: true, limit: 100, current: 3 });
    expect(await prisma.user.findUniqueOrThrow({
      where: { id: 'u1' },
      select: { dailyEmailCount: true, lifetimeEmailCount: true, dailyPdfCount: true },
    })).toEqual({ dailyEmailCount: 3, lifetimeEmailCount: 103, dailyPdfCount: 0 });
  });

  it('atomically compensates same-day unsent emails without touching a newer UTC day', async () => {
    const epoch = todayUtc(12);
    await seedUser({ dailyEmailCount: 5, lifetimeEmailCount: 12, lastUsageReset: epoch });

    await tiers.releaseEmailUsageReservation('u1', 2, epoch);
    expect(await prisma.user.findUniqueOrThrow({
      where: { id: 'u1' },
      select: { dailyEmailCount: true, lifetimeEmailCount: true },
    })).toEqual({ dailyEmailCount: 3, lifetimeEmailCount: 10 });

    // A compensation for yesterday must not subtract from today's daily count.
    const yesterday = new Date(todayUtc(0).getTime() - 60_000);
    await tiers.releaseEmailUsageReservation('u1', 2, yesterday);
    expect(await prisma.user.findUniqueOrThrow({
      where: { id: 'u1' },
      select: { dailyEmailCount: true, lifetimeEmailCount: true },
    })).toEqual({ dailyEmailCount: 3, lifetimeEmailCount: 8 });

    // Non-positive counts and underflow-inducing releases are ignored cleanly.
    await tiers.releaseEmailUsageReservation('u1', 0, epoch);
    await tiers.releaseEmailUsageReservation('u1', -3, epoch);
    await tiers.releaseEmailUsageReservation('u1', 9, epoch);
    expect(await prisma.user.findUniqueOrThrow({
      where: { id: 'u1' },
      select: { dailyEmailCount: true, lifetimeEmailCount: true },
    })).toEqual({ dailyEmailCount: 3, lifetimeEmailCount: 8 });
  });

  it('fails closed when a concurrent tier or tierSource change occurs before reservation commits', async () => {
    const cases = [
      {
        id: 'u-tier',
        initial: { tier: 'plus', tierSource: 'manual', dailyEmailCount: 10, lifetimeEmailCount: 10 },
        mutation: { tier: 'free' },
        expectedAfter: { tier: 'free', tierSource: 'manual', dailyEmailCount: 10, lifetimeEmailCount: 10 },
      },
      {
        id: 'u-source',
        initial: { tier: 'admin', tierSource: 'manual', dailyEmailCount: 10, lifetimeEmailCount: 10 },
        mutation: { tierSource: 'env' },
        expectedAfter: { tier: 'admin', tierSource: 'env', dailyEmailCount: 10, lifetimeEmailCount: 10 },
      },
    ];

    for (const c of cases) {
      await seedUser({ id: c.id, email: `${c.id}@example.test`, ...c.initial });
      const realUpdateMany = prisma.user.updateMany.bind(prisma.user);
      let intercepted = false;
      const spy = jest.spyOn(prisma.user, 'updateMany').mockImplementation((async (args: Parameters<typeof realUpdateMany>[0]) => {
        if (!intercepted && args?.where && 'lastUsageReset' in args.where && args.where.lastUsageReset instanceof Date) {
          intercepted = true;
          await realUpdateMany({
            where: { id: c.id },
            data: c.mutation,
          });
        }
        return realUpdateMany(args);
      }) as unknown as typeof prisma.user.updateMany);
      try {
        const result = await tiers.reserveEmailUsage(c.id, 2);
        expect(intercepted).toBe(true);
        expect(result.allowed).toBe(false);
        expect(await prisma.user.findUniqueOrThrow({
          where: { id: c.id },
          select: { tier: true, tierSource: true, dailyEmailCount: true, lifetimeEmailCount: true },
        })).toEqual(c.expectedAfter);
      } finally {
        spy.mockRestore();
      }
    }
  });

  it('fails closed when a concurrent midnight reset changes lastUsageReset before reservation commits', async () => {
    const seeded = await seedUser({ dailyEmailCount: 10, lifetimeEmailCount: 10 });
    const realUpdateMany = prisma.user.updateMany.bind(prisma.user);
    let intercepted = false;
    const spy = jest.spyOn(prisma.user, 'updateMany').mockImplementation((async (args: Parameters<typeof realUpdateMany>[0]) => {
      if (!intercepted && args?.where && 'lastUsageReset' in args.where && args.where.lastUsageReset instanceof Date) {
        intercepted = true;
        // Simulate a concurrent midnight reset updating lastUsageReset right before our increment.
        await realUpdateMany({
          where: { id: 'u1' },
          data: { dailyEmailCount: 0, lastUsageReset: new Date(seeded.lastUsageReset.getTime() + 1000) },
        });
      }
      return realUpdateMany(args);
    }) as unknown as typeof prisma.user.updateMany);
    try {
      const result = await tiers.reserveEmailUsage('u1', 2);
      expect(intercepted).toBe(true);
      expect(result).toMatchObject({ allowed: false, limit: 100, current: 0 });
      expect(await prisma.user.findUniqueOrThrow({
        where: { id: 'u1' },
        select: { dailyEmailCount: true, lifetimeEmailCount: true },
      })).toEqual({ dailyEmailCount: 0, lifetimeEmailCount: 10 });
    } finally {
      spy.mockRestore();
    }
  });

  it('admits only one concurrent PDF batch for the last free-tier allowance', async () => {
    await seedUser({ tier: 'free', tierSource: 'env', dailyPdfCount: 9, lifetimePdfCount: 9 });

    const results = await Promise.all(
      Array.from({ length: 6 }, () => tiers.reservePdfUsage('u1'))
    );

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await prisma.user.findUniqueOrThrow({
      where: { id: 'u1' },
      select: { dailyPdfCount: true, lifetimePdfCount: true },
    })).toEqual({ dailyPdfCount: 10, lifetimePdfCount: 10 });
    expect(await tiers.reservePdfUsage('ghost')).toBe(false);
  });
});
