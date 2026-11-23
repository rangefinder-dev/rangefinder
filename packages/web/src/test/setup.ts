import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { forgetEverything } from '../cache';

afterEach(() => {
  cleanup();
  // What one test loaded must never answer the next.
  forgetEverything();
  vi.restoreAllMocks();
});
