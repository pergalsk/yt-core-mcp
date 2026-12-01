import { parseArgs } from 'node:util';
import { login, logout } from '../auth/login.js';
import { ALL_GROUPS, grantedGroups, resolveGroup, type ScopeGroup } from '../auth/scopes.js';
import { TokenStore } from '../auth/token-store.js';
import { clientFilePath } from '../auth/client-config.js';
import { log } from '../util/log.js';

const USAGE = `Usage:
  npx -y yt-core-mcp auth                 Log in (core YouTube permission)
  npx -y yt-core-mcp auth --add <group>   Add a permission group (${ALL_GROUPS.join(', ')})
  npx -y yt-core-mcp auth --add all       Add every permission group at once (optional, asks for the most access)
  npx -y yt-core-mcp auth --status        Show login status
  npx -y yt-core-mcp auth --logout        Revoke and remove the stored token

The engagement group covers captions and comments ("captions" and "comments" are accepted as aliases).`;

export async function runAuthCli(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      add: { type: 'string', multiple: true },
      status: { type: 'boolean' },
      logout: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
  });

  if (values.help) {
    log(USAGE);
    return 0;
  }

  if (values.status) {
    const stored = new TokenStore().load();
    log(`Client file: ${clientFilePath()}`);
    log(stored ? `Logged in. Granted groups: ${grantedGroups(stored.scopes).join(', ') || '(none)'}` : 'Not logged in.');
    return 0;
  }

  if (values.logout) {
    const result = await logout();
    if (!result) {
      log('No stored token.');
      return 0;
    }
    log(result.revoked ? 'Token revoked at Google.' : 'Failed to revoke the token at Google.');
    log(result.removed ? 'Token removed locally.' : 'Failed to remove the local token.');
    return result.revoked && result.removed ? 0 : 1;
  }

  const requested: ScopeGroup[] = ['core'];
  for (const g of values.add ?? []) {
    if (g === 'all') {
      requested.push(...ALL_GROUPS.filter((a) => !requested.includes(a)));
      continue;
    }
    const group = resolveGroup(g);
    if (!group) {
      log(`Unknown group "${g}".\n${USAGE}`);
      return 1;
    }
    requested.push(group);
  }

  const { groups, missing } = await login(requested);
  log(`Logged in. Granted groups: ${groups.join(', ') || '(none)'}`);
  if (missing.length > 0) {
    log(`Not granted (unticked on the consent screen): ${missing.join(', ')}`);
    return 1;
  }
  return 0;
}
