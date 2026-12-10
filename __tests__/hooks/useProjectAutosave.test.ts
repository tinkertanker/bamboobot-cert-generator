import { renderHook, act, waitFor } from '@testing-library/react';
import { useProjectAutosave } from '@/hooks/useProjectAutosave';
import { ProjectStorage } from '@/lib/project-storage';
import type { Positions, EmailConfig } from '@/types/certificate';

type AutosaveProps = Parameters<typeof useProjectAutosave>[0];

jest.useFakeTimers();

describe('useProjectAutosave', () => {
  const mockPositions: Positions = {
    name: { x: 100, y: 200 },
    date: { x: 300, y: 400 },
  };
  
  const mockColumns = ['name', 'date'];
  
  const mockTableData = [
    { name: 'John Doe', date: '2025-07-27' },
    { name: 'Jane Smith', date: '2025-07-28' }
  ];
  
  const mockEmailConfig: EmailConfig = {
    senderName: 'Test Sender',
    subject: 'Test Certificate',
    message: 'Your certificate is attached',
    deliveryMethod: 'download',
    isConfigured: true,
  };

  const defaultProps: AutosaveProps = {
    positions: mockPositions,
    columns: mockColumns,
    tableData: mockTableData,
    emailConfig: mockEmailConfig,
    certificateImageUrl: '/test-image.jpg',
    certificateFilename: 'test-cert.pdf',
  };

  async function seedExistingProject(name = 'Existing Template'): Promise<string> {
    const saved = await ProjectStorage.saveProject(
      name,
      mockPositions,
      mockColumns,
      '/test-image.jpg',
      'test-cert.pdf',
      mockTableData,
      mockEmailConfig,
      { isCloudStorage: false, provider: 'local' }
    );
    return saved.id!;
  }

  beforeEach(() => {
    localStorage.clear();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.restoreAllMocks();
  });

  describe('Session Name Generation', () => {
    it('generates a unique session name on initialization', () => {
      const { result } = renderHook(() => useProjectAutosave(defaultProps));
      
      expect(result.current.sessionName).toMatch(/^Session \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
    });
  });

  describe('Autosave Functionality', () => {
    it('persists an existing project update to localStorage only after the full 10s debounce', async () => {
      const existingId = await seedExistingProject();
      const onAutosave = jest.fn();
      const { result, rerender } = renderHook(
        (props) => useProjectAutosave(props),
        {
          initialProps: {
            ...defaultProps,
            onAutosave,
            currentProjectId: existingId,
            currentProjectName: 'Existing Template',
          },
        }
      );

      const newPositions = { ...mockPositions, name: { x: 150, y: 250 } };
      const updatedColumns = ['name', 'date', 'award'];
      const updatedTableData = [{ name: 'Grace Hopper', date: '2026-12-10', award: 'Honours' }];
      const updatedEmailConfig: EmailConfig = {
        ...mockEmailConfig,
        subject: 'Updated Certificate Subject',
      };
      rerender({
        ...defaultProps,
        positions: newPositions,
        columns: updatedColumns,
        tableData: updatedTableData,
        emailConfig: updatedEmailConfig,
        certificateImageUrl: '/updated-image.jpg',
        certificateFilename: 'updated-cert.pdf',
        onAutosave,
        currentProjectId: existingId,
        currentProjectName: 'Existing Template',
      });

      await act(async () => {
        jest.advanceTimersByTime(9999);
        await Promise.resolve();
      });
      expect(ProjectStorage.loadProject(existingId)?.positions).toEqual(mockPositions);

      await act(async () => {
        jest.advanceTimersByTime(1);
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(onAutosave).toHaveBeenCalledWith(existingId);
      });
      expect(ProjectStorage.loadProject(existingId)).toMatchObject({
        id: existingId,
        positions: newPositions,
        columns: updatedColumns,
        tableData: updatedTableData,
        emailConfig: updatedEmailConfig,
        certificateImage: {
          url: '/updated-image.jpg',
          filename: 'updated-cert.pdf',
          isCloudStorage: false,
          storageProvider: 'local',
        },
      });
      expect(result.current.lastAutosaved).toBeInstanceOf(Date);
    });

    it('debounces rapid changes into a single persisted update with the latest positions', async () => {
      const existingId = await seedExistingProject();
      const updateSpy = jest.spyOn(ProjectStorage, 'updateProject');
      const { rerender } = renderHook(
        (props) => useProjectAutosave(props),
        { initialProps: defaultProps }
      );

      rerender({
        ...defaultProps,
        positions: { ...mockPositions, name: { x: 110, y: 210 } },
        currentProjectId: existingId,
        currentProjectName: 'Existing Template',
      });
      act(() => { jest.advanceTimersByTime(1000); });

      rerender({
        ...defaultProps,
        positions: { ...mockPositions, name: { x: 120, y: 220 } },
        currentProjectId: existingId,
        currentProjectName: 'Existing Template',
      });
      act(() => { jest.advanceTimersByTime(1000); });

      rerender({
        ...defaultProps,
        positions: { ...mockPositions, name: { x: 130, y: 230 } },
        currentProjectId: existingId,
        currentProjectName: 'Existing Template',
      });

      expect(updateSpy).not.toHaveBeenCalled();

      await act(async () => {
        jest.advanceTimersByTime(10000);
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(updateSpy).toHaveBeenCalledTimes(1);
      });
      expect(ProjectStorage.loadProject(existingId)?.positions).toEqual({
        ...mockPositions,
        name: { x: 130, y: 230 },
      });
    });

    it('does not autosave when no certificate is loaded', async () => {
      const { rerender } = renderHook(
        (props) => useProjectAutosave(props),
        {
          initialProps: {
            ...defaultProps,
            certificateImageUrl: null,
            certificateFilename: null,
          },
        }
      );

      rerender({
        ...defaultProps,
        certificateImageUrl: null,
        certificateFilename: null,
        positions: { ...mockPositions, name: { x: 150, y: 250 } },
      });

      act(() => {
        jest.advanceTimersByTime(10000);
      });

      expect(await ProjectStorage.listProjects()).toHaveLength(0);
    });

    it('creates one session project in localStorage and skips structurally equal rerenders', async () => {
      const saveSpy = jest.spyOn(ProjectStorage, 'saveProject');
      const { result, rerender } = renderHook(
        (props) => useProjectAutosave(props),
        { initialProps: defaultProps }
      );

      const newPositions = { ...mockPositions, name: { x: 150, y: 250 } };
      rerender({ ...defaultProps, positions: newPositions });

      await act(async () => {
        jest.advanceTimersByTime(10000);
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(saveSpy).toHaveBeenCalledTimes(1);
      });
      const projects = await ProjectStorage.listProjects();
      expect(projects).toHaveLength(1);
      expect(ProjectStorage.loadProject(projects[0].id)).toMatchObject({
        name: result.current.sessionName,
        positions: newPositions,
        columns: mockColumns,
        tableData: mockTableData,
        emailConfig: mockEmailConfig,
        certificateImage: {
          url: '/test-image.jpg',
          filename: 'test-cert.pdf',
          isCloudStorage: false,
          storageProvider: 'local',
        },
      });

      saveSpy.mockClear();

      rerender({ ...defaultProps, positions: { ...newPositions } });
      await act(async () => {
        jest.advanceTimersByTime(10000);
        await Promise.resolve();
      });

      expect(saveSpy).not.toHaveBeenCalled();
      expect(await ProjectStorage.listProjects()).toHaveLength(1);
    });

    it('sets isAutosaving during an in-flight save operation', async () => {
      let resolveSave: (value: { success: boolean }) => void;
      const savePromise = new Promise<{ success: boolean }>((resolve) => {
        resolveSave = resolve;
      });
      jest.spyOn(ProjectStorage, 'updateProject').mockReturnValue(savePromise);

      const { result, rerender } = renderHook(() => useProjectAutosave({
        ...defaultProps,
        currentProjectId: 'existing-template-id',
        currentProjectName: 'Existing Template',
      }));

      rerender({
        ...defaultProps,
        positions: { ...mockPositions, name: { x: 150, y: 250 } },
        currentProjectId: 'existing-template-id',
        currentProjectName: 'Existing Template',
      });

      await act(async () => {
        jest.advanceTimersByTime(10000);
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(result.current.isAutosaving).toBe(true);
      });

      await act(async () => {
        resolveSave!({ success: true });
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(result.current.isAutosaving).toBe(false);
      });
    });

    it('handles autosave errors gracefully', async () => {
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      jest.spyOn(ProjectStorage, 'updateProject').mockRejectedValue(new Error('Save failed'));

      const { result, rerender } = renderHook(() => useProjectAutosave({
        ...defaultProps,
        currentProjectId: 'existing-template-id',
        currentProjectName: 'Existing Template',
      }));

      rerender({
        ...defaultProps,
        positions: { ...mockPositions, name: { x: 150, y: 250 } },
        currentProjectId: 'existing-template-id',
        currentProjectName: 'Existing Template',
      });

      act(() => {
        jest.advanceTimersByTime(10000);
      });

      await waitFor(() => {
        expect(consoleErrorSpy).toHaveBeenCalledWith('Autosave failed:', expect.any(Error));
      });

      expect(result.current.isAutosaving).toBe(false);
      expect(result.current.lastAutosaved).toBeNull();
    });
  });

  describe('Manual Save', () => {
    it('persists a project with custom name into localStorage', async () => {
      const { result } = renderHook(() => useProjectAutosave(defaultProps));

      let saveResult: { success: boolean; id?: string; error?: string } | undefined;
      await act(async () => {
        saveResult = await result.current.manualSave('My Custom Template');
      });

      expect(saveResult?.success).toBe(true);
      expect(saveResult?.id).toEqual(expect.any(String));
      expect(ProjectStorage.loadProject(saveResult!.id!)).toMatchObject({
        name: 'My Custom Template',
        positions: mockPositions,
        columns: mockColumns,
        tableData: mockTableData,
        emailConfig: mockEmailConfig,
      });
      expect(result.current.lastAutosaved).toBeInstanceOf(Date);
    });

    it('returns error when no certificate is loaded', async () => {
      const { result } = renderHook(() => useProjectAutosave({
        ...defaultProps,
        certificateImageUrl: null,
        certificateFilename: null,
      }));

      let saveResult;
      await act(async () => {
        saveResult = await result.current.manualSave('My Template');
      });

      expect(saveResult).toEqual({ success: false, error: 'No certificate image to save' });
      expect(await ProjectStorage.listProjects()).toHaveLength(0);
    });

    it('handles save errors', async () => {
      jest.spyOn(ProjectStorage, 'saveProject').mockResolvedValue({
        success: false,
        error: 'Storage error',
      });

      const { result } = renderHook(() => useProjectAutosave(defaultProps));

      let saveResult;
      await act(async () => {
        saveResult = await result.current.manualSave('My Template');
      });

      expect(saveResult).toEqual({ success: false, error: 'Storage error' });
    });
  });

  describe('Email Config Handling', () => {
    it('persists without emailConfig when null', async () => {
      const { result } = renderHook(() => useProjectAutosave({
        ...defaultProps,
        emailConfig: null,
      }));

      let saveResult: { success: boolean; id?: string } | undefined;
      await act(async () => {
        saveResult = await result.current.manualSave('No Email Template');
      });

      const loaded = ProjectStorage.loadProject(saveResult!.id!);
      expect(loaded?.name).toBe('No Email Template');
      expect(loaded?.emailConfig).toBeUndefined();
    });
  });

  describe('Cleanup', () => {
    it('clears timeout on unmount without writing to localStorage', async () => {
      const { unmount, rerender } = renderHook(() => useProjectAutosave(defaultProps));

      rerender({ ...defaultProps, positions: { ...mockPositions, name: { x: 150, y: 250 } } });
      unmount();

      act(() => {
        jest.advanceTimersByTime(10000);
      });

      expect(await ProjectStorage.listProjects()).toHaveLength(0);
    });
  });
});