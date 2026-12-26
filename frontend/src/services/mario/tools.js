/* -------------------------------------------------------
 * tools.js — what Mario can do
 *
 * Each tool returns text for the model, and `label` says in plain words what
 * the user sees while it runs. A thrown error becomes the result: the model is
 * told what went wrong and gets to try something else.
 *
 * None of these writes to a file. Changes go into a draft (see changes.js) that
 * the user applies or discards. draw_diagram does change the whiteboard straight
 * away; the board's own Undo takes it back.
 * ------------------------------------------------------- */

import useEditorStore from '../../store/useEditorStore';
import { draftDelete, draftEdit, draftFolder, draftMove, draftWrite } from './changes';
import { drawDiagram } from './draw';
import { allPaths, findPath, linksOf, readAll, readText, tree } from './project';

const MAX_LINES = 400;
const MAX_CHARS = 24000;
const MAX_HITS = 60;

const need = (path) => {
  const real = findPath(path);
  if (real) return real;
  const name = String(path || '').split('/').pop().toLowerCase();
  const close = name ? allPaths().filter((p) => p.toLowerCase().includes(name)).slice(0, 8) : [];
  throw new Error(`There is no file "${path}".${close.length ? ` Similar: ${close.join(', ')}` : ' Use list_files to see what exists.'}`);
};

/** Catch a slip while he can still fix it, rather than after the user applies it. */
async function syntaxProblem(path, text) {
  try {
    if (/\.json$/i.test(path) && !/(^|\/)(tsconfig[^/]*|jsconfig|\.[^/]+)\.json$/i.test(path)) JSON.parse(text);
    else if (/\.([cm]?jsx?|tsx?)$/i.test(path)) {
      const { parse } = await import('@babel/parser');
      const typed = /\.tsx?$/i.test(path);
      parse(text, {
        sourceType: 'unambiguous', allowReturnOutsideFunction: true,
        plugins: [...(typed ? ['typescript'] : []), ...(/\.ts$/i.test(path) ? [] : ['jsx']), 'decorators-legacy'],
      });
    }
    return '';
  } catch (err) { return err.message; }
}

async function changed({ path, change, note, lines, created }, task) {
  if (!change) return note;
  task.cache.delete(path);
  const problem = await syntaxProblem(path, change.after);
  return `${path} is ${created ? 'ready to be created' : 'changed in the draft'} (${lines} lines).${problem ? `\nIt has a syntax error: ${problem}. Fix it, unless you are still adding the rest of the file.` : ''}`;
}

export const TOOLS = {
  list_files: {
    needs: [],
    takes: { path: 'folder, or empty for the whole project' },
    usage: '{"name":"list_files","path":"src"} — list a folder (leave out path for the whole project)',
    label: ({ path }) => `Looking through ${path || 'the project'}`,
    run: async ({ path }) => {
      const folder = String(path || '').replace(/\\/g, '/').replace(/^(\.?\/)+|\/+$/g, '').replace(/^\.$/, '');
      return tree(folder, 250) || `There is no folder "${path}".`;
    },
  },

  read_file: {
    needs: ['path'],
    takes: { path: 'file to read', from: 1, to: 200 },
    usage: '{"name":"read_file","path":"src/App.jsx","from":1,"to":200} — read a file with line numbers (from and to are optional)',
    label: ({ path }) => `Reading ${path}`,
    run: async ({ path, from, to }) => {
      const real = need(path);
      const lines = (await readText(real)).split('\n');
      const start = Math.max(1, Number(from) || 1);
      let end = Math.min(lines.length, Number(to) || lines.length, start + MAX_LINES - 1);
      let size = 0;
      const out = [];
      for (let n = start; n <= end; n += 1) {
        const row = `${n}| ${lines[n - 1].slice(0, 1000)}`;
        size += row.length;
        if (size > MAX_CHARS) { end = n - 1; break; }
        out.push(row);
      }
      const rest = end < lines.length ? `\n(${lines.length - end} more lines; read on with "from":${end + 1})` : '';
      return `${real}, ${lines.length} lines\n${out.join('\n')}${rest}`;
    },
  },

  search: {
    needs: ['text'],
    takes: { text: 'exact text to find', path: 'folder to search in' },
    usage: '{"name":"search","text":"login(","path":"src"} — find exact text in the project, ignoring case (path is optional)',
    label: ({ text }) => `Searching for “${text}”`,
    run: async ({ text, path }, { cache, signal }) => {
      const wanted = String(text || '').toLowerCase();
      if (wanted.length < 2) throw new Error('Search for at least two characters.');
      const hits = [];
      let total = 0;
      for (const [file, content] of await readAll(cache, signal)) {
        if (path && !file.startsWith(String(path).replace(/^(\.?\/)+|\/+$/g, ''))) continue;
        if (!content.toLowerCase().includes(wanted)) continue;
        content.split('\n').forEach((line, i) => {
          if (!line.toLowerCase().includes(wanted)) return;
          total += 1;
          if (hits.length < MAX_HITS) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 200)}`);
        });
      }
      if (total === 0) return `Nothing in the project contains "${text}".`;
      return hits.join('\n') + (total > hits.length ? `\n(${total - hits.length} more matches)` : '');
    },
  },

  file_links: {
    needs: ['path'],
    takes: { path: 'file to look up' },
    usage: '{"name":"file_links","path":"src/App.jsx"} — which files it imports, and which import it (JavaScript, TypeScript, CSS and HTML)',
    label: ({ path }) => `Following the imports of ${path}`,
    run: async ({ path }, { cache, signal }) => {
      const real = need(path);
      const { imports, importedBy } = await linksOf(real, cache, signal);
      return `${real}\nImports: ${imports.join(', ') || 'nothing in this project'}\nImported by: ${importedBy.join(', ') || 'nothing in this project'}`;
    },
  },

  write_file: {
    needs: ['path', 'content'],
    takes: { path: 'file to create or replace', content: 'the complete text of the file', mode: 'leave out, or "append" to add to the end of the file' },
    usage: '{"name":"write_file","path":"src/Login.jsx","content":"the complete text"} — create a file, or replace all of an existing one. Folders on the way are created. Always give the complete text, never a placeholder like "rest of the code". For a long file, write the first part, then add the rest with "mode":"append"',
    label: ({ path }) => `Writing ${path}`,
    run: async ({ path, content, mode }, task) => {
      if (typeof content !== 'string' && typeof content !== 'object') throw new Error('Put the text of the file in "content".');
      const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
      return changed(await draftWrite(task.draft, path, text, { append: mode === 'append' }), task);
    },
  },

  edit_file: {
    needs: ['path', 'find', 'replace'],
    takes: { path: 'file to change', find: 'existing lines, copied exactly, enough to appear only once', replace: 'what to put in their place' },
    usage: '{"name":"edit_file","path":"src/App.jsx","find":"existing lines, copied exactly","replace":"new lines"} — change part of an existing file. Read it first. "find" must appear exactly once',
    label: ({ path }) => `Editing ${path}`,
    run: async ({ path, find, replace }, task) => changed(await draftEdit(task.draft, path, find, replace ?? ''), task),
  },

  create_folder: {
    needs: ['path'],
    takes: { path: 'folder to create' },
    usage: '{"name":"create_folder","path":"src/hooks"} — create an empty folder. Not needed before write_file',
    label: ({ path }) => `Creating the folder ${path}`,
    run: async ({ path }, task) => {
      const done = await draftFolder(task.draft, path);
      return `The folder ${done.path} is ready.`;
    },
  },

  move: {
    needs: ['path', 'to'],
    takes: { path: 'file or folder', to: 'its new full path' },
    usage: '{"name":"move","path":"src/old.js","to":"src/lib/new.js"} — rename or move a file or folder. Then fix the imports that pointed to it',
    label: ({ path, to }) => `Moving ${path} to ${to}`,
    run: async ({ path, to }, task) => {
      const done = await draftMove(task.draft, path, to);
      task.cache.clear();
      return `Moved ${done.path} to ${done.to} (${done.count} ${done.count === 1 ? 'file' : 'files'}). Imports are not updated for you: search for the old name.`;
    },
  },

  delete: {
    needs: ['path'],
    takes: { path: 'file or folder' },
    usage: '{"name":"delete","path":"src/old.js"} — delete a file, or a folder with everything in it. Only when the user asked for it or it is clearly part of what they asked',
    label: ({ path }) => `Deleting ${path}`,
    run: async ({ path }, task) => {
      const done = await draftDelete(task.draft, path);
      task.cache.clear();
      return `${done.path} will be deleted${done.folder ? ` with the ${done.count} files in it` : ''}.`;
    },
  },

  draw_diagram: {
    needs: ['title', 'arrows'],
    takes: { title: 'short name of the diagram', arrows: 'one arrow per line. Format: Boil water -> Hot enough?\nHot enough? ->|yes| Pour\nHot enough? ->|no| Wait\nWait -> Hot enough?' },
    usage: '{"name":"draw_diagram","title":"Making tea","arrows":"Boil water -> Hot enough?\\nHot enough? ->|yes| Pour\\nHot enough? ->|no| Wait\\nWait -> Hot enough?"} — draw a flowchart, architecture or any boxes-and-arrows diagram on the whiteboard. One arrow per line; a box is created for each name, so spell a name the same way every time. Name a box with a file path to link it to that file. Using the title of a diagram already on the board replaces that diagram, so include all of its arrows',
    label: ({ title }) => `Drawing ${title ? `“${title}”` : 'on the whiteboard'}`,
    run: async (args, task) => {
      if (!useEditorStore.getState().canCurrentUserEdit()) throw new Error('The user has view-only access to this session, so nothing can be drawn.');
      const done = await drawDiagram(args, task.signal);
      return `${done.updated ? 'Updated' : 'Drawn'} on the whiteboard, which is now on screen: "${done.name}", ${done.boxes} boxes, ${done.arrows} arrows${done.linked ? `, ${done.linked} linked to files` : ''}. Tell the user in a sentence or two. Do not repeat the diagram as text.`;
    },
  },
};

export const describeTools = () => Object.values(TOOLS).map((t) => `- ${t.usage}`).join('\n');

/* The same tools in the format providers define. `takes` holds a description for
 * text and a sample for numbers. */
export const toolSchemas = () => Object.entries(TOOLS).map(([name, t]) => ({
  name,
  description: t.usage.split(' — ')[1],
  parameters: {
    type: 'object',
    properties: Object.fromEntries(Object.entries(t.takes).map(([key, about]) => [
      key, typeof about === 'number' ? { type: 'integer' } : { type: 'string', description: about },
    ])),
    required: t.needs,
  },
}));

export const labelFor = (call) => {
  try { return TOOLS[call.name]?.label(call) || 'Thinking'; } catch { return 'Thinking'; }
};

export async function runTool(call, task) {
  const tool = TOOLS[call.name];
  if (call.problem) return { ok: false, text: call.problem };
  if (!tool) return { ok: false, text: `There is no tool "${call.name}". Available: ${Object.keys(TOOLS).join(', ')}.` };
  try {
    return { ok: true, text: await tool.run(call, task) };
  } catch (err) {
    if (task.signal?.aborted) throw err;
    return { ok: false, text: err.message || 'That did not work.' };
  }
}
