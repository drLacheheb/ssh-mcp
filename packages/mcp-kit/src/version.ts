import { readFileSync } from 'node:fs'

export function readPackageVersion(packageJsonUrl: URL, fallback = '0.1.0'): string {
  try {
    const raw = readFileSync(packageJsonUrl, 'utf8')
    const parsed = JSON.parse(raw) as { readonly version?: unknown }
    return typeof parsed.version === 'string' && parsed.version.length > 0
      ? parsed.version
      : fallback
  } catch {
    return fallback
  }
}
