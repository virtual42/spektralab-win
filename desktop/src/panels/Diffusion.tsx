import { PillMenu, ScrubSlider, Section, ToggleRow } from '../controls/controls';
import { tz } from '../i18n';
import { setParams, useSession } from '../state/session';
import { DIFFUSION_DEFAULT, DIFFUSION_FAMILIES, DIFFUSION_RANGES, type DiffusionSettings } from '../shared/params';

export function DiffusionSection({ enlarger = false }: { enlarger?: boolean }) {
  const key = enlarger ? 'enlargerDiffusion' : 'diffusionFilter';
  const p = useSession(s => s.sidecar.params[key]);
  const set = (patch: Partial<DiffusionSettings>) => setParams(q => ({ ...q, [key]: { ...q[key], ...patch } }));
  const labels = {
    strength: tz('Strength', '强度'), spatialScale: tz('Spread', '扩散范围'), haloWarmth: tz('Halo warmth', '光晕暖色'),
    coreIntensity: tz('Core amount', '核心量'), coreSize: tz('Core size', '核心范围'),
    haloIntensity: tz('Halo amount', '光晕量'), haloSize: tz('Halo size', '光晕范围'),
    bloomIntensity: tz('Bloom amount', '泛光量'), bloomSize: tz('Bloom size', '泛光范围'),
  };
  return <Section id={enlarger ? "enlarger-diffusion" : "diffusion"} initiallyCollapsed={enlarger} title={enlarger ? tz("Enlarger diffusion", "放大机柔光") : tz('Diffusion filter', '柔光滤镜')} onReset={() => setParams(q => ({ ...q, [key]: { ...DIFFUSION_DEFAULT } }))}>
    <ToggleRow label={tz('Enable diffusion', '启用柔光')} on={p.active} onChange={active => set({ active })} />
    <PillMenu label={tz('Filter', '滤镜')} value={p.family} options={DIFFUSION_FAMILIES.map((value, i) => ({ value, label: [tz('Black mist', '黑柔'), tz('White mist', '白柔'), tz('Glimmer', '微光'), tz('Bloom', '泛光')][i]! }))} onChange={family => set({ family })} />
    {Object.entries(DIFFUSION_RANGES).map(([key, range]) => <ScrubSlider key={key} label={labels[key as keyof typeof labels]} value={p[key as keyof typeof DIFFUSION_RANGES]} zero={DIFFUSION_DEFAULT[key as keyof typeof DIFFUSION_RANGES]} range={[...range]} onChange={v => set({ [key]: v })} />)}
  </Section>;
}
