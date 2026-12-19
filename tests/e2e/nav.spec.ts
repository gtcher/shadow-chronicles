import { test, expect, type Page } from '@playwright/test';
import { open, waitRun, type W } from './helpers';

/**
 * Pathfinding Recast : un ennemi placé derrière un pilier, face au héros immobile, doit le
 * contourner. Sans navmesh (`?nav=0`), il bute contre le décor. On mesure sur tous les décors
 * intérieurs de l'arène le taux d'arrivée et le temps moyen pour rejoindre le héros.
 */
async function trial(page: Page, query: string) {
  await open(page, query);
  await waitRun(page);
  if (!query.includes('nav=0')) await page.waitForFunction(() => (window as unknown as W).game.scenes.current.nav, null, { timeout: 30_000 });
  return page.evaluate(async () => {
    const g = (window as unknown as W).game; g.stop();
    const s = g.scenes.current, w = s.world;
    const st = (n: string) => [...w.stores.entries()].find(([k]: [{ name?: string }]) => k.name === n)?.[1];
    const T = st('Transform'), V = st('Velocity'), H = st('Health');
    const walls = s.physics.walls.filter((r: { w: number }) => r.w >= 60);
    const out: Array<{ wall: unknown; t: number; ok: boolean; path: number[] }> = [];
    let n = 0;
    // Sentinelle immobile dans un coin : la vague reste « active » (sinon l'intermission fige les ennemis).
    const sx = s.bounds.x + 80, sy = s.bounds.y + s.bounds.h - 80;
    const sentinel = s.spawnFoe('brute', sx, sy);
    H.get(sentinel).hp = H.get(sentinel).max = 1e9;
    for (const wl of walls) {
      if (n++ >= 14) break;
      for (const e of [...(st('Foe')?.keys() ?? [])]) if (e !== sentinel) w.destroy(e);
      g.tick(1 / 60);
      const cx = wl.x + wl.w / 2, hy = wl.y + wl.h + 110;
      const foe = s.spawnFoe('raider', cx + (n % 2 ? 6 : -6), wl.y - 120);
      H.get(foe).hp = H.get(foe).max = 1e9;
      const path: number[] = [];
      let t = 0, ok = false;
      for (let i = 0; i < 60 * 8; i++) {
        const pt = T.get(s.player); pt.x = pt.prevX = cx; pt.y = pt.prevY = hy;
        const pv = V.get(s.player); pv.x = pv.y = 0;
        s.debugHeal();
        const sn = T.get(sentinel); sn.x = sn.prevX = sx; sn.y = sn.prevY = sy;
        g.tick(1 / 60);
        const ft = T.get(foe);
        if (!ft) break;
        if (i % 6 === 0) path.push(Math.round(ft.x), Math.round(ft.y));
        if (Math.hypot(ft.x - cx, ft.y - hy) < 90) { ok = true; t = i / 60; break; }
      }
      out.push({ wall: wl, t: ok ? t : 8, ok, path });
      if (n % 3 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    return { hero: [0, 0], trials: out };
  });
}

test('Recast : les ennemis contournent les piliers au lieu de buter dessus', async ({ page }, info) => {
  const off = await trial(page, '?hero=taro&seed=11&nav=0');
  const on = await trial(page, '?hero=taro&seed=11');
  const rate = (r: typeof on) => r.trials.filter((x) => x.ok).length / r.trials.length;
  const mean = (r: typeof on) => r.trials.reduce((a, x) => a + x.t, 0) / r.trials.length;
  const summary = { avant: { arrivees: rate(off), tempsMoyen: mean(off) }, apres: { arrivees: rate(on), tempsMoyen: mean(on) }, decors: on.trials.length };
  console.log('[nav]', JSON.stringify(summary));
  await info.attach('nav.json', { body: JSON.stringify({ summary, off, on }), contentType: 'application/json' });
  if (process.env.NAV_DUMP) (await import('node:fs')).writeFileSync(process.env.NAV_DUMP, JSON.stringify({ summary, off, on }));
  expect(on.trials.length).toBeGreaterThan(5);
  expect(rate(on)).toBeGreaterThanOrEqual(0.9);
  expect(mean(on)).toBeLessThan(mean(off));
});
