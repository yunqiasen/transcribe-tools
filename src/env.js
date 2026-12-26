import fs from 'node:fs';
import path from 'node:path';

export function parseDotEnv(content) {
  const parsed = {};
  for (const rawLine of String(content || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }
  return parsed;
}

export function loadEnvFile(projectRoot, targetEnv = process.env) {
  const envPath = path.join(projectRoot, '.env');
  if (!fs.existsSync(envPath)) return targetEnv;
  const content = fs.readFileSync(envPath, 'utf8');
  const entries = parseDotEnv(content);
  for (const [key, value] of Object.entries(entries)) {
    if (targetEnv[key] === undefined) {
      targetEnv[key] = value;
    }
  }
  return targetEnv;
}

export function parseBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}
