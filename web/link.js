// The connection to the Go server: plain requests for settings, one WebSocket for the databases.

export async function api(method, path, body) {
  const res = await fetch(`/api/${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(text.trim() || res.statusText); }
  if (!res.ok) throw new Error(data.error);
  return data;
}

const LOST = "The connection to FastPgClient was lost. If you stopped it, start it again and open the link it prints.";
let socket = null; // a promise of an open WebSocket
let nextId = 1;
const waiting = new Map();

function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${location.host}/api/link`);
    ws.onopen = () => resolve(ws);
    ws.onmessage = (e) => receive(JSON.parse(e.data));
    ws.onclose = () => {
      socket = null;
      reject(new Error(LOST));
      for (const id of [...waiting.keys()]) receive({ id, kind: "done", fault: { message: LOST } });
      onLost();
    };
  });
}

let onLost = () => {};
/** `f` runs when every session on the server is gone. */
export function whenLost(f) { onLost = f; }

function receive(m) {
  const q = waiting.get(m.id);
  if (!q) return;
  const last = q.tables.at(-1);
  if (m.kind === "started") q.started?.();
  else if (m.kind === "table") q.tables.push({ cols: m.cols ?? [], rows: [], tag: "" });
  else if (m.kind === "rows" || m.kind === "end") {
    for (const r of m.rows ?? []) last.rows.push(r);
    last.tag = m.tag ?? "";
  } else {
    waiting.delete(m.id);
    q.resolve({ tables: q.tables, fault: m.fault ?? null, notices: m.notices ?? [], ms: m.ms ?? 0, inTx: !!m.inTx, version: m.version ?? "" });
  }
}

async function tell(message) {
  socket ??= connect();
  (await socket).send(JSON.stringify(message));
}

/**
 * Sends `message` ({op, session, server, database, ...}) and resolves to
 * {tables, fault, notices, ms, inTx, version}. Never rejects: trouble is a `fault`.
 * The returned promise has the request's `id`, for `cancel`.
 */
export function request(message, started) {
  const id = nextId++;
  const answer = new Promise((resolve) => {
    waiting.set(id, { tables: [], resolve, started });
    tell({ ...message, id }).catch((e) => receive({ id, kind: "done", fault: { message: e.message } }));
  });
  answer.id = id;
  return answer;
}

export const cancel = (session, target) => tell({ op: "cancel", session, target }).catch(() => {});
export const closeSession = (session) => { if (socket) tell({ op: "close", session }).catch(() => {}); };
