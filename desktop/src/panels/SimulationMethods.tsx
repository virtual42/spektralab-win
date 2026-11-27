import { PillMenu, ScrubSlider, Section, ToggleRow } from '../controls/controls';
import { tz } from '../i18n';
import { INPUT_GAMUT_METHODS, OUTPUT_GAMUT_METHODS, PRINT_CURVES_DEFAULT, RECONSTRUCTIONS } from '../shared/params';
import { setParams, useSession } from '../state/session';

export function SimulationMethods() {
  const p = useSession(s => s.sidecar.params);
  const positive = useSession(s => s.catalog.isPositive(s.sidecar.params.filmStock));
  const canCorrect = p.scanFilm ? positive : !p.digitalIntermediate;
  const names = { hanatos2025:'Hanatos 2025', mallett2019:'Mallett 2019', xy:'CIE xy', oklch:'OKLCh',
    oklrab:'OKLrab', cam16ucs:'CAM16-UCS', off:tz('Off','关闭'), aces_rgc:'ACES RGC', jzazbz:'JzAzBz' };
  return <Section id="simulation-methods" title={tz('Film and scan algorithms','胶片与扫描算法')} initiallyCollapsed>
    <PillMenu label={tz('Spectral reconstruction','光谱重建')} value={p.spectralMethod}
      options={RECONSTRUCTIONS.map(value => ({value,label:names[value]}))}
      onChange={spectralMethod => setParams(q => ({...q,spectralMethod}))}/>
    <PillMenu label={tz('Input gamut compression','输入色域压缩')} value={p.inputGamut}
      disabled={p.spectralMethod !== 'hanatos2025'} reason={tz('Used by Hanatos 2025','用于 Hanatos 2025 光谱重建')}
      options={INPUT_GAMUT_METHODS.map(value => ({value,label:names[value]}))}
      onChange={inputGamut => setParams(q => ({...q,inputGamut}))}/>
    <PillMenu label={tz('Output gamut compression','输出色域压缩')} value={p.outputGamut}
      options={OUTPUT_GAMUT_METHODS.map(value => ({value,label:names[value]}))}
      onChange={outputGamut => setParams(q => ({...q,outputGamut}))}/>
    <ToggleRow label={tz('Scanner black point','扫描黑点校正')} on={p.scannerBlack} disabled={!canCorrect}
      onChange={scannerBlack => setParams(q => ({...q,scannerBlack}))}/>
    <ToggleRow label={tz('Scanner white point','扫描白点校正')} on={p.scannerWhite} disabled={!canCorrect}
      onChange={scannerWhite => setParams(q => ({...q,scannerWhite}))}/>
  </Section>;
}

export function PrintChemistry() {
  const settings=useSession(s => s.sidecar.params.printCurves);
  const update=(patch:Partial<typeof PRINT_CURVES_DEFAULT>) => setParams(q => ({...q,printCurves:{...q.printCurves,...patch}}));
  const labels={
    gamma_factor:tz('Overall contrast','总体反差'), gamma_factor_fast:tz('Fast layer','快感光层'),
    gamma_factor_slow:tz('Slow layer','慢感光层'), gamma_factor_red:tz('Red layer','红通道'),
    gamma_factor_green:tz('Green layer','绿通道'), gamma_factor_blue:tz('Blue layer','蓝通道'),
    developer_exhaustion:tz('Developer exhaustion','显影液衰竭'),
  };
  return <Section id="print-chemistry" title={tz('Paper development curves','相纸显影曲线')} initiallyCollapsed
    onReset={() => update(PRINT_CURVES_DEFAULT)}>
    <ToggleRow label={tz('Adjust paper development','调整相纸显影')} on={settings.active} onChange={active => update({active})}/>
    {(Object.keys(labels) as (keyof typeof labels)[]).map(key => <ScrubSlider key={key} label={labels[key]}
      value={settings[key]} range={key==='developer_exhaustion'?[0,1]:[0.2,4]} zero={PRINT_CURVES_DEFAULT[key]}
      disabled={!settings.active} onChange={value => update({[key]:value})}/>)}
  </Section>;
}
