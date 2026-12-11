import { expect, type Page } from '@playwright/test';

export interface PageErrorTracker {
  pageErrors: Error[];
  serverErrors: string[];
  assertClean: () => void;
}

/** Record uncaught page errors and HTTP 5xx responses for the lifetime of a test. */
export function attachErrorTracker(page: Page): PageErrorTracker {
  const pageErrors: Error[] = [];
  const serverErrors: string[] = [];

  page.on('pageerror', (error) => {
    pageErrors.push(error);
  });
  page.on('response', (response) => {
    if (response.status() >= 500) {
      serverErrors.push(`${response.status()} ${response.url()}`);
    }
  });

  return {
    pageErrors,
    serverErrors,
    assertClean() {
      expect(pageErrors, 'Expected no uncaught page errors').toEqual([]);
      expect(serverErrors, 'Expected no HTTP 5xx responses').toEqual([]);
    },
  };
}

/** Open `/app` and dismiss the first-run onboarding tutorial if shown. */
export async function openApp(page: Page): Promise<void> {
  await page.goto('/app');
  await expect(page).toHaveURL(/\/app(?:$|\?)/);
  await expect(page.getByRole('heading', { name: 'Bamboobot', level: 1, exact: true })).toBeVisible();

  const skipTutorial = page.getByRole('button', { name: 'Skip Tutorial' });
  if (await skipTutorial.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) {
    await skipTutorial.click();
    await expect(skipTutorial).toBeHidden();
  }
}

/** Expand the developer tools footer disclosure, enable Dev Mode, and wait for preset template + rows. */
export async function enableDevMode(page: Page): Promise<void> {
  const openDevTools = page.getByRole('button', { name: 'Open developer tools' });
  if (await openDevTools.isVisible()) {
    await openDevTools.click();
  }
  const devToolsRegion = page.getByRole('region', { name: 'Developer tools' });
  await expect(devToolsRegion).toBeVisible();

  const devModeCheckbox = devToolsRegion.getByRole('checkbox', { name: 'Dev Mode' });
  if (!(await devModeCheckbox.isChecked())) {
    await devModeCheckbox.check();
  }

  await expect(page.getByAltText('Certificate background')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('tab', { name: 'Formatting' })).toBeVisible();
  await expect(
    page.getByRole('banner').getByRole('button', { name: 'Generate', exact: true })
  ).toBeEnabled();
}
