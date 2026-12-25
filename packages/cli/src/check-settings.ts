import { type effectiveConfig, settingsAsConfig } from '@rangefinder-dev/compose';
import { stringify } from 'yaml';

export { describeSettings, looksInternal, type SettingsCheck } from '@rangefinder-dev/server';

/** A name someone signed in with, on one line of a terminal: it may hold anything. */
const oneLine = (text: string, max = 100): string =>
  String(text)
    .slice(0, max * 2)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, max);

const day = (at: string): string => (/^\d{4}-\d\d-\d\d/.test(at) ? at.slice(0, 10) : 'an unknown date');

/**
 * The settings in use, as YAML that could be pasted into the config file, with a comment for each
 * one that was changed in the app. A name in a comment is made one line: it cannot add a setting.
 */
export function exportSettings(effective: ReturnType<typeof effectiveConfig>): {
  out: string[];
  err: string[];
} {
  const out = [
    '# The settings that can be changed in the app, as they are in use now.',
    '# Each can be pasted under the same key in the config file. See docs/settings.md.',
  ];
  for (const setting of effective.settings) {
    if (setting.source !== 'app') continue;
    const who = setting.by ? oneLine(setting.by.name) : 'someone';
    out.push(`# ${setting.key}: changed in the app by ${who} on ${day(setting.at ?? '')}`);
  }
  out.push(stringify(settingsAsConfig(effective.settings), { lineWidth: 0 }).trimEnd());
  const err = effective.problems.map(
    (problem) =>
      `Warning: the value kept in the store for ${oneLine(problem.key)} ${oneLine(problem.message, 300)}; the config file's value is used.`,
  );
  return { out, err };
}
