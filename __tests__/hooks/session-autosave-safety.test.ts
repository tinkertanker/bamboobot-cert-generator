import { renderHook, act } from '@testing-library/react';
import { useState } from 'react';
import { useSession } from 'next-auth/react';
import { useTableData } from '@/hooks/useTableData';
import { useProjectAutosave } from '@/hooks/useProjectAutosave';
import { useSessionAutosave } from '@/hooks/useSessionAutosave';
import { useProjectManagement } from '@/hooks/useProjectManagement';
import { ProjectStorage } from '@/lib/project-storage';
import { SessionStorage } from '@/lib/session-storage';
import { OWNER_KEY, QUARANTINE_PREFIX } from '@/lib/storage/account-scope';
import type { Positions, EmailConfig } from '@/types/certificate';

describe('session and project autosave data-loss safety', () => {
  it.each([undefined, 'alice'])('reuses a verified recovery copy across reloads for %s without a saved project', async (ownerId) => {
    localStorage.clear();
    const sessionMock = jest.mocked(useSession);
    sessionMock.mockReturnValue(ownerId
      ? { status: 'authenticated', data: { user: { id: ownerId, tier: 'free', dailyPdfCount: 0, dailyEmailCount: 0 }, expires: '' }, update: jest.fn() }
      : { status: 'unauthenticated', data: null, update: jest.fn() });
    if (ownerId) localStorage.setItem(OWNER_KEY, ownerId);
    const key = 'bamboobot_current_session_v1';
    const original = '{"tableInput":"Recoverable Alice"';
    localStorage.setItem(key, original);
    const archived = (session: string) => JSON.stringify(ownerId
      ? { version: 1, ownerId, session } : { [key]: session });
    const mount = () => renderHook(() => {
      const table = useTableData();
      const project = useProjectManagement({
        setPositions: () => {}, setUploadedFileUrl: () => {}, setUploadedFile: () => {}, setEmailConfig: () => {},
        loadSessionData: table.loadSessionData, uploadToServer: async () => undefined,
        showToast: () => {}, manualSave: async () => ({ success: true }),
        uploadedFileUrl: null, uploadedFile: null, positions: {}, emailConfig: {} as EmailConfig,
        tableData: table.tableData, automaticTextColorResult: null,
        clearFile: () => {}, clearPositions: () => {}, clearDragState: () => {}, clearData: table.clearData,
      });
      useSessionAutosave({ ...table,
        enabled: project.hasManuallySaved && !project.sessionAutosaveBlocked && table.tableData.length > 0 });
      return project;
    });
    const archives = () => Object.keys(localStorage).filter(name => name.startsWith(QUARANTINE_PREFIX))
      .map(name => localStorage.getItem(name));
    try {
      for (let reload = 0; reload < 3; reload++) {
        const { result, unmount } = mount();
        try {
          await act(async () => {});
          expect(result.current.currentProjectId).toBeNull();
          expect(result.current.sessionAutosaveBlocked).toBe(false);
          expect(localStorage.getItem(key)).toBe(original);
          expect(archives()).toEqual([archived(original)]);
        } finally { unmount(); }
      }
      // A different rejected value must retain its own recovery copy.
      const changed = '{"tableInput":"Recoverable Bob"';
      localStorage.setItem(key, changed);
      const changedMount = mount();
      try { await act(async () => {}); } finally { changedMount.unmount(); }
      expect(archives()).toEqual(expect.arrayContaining([
        archived(original), archived(changed),
      ]));
      expect(archives()).toHaveLength(2);

      // Existing verified bytes remain usable even when storage cannot grow.
      jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
      const fullMount = mount();
      try {
        await act(async () => {});
        expect(fullMount.result.current.sessionAutosaveBlocked).toBe(false);
        expect(localStorage.getItem(key)).toBe(changed);
        expect(archives()).toHaveLength(2);
      } finally { fullMount.unmount(); }

      jest.spyOn(Storage.prototype, 'key').mockImplementation(() => { throw new Error('SecurityError'); });
      const unreadableMount = mount();
      try {
        await act(async () => {});
        expect(unreadableMount.result.current.sessionAutosaveBlocked).toBe(true);
        expect(localStorage.getItem(key)).toBe(changed);
        expect(archives()).toHaveLength(2);
      } finally { unreadableMount.unmount(); }
    } finally {
      jest.restoreAllMocks();
      sessionMock.mockReturnValue({ status: 'unauthenticated', data: null, update: jest.fn() });
      localStorage.clear();
    }
  });

  it.each(['parser', 'corrupt JSON', 'invalid shape', 'invalid timestamp'].flatMap(sessionKind =>
    ['success', 'write failure', 'verification failure'].map(archiveResult => [sessionKind, archiveResult])
  ))('preserves %s sessions and saved projects through autosave with archive %s', async (sessionKind, archiveResult) => {
    jest.useFakeTimers();
    localStorage.clear();
    const saved = await ProjectStorage.saveProject('Alice', { Name: { x: 50, y: 50 } }, ['Name'], '/image.png', 'image.png', [{ Name: 'Alice' }]);
    SessionStorage.saveSession({ tableData: [], tableInput: 'Name\n' + 'x'.repeat(2001), useCSVMode: false, isFirstRowHeader: true });
    if (sessionKind === 'invalid timestamp') {
      const session = JSON.parse(localStorage.getItem('bamboobot_current_session_v1')!);
      localStorage.setItem('bamboobot_current_session_v1', JSON.stringify({ ...session, lastModified: 'not-a-date' }));
    } else if (sessionKind !== 'parser') {
      localStorage.setItem('bamboobot_current_session_v1', sessionKind === 'corrupt JSON'
        ? '{"tableInput":"Name\\nRecoverable Bob"'
        : JSON.stringify({ tableInput: 'Name\nRecoverable Bob', tableData: [{ Name: 'Recoverable Bob' }] }));
    }
    const rejectedSession = localStorage.getItem('bamboobot_current_session_v1')!;
    const originalSet = Storage.prototype.setItem;
    const originalGet = Storage.prototype.getItem;
    if (archiveResult === 'write failure') {
      jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
        if (key.startsWith(QUARANTINE_PREFIX)) throw new Error('QuotaExceededError');
        originalSet.call(this, key, value);
      });
    } else if (archiveResult === 'verification failure') {
      jest.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key) {
        return key.startsWith(QUARANTINE_PREFIX) ? null : originalGet.call(this, key);
      });
    }
    jest.advanceTimersByTime(1000);
    const { result, unmount } = renderHook(() => {
      const table = useTableData();
      const [positions, setPositions] = useState<Positions>({});
      const [url, setUrl] = useState<string | null>(null);
      const project = useProjectManagement({
        setPositions, setUploadedFileUrl: setUrl, setUploadedFile: () => {}, setEmailConfig: () => {},
        loadSessionData: table.loadSessionData, uploadToServer: async () => undefined,
        showToast: () => {}, manualSave: async () => ({ success: true }),
        uploadedFileUrl: url, uploadedFile: null, positions, emailConfig: {} as EmailConfig,
        tableData: table.tableData, automaticTextColorResult: null,
        clearFile: () => {}, clearPositions: () => {}, clearDragState: () => {}, clearData: table.clearData,
      });
      useProjectAutosave({ positions, columns: Object.keys(table.tableData[0] ?? {}), tableData: table.tableData,
        emailConfig: null, certificateImageUrl: url, certificateFilename: 'image.png',
        enabled: project.hasManuallySaved, currentProjectId: project.currentProjectId, currentProjectName: project.currentProjectName });
      useSessionAutosave({ ...table,
        enabled: project.hasManuallySaved && !project.sessionAutosaveBlocked && table.tableData.length > 0 });
      return { table, project };
    });
    try {
      await act(async () => {});
      await act(async () => { jest.advanceTimersByTime(11_000); });
      expect(result.current.project.currentProjectId).toBe(saved.id);
      expect(ProjectStorage.loadProject(saved.id!)?.tableData).toEqual([{ Name: 'Alice' }]);
      if (archiveResult === 'success') {
        expect(SessionStorage.loadSession()?.tableInput).toBe('Name\nAlice');
        const archive = Object.keys(localStorage).find(key => key.startsWith(QUARANTINE_PREFIX));
        expect(archive).toBeDefined();
        expect(JSON.parse(localStorage.getItem(archive!)!)).toEqual({ bamboobot_current_session_v1: rejectedSession });
      } else {
        expect(localStorage.getItem('bamboobot_current_session_v1')).toBe(rejectedSession);
      }
      // Legacy projects can predate admission bounds. Also exercise rejection
      // during parsing, after structurally valid project data passes admission.
      for (const column of ['x'.repeat(2001), 'Field\t'.repeat(101)]) {
        const legacy = { ...ProjectStorage.loadProject(saved.id!)!, id: 'bob', name: 'Bob',
          positions: { [column]: { x: 12, y: 34 } }, columns: [column], tableData: [{ [column]: 'Bob' }] };
        localStorage.setItem('bamboobot_project_v1_bob', JSON.stringify(legacy));
        await act(async () => { await expect(result.current.project.handleLoadProject(legacy)).rejects.toThrow(); });
        await act(async () => { jest.advanceTimersByTime(11_000); });
        expect(result.current.project.currentProjectId).toBe(saved.id);
        expect(ProjectStorage.loadProject(saved.id!)?.tableData).toEqual([{ Name: 'Alice' }]);
        expect(ProjectStorage.loadProject('bob')?.tableData).toEqual(legacy.tableData);
        expect(ProjectStorage.loadProject(saved.id!)?.positions).toMatchObject({ Name: { x: 50, y: 50 } });
      }
      // A normal JSON import can pass numeric bounds but fail position or asset
      // normalisation. Neither failure may commit its table before rejecting.
      for (const invalid of [
        { positions: { Name: { x: 12, y: 34, color: 123 } } },
        { certificateImage: { url: '/temp_images/u_fixture/bob.png', filename: 123 } },
      ]) {
        const imported = await ProjectStorage.importProject(JSON.stringify({ version: 1, project: {
          ...ProjectStorage.loadProject(saved.id!)!, name: 'Imported Bob', tableData: [{ Name: 'Bob' }], ...invalid,
        } }));
        expect(imported.success).toBe(true);
        const bob = ProjectStorage.loadProject(imported.id!)!;
        await act(async () => { await expect(result.current.project.handleLoadProject(bob)).rejects.toThrow(); });
        await act(async () => { jest.advanceTimersByTime(11_000); });
        expect(result.current.project.currentProjectId).toBe(saved.id);
        expect(ProjectStorage.loadProject(saved.id!)?.tableData).toEqual([{ Name: 'Alice' }]);
        expect(ProjectStorage.loadProject(saved.id!)?.positions).toMatchObject({ Name: { x: 50, y: 50 } });
        expect(ProjectStorage.loadProject(imported.id!)?.tableData).toEqual([{ Name: 'Bob' }]);
        if (archiveResult === 'success') expect(SessionStorage.loadSession()?.tableData).toEqual([{ Name: 'Alice' }]);
        else expect(localStorage.getItem('bamboobot_current_session_v1')).toBe(rejectedSession);
      }
      // A later manual save must not re-enable unsafe session autosave.
      act(() => { result.current.project.handleSaveProjectSuccess(saved.id!, 'Alice'); });
      await act(async () => { jest.advanceTimersByTime(11_000); });
      if (archiveResult !== 'success') expect(localStorage.getItem('bamboobot_current_session_v1')).toBe(rejectedSession);
    } finally { unmount(); jest.restoreAllMocks(); jest.useRealTimers(); localStorage.clear(); }
  });

  it('preserves an already saved project when a paste is rejected', async () => {
    jest.useFakeTimers();
    localStorage.clear();
    const positions = { Name: { x: 50, y: 50 } };
    const saved = await ProjectStorage.saveProject('Accepted', positions, ['Name'], '/image.png', 'image.png', [{ Name: 'Alice' }]);
    const { result, unmount } = renderHook(() => {
      const table = useTableData();
      useProjectAutosave({ positions, columns: Object.keys(table.tableData[0] ?? {}),
        tableData: table.tableData, emailConfig: null, certificateImageUrl: '/image.png',
        certificateFilename: 'image.png', currentProjectId: saved.id, currentProjectName: 'Accepted' });
      return table;
    });
    try {
      await act(async () => { await result.current.loadSessionData('Name\nAlice', false, true); });
      for (const length of [2001, 1_000_001]) {
        await act(async () => { await result.current.handleTableDataChange({ target: { value: 'x'.repeat(length) } } as React.ChangeEvent<HTMLTextAreaElement>); });
        await act(async () => { jest.advanceTimersByTime(11_000); });
        expect(result.current.dataError).toBeTruthy();
        expect(result.current.tableInput).toBe('Name\nAlice');
        expect(ProjectStorage.loadProject(saved.id!)?.tableData).toEqual([{ Name: 'Alice' }]);
      }
    } finally { unmount(); jest.useRealTimers(); localStorage.clear(); }
  });
});
