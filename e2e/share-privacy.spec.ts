import { test, expect } from '@playwright/test';

test('共有画像の軌跡に位置の丸めが反映される', async ({ page }) => {
  await page.route('https://**/*', route => route.abort());
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({
    name: 'timeline.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify([
      { point: 'geo:35.10,139.20', timestamp: '2025-01-01T01:00:00Z' },
      { point: 'geo:35.86,139.40', timestamp: '2025-01-01T02:00:00Z' },
      { point: 'geo:35.29,139.88', timestamp: '2025-01-01T03:00:00Z' },
    ])),
  });
  await page.getByTitle('設定', { exact: true }).click();
  await page.getByRole('button', { name: 'satellite', exact: true }).click();
  await page.getByRole('heading', { name: 'アプリ設定' }).locator('..').getByRole('button').click();
  await page.getByTestId('menu-toggle').click();
  await page.getByTitle('シェア', { exact: true }).click();

  const preview = page.getByRole('img', { name: 'Share preview' });
  await expect(preview).toBeVisible();
  const routeImage = async (level: string) => {
    const previousSrc = await preview.getAttribute('src');
    await page.getByRole('button', { name: level, exact: true }).click();
    await expect(preview).not.toHaveAttribute('src', previousSrc!);
    return preview.evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = 340;
      canvas.getContext('2d')!.drawImage(img, 0, 80, canvas.width, canvas.height,
        0, 0, canvas.width, canvas.height);
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
      let minX = canvas.width;
      let maxX = -1;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 2] < 160) continue;
        const x = (i / 4) % canvas.width;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
      }
      return { pixels: canvas.toDataURL(), routeWidth: maxX - minX + 1 };
    });
  };

  const unrounded = await routeImage('なし');
  const rounded = await routeImage('最大');
  expect(rounded.pixels === unrounded.pixels, 'バッジを除いた軌跡領域が変わる').toBe(false);
  // 3地点は、最大レベルでは同じ1度グリッドの中心に丸められる。
  expect(rounded.routeWidth).toBeGreaterThan(0);
  expect(rounded.routeWidth).toBeLessThan(40);
});
