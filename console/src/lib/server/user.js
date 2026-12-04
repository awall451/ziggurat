// The one place that decides who is using the console. Today there is no
// login: the console is reachable only on the owner's private network, so
// every request is the owner. When an auth proxy sits in front, set
// CONSOLE_USER_HEADER to the header it adds (for example X-authentik-username)
// and requests without that header are refused.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CONFIG_DIR } from './config.js';

const HEADER = process.env.CONSOLE_USER_HEADER || '';

export function userFor(request) {
  if (!HEADER) return { name: 'owner', via: 'none' };
  const name = (request.headers.get(HEADER) || '').trim();
  return name ? { name: name.slice(0, 80), via: 'proxy' } : null;
}

// The MCP path (/api/mcp/...): the owner's own Claude session, through
// workstation/ziggurat-mcp. It is the one path that is not decided by the
// proxy header: a program cannot sign in through a browser. It carries a
// token instead, and that token means nothing anywhere else. To take the
// token from an identity provider later, change mcpUser() and nothing else.
export const isMcpPath = (pathname) => pathname === '/api/mcp' || pathname.startsWith('/api/mcp/');

const mcpTokenFile = () => process.env.CONSOLE_MCP_TOKEN_FILE || path.join(CONFIG_DIR, 'mcp-token');

/** The token on this machine, or null: no file, a file others can read, or a token too short to trust. */
function mcpToken() {
  try {
    const file = mcpTokenFile();
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.mode & 0o077) return null;
    const token = fs.readFileSync(file, 'utf8').trim();
    return /^[\x21-\x7e]{32,512}$/.test(token) ? token : null;
  } catch {
    return null;
  }
}

const digest = (s) => crypto.createHash('sha256').update(s).digest();

/**
 * Who is calling the MCP path: {off: true} when no token is set up here (the
 * path does not exist then), null for a missing or wrong token, else the user.
 */
export function mcpUser(request) {
  const token = mcpToken();
  if (!token) return { off: true };
  const m = /^Bearer ([\x21-\x7e]{1,512})$/.exec(request.headers.get('authorization') || '');
  if (!m || !crypto.timingSafeEqual(digest(m[1]), digest(token))) return null;
  return { name: 'owner', via: 'mcp' };
}
