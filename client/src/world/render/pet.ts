// Clickable pixel-art office cat that navigates around walls and furniture using WalkGrid + A*.
import { TILE } from '../constants';
import { PathFinder } from '../path/astar';
import type { WalkGrid } from '../path/grid';

interface TilePoint {
  tx: number;
  ty: number;
}

const WAYPOINTS: readonly TilePoint[] = [
  { tx: 6, ty: 8 }, // Reception
  { tx: 10, ty: 7 }, // Reception desk area
  { tx: 12, ty: 9 }, // Reception lounge
  { tx: 18, ty: 8 }, // Copa entrance
  { tx: 22, ty: 7 }, // Copa table
  { tx: 20, ty: 18 }, // Lounge
  { tx: 24, ty: 19 }, // Lounge sofa
];

const WALK_SPEED = 20; // world px / sec
const HEART_DURATION_MS = 2200;

/**
 * Animated pixel-art office cat that wanders walkable tiles via A* and reacts with hearts when clicked.
 */
export class OfficePet {
  x = (WAYPOINTS[0].tx + 0.5) * TILE;
  y = (WAYPOINTS[0].ty + 0.5) * TILE;
  private targetIdx = 0;
  private facing: 1 | -1 = 1;
  private state: 'walk' | 'sit' = 'sit';
  private stateUntil = 0;
  private walkPhase = 0;
  private heartUntil = 0;
  private lastInteractAt = 0;
  private path: number[] = [];
  private pathCursor = 0;
  private finder: PathFinder | null = null;
  private lastGrid: WalkGrid | null = null;

  /** Advances the cat's autonomous wandering using the building's walkable grid. */
  update(dt: number, now: number, grid?: WalkGrid): void {
    if (grid && grid !== this.lastGrid) {
      this.lastGrid = grid;
      if (!this.finder) this.finder = new PathFinder(grid);
      else this.finder.setGrid(grid);

      // Snap to nearest walkable tile if layout resized or cat is on a blocked tile.
      const curTx = Math.floor(this.x / TILE);
      const curTy = Math.floor(this.y / TILE);
      if (!grid.walkable(curTx, curTy)) {
        const free = grid.nearestWalkable(curTx, curTy);
        if (free) {
          this.x = (free.x + 0.5) * TILE;
          this.y = (free.y + 0.5) * TILE;
        }
        this.path.length = 0;
        this.pathCursor = 0;
        this.state = 'sit';
        this.stateUntil = now + 1500;
      }
    }

    if (this.state === 'sit') {
      if (this.stateUntil === 0) this.stateUntil = now + 3500;
      if (now >= this.stateUntil && grid && this.finder) {
        this.pickNextPath(grid, now);
      }
      return;
    }

    if (this.pathCursor >= this.path.length) {
      this.state = 'sit';
      this.stateUntil = now + 4000 + (Math.floor(now) % 4000);
      return;
    }

    const nextTx = this.path[this.pathCursor];
    const nextTy = this.path[this.pathCursor + 1];
    if (grid && !grid.walkable(nextTx, nextTy)) {
      this.path.length = 0;
      this.pathCursor = 0;
      this.state = 'sit';
      this.stateUntil = now + 1000;
      return;
    }

    const wx = (nextTx + 0.5) * TILE;
    const wy = (nextTy + 0.5) * TILE;
    const dx = wx - this.x;
    const dy = wy - this.y;
    const dist = Math.hypot(dx, dy);

    if (dist < 1.2) {
      this.x = wx;
      this.y = wy;
      this.pathCursor += 2;
      if (this.pathCursor >= this.path.length) {
        this.state = 'sit';
        this.stateUntil = now + 4000 + (Math.floor(now) % 4000);
      }
      return;
    }

    const step = Math.min(dist, WALK_SPEED * Math.min(dt, 0.1));
    this.x += (dx / dist) * step;
    this.y += (dy / dist) * step;
    if (Math.abs(dx) > 0.2) this.facing = dx >= 0 ? 1 : -1;
    this.walkPhase += dt * 7;
  }

  private pickNextPath(grid: WalkGrid, now: number): void {
    if (!this.finder) return;
    const sx = Math.floor(this.x / TILE);
    const sy = Math.floor(this.y / TILE);
    const start = grid.walkable(sx, sy) ? { x: sx, y: sy } : grid.nearestWalkable(sx, sy);
    if (!start) {
      this.stateUntil = now + 2000;
      return;
    }

    for (let attempt = 0; attempt < WAYPOINTS.length; attempt++) {
      this.targetIdx = (this.targetIdx + 1 + ((Math.floor(now) + attempt) % (WAYPOINTS.length - 1))) % WAYPOINTS.length;
      const wp = WAYPOINTS[this.targetIdx];
      const goal = grid.walkable(wp.tx, wp.ty) ? { x: wp.tx, y: wp.ty } : grid.nearestWalkable(wp.tx, wp.ty);
      if (!goal || (goal.x === start.x && goal.y === start.y)) continue;
      if (this.finder.find(start.x, start.y, goal.x, goal.y, this.path) && this.path.length >= 2) {
        this.pathCursor = 0;
        this.state = 'walk';
        return;
      }
    }
    this.stateUntil = now + 2500;
  }

  /** Returns true if a world coordinate hits the cat's clickable bounding box. */
  hitTest(wx: number, wy: number): boolean {
    return wx >= this.x - 9 && wx <= this.x + 9 && wy >= this.y - 14 && wy <= this.y + 4;
  }

  /** Triggered when the user clicks the pet; returns true if a new reaction started. */
  interact(now: number): boolean {
    this.heartUntil = now + HEART_DURATION_MS;
    const fresh = now - this.lastInteractAt > 400;
    this.lastInteractAt = now;
    if (this.state === 'walk') {
      this.state = 'sit';
      this.stateUntil = now + 2600;
    }
    return fresh;
  }

  /** Renders the pixel-art ginger cat and optional floating heart bubble. */
  draw(ctx: CanvasRenderingContext2D, now: number): void {
    const px = Math.round(this.x);
    const py = Math.round(this.y);
    const hop = now < this.heartUntil ? -Math.abs(Math.round(Math.sin((now - this.lastInteractAt) * 0.015) * 3)) : 0;
    const stepOffset = this.state === 'walk' ? Math.round(Math.sin(this.walkPhase)) : 0;

    ctx.save();
    // Soft shadow
    ctx.fillStyle = 'rgba(10, 14, 24, 0.28)';
    ctx.fillRect(px - 5, py - 1, 10, 2);

    ctx.translate(px, py + hop);
    ctx.scale(this.facing, 1);

    // Tail (wags gently)
    const tailWag = Math.round(Math.sin(now * 0.006)) > 0 ? -1 : 0;
    ctx.fillStyle = '#d97a2b';
    ctx.fillRect(-7, -5 + tailWag, 3, 2);
    ctx.fillRect(-8, -7 + tailWag, 2, 2);

    // Body
    ctx.fillStyle = '#f08a3c';
    ctx.fillRect(-4, -6, 8, 5);
    // Belly highlight
    ctx.fillStyle = '#f8d29c';
    ctx.fillRect(-2, -4, 4, 2);

    // Paws
    ctx.fillStyle = '#f8d29c';
    ctx.fillRect(-3 + stepOffset, -1, 2, 1);
    ctx.fillRect(2 - stepOffset, -1, 2, 1);

    // Head
    ctx.fillStyle = '#f08a3c';
    ctx.fillRect(0, -10, 6, 5);
    // Ears
    ctx.fillRect(0, -12, 2, 2);
    ctx.fillRect(4, -12, 2, 2);
    ctx.fillStyle = '#f5a9b8';
    ctx.fillRect(1, -11, 1, 1);
    ctx.fillRect(4, -11, 1, 1);

    // Eyes & nose
    ctx.fillStyle = '#1b1f2b';
    ctx.fillRect(2, -8, 1, 1);
    ctx.fillRect(5, -8, 1, 1);
    ctx.fillStyle = '#f5a9b8';
    ctx.fillRect(4, -7, 1, 1);

    ctx.restore();

    // Floating heart bubble when petted
    if (now < this.heartUntil) {
      const floatY = py - 17 - Math.round(((now - this.lastInteractAt) / HEART_DURATION_MS) * 6);
      ctx.save();
      ctx.fillStyle = '#fff';
      ctx.fillRect(px - 5, floatY - 5, 10, 8);
      ctx.fillStyle = '#e0536b';
      ctx.fillRect(px - 3, floatY - 3, 2, 2);
      ctx.fillRect(px + 1, floatY - 3, 2, 2);
      ctx.fillRect(px - 2, floatY - 1, 4, 2);
      ctx.fillRect(px - 1, floatY + 1, 2, 1);
      ctx.restore();
    }
  }
}
