/** x, y = world pixel at the screen's top-left corner. zoom = CSS pixels per world pixel. */
export class Camera {
  x = 0;
  y = 0;
  zoom = 2;
  static readonly MIN_ZOOM = 0.08;
  static readonly MAX_ZOOM = 6;
  static readonly MIN_LEVEL = 1;
  static readonly MAX_LEVEL = 100;

  /** Zoom level 1..100 maps logarithmically onto MIN_ZOOM..MAX_ZOOM (each level is about 4.5%). */
  static zoomForLevel(level: number): number {
    const t = (level - Camera.MIN_LEVEL) / (Camera.MAX_LEVEL - Camera.MIN_LEVEL);
    return Camera.MIN_ZOOM * (Camera.MAX_ZOOM / Camera.MIN_ZOOM) ** t;
  }

  static levelForZoom(zoom: number): number {
    const t = Math.log(zoom / Camera.MIN_ZOOM) / Math.log(Camera.MAX_ZOOM / Camera.MIN_ZOOM);
    return Math.round(Camera.MIN_LEVEL + t * (Camera.MAX_LEVEL - Camera.MIN_LEVEL));
  }

  get level(): number { return Camera.levelForZoom(this.zoom); }

  /** Set an exact zoom level around a screen point (e.g. the view centre). */
  setLevelAt(sx: number, sy: number, level: number) {
    this.zoomAt(sx, sy, Camera.zoomForLevel(level) / this.zoom);
  }

  toWorld(sx: number, sy: number): [number, number] {
    return [this.x + sx / this.zoom, this.y + sy / this.zoom];
  }

  /** Zoom by `factor`, keeping the world point under the cursor fixed. */
  zoomAt(sx: number, sy: number, factor: number) {
    const [wx, wy] = this.toWorld(sx, sy);
    this.zoom = Math.min(Camera.MAX_ZOOM, Math.max(Camera.MIN_ZOOM, this.zoom * factor));
    this.x = wx - sx / this.zoom;
    this.y = wy - sy / this.zoom;
  }

  centerOn(wx: number, wy: number, viewW: number, viewH: number) {
    this.x = wx - viewW / 2 / this.zoom;
    this.y = wy - viewH / 2 / this.zoom;
  }
}
