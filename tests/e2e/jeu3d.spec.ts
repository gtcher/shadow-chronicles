import { expect, test } from '@playwright/test';

test('le service worker du jeu 2D laisse passer le jeu 3D et ne le met pas en cache', async ({ page }) => {
  // Le moteur 3D n'a pas à démarrer ici : on ne vérifie que la page servie.
  await page.route('**/3d/index.js', (r) => r.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  });
  expect(await (await page.request.get('/sw.js')).text()).not.toContain('"3d/');
  await page.goto('/3d/index.html');
  await expect(page).toHaveTitle('Shadow Chronicles 3D');
  const cached = await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (n) => (await (await caches.open(n)).keys()).map((r) => r.url)))).flat());
  expect(cached.filter((u) => u.includes('/3d/'))).toEqual([]);
});
