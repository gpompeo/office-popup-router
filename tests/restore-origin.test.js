// Run: node tests/restore-origin.test.js
// Models Chrome windows/tabs just enough to check that popping out a tab puts
// the origin window back (previous tab, window state) and that the popup keeps focus.
const fs = require('fs'), vm = require('vm');

async function scenario({ tabs, active, state = 'normal', activations, afterMoveActive, afterMoveState, windowGone, emptyAfter, moved = 3 }) {
  const calls = [];
  const gone = () => Promise.reject(new Error('No window with id'));
  const win = { id: 1, type: 'normal', state };
  let live = !windowGone, curState = state, tabState = tabs.map(id => ({ id, active: id === active }));
  const chrome = {
    storage: { session: { get: async () => ({}), set: async () => {} },
               managed: { get: async () => ({ TenantNames: [] }) }, onChanged: { addListener() {} } },
    tabs: {
      onCreated: { addListener() {} }, onUpdated: { addListener() {} }, onRemoved: { addListener() {} },
      onActivated: { addListener() {} },
      query: async () => live ? tabState : gone(),
      update: async (id, p) => { calls.push(['tabs.update', id, p]); },
    },
    windows: {
      onRemoved: { addListener() {} },
      get: async (_id, o) => (live ? { ...win, ...(o && o.populate && !calls.some(c => c[0] === 'windows.create') ? { tabs: tabState } : {}), state: calls.some(c => c[0] === 'windows.create') ? afterMoveState || curState : curState } : gone()),
      create: async (o) => {
        calls.push(['windows.create', o.tabId, o.focused]);
        tabState = tabState.filter(t => t.id !== moved).map(t => ({ ...t, active: t.id === afterMoveActive }));
        if (emptyAfter) tabState = [];
        if (windowGone) live = false;
        return { id: 99 };
      },
      update: async (id, p) => { calls.push(['windows.update', id, p]); },
      remove: async (id) => { calls.push(['windows.remove', id]); },
    },
  };
  const ctx = { self: {}, URL, chrome };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(__dirname + '/../extension/background.js', 'utf8') +
    ';this.m=maybePopOutTab;this.n=noteActivated;this.r=Promise.all([tenantsReady,historyReady])', ctx);
  await ctx.r;
  for (const t of activations) ctx.n(1, t);
  await ctx.m(moved, 'https://excel.cloud.microsoft/open', 1);
  return calls;
}

let bad = 0;
function check(name, calls, expected, forbidden = []) {
  const has = (e) => calls.some(c => JSON.stringify(c) === JSON.stringify(e));
  let ok = expected.every(has) && !forbidden.some(f => calls.some(c => c[0] === f));
  // The popup refocus must always be the last call when the popup was created.
  if (calls.some(c => c[0] === 'windows.create')) ok = ok && JSON.stringify(calls[calls.length - 1]) === JSON.stringify(['windows.update', 99, { focused: true }]);
  console.log(ok ? 'ok  ' : 'FAIL', name); if (!ok) { bad++; console.log('     calls:', JSON.stringify(calls)); }
}

(async () => {
  // User on tab 2, link opens tab 3 (active); Chrome falls back to tab 1 after the move.
  check('restores the previously active tab',
    await scenario({ tabs: [1, 2, 3], active: 3, activations: [2, 3], afterMoveActive: 1 }),
    [['tabs.update', 2, { active: true }]]);
  // Link opened in a background tab: nothing to restore, tab 2 stays active.
  check('background-opened tab: no tab switch',
    await scenario({ tabs: [1, 2, 3], active: 2, activations: [2], afterMoveActive: 2 }),
    [], ['tabs.update']);
  // Fullscreen window loses its state when the popup appears.
  check('restores window state',
    await scenario({ tabs: [1, 2, 3], active: 3, state: 'fullscreen', afterMoveState: 'normal', activations: [2, 3], afterMoveActive: 2 }),
    [['windows.update', 1, { state: 'fullscreen' }]]);
  // Unchanged state must not be touched.
  const untouched = await scenario({ tabs: [1, 2, 3], active: 3, state: 'maximized', activations: [2, 3], afterMoveActive: 1 });
  check('leaves unchanged window state alone', untouched, [['tabs.update', 2, { active: true }]]);
  if (untouched.some(c => c[0] === 'windows.update' && c[1] === 1)) { bad++; console.log('FAIL origin window state was touched', JSON.stringify(untouched)); }
  // Fresh window left empty after the move.
  check('closes an emptied origin window',
    await scenario({ tabs: [3], active: 3, activations: [3], emptyAfter: true }),
    [['windows.remove', 1]]);
  // A window that held other tabs must never be closed, even if the post-move query looks empty.
  check('does not close a window that had other tabs',
    await scenario({ tabs: [2, 3], active: 3, activations: [2, 3], emptyAfter: true }),
    [], ['windows.remove']);
  // Chrome already closed the origin window: no throw, no restore calls, popup still focused.
  check('origin window already gone',
    await scenario({ tabs: [3], active: 3, activations: [3], windowGone: true }),
    [], ['tabs.update', 'windows.remove']);
  console.log(bad ? 'FAILURES ' + bad : 'all ok');
  process.exit(bad ? 1 : 0);
})();
