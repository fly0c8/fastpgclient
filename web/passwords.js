// Passwords kept in this browser's localStorage, as plain text. One role on one host has one password,
// so they are filed under that rather than under a server's id, which changes at every start.

const key = (s) => `password:${JSON.stringify([s.host, s.port, s.user])}`;

/** The saved password, or "" when there is none. */
export function recall(server) {
  try { return localStorage.getItem(key(server)) ?? ""; } catch { return ""; } // storage may be blocked
}

/** Saves a password. An empty one forgets it. */
export function remember(server, password) {
  try {
    if (password) localStorage.setItem(key(server), password);
    else localStorage.removeItem(key(server));
  } catch { /* storage is blocked or full: the program still has it until it stops */ }
}

/** Forgets the password of a server that is gone or changed, unless one of `others` uses it too. */
export function forget(server, others) {
  if (!others.some((s) => key(s) === key(server))) remember(server, "");
}
