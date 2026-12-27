// Link to the native apps (desktop/Program.cs and ios/KanbanAh). In a browser, isNative is false.
const windows = globalThis.chrome?.webview, ios = globalThis.webkit?.messageHandlers?.kanban;
export const platform = windows ? 'windows' : ios ? 'ios' : 'web';
export const isNative = platform !== 'web';

const waiting = new Map(), handlers = new Map();
let nextId = 1;

/** Ask the native app to do something. Rejects with .code 'signin' when sign-in has ended. */
export const call = (method, args = {}) => new Promise((ok, no) => {
  const id = nextId++;
  waiting.set(id, { ok, no });
  (windows ?? ios).postMessage({ id, method, args });
});

export const onHost = (event, fn) => handlers.set(event, fn);

function receive(m) {
  if (m.event) return handlers.get(m.event)?.(m.data);
  const w = waiting.get(m.id);
  waiting.delete(m.id);
  if (m.error === undefined) w?.ok(m.result);
  else w?.no(Object.assign(new Error(m.error), { code: m.code }));
}
windows?.addEventListener('message', e => receive(e.data));
if (ios) globalThis.kanbanHost = receive;
