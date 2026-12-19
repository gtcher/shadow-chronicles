import { describe, expect, it } from 'vitest';
import { NavField, segmentHitsRect } from '../src/game/nav/NavField';

const B = { x: -1500, y: -1300, w: 3000, h: 2600 };
const WALL = { x: -60, y: -20, w: 120, h: 30 };

describe('NavField (Recast)', () => {
  it('teste la ligne droite contre un décor', () => {
    expect(segmentHitsRect(-200, 0, 200, 0, WALL, 0)).toBe(true);
    expect(segmentHitsRect(-200, 200, 200, 200, WALL, 26)).toBe(false);
  });

  it('contourne un pilier qui coupe la ligne droite', async () => {
    const nav = await NavField.create(B, [WALL]);
    expect(nav).not.toBeNull();
    const d = nav!.steer(1, 0, -200, 0, 200, 0)!;
    expect(d).not.toBeNull();
    // Le premier coin est sur le côté du pilier : la direction a une composante latérale nette.
    expect(Math.abs(d.x)).toBeGreaterThan(0.2);
    // Ligne libre : pas de requête, l'IA garde son mouvement.
    expect(nav!.steer(2, -400, -200, -400, 200, 0)).toBeNull();
    nav!.dispose();
  });
});
