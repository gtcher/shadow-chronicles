import type { Rect } from '@engine';

/**
 * Pathfinding des ennemis autour des ruines, avec Recast/Detour (recast-navigation-js, WASM, MIT).
 *
 * L'arène est plate : on la donne à Recast comme un sol (un grand quad) percé de « blocs » hauts
 * à l'emplacement des collisions de décor. Recast en tire un navmesh qui contourne chaque pilier
 * avec la marge d'un corps d'ennemi. Les ennemis gardent leur IA (machine à états, ruées,
 * orbites des tireurs) : on ne remplace que la direction de marche quand un décor coupe la ligne
 * droite vers le héros. Le reste du temps, aucune requête (coût nul).
 *
 * Chargement paresseux (≈190 Ko gzip, une seule fois) : tant que le WASM n'est pas prêt, ou s'il
 * échoue, les ennemis marchent tout droit comme avant.
 */

/** Pixels du jeu par unité Recast (Recast raisonne en mètres ; un ennemi ≈ 0,5 m de rayon). */
const S = 50;
/** Rayon de marge autour des décors pour le test de ligne droite (≈ rayon d'un ennemi moyen). */
const CLEAR = 26;
/** Durée de vie d'un chemin avant recalcul (s), et déplacement de cible qui force un recalcul (px). */
const PATH_TTL = 0.4;
const RETARGET = 70;
/** Distance à laquelle un coin du chemin est considéré atteint (px). */
const CORNER_REACHED = 18;

interface Cached { at: number; tx: number; ty: number; pts: number[] }

/** Les seules parties de l'API Detour dont on se sert (facilite le typage du chargement paresseux). */
interface Query {
  computePath(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }, o?: { halfExtents?: { x: number; y: number; z: number }; maxPathPolys?: number; maxStraightPathPoints?: number }): { success: boolean; path: Array<{ x: number; y: number; z: number }> };
  findClosestPoint(p: { x: number; y: number; z: number }, o?: { halfExtents?: { x: number; y: number; z: number } }): { success: boolean; point: { x: number; y: number; z: number } };
  destroy(): void;
}

/** Géométrie donnée à Recast : sol + un bloc par décor (en unités Recast, Y vers le haut). */
export function buildGeometry(bounds: Rect, walls: readonly Rect[]): { positions: Float32Array; indices: Uint32Array } {
  const pos: number[] = [], idx: number[] = [];
  const pad = 40;
  const x0 = (bounds.x - pad) / S, x1 = (bounds.x + bounds.w + pad) / S;
  const z0 = (bounds.y - pad) / S, z1 = (bounds.y + bounds.h + pad) / S;
  // Sol (triangles orientés vers le haut : sens horaire vu de dessus en repère Recast).
  pos.push(x0, 0, z0, x1, 0, z0, x1, 0, z1, x0, 0, z1);
  idx.push(0, 2, 1, 0, 3, 2);
  const H = 2;
  for (const w of walls) {
    const b = pos.length / 3;
    const ax = w.x / S, bx = (w.x + w.w) / S, az = w.y / S, bz = (w.y + w.h) / S;
    // 0..3 bas, 4..7 haut
    pos.push(ax, 0, az, bx, 0, az, bx, 0, bz, ax, 0, bz, ax, H, az, bx, H, az, bx, H, bz, ax, H, bz);
    const q = (a: number, c: number, d: number, e: number) => idx.push(b + a, b + c, b + d, b + a, b + d, b + e);
    q(4, 7, 6, 5); // dessus
    q(0, 4, 5, 1); q(1, 5, 6, 2); q(2, 6, 7, 3); q(3, 7, 4, 0); // côtés
  }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}

/** Le segment (ax,ay)→(bx,by) traverse-t-il le rectangle gonflé de `r` ? (méthode des dalles) */
export function segmentHitsRect(ax: number, ay: number, bx: number, by: number, w: Rect, r: number): boolean {
  const minX = w.x - r, maxX = w.x + w.w + r, minY = w.y - r, maxY = w.y + w.h + r;
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  if (Math.abs(dx) < 1e-9) { if (ax < minX || ax > maxX) return false; }
  else {
    let u = (minX - ax) / dx, v = (maxX - ax) / dx;
    if (u > v) { const s = u; u = v; v = s; }
    t0 = Math.max(t0, u); t1 = Math.min(t1, v);
    if (t0 > t1) return false;
  }
  if (Math.abs(dy) < 1e-9) { if (ay < minY || ay > maxY) return false; }
  else {
    let u = (minY - ay) / dy, v = (maxY - ay) / dy;
    if (u > v) { const s = u; u = v; v = s; }
    t0 = Math.max(t0, u); t1 = Math.min(t1, v);
    if (t0 > t1) return false;
  }
  return true;
}

export class NavField {
  private readonly cache = new Map<number, Cached>();
  private readonly ext = { x: 2, y: 2, z: 2 };
  /** Requêtes de chemin faites (mesure, tests). */
  queries = 0;

  private constructor(private readonly query: Query, private readonly walls: readonly Rect[], private readonly disposeMesh: () => void) {}

  /** Construit le navmesh de l'arène. Renvoie null si Recast ne se charge pas (le jeu continue sans). */
  static async create(bounds: Rect, walls: readonly Rect[]): Promise<NavField | null> {
    try {
      const core = await import('@recast-navigation/core');
      const gen = await import('@recast-navigation/generators');
      await core.init();
      const { positions, indices } = buildGeometry(bounds, walls);
      const cs = 0.2, ch = 0.2;
      const res = gen.generateSoloNavMesh(positions, indices, {
        cs, ch,
        walkableSlopeAngle: 45,
        walkableHeight: Math.ceil(1 / ch),
        walkableClimb: Math.floor(0.4 / ch),
        walkableRadius: Math.ceil(CLEAR / S / cs),
        maxEdgeLen: 40, maxSimplificationError: 1.1,
        minRegionArea: 8, mergeRegionArea: 20, maxVertsPerPoly: 6,
        detailSampleDist: 6, detailSampleMaxError: 1,
      });
      if (!res.success) return null;
      const query = new core.NavMeshQuery(res.navMesh) as unknown as Query;
      return new NavField(query, walls.slice(), () => res.navMesh.destroy());
    } catch (err) {
      console.warn('[nav] Recast indisponible, marche directe', err);
      return null;
    }
  }

  /** Ligne droite libre entre deux points (aucun décor, gonflé de `r`, ne la coupe). */
  clear(ax: number, ay: number, bx: number, by: number, r = CLEAR): boolean {
    for (const w of this.walls) if (segmentHitsRect(ax, ay, bx, by, w, r)) return false;
    return true;
  }

  /**
   * Direction de marche (unitaire) de l'agent `id` en (x,y) vers (tx,ty), ou null si la ligne
   * droite est libre (l'IA garde alors son propre mouvement : poursuite, orbite…).
   */
  steer(id: number, x: number, y: number, tx: number, ty: number, now: number): { x: number; y: number } | null {
    if (this.clear(x, y, tx, ty)) { this.cache.delete(id); return null; }
    let c = this.cache.get(id);
    if (!c || now - c.at > PATH_TTL || Math.hypot(c.tx - tx, c.ty - ty) > RETARGET) {
      const r = this.query.computePath({ x: x / S, y: 0, z: y / S }, { x: tx / S, y: 0, z: ty / S }, { halfExtents: this.ext, maxPathPolys: 128, maxStraightPathPoints: 16 });
      this.queries++;
      const pts: number[] = [];
      if (r.success) for (const p of r.path) pts.push(p.x * S, p.z * S);
      c = { at: now, tx, ty, pts };
      this.cache.set(id, c);
    }
    // Premier coin pas encore atteint (le premier point est la position de départ).
    const p = c.pts;
    for (let i = 0; i + 1 < p.length; i += 2) {
      const dx = p[i] - x, dy = p[i + 1] - y, d = Math.hypot(dx, dy);
      if (d > CORNER_REACHED) return { x: dx / d, y: dy / d };
    }
    return null;
  }

  /** Point marchable le plus proche (pour placer un ennemi hors des décors), ou null. */
  closest(x: number, y: number): { x: number; y: number } | null {
    const r = this.query.findClosestPoint({ x: x / S, y: 0, z: y / S }, { halfExtents: this.ext });
    return r.success ? { x: r.point.x * S, y: r.point.z * S } : null;
  }

  /** Oublie le chemin d'un agent (mort, téléporté). */
  forget(id: number): void { this.cache.delete(id); }

  dispose(): void {
    this.cache.clear();
    this.query.destroy();
    this.disposeMesh();
  }
}
