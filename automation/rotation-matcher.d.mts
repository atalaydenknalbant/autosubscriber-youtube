import type { CanvasPixels } from "./opencv.js";

export interface CircleGeometry {
  x: number;
  y: number;
  radius: number;
}

export interface RotationMatch {
  clockwiseCorrection: number;
  bestScore: number;
  alternativeScore: number;
  separation: number;
  texture: number;
  hasTexture: boolean;
}

export const METHODS: readonly ["color_ssd", "local_gradient", "gradient_and_derivative"];
export type RotationMatches = Record<typeof METHODS[number], RotationMatch>;
export function angularError(first: number, second: number): number;
export function analyzeRotation(cv: unknown, image: CanvasPixels, geometry: CircleGeometry,
  options?: { samples?: number }): RotationMatches;
export function rotateInnerDisc(cv: unknown, image: CanvasPixels, geometry: CircleGeometry,
  clockwiseAngle: number, options?: { outerRadius?: number; gapWidth?: number }): CanvasPixels;
