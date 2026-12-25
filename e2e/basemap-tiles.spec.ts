import { test, expect } from '@playwright/test';

test.describe('ベースマップタイル設定', () => {
  test('Light / Dark / Satellite で API キー不要のタイル URL が使用され、Carto に依存しない', async ({ page }) => {
    const requestedTileUrls: URL[] = [];

    await page.route('https://**/*', (route) => {
      requestedTileUrls.push(new URL(route.request().url()));
      return route.abort();
    });

    await page.goto('/');
    await page.locator('input[type=file]').setInputFiles({
      name: 'timeline.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify([
          { point: 'geo:35.68,139.76', timestamp: '2025-01-01T01:00:00Z' },
          { point: 'geo:35.69,139.77', timestamp: '2025-01-01T02:00:00Z' },
        ])
      ),
    });

    const hasService = (service: string) =>
      requestedTileUrls.some(
        (u) => u.hostname === 'server.arcgisonline.com' && u.pathname.includes(`/${service}/MapServer/tile/`)
      );
    const hasOnlyArcGisHosts = () =>
      requestedTileUrls.length > 0 && requestedTileUrls.every((u) => u.hostname === 'server.arcgisonline.com');

    // デフォルト Light テーマのタイルリクエストを確認
    await expect.poll(() => hasService('Canvas/World_Light_Gray_Base')).toBe(true);
    await expect.poll(() => hasService('Canvas/World_Light_Gray_Reference')).toBe(true);
    expect(hasOnlyArcGisHosts()).toBe(true);

    // Dark テーマに切り替え
    requestedTileUrls.length = 0;
    await page.getByTitle('設定', { exact: true }).click();
    await page.getByRole('button', { name: 'dark', exact: true }).click();

    await expect.poll(() => hasService('Canvas/World_Dark_Gray_Base')).toBe(true);
    await expect.poll(() => hasService('Canvas/World_Dark_Gray_Reference')).toBe(true);
    expect(hasOnlyArcGisHosts()).toBe(true);

    // Satellite テーマに切り替え
    requestedTileUrls.length = 0;
    await page.getByRole('button', { name: 'satellite', exact: true }).click();

    await expect.poll(() => hasService('World_Imagery')).toBe(true);
    expect(hasOnlyArcGisHosts()).toBe(true);
  });
});
