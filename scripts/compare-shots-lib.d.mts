// Types for scripts/compare-shots-lib.mjs (used by test/compare-shots.test.ts).
export interface PngHeader { width: number; height: number; bitDepth: number; colorType: number; interlace: number }
export interface DecodedPng { width: number; height: number; rgba: Uint8Array }
export interface Size { width: number; height: number }
export interface ReportInput {
  shotsDir: string;
  referenceDir: string;
  pairs: { name: string; captureSrc: string; referenceSrc: string; captureSize: Size | null; referenceSize: Size | null; score: number | null }[];
  missingReference: { name: string; captureSrc: string; captureSize: Size | null }[];
  missingCapture: { name: string; referenceSrc: string; referenceSize: Size | null }[];
}
export const IGNORED_REFERENCE_PREFIX: string;
export function readPngHeader(buf: Uint8Array): PngHeader | null;
export function pairShots(captures: string[], references: string[]): { pairs: string[]; missingReference: string[]; missingCapture: string[] };
export function decodePng(buf: Uint8Array): DecodedPng | null;
export function diffScore(a: DecodedPng, b: DecodedPng, size?: number): number;
export function buildReportHtml(r: ReportInput): string;
export const REPORT_CSS: string;
