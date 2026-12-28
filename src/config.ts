import { homedir } from 'node:os';
import { join } from 'node:path';

/** Clones, worktrees and the database live outside this project, so that a
 *  ticket's tests can never resolve modules or CLAUDE.md from the factory. */
export const DATA = process.env.FACTORY_DATA ?? join(homedir(), '.software-factory');
export const PORT = Number(process.env.FACTORY_PORT ?? 4400);
export const CLAUDE = process.env.FACTORY_CLAUDE ?? 'claude';
export const GH = process.env.FACTORY_GH ?? 'gh';
export const NOTIFY = process.env.FACTORY_NOTIFY !== '0';
export const AGENTS_DIR = join(import.meta.dirname, '..', 'agents');

export interface Tracker { server: string; allow: string[] }
export interface Settings {
  concurrency: number;
  maxReturns: number;
  maxSpendUsd: number;
  maxProdLines: number;
  agentMinutes: number;
  commandMinutes: number;
  trackers: { jira: Tracker; linear: Tracker };
}

/** Only tools whose names start with a reading verb are allowed, so tickets stay read-only.
 *  Matching is case-sensitive: Linear's tools are named like RetrieveEntities, Jira's like getJiraIssue. */
export const DEFAULT_SETTINGS: Settings = {
  concurrency: 2,
  maxReturns: 3,
  maxSpendUsd: 10,
  maxProdLines: 1000,
  agentMinutes: 60,
  commandMinutes: 20,
  trackers: {
    jira: { server: 'atlassian', allow: ['get*', 'search*', 'fetch*'] },
    linear: { server: 'linear-server', allow: ['Get*', 'List*', 'Search*', 'Retrieve*', 'Describe*'] },
  },
};

export const getEnvForAgents = (): Record<string, string> => ({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
