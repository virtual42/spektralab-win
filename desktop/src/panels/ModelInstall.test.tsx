// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { invoke, pickFolder } = vi.hoisted(() => ({ invoke: vi.fn(), pickFolder: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  Channel: class { constructor(public onmessage?: (event: unknown) => void) {} },
}));
vi.mock('../host/transport', () => ({ inTauri: () => true }));
vi.mock('../platform', () => ({ platform: () => ({ pickFolder }) }));
vi.mock('../i18n', () => ({ tz: (en: string) => en }));

const missing = (n: number) => ({ready:false, missingBytes:n, totalBytes:n});
const before = {person:{...missing(231175374),modelScope:false}, depth:{...missing(27258801),modelScope:true}};
const after = {...before, depth:{...before.depth, ready:true, missingBytes:0}};

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows NT 10.0');
  invoke.mockResolvedValueOnce(before);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function mount() {
  const { ModelInstall, useModelReady } = await import('./ModelInstall');
  const div = document.createElement('div'), root = createRoot(div);
  function Tools() {
    return <><ModelInstall group="person"/><ModelInstall group="depth"/><output>{String(useModelReady('depth'))}</output></>;
  }
  await act(async () => root.render(<Tools/>));
  const [person, depth] = div.querySelectorAll<HTMLElement>('.model-install');
  const button = (row: HTMLElement, label: string) => Array.from(row.querySelectorAll('button')).find(b => b.textContent === label)!;
  const click = (row: HTMLElement, label: string) => act(async () => button(row, label).click());
  return {div, person:person!, depth:depth!, button, click, close:() => act(async () => root.unmount())};
}

it('keeps startup read-only, a dismissed import inert, and a failed download retryable within its own row', async () => {
  const v = await mount();
  try {
    expect(invoke.mock.calls).toEqual([['model_status']]);
    expect(v.person.textContent).toContain('231.2 MB');
    expect(v.depth.textContent).toContain('ModelScope first');
    expect(v.person.textContent).toContain('Upstream or offline import');
    pickFolder.mockResolvedValueOnce(null);
    await v.click(v.depth, 'Import offline');
    expect(invoke).toHaveBeenCalledTimes(1);
    invoke.mockRejectedValueOnce('download interrupted');
    await v.click(v.depth, 'Download model');
    expect(v.div.querySelector('output')?.textContent).toBe('false');
    expect(v.depth.textContent).toContain('download interrupted');
    expect(v.person.textContent).not.toContain('download interrupted');
    invoke.mockResolvedValueOnce(after);
    await v.click(v.depth, 'Download model');
    expect(invoke).toHaveBeenLastCalledWith('model_install',expect.objectContaining({group:'depth', folder:null}));
    expect(v.div.querySelector('output')?.textContent).toBe('true');
    expect(v.depth.textContent).toContain('Installed');
    expect(v.person.textContent).toContain('Required download');
  } finally { await v.close(); }
});

it('shows transferred bytes and cancels one download while the other finishes', async () => {
  const v = await mount();
  let failPerson!: (reason: string) => void, finishDepth!: (inventory: typeof after) => void;
  try {
    invoke.mockImplementation((command, args) => {
      if (command === 'model_cancel') { failPerson('model_install_cancelled'); return Promise.resolve(true); }
      return new Promise((resolve, reject) => { if (args.group === 'person') failPerson = reject; else finishDepth = resolve; });
    });
    await v.click(v.person, 'Download model');
    expect(v.button(v.depth, 'Download model').disabled).toBe(false);
    await v.click(v.depth, 'Download model');
    const person = invoke.mock.calls.find(([name,args]) => name === 'model_install' && args.group === 'person')![1];
    const depth = invoke.mock.calls.find(([name,args]) => name === 'model_install' && args.group === 'depth')![1];
    await act(async () => {
      person.onProgress.onmessage({phase:'downloading', completed:50000000, total:200000000});
      depth.onProgress.onmessage({phase:'connecting', completed:0, total:27258801, source:'modelScope'});
    });
    expect(v.person.querySelector('progress')?.position).toBe(.25);
    expect(v.person.textContent).toContain('50.0 MB');
    expect(v.depth.textContent).toContain('Connecting');
    expect(v.depth.querySelector('[role=status]')?.textContent).toContain('ModelScope');
    await v.click(v.person, 'Cancel');
    expect(invoke).toHaveBeenCalledWith('model_cancel',{group:'person',jobId:person.jobId});
    expect(v.person.textContent).toContain('Cancelled');
    expect(v.button(v.person,'Download model').disabled).toBe(false);
    expect(v.button(v.depth,'Cancel').disabled).toBe(false);
    await act(async () => finishDepth(after));
    expect(v.depth.textContent).toContain('Installed');
    expect(v.div.querySelector('output')?.textContent).toBe('true');
  } finally { await v.close(); }
});
