import { describe, expect, it } from 'vitest';
import { Camera } from '../src/render/camera';
import { parseZoomLevel } from '../src/ui/zoomLevel';

describe('zoom level input', () => {
  it('accepts whole numbers 1..100 only', () => {
    expect(parseZoomLevel('1')).toEqual({ ok: true, level: 1 });
    expect(parseZoomLevel(' 100 ')).toEqual({ ok: true, level: 100 });
    for (const bad of ['0', '101', '50.5', '-3', 'abc', '', '1e2', '7x']) expect(parseZoomLevel(bad).ok).toBe(false);
  });
  it('maps levels onto the camera zoom range and back', () => {
    expect(Camera.zoomForLevel(1)).toBeCloseTo(Camera.MIN_ZOOM);
    expect(Camera.zoomForLevel(100)).toBeCloseTo(Camera.MAX_ZOOM);
    for (const l of [1, 17, 50, 83, 100]) expect(Camera.levelForZoom(Camera.zoomForLevel(l))).toBe(l);
  });
});
