// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { newSidecar } from '@shared/sidecar';
import { ALL_FEATURES } from '@shared/params';
import type { HelloResult } from '@shared/protocol';
vi.mock('../host/client', () => ({ HostCallError: class extends Error {}, host: () => ({}) }));
vi.mock('../platform', () => ({ platform: () => ({ storeRead: async () => null, storeWrite: async () => {}, log: vi.fn(), sidecarSave: async () => '' }),
  baseName: (p: string) => p, dirName: (p: string) => p }));
import { sessionStore } from '../state/session';
import { settingsStore } from '../state/settings';
import { setLanguage } from '../i18n';
import { RightRail } from './RightRail';

let root: Root, div: HTMLDivElement;
const reason = () => div.querySelector('[data-testid=lens-profile]')?.textContent;
async function mount(language: 'english' | 'simplifiedChinese') {
  setLanguage(language);
  div = document.createElement('div'); document.body.append(div); root = createRoot(div);
  await act(async () => root.render(<RightRail />));
}
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('React', React);
  settingsStore.setState({ collapsedSections: {}, parametersTab: 'preDev' });
  sessionStore.setState({ sidecar: structuredClone(newSidecar()), selection: '/owned/a.ARW', engineSession: 's1',
    latitude: { reply: null, failure: null, refusal: null, session: null, frame: null, stamp: null },
    hello: { methods: ['redecode'] } as HelloResult, gate: ALL_FEATURES, nativeSize: { width: 6, height: 4 },
    frameKind: 'raw', batchExporting: false, redecoding: false, pair: null, pairInfo: null,
    metadata: { lens_correction: { available: false, applied: false, reason: 'camera profile was not matched uniquely',
      distortion: false, tca: false, vignetting: false, scale: 1 } } });
});
afterEach(async () => {
  await act(async () => root.unmount()); div.remove(); vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals();
  setLanguage('english');
});

it('shows the host’s lens reason as it is in English', async () => {
  await mount('english');
  expect(reason()).toBe('camera profile was not matched uniquely');
});

it('shows the host’s lens reason in Chinese when the interface is Chinese', async () => {
  await mount('simplifiedChinese');
  expect(reason()).toBe('没有唯一匹配到相机配置文件');
});

it('distinguishes a matched Lensfun profile from a correction applied by the host', async () => {
  const lens={available:true,applied:false,profile:'Lumix test zoom',distortion:true,tca:false,vignetting:true,scale:1};
  sessionStore.setState({metadata:{focal_mm:35,aperture:5.6,lens_correction:{...lens,focus_distance_m:1000,focus_distance_assumed:true}}});
  await mount('simplifiedChinese');
  expect(reason()).toContain('Lensfun');
  expect(reason()).toContain('未启用');
  expect(div.querySelector('[data-testid=lens-profile]')?.getAttribute('title')).toMatch(/35 mm.*f\/5.6.*1000 m/);
  expect(reason()).toContain('畸变');
  expect(reason()).not.toContain('横向色差');
  await act(async()=>sessionStore.setState({sidecar:{...newSidecar(),decode:{...newSidecar().decode,lensCorrection:true}},metadata:{lens_correction:{...lens,applied:true}}}));
  expect(reason()).toContain('已应用');
});

it('shows the chosen radial calibration when the automatic database did not match', async () => {
  const sidecar=newSidecar();
  sessionStore.setState({sidecar:{...sidecar,decode:{...sidecar.decode,lensProfile:{version:1,name:'My lens',cx:.5,cy:.5,values:[1,1.1]}}}});
  await mount('simplifiedChinese');
  expect(reason()).toContain('My lens');
  expect(reason()).toContain('畸变');
  expect(reason()).not.toContain('Lensfun');
  expect(div.querySelector('[data-testid=lens-correction]')?.getAttribute('aria-disabled')).toBeNull();
});
