/**
 * Startup validation for CLI arguments and environment variables.
 *
 * Kept free of side effects (no process.exit, no logging) so it can be unit
 * tested. main.ts turns a failed result into a readable message and exit code.
 */

export interface CliArgs {
  owner: string;
  repo: string;
  prNumber: number;
}

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

export const USAGE =
  'Usage: npm run dev -- <owner> <repo> <pr-number>\n' +
  'Example: npm run dev -- udacity cd14715-simple-todo-app 1';

// GitHub owner and repo names: letters, digits, '-', '_' and '.'.
const NAME_PATTERN = /^[A-Za-z0-9_.-]+$/;

export function parseCliArgs(argv: string[]): Validation<CliArgs> {
  const [owner, repo, prStr, ...extra] = argv;
  if (!owner || !repo || !prStr) {
    return { ok: false, error: `Missing arguments: expected owner, repo and PR number.\n${USAGE}` };
  }
  if (extra.length > 0) {
    return { ok: false, error: `Too many arguments: ${extra.join(' ')}\n${USAGE}` };
  }
  if (!NAME_PATTERN.test(owner) || !NAME_PATTERN.test(repo)) {
    return {
      ok: false,
      error: `Invalid owner or repo "${owner}/${repo}". Use the plain names, e.g. "udacity cd14715-simple-todo-app".`
    };
  }
  // Only plain digits: rejects "1.5", "-3", "1e3", "0x10", " 2".
  if (!/^\d+$/.test(prStr) || Number(prStr) < 1 || !Number.isSafeInteger(Number(prStr))) {
    return { ok: false, error: `PR number must be a positive integer, got "${prStr}".\n${USAGE}` };
  }
  return { ok: true, value: { owner, repo, prNumber: Number(prStr) } };
}

export type AuthMethod = 'anthropic' | 'bedrock';

export interface EnvConfig {
  authMethod: AuthMethod;
  model: string;
  projectRoot: string;
  hasGithubToken: boolean;
}

export function validateEnv(env: NodeJS.ProcessEnv): Validation<EnvConfig> {
  const problems: string[] = [];

  let authMethod: AuthMethod | undefined;
  if (env.ANTHROPIC_API_KEY) {
    authMethod = 'anthropic';
  } else if (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) {
    authMethod = 'bedrock';
    if (!env.AWS_REGION) {
      problems.push('AWS_REGION is required for AWS Bedrock (e.g. AWS_REGION=us-east-1).');
    }
  } else {
    problems.push(
      'No Claude credentials found. Configure ONE of:\n' +
        '  - Anthropic API: ANTHROPIC_API_KEY=... (plus ANTHROPIC_BASE_URL=https://claude.vocareum.com for a Udacity voc- key)\n' +
        '  - AWS Bedrock:   AWS_ACCESS_KEY_ID=..., AWS_SECRET_ACCESS_KEY=..., AWS_REGION=...'
    );
  }

  if (!env.ANTHROPIC_MODEL) {
    problems.push(
      'ANTHROPIC_MODEL is required.\n' +
        '  - Anthropic API: e.g. ANTHROPIC_MODEL=claude-sonnet-4-6\n' +
        '  - AWS Bedrock:   the Bedrock model ID, e.g. ANTHROPIC_MODEL=us.anthropic.claude-sonnet-4-6-v1:0'
    );
  }

  if (!env.PROJECT_ROOT) {
    problems.push(
      'PROJECT_ROOT is required: the absolute path of this project (the folder that contains .claude/skills/).'
    );
  }

  if (problems.length > 0 || !authMethod) {
    return { ok: false, error: problems.join('\n') };
  }
  return {
    ok: true,
    value: {
      authMethod,
      model: env.ANTHROPIC_MODEL as string,
      projectRoot: env.PROJECT_ROOT as string,
      hasGithubToken: Boolean(env.GITHUB_TOKEN)
    }
  };
}
