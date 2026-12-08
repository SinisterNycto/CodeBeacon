import { parse } from 'yaml';
import type { Severity } from '../types.js';

export interface RepoConfig {
  /** Globs of paths to leave out, on top of the built-in lockfile/generated/vendored rules. */
  ignore: string[];
  /** Extra review instructions from the repo's maintainers. */
  rules: string[];
  /** Findings below this severity are dropped. */
  severityThreshold: Severity;
  /** Post findings as inline review comments (otherwise only check run annotations). */
  inlineComments: boolean;
}

export const CONFIG_PATH = '.codebeacon.yml';

export const DEFAULT_REPO_CONFIG: Readonly<RepoConfig> = Object.freeze({
  ignore: [],
  rules: [],
  severityThreshold: 'suggestion',
  inlineComments: true,
});

const MAX_IGNORE = 50;
const MAX_RULES = 20;
const MAX_RULE_CHARS = 300;
const SEVERITIES: Severity[] = ['suggestion', 'warning', 'critical'];
const KNOWN_KEYS = new Set(['ignore', 'rules', 'severity_threshold', 'inline_comments']);

function stringList(value: unknown, key: string, warnings: string[]): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    warnings.push(`${key} must be a list; ignored`);
    return [];
  }
  const strings = value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((s) => s.trim());
  if (strings.length !== value.length) warnings.push(`${key}: entries that are not text were ignored`);
  return strings;
}

/**
 * Read `.codebeacon.yml`. Never throws: a broken file falls back to defaults
 * and the problems are reported in the summary comment, so a typo doesn't
 * stop reviews.
 */
export function parseRepoConfig(text: string | null): { config: RepoConfig; warnings: string[] } {
  const config: RepoConfig = { ...DEFAULT_REPO_CONFIG, ignore: [], rules: [] };
  const warnings: string[] = [];
  if (!text || !text.trim()) return { config, warnings };

  let doc: unknown;
  try {
    doc = parse(text);
  } catch (error) {
    warnings.push(`${CONFIG_PATH} is not valid YAML (${(error as Error).message.split('\n')[0]}); using defaults`);
    return { config, warnings };
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    warnings.push(`${CONFIG_PATH} must be a mapping of settings; using defaults`);
    return { config, warnings };
  }
  const input = doc as Record<string, unknown>;

  for (const key of Object.keys(input)) {
    if (!KNOWN_KEYS.has(key)) warnings.push(`unknown setting "${key}" ignored`);
  }

  const ignore = stringList(input.ignore, 'ignore', warnings);
  if (ignore.length > MAX_IGNORE) warnings.push(`only the first ${MAX_IGNORE} ignore globs are used`);
  config.ignore = ignore.slice(0, MAX_IGNORE);

  const rules = stringList(input.rules, 'rules', warnings);
  if (rules.length > MAX_RULES) warnings.push(`only the first ${MAX_RULES} rules are used`);
  if (rules.some((rule) => rule.length > MAX_RULE_CHARS)) warnings.push(`rules are cut to ${MAX_RULE_CHARS} characters`);
  config.rules = rules.slice(0, MAX_RULES).map((rule) => rule.slice(0, MAX_RULE_CHARS));

  if (input.severity_threshold !== undefined) {
    const value = String(input.severity_threshold).toLowerCase() as Severity;
    if (SEVERITIES.includes(value)) config.severityThreshold = value;
    else warnings.push(`severity_threshold must be one of ${SEVERITIES.join(', ')}; using ${config.severityThreshold}`);
  }

  if (input.inline_comments !== undefined) {
    if (typeof input.inline_comments === 'boolean') config.inlineComments = input.inline_comments;
    else warnings.push('inline_comments must be true or false; using true');
  }

  return { config, warnings };
}
