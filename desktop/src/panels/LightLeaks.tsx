import { PillMenu, ScrubSlider, Section } from '../controls/controls';
import { tz } from '../i18n';
import { setParams, useSession } from '../state/session';
import { LEAK_DEFAULT, LEAK_KINDS, type LeakSettings } from '../shared/params';

export function LightLeaksSection() {
  const p = useSession(s => s.sidecar.params.leak);
  const set = (patch: Partial<LeakSettings>) => setParams(q => ({ ...q, leak: { ...q.leak, ...patch } }));
  return <Section id="lightLeaks" title={tz('Light leaks', '漏光')} onReset={() => set({ ...LEAK_DEFAULT })}>
    <PillMenu label={tz('Pattern', '样式')} value={p.kind} options={LEAK_KINDS.map((value, i) => ({ value, label: [tz('Off', '关闭'), tz('Automatic', '自动'), tz('Band', '条带'), tz('Wash', '泛光'), tz('Spot', '斑点')][i]! }))} onChange={kind => set({ kind })} />
    <ScrubSlider label={tz('Amount', '漏光强度')} value={p.amount} zero={LEAK_DEFAULT.amount} range={[0, 4]} onChange={amount => set({ amount })} />
    <ScrubSlider label={tz('Edge burn', '边缘漏光')} value={p.edge} zero={LEAK_DEFAULT.edge} range={[0, 4]} onChange={edge => set({ edge })} />
    <ScrubSlider label={tz('Frequency', '出现概率')} value={p.rate} zero={LEAK_DEFAULT.rate} range={[0, 1]} onChange={rate => set({ rate })} />
    <ScrubSlider label={tz('Front light (−1 = auto)', '正面光比例（−1 为自动）')} value={p.front} zero={LEAK_DEFAULT.front} range={[-1, 1]} onChange={front => set({ front })} />
    <button className="pill-menu" onClick={() => set({ seed: 1 + crypto.getRandomValues(new Uint32Array(1))[0]! % 2147483646 })}>{tz('New leak pattern', '重新生成漏光')}</button>
  </Section>;
}
