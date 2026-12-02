// Party queue: guests request albums from the collection; admins mark them
// played (which also logs a listen) or remove them.

import crypto from 'node:crypto';
import fs from 'node:fs/promises';

const UNDO_MS = 3 * 60e3; // a guest can take back their own request for 3 minutes
const MAX_ITEMS = 300;

export function createQueue({ file, writeJson, log }) {
  let items = []; // { qid, id, title, artist, requestedAt, lastRequestedAt, requests, undo: [{ token, at }] }
  let chain = Promise.resolve();
  const ready = fs.readFile(file, 'utf8').then((t) => { items = JSON.parse(t).items || []; }).catch(() => {});
  const save = () => (chain = chain.then(() => writeJson(file, { items })).catch((e) => log('queue save failed:', e.message)));

  const pub = () => items.map(({ undo, ...rest }) => rest);

  return {
    ready,
    list: pub,
    async add(album) {
      await ready;
      const now = new Date().toISOString();
      const token = crypto.randomBytes(12).toString('base64url');
      let entry = items.find((x) => x.id === album.id);
      const created = !entry;
      if (entry) {
        entry.requests++;
        entry.lastRequestedAt = now;
      } else {
        if (items.length >= MAX_ITEMS) throw Object.assign(new Error('The queue is full'), { status: 409 });
        entry = { qid: crypto.randomBytes(6).toString('hex'), id: album.id, title: album.title, artist: album.artist, requestedAt: now, lastRequestedAt: now, requests: 1, undo: [] };
        items.push(entry);
      }
      entry.undo = [...(entry.undo || []).filter((u) => Date.now() - Date.parse(u.at) < UNDO_MS), { token, at: now }];
      await save();
      return { created, token, position: items.indexOf(entry) + 1, queue: pub() };
    },
    async undo(qid, token) {
      await ready;
      const entry = items.find((x) => x.qid === qid);
      const u = entry?.undo?.find((x) => x.token === token && Date.now() - Date.parse(x.at) < UNDO_MS);
      if (!u) return false;
      entry.undo = entry.undo.filter((x) => x !== u);
      if (entry.requests > 1) entry.requests--;
      else items = items.filter((x) => x !== entry);
      await save();
      return true;
    },
    async remove(qid) {
      await ready;
      const entry = items.find((x) => x.qid === qid);
      items = items.filter((x) => x.qid !== qid);
      await save();
      return entry || null;
    },
    async clear() {
      await ready;
      items = [];
      await save();
    },
  };
}
