import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AdminContext } from './admin-context';
import { ApiError } from './api';
import { errorHelp, errorMessage, LoadError } from './load';

describe('errorMessage on a server that serves several organisations', () => {
  it('says plainly that there were too many requests', () => {
    expect(errorMessage(new ApiError(429, 'rate_limited'))).toBe(
      'Too many requests just now. Wait a minute, then try again',
    );
    // Whatever the server calls it, a 429 is a limit.
    expect(errorMessage(new ApiError(429, 'unknown'))).toMatch(/Too many requests/);
  });

  it('says when the organisation is suspended or waiting for approval', () => {
    expect(errorMessage(new ApiError(503, 'tenant_suspended'))).toMatch(/suspended/);
    expect(errorMessage(new ApiError(503, 'tenant_pending'))).toMatch(/waiting for a platform administrator/);
  });

  it('keeps the plain fallback for anything else', () => {
    expect(errorMessage(new ApiError(500, 'boom'))).toBe('Something went wrong');
  });
});

describe('where to look when something could not be reached', () => {
  const tracker = new ApiError(502, 'tracker_unavailable');

  it('sends an admin to the Setup check, and the command line', () => {
    const help = errorHelp(tracker, true);
    expect(help).toMatch(/Setup check in the menu/);
    expect(help).toMatch(/rangefinder diagnostics/);
  });

  it('tells anyone else to ask an admin, and points at no page they cannot open', () => {
    const help = errorHelp(new ApiError(502, 'source-control_unavailable'), false);
    expect(help).toMatch(/An admin can find out why/);
    expect(help).not.toMatch(/rangefinder diagnostics/);
  });

  it('covers the agent too, and says the Setup check is out of reach when the server is', () => {
    expect(errorHelp(new ApiError(502, 'agent_unavailable'), true)).toMatch(/Setup check/);
    expect(errorHelp(new ApiError(0, 'network'), true)).toMatch(/server is not answering/);
  });

  it('adds nothing to a failure the Setup check cannot explain', () => {
    expect(errorHelp(new ApiError(500, 'boom'), true)).toBeNull();
    expect(errorHelp(new ApiError(429, 'rate_limited'), true)).toBeNull();
  });

  it('shows it beside the error, with the words that name the failure unchanged', () => {
    render(
      <AdminContext.Provider value={true}>
        <LoadError error={tracker} onRetry={() => undefined} />
      </AdminContext.Provider>,
    );
    expect(screen.getByText('The tracker could not be reached')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent(/Open Setup check in the menu/);
  });
});
