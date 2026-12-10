import { test, expect } from '@playwright/test';
import { attachErrorTracker, enableDevMode, openApp } from './helpers';

test.describe('/app editor workflows', () => {
  test('dismisses the onboarding tutorial, remembers dismissal across reload, and reopens from the header', async ({ page }) => {
    const errors = attachErrorTracker(page);

    await page.goto('/app');
    await expect(page).toHaveURL(/\/app(?:$|\?)/);
    await expect(page.getByRole('heading', { name: 'Bamboobot', level: 1, exact: true })).toBeVisible();

    const skipButton = page.getByRole('button', { name: 'Skip Tutorial' });
    await expect(skipButton).toBeVisible();
    await skipButton.click();
    await expect(skipButton).toBeHidden();

    // Dismissal persists in localStorage across reload.
    await page.reload();
    await expect(page).toHaveURL(/\/app(?:$|\?)/);
    await expect(page.getByRole('heading', { name: 'Bamboobot', level: 1, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Skip Tutorial' })).toBeHidden();

    // The header Tutorial button can reopen and close the tutorial cleanly.
    await page.getByRole('button', { name: 'Tutorial' }).click();
    await expect(page.getByRole('button', { name: 'Skip Tutorial' })).toBeVisible();
    await page.getByRole('button', { name: 'Close tutorial' }).click();
    await expect(page.getByRole('button', { name: 'Skip Tutorial' })).toBeHidden();

    errors.assertClean();
  });

  test('toggles developer tools disclosure with focus management and loads Dev Mode presets', async ({ page }) => {
    const errors = attachErrorTracker(page);
    await openApp(page);

    const openDevTools = page.getByRole('button', { name: 'Open developer tools' });
    await expect(openDevTools).toHaveAttribute('aria-expanded', 'false');
    await openDevTools.click();

    const devToolsRegion = page.getByRole('region', { name: 'Developer tools' });
    await expect(devToolsRegion).toBeVisible();
    const minimiseDevTools = devToolsRegion.getByRole('button', { name: 'Minimise developer tools' });
    await expect(minimiseDevTools).toBeFocused();
    await expect(minimiseDevTools).toHaveAttribute('aria-expanded', 'true');

    await devToolsRegion.getByRole('checkbox', { name: 'Dev Mode' }).check();
    await expect(page.getByAltText('Certificate background')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('tab', { name: 'Formatting' })).toBeVisible();
    await expect(page.getByRole('tab', { name: /Email/ })).toBeVisible();
    await expect(
      page.getByRole('banner').getByRole('button', { name: 'Generate', exact: true })
    ).toBeEnabled();

    await minimiseDevTools.click();
    await expect(devToolsRegion).toBeHidden();
    await expect(openDevTools).toBeFocused();
    await expect(page.getByAltText('Certificate background')).toBeVisible();

    errors.assertClean();
  });

  test('pastes TSV rows, navigates preview entries, and updates field formatting controls', async ({ page }) => {
    const errors = attachErrorTracker(page);
    await openApp(page);
    await enableDevMode(page);

    // Switch out of Dev Mode's CSV checkbox to test tab-separated input parsing.
    const csvCheckbox = page.getByRole('checkbox', { name: /CSV mode/i });
    if (await csvCheckbox.isChecked()) {
      await csvCheckbox.uncheck();
    }

    const dataTextarea = page.getByRole('textbox', { name: 'Certificate data' });
    await dataTextarea.fill([
      'Name\tAward\tEmail',
      'Ada Lovelace\tFirst Prize\tada@example.test',
      'Grace Hopper\tDistinction\tgrace@example.test',
      'Alan Turing\tHonours\talan@example.test',
    ].join('\n'));

    await expect(page.getByRole('tab', { name: /Email/ })).toBeVisible();
    const nameField = page.getByRole('button', { name: /^Name text field\./ });
    await expect(nameField).toHaveText('Ada Lovelace');

    // Navigate entries via accessible entry controls.
    await page.getByRole('button', { name: 'Next entry' }).click();
    await expect(nameField).toHaveText('Grace Hopper');
    await page.getByRole('button', { name: 'Last entry' }).click();
    await expect(nameField).toHaveText('Alan Turing');
    await page.getByRole('button', { name: 'First entry' }).click();
    await expect(nameField).toHaveText('Ada Lovelace');

    // Switch to Formatting tab and toggle accessible controls on the selected field.
    await page.getByRole('tab', { name: 'Formatting' }).click();
    const formattingPanel = page.getByRole('tabpanel', { name: 'Formatting' });
    await expect(formattingPanel).toBeVisible();

    const boldButton = formattingPanel.getByRole('button', { name: 'Bold' });
    const initialBold = await boldButton.getAttribute('aria-pressed');
    await boldButton.click();
    await expect(boldButton).toHaveAttribute('aria-pressed', initialBold === 'true' ? 'false' : 'true');

    const alignRight = formattingPanel.getByRole('button', { name: 'Align right' });
    await alignRight.click();
    await expect(alignRight).toHaveAttribute('aria-pressed', 'true');

    // Switch to Email tab and confirm email configuration UI mounts.
    await page.getByRole('tab', { name: /Email/ }).click();
    await expect(page.getByRole('tabpanel', { name: /Email/ })).toBeVisible();

    errors.assertClean();
  });

  test('saves, reloads, restores, and deletes a project via localStorage modals', async ({ page }) => {
    const errors = attachErrorTracker(page);
    await openApp(page);
    await enableDevMode(page);

    const projectName = 'E2E Round Trip Project';
    const dataTextarea = page.getByRole('textbox', { name: 'Certificate data' });
    await dataTextarea.fill('Name,Course\nKatherine Johnson,Orbital Mechanics');
    const nameField = page.getByRole('button', { name: /^Name text field\./ });
    await expect(nameField).toHaveText('Katherine Johnson');

    // Save project through the Save Project modal.
    await page.getByRole('button', { name: 'Save project' }).click();
    const saveDialog = page.getByRole('dialog', { name: 'Save Project' });
    await expect(saveDialog).toBeVisible();
    await saveDialog.getByLabel('Project Name').fill(projectName);
    await saveDialog.getByRole('button', { name: 'Save Project' }).click();
    await expect(saveDialog).toBeHidden();
    await expect(page.getByRole('button', { name: `Save to "${projectName}"` })).toBeVisible();

    // Reload cleanly, open the Load Project modal, and restore the saved project.
    await page.reload();
    await expect(page).toHaveURL(/\/app(?:$|\?)/);
    await expect(page.getByRole('heading', { name: 'Bamboobot', level: 1, exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'More project options' }).click();
    await page.getByRole('menuitem', { name: 'Open project…' }).click();

    const projectsDialog = page.getByRole('dialog', { name: 'Projects' });
    await expect(projectsDialog).toBeVisible();
    const savedRow = projectsDialog.getByRole('button', { name: projectName, exact: true });
    await expect(savedRow).toBeVisible();
    await savedRow.click();
    await projectsDialog.getByRole('button', { name: 'Load Project' }).click();
    await expect(projectsDialog).toBeHidden();

    // Verify both the template image and custom row restored.
    await expect(page.getByAltText('Certificate background')).toBeVisible({ timeout: 15_000 });
    await expect(nameField).toHaveText('Katherine Johnson');

    // Delete the saved project with confirmation.
    await page.getByRole('button', { name: 'More project options' }).click();
    await page.getByRole('menuitem', { name: 'Open project…' }).click();
    await expect(projectsDialog).toBeVisible();
    await projectsDialog.getByRole('button', { name: `Delete ${projectName}` }).click();
    await projectsDialog.getByRole('button', { name: `Confirm delete ${projectName}` }).click();
    await expect(projectsDialog.getByRole('button', { name: projectName, exact: true })).toHaveCount(0);

    errors.assertClean();
  });

  test('keeps canvas text fields stable on click and moves them with arrow keys', async ({ page }) => {
    const errors = attachErrorTracker(page);
    await openApp(page);
    await enableDevMode(page);

    const nameField = page.getByRole('button', { name: /^Name text field\./ });
    await expect(nameField).toBeVisible();

    const beforeClick = await nameField.boundingBox();
    expect(beforeClick).not.toBeNull();

    await nameField.click();
    const afterClick = await nameField.boundingBox();
    expect(afterClick).not.toBeNull();
    expect(Math.abs(afterClick!.x - beforeClick!.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(afterClick!.y - beforeClick!.y)).toBeLessThanOrEqual(2);

    // Select via keyboard and nudge right + down.
    await nameField.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown');

    await expect
      .poll(async () => {
        const box = await nameField.boundingBox();
        return Boolean(box && box.x > afterClick!.x && box.y > afterClick!.y);
      })
      .toBe(true);

    errors.assertClean();
  });
});
