import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SaveProjectModal } from '@/components/modals/SaveProjectModal';
import { ProjectStorage } from '@/lib/project-storage';
import type { Positions, EmailConfig } from '@/types/certificate';

// Mock storage config
jest.mock('@/lib/storage-config', () => ({
  __esModule: true,
  default: {
    isR2Enabled: false,
    isS3Enabled: false
  }
}));

describe('SaveProjectModal', () => {
  const mockPositions: Positions = {
    name: { x: 100, y: 200, fontSize: 16, fontFamily: 'Helvetica', color: '#000000', alignment: 'center', isVisible: true }
  };
  
  const mockColumns = ['name', 'date'];
  const mockEmailConfig: EmailConfig = {
    senderName: 'Test Sender',
    subject: 'Your Certificate',
    message: 'Here is your certificate',
    deliveryMethod: 'download',
    isConfigured: true
  };

  const defaultProps = {
    isOpen: true,
    onClose: jest.fn(),
    positions: mockPositions,
    columns: mockColumns,
    tableData: [
      { name: 'John Doe', date: '2024-01-01' },
      { name: 'Jane Smith', date: '2024-01-02' }
    ],
    certificateImageUrl: '/temp_images/certificate.jpg',
    certificateFilename: 'certificate.pdf',
    onSaveSuccess: jest.fn()
  };

  beforeEach(() => {
    localStorage.clear();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('renders when open', () => {
    render(<SaveProjectModal {...defaultProps} />);
    
    expect(screen.getByRole('heading', { name: 'Save Project' })).toBeInTheDocument();
    expect(screen.getByLabelText('Project Name')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('e.g. Annual Awards 2025')).toBeInTheDocument();
  });

  it('removes the dialog and releases the scroll lock when closed', () => {
    const { rerender } = render(<SaveProjectModal {...defaultProps} />);
    expect(screen.getByRole('dialog', { name: 'Save Project' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Project Name' })).toHaveFocus();
    expect(document.body.style.overflow).toBe('hidden');

    rerender(<SaveProjectModal {...defaultProps} isOpen={false} />);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe('');
  });

  it('displays template information correctly', () => {
    render(<SaveProjectModal {...defaultProps} emailConfig={mockEmailConfig} />);
    
    expect(screen.getByText('1 configured text field')).toBeInTheDocument();
    expect(screen.getByText('2 data columns')).toBeInTheDocument();
    expect(screen.getByText('Email configuration')).toBeInTheDocument();
    expect(screen.getByText(/Certificate image/)).toBeInTheDocument();
    expect(screen.getByText('Local')).toBeInTheDocument();
  });

  it('persists the project into localStorage and reloads identical data', async () => {
    render(<SaveProjectModal {...defaultProps} emailConfig={mockEmailConfig} />);
    
    const input = screen.getByLabelText('Project Name');
    fireEvent.change(input, { target: { value: 'My Test Template' } });
    
    const saveButton = screen.getByRole('button', { name: /Save Project/i });
    fireEvent.click(saveButton);
    
    await waitFor(() => {
      expect(defaultProps.onSaveSuccess).toHaveBeenCalledWith(expect.any(String), 'My Test Template');
      expect(defaultProps.onClose).toHaveBeenCalled();
    });

    const savedId = defaultProps.onSaveSuccess.mock.calls[0][0] as string;
    const loaded = ProjectStorage.loadProject(savedId);
    expect(loaded).toMatchObject({
      id: savedId,
      name: 'My Test Template',
      positions: mockPositions,
      columns: mockColumns,
      tableData: defaultProps.tableData,
      emailConfig: mockEmailConfig,
      certificateImage: {
        url: '/temp_images/certificate.jpg',
        filename: 'certificate.pdf',
        isCloudStorage: false,
        storageProvider: 'local',
      },
    });
  });

  it('disables save button when template name is empty', () => {
    render(<SaveProjectModal {...defaultProps} />);
    
    const buttons = screen.getAllByRole('button');
    const saveButton = buttons.find(btn => btn.textContent?.includes('Save Project'));
    expect(saveButton).toBeDefined();
    expect(saveButton).toBeDisabled();
    
    const input = screen.getByLabelText('Project Name');
    fireEvent.change(input, { target: { value: 'Test Template' } });
    
    expect(saveButton).not.toBeDisabled();
  });

  it('shows error when no certificate image', async () => {
    render(<SaveProjectModal {...defaultProps} certificateImageUrl={undefined} />);
    
    const input = screen.getByLabelText('Project Name');
    await userEvent.type(input, 'Test Template');
    
    const saveButton = screen.getByRole('button', { name: /Save Project/i });
    fireEvent.click(saveButton);
    
    await waitFor(() => {
      expect(screen.getByText('No certificate image found. Please upload a certificate first.')).toBeInTheDocument();
    });
    expect(await ProjectStorage.listProjects()).toHaveLength(0);
  });

  it('handles save error', async () => {
    jest.spyOn(ProjectStorage, 'saveProject').mockResolvedValue({
      success: false,
      error: 'Storage limit exceeded'
    });

    render(<SaveProjectModal {...defaultProps} />);
    
    const input = screen.getByLabelText('Project Name');
    await userEvent.type(input, 'Test Template');
    
    const saveButton = screen.getByRole('button', { name: /Save Project/i });
    fireEvent.click(saveButton);
    
    await waitFor(() => {
      expect(screen.getByText('Storage limit exceeded')).toBeInTheDocument();
    });
  });

  it('displays storage usage indicator from real localStorage', () => {
    render(<SaveProjectModal {...defaultProps} />);
    
    expect(screen.getByText('Browser storage')).toBeInTheDocument();
    expect(screen.getByText('0% used')).toBeInTheDocument();
  });

  it('shows warning when storage is nearly full', () => {
    jest.spyOn(ProjectStorage, 'getStorageInfo').mockReturnValue({
      used: 4.5 * 1024 * 1024,
      limit: 5 * 1024 * 1024,
      percentage: 90
    });

    render(<SaveProjectModal {...defaultProps} />);
    
    expect(screen.getByText('90% used')).toBeInTheDocument();
    expect(screen.getByText('Storage is nearly full. Consider deleting old projects.')).toBeInTheDocument();
  });

  it('saves project into localStorage when pressing Enter in the name input', async () => {
    render(<SaveProjectModal {...defaultProps} />);

    const input = screen.getByLabelText('Project Name');
    await userEvent.type(input, 'Enter Saved Project');

    fireEvent.submit(input);

    await waitFor(() => {
      expect(defaultProps.onSaveSuccess).toHaveBeenCalledWith(expect.any(String), 'Enter Saved Project');
    });
    const savedId = defaultProps.onSaveSuccess.mock.calls[0][0] as string;
    expect(ProjectStorage.loadProject(savedId)?.name).toBe('Enter Saved Project');
  });

  it('shows error on Enter when name is empty', async () => {
    const saveSpy = jest.spyOn(ProjectStorage, 'saveProject');
    render(<SaveProjectModal {...defaultProps} />);
    const input = screen.getByLabelText('Project Name');
    
    fireEvent.submit(input);
    
    await waitFor(() => {
      expect(screen.getByText('Please enter a project name')).toBeInTheDocument();
      expect(saveSpy).not.toHaveBeenCalled();
      expect(defaultProps.onClose).not.toHaveBeenCalled();
    });
  });

  it('does not trigger an extra save on Enter while saving', async () => {
    let resolveSave: (v?: unknown) => void = () => {};
    const pending = new Promise((resolve) => { resolveSave = resolve; });
    const saveSpy = jest.spyOn(ProjectStorage, 'saveProject')
      .mockImplementation(() => pending.then(() => ({ success: true, id: 'p1' })));

    render(<SaveProjectModal {...defaultProps} />);
    const input = screen.getByLabelText('Project Name');
    await userEvent.type(input, 'Slow Save');

    fireEvent.click(screen.getByRole('button', { name: /Save Project/i }));
    fireEvent.submit(input);
    expect(saveSpy).toHaveBeenCalledTimes(1);

    resolveSave();
    await waitFor(() => {
      expect(defaultProps.onSaveSuccess).toHaveBeenCalledWith('p1', 'Slow Save');
    });
  });

  it('disables save button when saving', async () => {
    let resolveSave: (v: { success: boolean; id?: string; error?: string }) => void = () => {};
    jest.spyOn(ProjectStorage, 'saveProject').mockImplementation(
      () => new Promise<{ success: boolean; id?: string; error?: string }>((resolve) => { resolveSave = resolve; })
    );

    render(<SaveProjectModal {...defaultProps} />);
    
    const input = screen.getByLabelText('Project Name');
    await userEvent.type(input, 'Test Template');
    
    const saveButton = screen.getByRole('button', { name: /Save Project/i });
    fireEvent.click(saveButton);
    
    expect(saveButton).toBeDisabled();
    expect(screen.getByText('Saving…')).toBeInTheDocument();

    resolveSave({ success: true, id: 'done' });
    await waitFor(() => expect(defaultProps.onClose).toHaveBeenCalled());
  });

  it('cancel button does not submit the form', () => {
    const saveSpy = jest.spyOn(ProjectStorage, 'saveProject');
    render(<SaveProjectModal {...defaultProps} />);
    
    const cancelButton = screen.getByRole('button', { name: 'Cancel' });
    expect(cancelButton).toHaveAttribute('type', 'button');
    
    fireEvent.click(cancelButton);
    expect(saveSpy).not.toHaveBeenCalled();
    expect(defaultProps.onClose).toHaveBeenCalled();
  });
});
