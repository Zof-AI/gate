export const IMAGE: string;
export function render(text: string, version: string, digest: string): string;
export function hashes(text: string): { sha256: string; integrity: string };
export function renderAll(version: string, digest: string): Record<string, string>;
