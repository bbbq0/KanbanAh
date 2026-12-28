// Settings > Claude and GPT: the switch for this PC, the shared boards, and how to connect.
import * as M from './model.js';
import { commit, recs } from './store.js';
import { sharedBoards, shareChanges } from './api.js';
import { call } from './host.js';
import { copyRow } from './setup.js';
import { h, dialog, toast } from './ui.js';

export function connectDialog() {
  const body = h('div');
  dialog({ title: 'Claude and GPT', body, wide: true });
  const check = (checked, onchange, text, note) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', checked, onchange: e => onchange(e.target) }), h('span', null, text, note && h('small', null, note)));

  const draw = ({ on, connector }) => {
    const boards = M.boards(recs), quoted = `"${connector}"`;
    const program = { mcpServers: { kanbanah: { command: connector } } };
    body.replaceChildren(...[
      h('p', { class: 'muted' }, 'Claude and Codex can keep a board up to date while they work on a project with you. They can read, add, edit and move cards on the boards you tick. They can’t delete anything, and they don’t see your other boards.'),
      check(on, async box => {
        try { draw(await call('setAssistants', { on: box.checked })); } catch (e) { box.checked = on; toast(e.message); }
      }, 'Allow assistants on this PC', 'Off means nothing can connect. KanbanAh must be running, but its window can be hidden.'),
      h('h3', null, 'Boards they can use'),
      boards.length ? h('div', { class: 'todo-list' }, boards.map(b => check(b.v.assistants === true, box => commit(shareChanges(b.id, box.checked)), b.v.name)))
        : h('p', { class: 'muted' }, 'Create a board first.'),
      h('p', { class: 'muted' }, 'What they read is sent to the company behind that assistant, like anything else in your chat. Name the board after the project, or put the project’s name in its notes, so they pick the right one.'),
      ...(on ? [
        h('h3', null, 'Connect'),
        h('p', { class: 'muted' }, 'You do this once for each app. Then start a new chat there.'),
        copyRow('Easiest: paste this into a Claude Code or Codex chat', `Add a local MCP server named kanbanah to your own configuration, at user level so it works in all my projects. It uses stdio, takes no arguments, and its command is: ${connector}`),
        copyRow('Claude Code: or run this in a terminal', `claude mcp add --scope user kanbanah -- ${quoted}`),
        copyRow('Codex, which shares its setup with the ChatGPT desktop app: or run this in a terminal', `codex mcp add kanbanah -- ${quoted}`),
        copyRow('Claude desktop app: Settings > Developer > Edit Config, add this, then restart Claude', JSON.stringify(program)),
        copyRow('Other apps that support local MCP servers: use this program', connector),
        h('p', { class: 'muted' }, 'The ChatGPT website can’t connect, because it can’t reach programs on your PC.'),
      ] : []),
    ]);
  };
  call('getAssistants').then(draw).catch(e => toast(e.message));
}

export const connectSummary = on => {
  const n = sharedBoards(recs).length;
  return !on ? 'Off. Turn this on to let assistants keep a project’s board up to date.' : n ? `On for ${n} ${n === 1 ? 'board' : 'boards'}.` : 'On, but no boards are ticked yet.';
};
