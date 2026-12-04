// Planning requests that are prepared but not sent: the text, the files, a
// suggested time and a cap on proposals. One comes in through the MCP path
// when the owner and their Claude session have agreed what the lead should
// plan. It is kept on the console only: nothing goes to the VM and no cycle
// starts. The owner opens it on the Planning tab, reads it, changes what they
// like, and starts it with the form's own buttons (or deletes it).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, readJson, writeJson } from './config.js';
import { draftFiles, dropDrafts, saveDraftAttachment } from './feedback.js';
import { audit } from './audit.js';

export const DRAFT_RE = /^[0-9]{8}T[0-9]{6}Z-pd-[a-f0-9]{6}$/;
export const MAX_PLAN_DRAFTS = 10;
const MAX_FOCUS = 8000; // as startPlan in backlog.js
const MAX_AHEAD = 30 * 24 * 3600;

const dirFor = (project) => path.join(DATA_DIR, 'backlog', project.id, 'drafts');
const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

function read(project, id) {
  if (!DRAFT_RE.test(id || '')) return null;
  const d = readJson(path.join(dirFor(project), id, 'draft.json'), null);
  if (!d || d.id !== id) return null;
  return {
    id,
    focus: typeof d.focus === 'string' ? d.focus.slice(0, MAX_FOCUS) : '',
    maxProposals: Number.isInteger(d.maxProposals) && d.maxProposals >= 1 && d.maxProposals <= 8 ? d.maxProposals : null,
    at: Number.isInteger(d.at) ? d.at : null,
    files: (Array.isArray(d.files) ? d.files : []).filter((f) => f && typeof f.name === 'string').map((f) => ({ name: f.name, size: Number(f.size) || 0 })),
    by: String(d.by || 'owner').slice(0, 80),
    via: d.via === 'mcp' ? 'mcp' : null,
    createdAt: d.createdAt || null
  };
}

/** The team's prepared requests, newest first. */
export function listPlanDrafts(project) {
  let names = [];
  try {
    names = fs.readdirSync(dirFor(project));
  } catch {
    return [];
  }
  return names
    .filter((n) => DRAFT_RE.test(n))
    .sort()
    .reverse()
    .map((n) => read(project, n))
    .filter(Boolean);
}

export const planDraftCount = (project) => listPlanDrafts(project).length;

/**
 * Keep a prepared request: {focus, maxProposals, at, attachments}. `attachments`
 * are upload tokens; the files move into the draft, so they outlive the day
 * an upload is kept. `at` is a suggested start (epoch seconds): the owner sets
 * the real one.
 */
export function createPlanDraft(project, user, input = {}) {
  const focus = String(input.focus || '').trim();
  if (focus.length > MAX_FOCUS) throw new Error('The focus text is too long');
  let maxProposals = null;
  if (input.maxProposals != null && input.maxProposals !== '') {
    maxProposals = Number(input.maxProposals);
    if (!Number.isInteger(maxProposals) || maxProposals < 1 || maxProposals > 8) throw new Error('At most 1 to 8 proposals');
  }
  let at = null;
  if (input.at != null && input.at !== '') {
    at = Number(input.at);
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isInteger(at) || at < now + 60 || at > now + MAX_AHEAD) throw new Error('The suggested time must be in the next 30 days');
  }
  const tokens = Array.isArray(input.attachments) ? input.attachments.map(String) : [];
  const files = tokens.length ? draftFiles(project, tokens) : [];
  if (!focus && !files.length) throw new Error('A planning request needs a text or a file');
  if (listPlanDrafts(project).length >= MAX_PLAN_DRAFTS) throw new Error(`There are ${MAX_PLAN_DRAFTS} prepared requests already: delete some first`);

  const id = `${stamp()}-pd-${crypto.randomBytes(3).toString('hex')}`;
  const dir = path.join(dirFor(project), id);
  fs.mkdirSync(path.join(dir, 'att'), { recursive: true });
  for (const f of files) fs.copyFileSync(f.path, path.join(dir, 'att', f.name));
  writeJson(path.join(dir, 'draft.json'), {
    id,
    focus,
    maxProposals,
    at,
    files: files.map((f) => ({ name: f.name, size: f.size })),
    by: String(user?.name || 'owner').slice(0, 80),
    via: user?.via === 'mcp' ? 'mcp' : null,
    createdAt: new Date().toISOString()
  });
  dropDrafts(project, tokens);
  audit(user, project.id, 'plan-draft-add', { id, files: files.length, at: at ? new Date(at * 1000).toISOString() : null });
  return read(project, id);
}

/**
 * Open a prepared request in the Planning form: its fields, and its files as
 * fresh upload tokens (the form sends tokens). The draft stays until the
 * request is started or the owner deletes it. A suggested time that has
 * passed is dropped.
 */
export function openPlanDraft(project, id) {
  const d = read(project, id);
  if (!d) throw new Error('No such prepared request');
  const files = [];
  for (const f of d.files) {
    const file = path.join(dirFor(project), id, 'att', f.name);
    try {
      if (!fs.lstatSync(file).isFile()) continue;
      files.push(saveDraftAttachment(project, f.name, fs.readFileSync(file)));
    } catch {
      /* a file that is gone is left out; the form shows what is there */
    }
  }
  const soon = Math.floor(Date.now() / 1000) + 60;
  return { id, focus: d.focus, maxProposals: d.maxProposals, at: d.at && d.at > soon ? d.at : null, files, missing: d.files.length - files.length };
}

/** Remove a prepared request (it was started, or is not wanted). */
export function deletePlanDraft(project, user, id, why = 'deleted') {
  if (!read(project, id)) throw new Error('No such prepared request');
  fs.rmSync(path.join(dirFor(project), id), { recursive: true, force: true });
  audit(user, project.id, 'plan-draft-remove', { id, why });
  return { ok: true };
}
