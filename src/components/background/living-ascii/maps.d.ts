import type * as THREE from "three";

export interface DerivedMaps {
  tex: THREE.DataTexture;
  dominant: number;
  coherence: number;
  tint: number[];
}

export function loadImage(url: string): Promise<HTMLImageElement>;
export function deriveMaps(
  img: HTMLImageElement | HTMLCanvasElement,
): DerivedMaps;
