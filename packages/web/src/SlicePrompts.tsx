import {
  agentContextReviewPrompt,
  checkTheWordsPrompt,
  standingGuidancePrompt,
} from '@rangefinder-dev/core/model';
import { CopyPrompt } from './CopyPrompt';

/**
 * Prompts for the person's own agent, to copy: check the words of a slice, review what an agent is
 * given for it, and start a standing guidance file. No model is called here, and nothing is sent.
 */
export function SlicePrompts({ sliceKey }: { sliceKey: string }) {
  return (
    <details>
      <summary>Prompts to copy for your own agent</summary>
      <CopyPrompt what="checking the words of this slice" text={checkTheWordsPrompt({ slice: sliceKey })} />
      <CopyPrompt
        what="reviewing what an agent is given for this slice"
        text={agentContextReviewPrompt({ slice: sliceKey })}
      />
      <CopyPrompt what="a standing guidance file for a repository" text={standingGuidancePrompt()} />
    </details>
  );
}
