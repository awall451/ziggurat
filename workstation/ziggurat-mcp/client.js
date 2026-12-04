// Settings and the one HTTP call of ziggurat-mcp. The token is read from its
// file for every call, is sent to the console's own address only, and is
// never printed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = (p) => String(p).replace(/^~(?=\/|$)/, os.homedir()).replace(/\$\{?HOME\}?/g, os.homedir());

/** KEY=value lines of a config.env, read as text (the file is never run). */
export function parseEnvFile(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    const q = /^(['"])(.*)\1$/.exec(v);
    if (q) v = q[2];
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}

/** CONSOLE_URL and the token file: the environment first, then the workstation's config.env. */
export function settings(env = process.env) {
  const file = home(env.ZIGGURAT_CONFIG || '~/.config/ziggurat/config.env');
  let fromFile = {};
  try {
    fromFile = parseEnvFile(fs.readFileSync(file, 'utf8'));
  } catch {
    /* no config file: the environment alone */
  }
  const get = (k) => env[k] || fromFile[k] || '';
  const raw = get('CONSOLE_URL');
  if (!raw) throw new Error(`Set CONSOLE_URL (the console's address, like http://<console>:8440) in ${file}`);
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('CONSOLE_URL is not an address');
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error('CONSOLE_URL must be a plain http(s) address');
  return { base: url.origin, tokenFile: path.resolve(home(get('CONSOLE_MCP_TOKEN_FILE') || '~/.config/ziggurat/mcp-token')) };
}

export function readToken(file) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    throw new Error(`No token file at ${file}: it holds the same token as the console's mcp-token`);
  }
  if (!st.isFile()) throw new Error(`${file} is not a file`);
  if (st.mode & 0o077) throw new Error(`${file} can be read by others: chmod 600 it`);
  const token = fs.readFileSync(file, 'utf8').trim();
  if (!/^[\x21-\x7e]{32,512}$/.test(token)) throw new Error(`${file} does not hold a token`);
  return token;
}

export const TEAM_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

/** One call to the console's MCP path. Returns the parsed answer or throws a short, token-free error. */
export async function call(cfg, method, route, { query = {}, body } = {}) {
  const url = new URL(`/api/mcp/${route}`, cfg.base);
  for (const [k, v] of Object.entries(query)) if (v != null && v !== '' && v !== false) url.searchParams.set(k, v === true ? '1' : String(v));
  const token = readToken(cfg.tokenFile);
  let res;
  try {
    res = await fetch(url, {
      method,
      // A redirect could carry the token to another address: never follow one.
      redirect: 'error',
      signal: AbortSignal.timeout(120_000),
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch (e) {
    throw new Error(`The console at ${cfg.base} did not answer (${e?.cause?.code || e?.name || 'error'})`);
  }
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const why =
      res.status === 401
        ? 'the console refused the token (is it the same as the console\'s mcp-token?)'
        : res.status === 404 && !data?.message?.startsWith('No such')
          ? 'the console has no MCP path here (no mcp-token file on the console, or an older console)'
          : data?.message || text.slice(0, 200) || res.statusText;
    throw new Error(`Console answered ${res.status}: ${why}`);
  }
  if (data == null) throw new Error('The console did not answer with JSON');
  return data;
}

/** Send one local file to the console as an attachment: returns {token, name, size}. */
export async function upload(cfg, teamId, file) {
  const full = path.resolve(home(file));
  let st;
  try {
    st = fs.statSync(full);
  } catch {
    throw new Error(`No such file: ${full}`);
  }
  if (!st.isFile()) throw new Error(`Not a file: ${full}`);
  if (st.size === 0) throw new Error(`Empty file: ${full}`);
  if (st.size > 20 * 1024 * 1024) throw new Error(`Larger than 20 MB: ${full}`);
  const url = new URL(`/api/mcp/teams/${teamId}/attachments`, cfg.base);
  url.searchParams.set('name', path.basename(full));
  const token = readToken(cfg.tokenFile);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(300_000),
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'content-type': 'application/octet-stream' },
      body: fs.readFileSync(full)
    });
  } catch (e) {
    throw new Error(`The console at ${cfg.base} did not answer (${e?.cause?.code || e?.name || 'error'})`);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.token) throw new Error(`Console answered ${res.status} for ${path.basename(full)}: ${data?.message || res.statusText}`);
  return data;
}
