import { type AgentRuntime, PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, it, vi } from 'vitest';
import { MAX_ACCESSIBILITY_OFFERS, offerAccessibilityExamples } from './accessibility-offers.js';

function answering(answer: Record<string, unknown> | string) {
  const prompts: string[] = [];
  const agent: AgentRuntime = {
    run: vi.fn(async ({ prompt }: { prompt: string }) => {
      prompts.push(prompt);
      const marker = /"marker": "([0-9a-f]+)"/.exec(prompt)?.[1] ?? 'none';
      return { text: typeof answer === 'string' ? answer : JSON.stringify({ marker, ...answer }) };
    }),
  };
  return { agent, prompts };
}
const slice = {
  key: 'CLAIM-1',
  title: 'Claim for one item',
  intent: 'A policy holder can claim for one item.',
};
const design = { url: 'https://design.example.com/claims', label: 'Claim screens' };
const example = {
  title: 'Photo',
  given: 'the policy holder is on the claim screen',
  when: 'they add a photo',
  then: 'the photo is shown beside the claim',
};

describe('accessibility examples for a slice with a linked design', () => {
  it('asks once, with the design by label and address only, and offers examples with no source and no place in the specification yet', async () => {
    const { agent, prompts } = answering({
      examples: [
        {
          title: 'Screen reader',
          given: 'a person using a screen reader',
          when: 'they add a photo',
          then: 'the screen reader says the photo was added',
        },
        {
          title: 'Keyboard',
          given: 'a person using only the keyboard',
          when: 'they reach the photo button',
          then: 'it can be pressed with Enter',
        },
      ],
    });
    const made = await offerAccessibilityExamples({ slice, examples: [example], design, agent });
    expect(made).toEqual({
      ok: true,
      leftOut: 0,
      examples: [
        {
          id: 'e0',
          title: 'Screen reader',
          given: 'a person using a screen reader',
          when: 'they add a photo',
          then: 'the screen reader says the photo was added',
        },
        {
          id: 'e1',
          title: 'Keyboard',
          given: 'a person using only the keyboard',
          when: 'they reach the photo button',
          then: 'it can be pressed with Enter',
        },
      ],
    });
    const prompt = prompts[0] ?? '';
    expect(prompt).toContain('You have no tools.');
    expect(prompt).toContain('Claim screens (https://design.example.com/claims)');
    expect(prompt).toContain('was not read');
    expect(prompt).toMatch(/<<<BEGIN [0-9a-f]+ design>>>/);
    expect(prompt).toContain(`at most ${MAX_ACCESSIBILITY_OFFERS}`);
    expect(agent.run).toHaveBeenCalledTimes(1);
  });

  it('keeps at most two, and counts the rest as left out', async () => {
    const item = (n: number) => ({ title: `T${n}`, given: 'g', when: 'w', then: 't' });
    const { agent } = answering({ examples: [item(1), item(2), item(3)] });
    const made = await offerAccessibilityExamples({ slice, examples: [], design, agent });
    if (!made.ok) throw new Error('expected an answer');
    expect(made.examples.map((one) => one.id)).toEqual(['e0', 'e1']);
    expect(made.leftOut).toBe(1);
  });

  it('leaves out an item with a field that has no place, or with a part missing, whole', async () => {
    const { agent } = answering({
      examples: [
        { title: 'x', given: 'g', when: 'w', then: 't', source: 1 },
        { title: 'y', given: 'g', when: 'w' },
        { title: 'z', given: 'g', when: 'w', then: 't' },
      ],
    });
    const made = await offerAccessibilityExamples({ slice, examples: [], design, agent });
    if (!made.ok) throw new Error('expected an answer');
    expect(made.examples.map((one) => one.title)).toEqual(['z']);
    expect(made.leftOut).toBe(2);
  });

  it('says it could not when the agent is unavailable or answers with nothing readable', async () => {
    const down: AgentRuntime = {
      run: vi.fn(async () => {
        throw new PortUnavailableError('agent', 'down');
      }),
    };
    expect(await offerAccessibilityExamples({ slice, examples: [], design, agent: down })).toMatchObject({
      ok: false,
      why: 'agent_unavailable',
    });
    const { agent } = answering('no json here');
    expect(await offerAccessibilityExamples({ slice, examples: [], design, agent })).toEqual({
      ok: false,
      why: 'no_answer',
    });
  });
});
