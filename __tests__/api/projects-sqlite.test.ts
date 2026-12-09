/** @jest-environment node */
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';
import type { PrismaClient } from '@prisma/client';
import httpMocks from 'node-mocks-http';
import { fixtureTimestamp, projectSummaryFixtures } from '../helpers/project-summary-fixtures';

let activeUserId: string | null = 'fixture';

jest.mock('@/lib/auth/requireAuth', () => ({
  requireAuth: async (_req: unknown, res: { status: (code: number) => { json: (body: unknown) => void } }) => {
    if (!activeUserId) {
      res.status(401).json({ message: 'Unauthorized' });
      return null;
    }
    return { user: { id: activeUserId } };
  },
}));

describe('projects API in native SQLite', () => {
  const directory = mkdtempSync(join(tmpdir(), 'project-order-'));
  const previousUrl = process.env.DATABASE_URL;
  let prisma: PrismaClient;
  let projects: typeof import('@/pages/api/projects/index').default;
  let project: typeof import('@/pages/api/projects/[id]').default;
  let importProjects: typeof import('@/pages/api/projects/import').default;
  beforeAll(async () => {
    process.env.DATABASE_URL = `file:${join(directory, 'test.db')}`;
    execFileSync('node_modules/.bin/prisma', ['db', 'push', '--skip-generate'], { env: process.env, stdio: 'pipe' });
    prisma = require('@/lib/server/prisma').default;
    projects = require('@/pages/api/projects/index').default;
    project = require('@/pages/api/projects/[id]').default;
    importProjects = require('@/pages/api/projects/import').default;
    await prisma.user.create({ data: { id: 'fixture', tier: 'plus', tierSource: 'manual' } });
  }, 30000);
  beforeEach(() => {
    activeUserId = 'fixture';
  });
  afterAll(async () => {
    await prisma?.$disconnect();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
    rmSync(directory, { recursive: true, force: true });
  });

  it('rejects unauthenticated requests and enforces ownership on update and delete', async () => {
    await prisma.user.create({ data: { id: 'other', tier: 'plus', tierSource: 'manual' } });
    try {
      activeUserId = null;
      const unauth = httpMocks.createResponse();
      await projects(httpMocks.createRequest({ method: 'GET' }), unauth);
      expect(unauth.statusCode).toBe(401);

      activeUserId = 'fixture';
      const foreign = await prisma.project.create({
        data: { ownerId: 'other', name: 'Other project', data: { secret: true } },
      });
      const own = await prisma.project.create({
        data: { ownerId: 'fixture', name: 'My project', data: { v: 1 } },
      });

      const badPut = httpMocks.createResponse();
      await project(httpMocks.createRequest({ method: 'PUT', query: { id: foreign.id }, body: { name: 'Stolen', data: {} } }), badPut);
      expect(badPut.statusCode).toBe(404);
      expect(await prisma.project.findUniqueOrThrow({ where: { id: foreign.id }, select: { name: true, data: true } }))
        .toEqual({ name: 'Other project', data: { secret: true } });

      const badDelete = httpMocks.createResponse();
      await project(httpMocks.createRequest({ method: 'DELETE', query: { id: foreign.id } }), badDelete);
      expect(badDelete.statusCode).toBe(404);
      expect(await prisma.project.findUnique({ where: { id: foreign.id } })).not.toBeNull();

      const invalidData = httpMocks.createResponse();
      await project(httpMocks.createRequest({ method: 'PUT', query: { id: own.id }, body: { data: 'str' } }), invalidData);
      expect(invalidData.statusCode).toBe(400);
      expect(await prisma.project.findUniqueOrThrow({ where: { id: own.id }, select: { name: true, data: true } }))
        .toEqual({ name: 'My project', data: { v: 1 } });

      const goodPut = httpMocks.createResponse();
      await project(httpMocks.createRequest({ method: 'PUT', query: { id: own.id }, body: { name: 'Renamed', data: { v: 2 } } }), goodPut);
      expect(goodPut.statusCode).toBe(200);
      expect(goodPut._getJSONData().project).toMatchObject({ id: own.id, ownerId: 'fixture', name: 'Renamed', data: { v: 2 } });

      const goodDelete = httpMocks.createResponse();
      await project(httpMocks.createRequest({ method: 'DELETE', query: { id: own.id } }), goodDelete);
      expect(goodDelete.statusCode).toBe(204);
      expect(await prisma.project.findUnique({ where: { id: own.id } })).toBeNull();
    } finally {
      await prisma.project.deleteMany();
      await prisma.user.deleteMany({ where: { id: 'other' } });
    }
  });

  it('enforces tier limits, ignores client-supplied owner fields, and validates import batch size', async () => {
    await prisma.user.update({ where: { id: 'fixture' }, data: { tier: 'free' } });
    try {
      const oversized = Array.from({ length: 101 }, (_, i) => ({ name: `p${i}` }));
      const oversizedRes = httpMocks.createResponse();
      await importProjects(httpMocks.createRequest({ method: 'POST', body: { projects: oversized } }), oversizedRes);
      expect(oversizedRes.statusCode).toBe(400);

      const tooManyImport = httpMocks.createResponse();
      await importProjects(httpMocks.createRequest({ method: 'POST', body: { projects: [{ name: 'a' }, { name: 'b' }] } }), tooManyImport);
      expect(tooManyImport.statusCode).toBe(403);
      expect(await prisma.project.count()).toBe(0);

      const created = httpMocks.createResponse();
      await projects(httpMocks.createRequest({
        method: 'POST',
        body: { name: ' A ', data: { x: 1 }, ownerId: 'someone-else', clientProjectId: { evil: true } },
      }), created);
      expect(created.statusCode).toBe(201);
      const saved = await prisma.project.findUniqueOrThrow({ where: { id: created._getJSONData().project.id } });
      expect(saved).toMatchObject({ ownerId: 'fixture', name: 'A', data: { x: 1 }, clientProjectId: null });

      const overLimit = httpMocks.createResponse();
      await projects(httpMocks.createRequest({ method: 'POST', body: { name: 'Second', data: {} } }), overLimit);
      expect(overLimit.statusCode).toBe(403);
      expect(await prisma.project.count()).toBe(1);
    } finally {
      await prisma.project.deleteMany();
      await prisma.user.update({ where: { id: 'fixture' }, data: { tier: 'plus' } });
    }
  });

  it('keeps project data when retrying a duplicate-name import against the real unique constraint', async () => {
    try {
      await prisma.project.create({ data: { ownerId: 'fixture', name: 'Dup', data: { existing: true } } });
      const res = httpMocks.createResponse();
      await importProjects(httpMocks.createRequest({
        method: 'POST',
        body: { projects: [{ id: 'local-1', name: 'Dup', tableData: [{ a: 1 }] }] },
      }), res);

      expect(res.statusCode).toBe(200);
      expect(res._getJSONData()).toEqual({ imported: 1, importedIds: ['local-1'] });
      const imported = await prisma.project.findFirstOrThrow({
        where: { ownerId: 'fixture', clientProjectId: 'local-1' },
      });
      expect(imported.name).toMatch(/^Dup \(Imported \d{4}-\d{2}-\d{2}\)$/);
      expect(imported.data).toEqual({ id: 'local-1', name: 'Dup', tableData: [{ a: 1 }] });
    } finally {
      await prisma.project.deleteMany();
    }
  });

  it('rejects empty replay identities without acknowledging discarded payloads', async () => {
    const importProjects = require('@/pages/api/projects/import').default;
    for (const clientProjectId of ['', '   ', 'x'.repeat(201)]) {
      for (const name of ['Alice', 'Bob']) {
        const res = httpMocks.createResponse();
        await projects(httpMocks.createRequest({ method: 'POST', body: { name, data: { recipient: name }, clientProjectId } }), res);
        expect(res.statusCode).toBe(400);
        const imported = httpMocks.createResponse();
        await importProjects(httpMocks.createRequest({ method: 'POST', body: { projects: [{ id: clientProjectId, name }] } }), imported);
        expect(imported.statusCode).toBe(400);
      }
    }
    expect(await prisma.project.count()).toBe(0);
    const ids = [];
    for (const name of ['Alice', 'Bob']) {
      const created = httpMocks.createResponse();
      const body = { name, data: { recipient: name }, clientProjectId: `local-${name}` };
      await projects(httpMocks.createRequest({ method: 'POST', body }), created);
      expect(created.statusCode).toBe(201);
      const id = created._getJSONData().project.id;
      ids.push(id);
      const replay = httpMocks.createResponse();
      await projects(httpMocks.createRequest({ method: 'POST', body }), replay);
      expect(replay.statusCode).toBe(200);
      expect(replay._getJSONData().project.id).toBe(id);
      const reloaded = httpMocks.createResponse();
      await project(httpMocks.createRequest({ method: 'GET', query: { id } }), reloaded);
      expect(reloaded._getJSONData().project.data).toEqual({ recipient: name });
    }
    expect(new Set(ids).size).toBe(2);
    expect(await prisma.project.count()).toBe(2);
    await prisma.project.deleteMany();
  });

  it('acknowledges only semantically identical POST replays, including concurrent conflicts', async () => {
    const post = async (name: string, data: object) => {
      const res = httpMocks.createResponse();
      await projects(httpMocks.createRequest({ method: 'POST', body: { name, data, clientProjectId: 'replay-contract' } }), res);
      return res;
    };
    try {
      const created = await post('Alice', { recipient: 'Alice', options: { size: 12, tags: ['a', 'b'] } });
      expect(created.statusCode).toBe(201);
      // Object key order is irrelevant, array order and value types are not.
      expect((await post('Alice', { options: { tags: ['a', 'b'], size: 12 }, recipient: 'Alice' })).statusCode).toBe(200);
      for (const [name, data] of [
        ['Alice', { recipient: 'Bob', options: { size: 12, tags: ['a', 'b'] } }],
        ['Carol', { recipient: 'Alice', options: { size: 12, tags: ['a', 'b'] } }],
        ['Alice', { recipient: 'Alice', options: { size: '12', tags: ['a', 'b'] } }],
        ['Alice', { recipient: 'Alice', options: { size: 12, tags: ['b', 'a'] } }],
      ] as const) expect((await post(name, data)).statusCode).toBe(409);
      const reloaded = httpMocks.createResponse();
      await project(httpMocks.createRequest({ method: 'GET', query: { id: created._getJSONData().project.id } }), reloaded);
      expect(reloaded._getJSONData().project.data).toEqual({ recipient: 'Alice', options: { size: 12, tags: ['a', 'b'] } });
      await prisma.project.deleteMany();
      const names = ['Concurrent Alice', 'Concurrent Bob'];
      const results: Array<{ statusCode: number }> = await Promise.all(names.map(name => post(name, { recipient: name })));
      expect(results.map(res => res.statusCode).sort()).toEqual([201, 409]);
      const winner = results.findIndex(res => res.statusCode === 201);
      expect(await prisma.project.findMany({ select: { name: true, data: true } }))
        .toEqual([{ name: names[winner], data: { recipient: names[winner] } }]);
    } finally { await prisma.project.deleteMany(); }
  });

  it('confirms import content, not just its ID, across batches, retries and concurrent requests', async () => {
    const importProjects = require('@/pages/api/projects/import').default;
    const alice = { id: 'import-replay', name: 'Alice', tableData: [{ Name: 'Alice' }], options: { size: 12, tags: ['a', 'b'] } };
    const post = async (inputs: object[]) => {
      const res = httpMocks.createResponse();
      await importProjects(httpMocks.createRequest({ method: 'POST', body: { projects: inputs } }), res);
      return res;
    };
    try {
      // A duplicate ID cannot ambiguously confirm two different browser copies.
      const batch = await post([alice, { ...alice, name: 'Bob' }]);
      expect(batch.statusCode).toBe(409);
      expect(batch._getJSONData().importedIds).toEqual([]);
      expect(await prisma.project.count()).toBe(0);

      expect((await post([alice, alice]))._getJSONData()).toEqual({ imported: 1, importedIds: [alice.id] });
      const equivalent = { options: { tags: ['a', 'b'], size: 12 }, tableData: [{ Name: 'Alice' }], name: 'Alice', id: alice.id };
      expect((await post([equivalent]))._getJSONData()).toEqual({ imported: 0, importedIds: [alice.id] });
      for (const changed of [
        { ...alice, name: 'Bob' },
        { ...alice, tableData: [{ Name: 'Bob' }] },
        { ...alice, options: { size: '12', tags: ['a', 'b'] } },
        { ...alice, options: { size: 12, tags: ['b', 'a'] } },
      ]) {
        const conflict = await post([changed]);
        expect(conflict.statusCode).toBe(409);
        expect(conflict._getJSONData().importedIds).not.toContain(alice.id);
      }
      expect(await prisma.project.findMany({ select: { data: true } })).toEqual([{ data: alice }]);

      // Retrying after a partially persisted request confirms its existing copy
      // and admits only the missing one, even when its display name needs a suffix.
      const second = { ...alice, id: 'second-import' };
      expect((await post([alice, second]))._getJSONData()).toEqual({ imported: 1, importedIds: [alice.id, second.id] });
      expect((await post([second]))._getJSONData()).toEqual({ imported: 0, importedIds: [second.id] });
      expect(await prisma.project.count()).toBe(2);

      await prisma.project.deleteMany();
      const inputs = [alice, { ...alice, name: 'Bob', tableData: [{ Name: 'Bob' }] }];
      const replies = await Promise.all(inputs.map(input => post([input])));
      expect(replies.map((res: { statusCode: number }) => res.statusCode).sort()).toEqual([200, 409]);
      const winner = replies.findIndex((res: { statusCode: number }) => res.statusCode === 200);
      expect(replies[1 - winner]._getJSONData().importedIds).not.toContain(alice.id);
      expect(await prisma.project.findMany({ select: { data: true } })).toEqual([{ data: inputs[winner] }]);
    } finally { await prisma.project.deleteMany(); }
  });

  it('counts equivalent batch IDs once against the remaining import capacity', async () => {
    const importProjects = require('@/pages/api/projects/import').default;
    await prisma.user.update({ where: { id: 'fixture' }, data: { tier: 'free' } });
    try {
      const input = { id: 'one-slot', name: 'Alice', tableData: [{ Name: 'Alice' }] };
      for (const imported of [1, 0]) {
        const res = httpMocks.createResponse();
        await importProjects(httpMocks.createRequest({ method: 'POST', body: { projects: [input, input] } }), res);
        expect(res.statusCode).toBe(200);
        expect(res._getJSONData()).toEqual({ imported, importedIds: [input.id] });
      }
      expect(await prisma.project.count()).toBe(1);
    } finally {
      await prisma.project.deleteMany();
      await prisma.user.update({ where: { id: 'fixture' }, data: { tier: 'plus' } });
    }
  });

  it('derives list summaries in SQL with the former JavaScript semantics', async () => {
    try {
      for (const [index, fixture] of projectSummaryFixtures.entries()) {
        await prisma.project.create({ data: { ownerId: 'fixture', name: fixture.name, data: fixture.data as object,
          createdAt: fixtureTimestamp(index), updatedAt: fixtureTimestamp(index) } });
      }
      await prisma.user.create({ data: { id: 'other' } });
      await prisma.project.create({ data: { ownerId: 'other', name: 'Not mine', data: {} } });
      const listed = httpMocks.createResponse();
      await projects(httpMocks.createRequest({ method: 'GET' }), listed);
      expect(listed.statusCode).toBe(200);
      expect(listed._getJSONData().projects.map(({ id, ...rest }: { id: string }) => rest)).toEqual(
        projectSummaryFixtures.map((fixture, index) => ({ name: fixture.name, ...fixture.summary,
          createdAt: fixtureTimestamp(index).toISOString(), updatedAt: fixtureTimestamp(index).toISOString() })).reverse());
    } finally {
      await prisma.project.deleteMany();
      await prisma.user.deleteMany({ where: { id: 'other' } });
    }
  });

  it('lists the most recently edited project first across legacy and atomic creates', async () => {
    const legacy = await prisma.project.create({ data: { ownerId: 'fixture', name: 'Legacy', data: {},
      createdAt: new Date('2025-01-01'), updatedAt: new Date('2025-01-01') } });
    const ids = [legacy.id];
    for (const name of ['Older', 'Newer']) {
      const res = httpMocks.createResponse();
      await projects(httpMocks.createRequest({ method: 'POST', body: { name, data: {} } }), res);
      expect(res.statusCode).toBe(201);
      ids.push(res._getJSONData().project.id);
    }
    for (const id of [ids[1], legacy.id]) {
      await new Promise(resolve => setTimeout(resolve, 20));
      const updated = httpMocks.createResponse();
      await project(httpMocks.createRequest({ method: 'PUT', query: { id }, body: { data: { edited: true } } }), updated);
      expect(updated.statusCode).toBe(200);
      const listed = httpMocks.createResponse();
      await projects(httpMocks.createRequest({ method: 'GET' }), listed);
      expect(listed._getJSONData().projects[0].id).toBe(id);
      const reloaded = httpMocks.createResponse();
      await project(httpMocks.createRequest({ method: 'GET', query: { id } }), reloaded);
      expect(reloaded._getJSONData().project.data).toEqual({ edited: true });
    }
  });
});
