import { TeamsResponseSchema } from '@rangefinder-dev/core/model';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
} from 'react';

/** Asked for in place of a team name, it means every team. */
const ALL_TEAMS = '*';
const STORAGE_KEY = 'rangefinder.team';

/** What the server will accept as a team: one bounded line with no stray spaces, or the word for all. */
const isChoice = (value: string): boolean =>
  value === ALL_TEAMS || (/^[^\u0000-\u001f\u007f-\u009f]{1,200}$/.test(value) && value.trim() === value);

function forget(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing was kept, so there is nothing to forget.
  }
}

/** What the browser remembered, if it will remember anything at all. */
function remembered(): string | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value !== null && isChoice(value) ? value : null;
  } catch {
    return null;
  }
}

function remember(value: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // Private browsing, or storage switched off: the choice lasts for this visit only.
  }
}

interface TeamState {
  /** What to add to a request for a list: nothing until the person has chosen, so the server's default applies. */
  query: string;
  /** The person's own choice, or null when they have never made one. */
  choice: string | null;
  choose(team: string): void;
  /** Drops the person's choice, so the server's default applies again. */
  clear(): void;
}

const TeamContext = createContext<TeamState>({
  query: '',
  choice: null,
  choose: () => undefined,
  clear: () => undefined,
});

/** Holds which team the person is looking at. A team is a way of looking, so the choice is theirs and stays in their browser. */
export function TeamProvider({ children }: { children: ReactNode }) {
  const [choice, setChoice] = useState<string | null>(remembered);
  const choose = useCallback((team: string) => {
    setChoice(team);
    remember(team);
  }, []);
  const clear = useCallback(() => {
    setChoice(null);
    forget();
  }, []);
  const value = useMemo(
    () => ({ choice, choose, clear, query: choice === null ? '' : `?team=${encodeURIComponent(choice)}` }),
    [choice, choose, clear],
  );
  return <TeamContext.Provider value={value}>{children}</TeamContext.Provider>;
}

export const useTeam = (): TeamState => useContext(TeamContext);

/** The team switcher. Absent when the tracker records no teams: there is then nothing to choose between. */
export function TeamPicker() {
  const { choice, choose, clear } = useTeam();
  const [teams, setTeams] = useState<{ teams: string[]; defaultTeam: string | null } | null>(null);
  const id = useId();

  useEffect(() => {
    let current = true;
    fetch('/api/teams', { headers: { accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => {
        const parsed = TeamsResponseSchema.safeParse(body);
        if (current && parsed.success) setTeams(parsed.data);
      })
      .catch(() => {
        // The switcher is a convenience; the lists still show the default team without it.
      });
    return () => {
      current = false;
    };
  }, []);

  // With no teams to choose between there is no menu, so a team remembered from before (another
  // tracker on the same address, say) would filter every list with no way to change it. Let it go.
  const noTeams = teams !== null && teams.teams.length === 0;
  useEffect(() => {
    if (noTeams && choice !== null) clear();
  }, [noTeams, choice, clear]);

  if (!teams || teams.teams.length === 0) return null;
  const selected = choice ?? teams.defaultTeam ?? ALL_TEAMS;
  // A team chosen earlier may have nothing in flight today; it is still what is being shown.
  const names =
    teams.teams.includes(selected) || selected === ALL_TEAMS ? teams.teams : [...teams.teams, selected];

  return (
    <span className="team-picker">
      <label htmlFor={id}>Team</label>
      <select id={id} value={selected} onChange={(event) => choose(event.target.value)}>
        <option value={ALL_TEAMS}>All teams</option>
        {names.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
    </span>
  );
}
