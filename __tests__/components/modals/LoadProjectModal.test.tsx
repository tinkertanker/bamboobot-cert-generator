import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { LoadProjectModal } from '@/components/modals/LoadProjectModal';
import { ProjectStorage } from '@/lib/project-storage';
import type { Positions, EmailConfig } from '@/types/certificate';

global.URL.createObjectURL = jest.fn(() => 'blob:mock-url');
global.URL.revokeObjectURL = jest.fn();

describe('LoadProjectModal', () => {
  const positions: Positions = {
    name: { x: 100, y: 200, fontSize: 16, fontFamily: 'Helvetica', color: '#000000', alignment: 'center', isVisible: true },
  };
  const emailConfig: EmailConfig = {
    senderName: 'Test Sender',
    subject: 'Your Certificate',
    message: 'Here is your certificate',
    deliveryMethod: 'download',
    isConfigured: true,
  };
  const tableData = [
    { name: 'John Doe', email: 'john@example.com', date: '2024-01-01' },
    { name: 'Jane Smith', email: 'jane@example.com', date: '2024-01-02' },
  ];

  let project1Id: string;
  let project2Id: string;

  const defaultProps = {
    isOpen: true,
    onClose: jest.fn(),
    onLoadProject: jest.fn(),
    onProjectDeleted: jest.fn(),
  };

  beforeEach(async () => {
    localStorage.clear();
    jest.clearAllMocks();

    const isoSpy = jest.spyOn(Date.prototype, 'toISOString');
    isoSpy.mockReturnValue('2026-01-01T10:00:00.000Z');
    const second = await ProjectStorage.saveProject(
      'Template 2',
      positions,
      ['name', 'date'],
      '',
      'missing.pdf',
      [{ name: 'Alice', date: '2024-01-03' }],
      undefined,
      { isCloudStorage: false, provider: 'local' }
    );
    project2Id = second.id!;

    isoSpy.mockReturnValue('2026-01-02T10:00:00.000Z');
    const first = await ProjectStorage.saveProject(
      'Template 1',
      positions,
      ['name', 'email', 'date'],
      '/temp_images/certificate.jpg',
      'certificate.pdf',
      tableData,
      emailConfig,
      { isCloudStorage: false, provider: 'local' }
    );
    project1Id = first.id!;
    isoSpy.mockRestore();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('removes the dialog and releases the scroll lock when closed', async () => {
    const { rerender } = render(<LoadProjectModal {...defaultProps} />);
    expect(screen.getByRole('dialog', { name: 'Projects' })).toBeInTheDocument();
    await screen.findByText('Template 1');
    expect(document.body.style.overflow).toBe('hidden');

    rerender(<LoadProjectModal {...defaultProps} isOpen={false} />);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe('');
  });

  it('loads real localStorage projects and displays details on open', async () => {
    render(<LoadProjectModal {...defaultProps} />);

    expect(await screen.findByText('Template 1')).toBeInTheDocument();
    expect(screen.getByText('Template 2')).toBeInTheDocument();
    expect(screen.getByText('3 columns')).toBeInTheDocument();
    expect(screen.getByText('Email configured')).toBeInTheDocument();
    expect(screen.getByText('Certificate image missing')).toBeInTheDocument();
  });

  it('selects template on click', async () => {
    render(<LoadProjectModal {...defaultProps} />);

    const template1 = await screen.findByRole('button', { name: 'Template 1', pressed: false });
    fireEvent.click(screen.getByText('Template 1').closest('div[class*="border"]')!);
    expect(template1).toHaveAttribute('aria-pressed', 'true');
  });

  it('loads the selected project round-tripped from localStorage', async () => {
    render(<LoadProjectModal {...defaultProps} />);

    fireEvent.click((await screen.findByText('Template 1')).closest('div[class*="border"]')!);
    fireEvent.click(screen.getByRole('button', { name: 'Load Project' }));

    expect(defaultProps.onLoadProject).toHaveBeenCalledWith(
      expect.objectContaining({
        id: project1Id,
        name: 'Template 1',
        positions,
        columns: ['name', 'email', 'date'],
        tableData,
        emailConfig,
      })
    );
    await waitFor(() => expect(defaultProps.onClose).toHaveBeenCalled());
  });

  it('keeps the modal open and shows an error when restoring a project rejects', async () => {
    const onLoadProject = async () => { throw new Error('Invalid layout'); };
    render(<LoadProjectModal {...defaultProps} onLoadProject={onLoadProject} />);
    fireEvent.click(await screen.findByText('Template 1'));
    fireEvent.click(screen.getByRole('button', { name: 'Load Project' }));
    expect(await screen.findByText('Failed to load project')).toBeInTheDocument();
    expect(defaultProps.onClose).not.toHaveBeenCalled();
  });

  it('deletes a project from localStorage after confirmation', async () => {
    render(<LoadProjectModal {...defaultProps} />);

    await screen.findByText('Template 1');
    const deleteButtons = screen.getAllByTitle('Delete project');
    fireEvent.click(deleteButtons[0]);

    fireEvent.click(screen.getByText('Confirm'));

    await waitFor(() => {
      expect(defaultProps.onProjectDeleted).toHaveBeenCalledWith(project1Id);
    });
    expect(ProjectStorage.loadProject(project1Id)).toBeNull();
    expect(screen.queryByText('Template 1')).not.toBeInTheDocument();
    expect(screen.getByText('Template 2')).toBeInTheDocument();
  });

  it('exports a real project JSON blob from localStorage with includeImage enabled', async () => {
    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch;
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
    let downloadedName = '';
    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloadedName = this.download;
    });
    try {
      render(<LoadProjectModal {...defaultProps} />);

      await screen.findByText('Template 1');
      fireEvent.click(screen.getAllByTitle('Export project')[0]);

      await waitFor(() => {
        expect(global.URL.createObjectURL).toHaveBeenCalledTimes(1);
        expect(clickSpy).toHaveBeenCalledTimes(1);
      });
      expect(global.fetch).toHaveBeenCalledWith('/temp_images/certificate.jpg');
      expect(downloadedName).toBe('Template_1_project.json');
      const blob = (global.URL.createObjectURL as jest.Mock).mock.calls[0][0] as Blob;
      expect(blob.type).toBe('application/json');
    } finally {
      global.fetch = originalFetch;
      warnSpy.mockRestore();
      clickSpy.mockRestore();
    }
  });

  it('imports a real exported project file into localStorage and refreshes the list', async () => {
    const exported = await ProjectStorage.exportProject(project1Id, false);
    expect(exported.success).toBe(true);

    const file = new File([exported.data!], 'project.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: jest.fn().mockResolvedValue(exported.data!) });

    render(<LoadProjectModal {...defaultProps} />);
    await screen.findByText('Template 1');

    const importInput = screen.getByLabelText('Import project file');
    fireEvent.change(importInput, { target: { files: [file] } });

    expect(await screen.findByText('Template 1 (Imported)')).toBeInTheDocument();
    const stored = await ProjectStorage.listProjects();
    expect(stored.map(p => p.name)).toContain('Template 1 (Imported)');
  });

  it('opens the file picker from the Import button', async () => {
    render(<LoadProjectModal {...defaultProps} />);
    await screen.findByText('Template 1');

    const importInput = screen.getByLabelText('Import project file') as HTMLInputElement;
    const clickSpy = jest.spyOn(importInput, 'click');
    fireEvent.click(screen.getByRole('button', { name: /Import/ }));

    expect(clickSpy).toHaveBeenCalled();
  });

  it('shows empty state when localStorage has no saved projects', async () => {
    localStorage.clear();
    render(<LoadProjectModal {...defaultProps} />);

    expect(await screen.findByText('No saved projects found')).toBeInTheDocument();
    expect(screen.getByText(/Create a project by configuring/)).toBeInTheDocument();
  });

  it('handles load project error when the stored item vanishes', async () => {
    render(<LoadProjectModal {...defaultProps} />);

    fireEvent.click((await screen.findByText('Template 1')).closest('div[class*="border"]')!);
    ProjectStorage.deleteProject(project1Id);
    fireEvent.click(screen.getByRole('button', { name: 'Load Project' }));

    expect(await screen.findByText('Failed to load project')).toBeInTheDocument();
  });

  it('disables load button when no template selected', async () => {
    render(<LoadProjectModal {...defaultProps} />);
    await screen.findByText('Template 1');

    expect(screen.getByRole('button', { name: 'Load Project' })).toBeDisabled();
  });

  it('closes modal on cancel', async () => {
    render(<LoadProjectModal {...defaultProps} />);
    await screen.findByText('Template 1');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(defaultProps.onClose).toHaveBeenCalled();
  });

  it('shows an error when importing invalid JSON without modifying localStorage', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation();
    const file = new File(['{"not":"a-project"}'], 'bad.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: jest.fn().mockResolvedValue('{"not":"a-project"}') });

    try {
      render(<LoadProjectModal {...defaultProps} />);
      await screen.findByText('Template 1');

      fireEvent.change(screen.getByLabelText('Import project file'), { target: { files: [file] } });

      expect(await screen.findByText('Invalid project file')).toBeInTheDocument();
      expect(await ProjectStorage.listProjects()).toHaveLength(2);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('handles export error', async () => {
    jest.spyOn(ProjectStorage, 'exportProject').mockResolvedValue({
      success: false,
      error: 'Failed to export',
    });

    render(<LoadProjectModal {...defaultProps} />);
    await screen.findByText('Template 1');

    fireEvent.click(screen.getAllByTitle('Export project')[0]);

    expect(await screen.findByText('Failed to export')).toBeInTheDocument();
  });
});
