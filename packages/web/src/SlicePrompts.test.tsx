import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { SlicePrompts } from './SlicePrompts';

it('offers the three prompts for the person’s own agent under one heading, each with the slice named only inside its data block', async () => {
  const written: string[] = [];
  vi.stubGlobal('navigator', {
    ...navigator,
    clipboard: { writeText: async (text: string) => void written.push(text) },
  });
  render(<SlicePrompts sliceKey="CLAIM-1" />);
  expect(screen.getByText('Prompts to copy for your own agent')).toBeInTheDocument();
  const button = (what: string) => screen.getByRole('button', { name: `Copy a prompt for this: ${what}` });
  await userEvent.click(button('checking the words of this slice'));
  expect(written.at(-1)).toContain('Slice: CLAIM-1');
  await userEvent.click(button('reviewing what an agent is given for this slice'));
  expect(written.at(-1)).toContain('Slice: CLAIM-1');
  await userEvent.click(button('a standing guidance file for a repository'));
  expect(written.at(-1)).toMatch(/the acceptance tests are fixed/i);
  vi.unstubAllGlobals();
});
