// Cute clickable pixel-art office cat roaming the reception, copa, and lounge.
import { TILE } from '../constants';

interface Point {
  x: number;
  y: number;
}

const WAYPOINTS: readonly Point[] = [
  { x: 6.5 * TILE, y: 8.5 * TILE }, // Reception
  { x: 9.5 * TILE, y: 7.5 * TILE }, // Reception desk area
  { x: 12.5 * TILE, y: 9.0 * TILE }, // Reception lounge
  { x: 18.5 * TILE, y: 8.5 * TILE }, // Copa entrance
  { x: 22.0 * TILE, y: 7.5 * TILE }, // Copa table
  { x: 20.5 * TILE, y: 18.5 * TILE }, // Lounge
  { x: 24.5 * TILE, y: 19.5 * TILE }, // Lounge sofa
];

const WALK_SPEED = 18; // world px / sec
const HEART_DURATION_MS = 2200;

/**
 * Animated pixel-art office cat that wanders the core areas and reacts with hearts when clicked.
 */
export class OfficePet {
  x = WAYPOINTS[0].x;
  y = WAYPOINTS[0].y;
  private targetIdx = 1;
  private facing: 1 | -1 = 1;
  private state: 'walk' | 'sit' = 'sit';
  private stateUntil = 0;
  private walkPhase = 0;
  private heartUntil = 0;
  private lastInteractAt = 0;

  /** Advances the cat's autonomous wandering and idle/sitting cycle. */
  update(dt: number, now: number): void {
    if (this.state === 'sit') {
      if (this.stateUntil === 0) this.stateUntil = now + 3500;
      if (now >= this.stateUntil) {
        this.targetIdx = (this.targetIdx + 1 + Math.floor((now / 997) % (WAYPOINTS.length - 1))) % WAYPOINTS.length;
        this.state = 'walk';
      }
      return;
    }

    const target = WAYPOINTS[this.targetIdx];
    const dx = target.x - this.x;
    const dy = target.y - this.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1.5) {
      this.x = target.x;
      this.y = target.y;
      this.state = 'sit';
      this.stateUntil = now + 4000 + (Math.floor(now) % 4000);
      return;
    }

    const step = Math.min(dist, WALK_SPEED * Math.min(dt, 0.1));
    this.x += (dx / dist) * step;
    this.y += (dy / dist) * step;
    if (Math.abs(dx) > 0.2) this.facing = dx >= 0 ? 1 : -1;
    this.walkPhase += dt * 7;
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
