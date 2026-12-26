import type * as THREE from "three";
import type { FieldInstance } from "./field.js";

export interface PostInstance {
  rt: THREE.WebGLRenderTarget;
  renderScene: (frame: number) => void;
  output: (mode: "ascii" | "flow") => void;
  dispose: () => void;
}

export function makePost(
  renderer: THREE.WebGLRenderer,
  width: number,
  height: number,
  field: FieldInstance,
): PostInstance;
