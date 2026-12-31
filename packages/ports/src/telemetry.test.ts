import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import {
  formatTraceparent,
  noopTelemetry,
  parseTraceparent,
  TELEMETRY_ATTRIBUTES,
  TELEMETRY_LOG_ATTRIBUTES,
  TELEMETRY_METRICS,
  TELEMETRY_SPANS,
  TENANT_ATTRIBUTE,
} from './telemetry.js';

const packages = fileURLToPath(new URL('../../', import.meta.url));

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || (dir === packages && name === 'web')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !path.includes('test-support'))
      out.push(path);
  }
  return out;
}

describe('the catalog', () => {
  test('every metric is named rangefinder.*, and every attribute it may carry has a rule', () => {
    for (const [name, spec] of Object.entries(TELEMETRY_METRICS)) {
      expect(name).toMatch(/^rangefinder\.[a-z_.]+$/);
      for (const key of spec.attrs) expect(TELEMETRY_ATTRIBUTES[key], `${name}: ${key}`).toBeDefined();
    }
    for (const [name, spec] of Object.entries(TELEMETRY_SPANS)) {
      expect(name).toMatch(/^rangefinder\.[a-z_.]+$/);
      for (const key of spec.attrs) expect(TELEMETRY_ATTRIBUTES[key], `${name}: ${key}`).toBeDefined();
    }
    for (const key of TELEMETRY_LOG_ATTRIBUTES) expect(TELEMETRY_ATTRIBUTES[key]).toBeDefined();
  });

  test('every attribute is a fixed set of words or an anchored, bounded shape: never free text', () => {
    for (const [key, rule] of Object.entries(TELEMETRY_ATTRIBUTES)) {
      if (rule.kind === 'words') {
        expect(rule.values.length, key).toBeGreaterThan(0);
        expect(rule.fallback.length, key).toBeGreaterThan(0);
      } else {
        const source = rule.pattern.source;
        expect(source.startsWith('^') || source.startsWith('^(?!'), key).toBe(true);
        expect(source.endsWith('$'), key).toBe(true);
        expect(source.replace(/\(\?!\.\*[^)]*\)/g, ''), key).not.toMatch(/\.\*|\.\+|\\S|\\w\+|\{\d+,\}/);
      }
    }
  });

  test('the tenant id is the only attribute that is not on a metric, and a metric about the platform is marked', () => {
    for (const spec of Object.values(TELEMETRY_METRICS))
      expect(spec.attrs as readonly string[]).not.toContain(TENANT_ATTRIBUTE);
    expect(TELEMETRY_METRICS['rangefinder.tenants'].platformOnly).toBe(true);
    expect(TELEMETRY_METRICS['rangefinder.process.uptime'].platformOnly).toBe(true);
  });

  test('a route template accepts a registered route and refuses a path with an id in it', () => {
    const rule = TELEMETRY_ATTRIBUTES['http.route'];
    if (rule?.kind !== 'pattern') throw new Error('route has a pattern');
    for (const ok of ['/', '/api/slices/:key', '/api/*', '/static', '/platform-api/tenants/:id/limits']) {
      expect(rule.pattern.test(ok), ok).toBe(true);
    }
    for (const bad of [
      '/api/slices/AB-123',
      '/api/items/12345',
      '/api/x?y=1',
      'api/x',
      '/a b',
      `/${'a'.repeat(300)}`,
    ]) {
      expect(rule.pattern.test(bad), bad).toBe(false);
    }
  });

  test('every telemetry name or key written in the code is in the catalog (a new one must be added to it)', () => {
    const known = new Set<string>([
      ...Object.keys(TELEMETRY_METRICS),
      ...Object.keys(TELEMETRY_SPANS),
      ...Object.keys(TELEMETRY_ATTRIBUTES),
    ]);
    const unknown: string[] = [];
    for (const file of sources(packages)) {
      if (file.endsWith(`${join('ports', 'src', 'telemetry.ts')}`)) continue;
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(/'(rangefinder\.[a-z_]+(?:\.[a-z_]+)*|http\.[a-z_.]+)'/g)) {
        const name = match[1] as string;
        if (!known.has(name)) unknown.push(`${file.replace(packages, '')}: ${name}`);
      }
    }
    expect(unknown).toEqual([]);
  });
});

describe('the no-op and the traceparent', () => {
  test('the default does nothing and gives back a span that does nothing', () => {
    expect(noopTelemetry.enabled).toBe(false);
    const span = noopTelemetry.startSpan('rangefinder.server.request');
    span.setAttribute('a', 1);
    span.end();
    expect(noopTelemetry.within(span, () => 7)).toBe(7);
    expect(noopTelemetry.current()).toBeUndefined();
  });

  test('a traceparent is parsed only in its one exact shape', () => {
    const ok = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
    expect(formatTraceparent(parseTraceparent(ok) as never)).toBe(ok);
    expect(parseTraceparent('00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331')).toBeNull();
  });
});
