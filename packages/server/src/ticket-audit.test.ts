import { fileURLToPath } from 'node:url';
import { compose, loadConfig } from '@rangefinder-dev/compose';
import { AuditReportSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const app = () => createApp(compose(loadConfig(DEMO)), { logError: () => {} });

test('the audit answers with the report and the same reading as CSV and Markdown', async () => {
  const res = await app().request('/api/ticket-audit?sourceControl=0');
  expect(res.status).toBe(200);
  const body = (await res.json()) as { report: unknown; csv: string; markdown: string };
  const report = AuditReportSchema.parse(body.report);
  expect(report.searched.sourceControl).toBe('off');
  expect(body.csv.startsWith('kind,key,title,url,')).toBe(true);
  expect(body.csv.split('\r\n').length).toBe(report.findings.length + 2);
  expect(body.markdown).toMatch(/^(\*\*Warning:\*\*.*\n\n)?# Rangefinder audit, /);
});

test('a page of another site cannot have an audit made', async () => {
  const res = await app().request('/api/ticket-audit', { headers: { 'sec-fetch-site': 'cross-site' } });
  expect(res.status).toBe(403);
});
