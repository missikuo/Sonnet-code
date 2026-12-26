import type * as THREE from "three";
import type { DerivedMaps } from "./maps.js";

export interface FieldInstance {
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  count: number;
  update: (t: number) => void;
  renderDirection: (target: THREE.WebGLRenderTarget) => void;
  dispose: () => void;
}

export function buildField(
  renderer: THREE.WebGLRenderer,
  opts: {
    image: HTMLImageElement | HTMLCanvasElement;
    maps: DerivedMaps;
    width: number;
    height: number;
    wind: number;
    light: number;
    amp: number;
    density: number;
  },
): FieldInstance;
