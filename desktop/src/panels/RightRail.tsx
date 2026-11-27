import { wbTrack } from '../controls/wbTrack';
import { tf } from '../i18n';
// RightRail.tsx — "Parameters" (`Panels/RightPanel.swift`):
//   Pre-Dev:  Latitude · Input / Camera · Film Format · Scene Placement
//   Post-Dev: White Balance · Exposure · Curve · Color Balance (Layer 2)

import { Activity, type ReactNode, useEffect, useState } from 'react';
import { restoreMaskStage } from '../state/maskTools';
import { RailPanel, RailTabs } from '../controls/RailTabs';
import { FinalCropSection } from './FinalCrop';
import { NegativeCropSection } from './NegativeCrop';
import { PairSection } from './PairSection';
import { cancelColourTarget } from '../state/colourTarget';
import { Checkbox, NumberField, ParameterReset, PillMenu, ScrubSlider, Section, SectionList, SegmentedSwitch, ToggleRow, signed } from '../controls/controls';
import { isChinese, t, tz } from '../i18n';
import { hostMessage } from '../host/messages';
import { type CameraMetering, cameraMeteringPreset, cameraParams, cameraExposureBaseline, cameraExposureTotal, cameraExposureIsAsShot, applyCameraExposureAsShot, setCameraMetering, setCameraExposureTotal, resetCameraExposure, pairFocus, shownAdjustments, shownDecode as selectedDecode, updatePair, canPickPrintNeutral, startPrintNeutralPick, canPickNeutral, currentPlacementWindow, hostRedecodes, placeScene, placementReady, resetScenePlacement, setAdjustments, setDecode, setFilmFrame, setFilmSide, setParams, setSideLengthMM, startNeutralPick, sessionStore, setTool, useSession } from '../state/session';
import { settingsStore, useSettings, type Settings } from '../state/settings';
import {
  aeMethodOf,
  FILM_PARAMS_DEFAULT,
  EFFECTS_DEFAULT,
  EFFECT_RANGES,
  FILM_FRAMES,
  FILM_FRAME_CUSTOM,
  SIDE_UNIT_DECIMALS,
  SIDE_UNIT_PER_MM,
  type SideUnit,
} from '@shared/params';
import { type CurveChannel, CURVE_CHANNELS, CURVES_IDENTITY, PARAMETRIC_DEFAULT, PARAMETRIC_IDENTITY, PARAMETRIC_REGIONS, PARAMETRIC_SPLITS, setParametricSplit, isNeutral } from '@shared/adjustments';
import { LensProfilesSection } from './LensProfiles';
import { HDRSection } from './HDR';
import { LocalMasksSection } from './LocalMasks';
import { WatermarksSection } from './Watermarks';
import { SceneCurveSection } from './SceneCurve';
import { DiffusionSection } from './Diffusion';
import {PhotoTools,CaptureTools,Vectorscope} from './PhotoTools';
import { HSLSection, ChannelMixerSection, MonochromeMixer } from './AdvancedColour';
import {
  type AsShot,
  TEMPERATURE_RANGE,
  TINT_RANGE,
  WB_MODES,
  applyBoxes,
  boxesOf,
  isRawPath,
  modeOf,
  shownDecode,
  withPreset,
  withTemperature,
  withTint,
} from '@shared/whiteBalance';
import { CurveEditor } from './CurveEditor';
import { unsupportedReason } from './gate';
import { type LatitudeReply, type PlacementSide, placementMessage } from '@shared/latitude';
import { edgeEffective, edgeFormat } from '@shared/filmEdge';

import { PhotoInformation } from './PhotoInformation';

function StageScroll({active, children}: {active:boolean; children:ReactNode}) {
  return <Activity mode={active ? 'visible' : 'hidden'}><div className="rail-scroll">{children}</div></Activity>;
}

export function RightRail() {
  const active = useSettings(s => s.rightModule);
  const tab = useSettings(s => s.parametersTab);
  const maskTab = useSettings(s => s.maskTab === 'follow' ? s.parametersTab : s.maskTab);
  const cropStage = useSettings(s => s.cropStage);
  const pair = useSession(s => !!s.pair);
  const edited = useSession((s) => shownAdjustments(s).enabled && !isNeutral(shownAdjustments(s)));
  const stageOptions = [
    {value:'preDev' as const,label:t('tabPreDev')},
    {value:'postDev' as const,label:t('tabPostDev'),marked:active==='adjust' && edited,markHelp:tz('The grade is not neutral.', '调色不是中性的。')},
  ];
  const stage = active === 'adjust' ? tab : active === 'masks' ? maskTab : cropStage;
  useEffect(() => cancelColourTarget, [active,stage]);
  const finishTool = () => {
    const s = sessionStore.getState();
    if (s.tool !== 'select' || s.pairPlacing) setTool('select');
  };
  const selectModule = (next: Settings['rightModule']) => {
    if (next === active) return;
    finishTool();
    settingsStore.getState().set('rightModule',next);
    if (next === 'masks' && settingsStore.getState().maskTab === 'follow') settingsStore.getState().set('maskTab',tab);
    if (next === 'crop' && !pair && sessionStore.getState().selection) setTool('crop',cropStage);
  };
  return (
    <aside className="rail right" data-testid="right-rail">
      <RailTabs label={t('railParameters')} value={active} onChange={selectModule} options={[
        {value:'adjust',label:tz('Adjust','调整')}, {value:'crop',label:tz('Crop','裁剪')}, {value:'masks',label:tz('Masks','蒙版')}, {value:'info',label:tz('Photo info','图片信息')},
      ]}/>
      <RailPanel name="adjust" active={active==='adjust'}>
        <SegmentedSwitch label={tz('Adjust','调整')} value={tab} options={stageOptions} onChange={v => {
          if (v !== tab) { finishTool(); settingsStore.getState().set('parametersTab',v); }
        }}/>
        <StageScroll active={tab === 'preDev'}>
          <SectionList scope="pre">
            <LatitudeSection key="latitude"/><CameraSection key="camera"/><FilmFormatSection key="filmFormat"/>
            <DiffusionSection key="diffusion"/><LensProfilesSection key="lens-profiles"/><CaptureTools key="camera-calibration"/>
            <Section id="sceneAdvanced" initiallyCollapsed title={tz('Advanced · Scene placement and exposure curve','高级 · 场景放置与曝光曲线')}>
              <SectionList scope="sceneAdvanced"><ScenePlacementSection key="scenePlacement"/><SceneCurveSection key="sceneCurve"/></SectionList>
            </Section>
          </SectionList>
        </StageScroll>
        <StageScroll active={tab === 'postDev'}>
          <SectionList scope="post"><PhotoTools key="photo-finish" panels={{
            tone:<ExposureSection/>, color:<SectionList scope="post-color"><WhiteBalanceSection key="wb2"/><HSLSection key="hsl"/><ChannelMixerSection key="channelMixer"/><MonochromeMixer key="monochromeMixer"/></SectionList>, curve:<CurveSection/>,
          }}/>
          <Vectorscope key="vectorscope"/><HDRSection key="hdr-view"/><WatermarksSection key="watermarks"/></SectionList>
        </StageScroll>
      </RailPanel>
      <RailPanel name="info" active={active==='info'}>{active==='info'&&<PhotoInformation/>}</RailPanel>
      <RailPanel name="crop" active={active==='crop'}>
        {pair ? <div className="rail-scroll"><PairSection/></div> : <>
          <SegmentedSwitch label={tz('Crop','裁剪')} value={cropStage} options={[
            {value:'negative',label:tz('Negative framing','底片取景')}, {value:'print',label:tz('Print crop','成片裁剪')},
          ]} onChange={v => {
            if (v === cropStage) return;
            if (sessionStore.getState().selection) setTool('crop',v);
            else settingsStore.getState().set('cropStage',v);
          }}/>
          <StageScroll active={cropStage==='negative'}><NegativeCropSection/></StageScroll>
          <StageScroll active={cropStage==='print'}><FinalCropSection/></StageScroll>
        </>}
      </RailPanel>
      <RailPanel name="masks" active={active==='masks'}>
        <SegmentedSwitch label={tz('Masks','蒙版')} value={maskTab} options={stageOptions} onChange={v => {
          if (v !== maskTab) { finishTool(); restoreMaskStage(v==='preDev'?'scene':'finished'); settingsStore.getState().set('maskTab',v); }
        }}/>
        <StageScroll active={maskTab==='preDev'}><LocalMasksSection stage="scene"/></StageScroll>
        <StageScroll active={maskTab==='postDev'}><LocalMasksSection stage="finished"/></StageScroll>
      </RailPanel>
    </aside>
  );
}

// ------------------------------------------------------------------ Latitude

function LatitudeSection() {
  const noFilm = useSession((s) => s.sidecar.noFilm);
  const film = useSession((s) => s.sidecar.params.filmStock);
  const paper = useSession((s) => s.sidecar.params.printStock);
  const catalog = useSession((s) => s.catalog);
  const { reply, failure } = useSession((s) => s.latitude);
  const name = (id: string) => catalog.stock(id)?.name.replace(/^(Kodak|Fujifilm) (Professional )?/, '') ?? id;
  return (
    <Section id="latitude" title={t('sectionLatitude')} trailing={`${name(film)} · ${name(paper)}`} unsupported={noFilm ? tz('Film simulation is bypassed.', '当前不应用胶片模拟。') : failure}>
      <LatitudePlot reply={reply} />
    </Section>
  );
}

function LatitudePlot({ reply }: { reply: LatitudeReply | null }) {
  const W = 240;
  const H = 96;
  if (!reply) return <svg className="plot latitude-plot" viewBox="0 0 240 96" aria-hidden="true" />;
  const h = reply.scene.histogram;
  const f = h.placed_fractions ?? h.fractions;
  const peak = Math.max(...f, 1e-9);
  const x = (ev: number) => ((ev - h.lo_ev) / (h.hi_ev - h.lo_ev)) * W;
  const n = f.length;
  let below = 0;
  let above = 0;
  let total = 0;
  f.forEach((v, i) => {
    const c = h.lo_ev + ((i + 0.5) * (h.hi_ev - h.lo_ev)) / n;
    total += v;
    if (c < reply.medium.shadow_ev) below += v;
    else if (c > reply.medium.highlight_ev) above += v;
  });
  const pct = (v: number) => ((v / (total || 1)) * 100).toFixed(1) + ' %';
  return (
    <>
      <svg className="plot latitude-plot" viewBox="0 0 240 96" role="img" aria-label={t('sectionLatitude')} data-testid="latitude-plot">
        <rect x={x(reply.medium.shadow_ev)} y={0} width={x(reply.medium.highlight_ev) - x(reply.medium.shadow_ev)} height={H} fill="var(--latitude-beyond)" />
        {f.map((v, i) => (
          <rect key={i} x={(i / n) * W} y={H - (v / peak) * (H - 4)} width={W / n} height={(v / peak) * (H - 4)} fill="var(--latitude-inside)" />
        ))}
      </svg>
      <div className="caption num">
        {t('latitudeBelow')} {pct(below)} · {t('latitudeWithin')} {pct(total - below - above)} · {t('latitudeAbove')} {pct(above)} · {reply.medium.latitude_stops.toFixed(2)} {t('latitudeHeld')}
      </div>
    </>
  );
}

// -------------------------------------------------------------------- Camera

function CameraSection() {
  const tool = useSession((s) => s.tool);
  const pickerReady = useSession(() => canPickNeutral());
  const state = useSession((s) => s);
  const p = cameraParams(state), focus = pairFocus(state), hole = focus ? state.pair?.[focus] : null;
  const vignette = useSession((s) => shownAdjustments(s).vignette.amount);
  const ae = cameraMeteringPreset(state), defaultMeter = aeMethodOf(FILM_PARAMS_DEFAULT);
  const baseline = cameraExposureBaseline(state), total = cameraExposureTotal(state);
  // Keep the track fixed while ordinary values move. Expand only for an
  // existing exposure outside the normal range; the baseline itself moves.
  const span = Math.max(hole ? 5 : 8, Math.ceil(Math.abs(total ?? 0)));
  const metadata = focus ? state.pairInfo?.[focus]?.metadata : state.metadata;
  const lens = metadata?.lens_correction;
  const decode = selectedDecode(state);
  const chosenProfile = decode.lensProfile;
  const lensAvailable = !!chosenProfile || lens?.available === true;
  const lensReady = lensAvailable && (!state.pair || !!focus) && !!state.hello?.methods?.includes(state.pair ? 'update_pair' : 'redecode') && !state.batchExporting;
  const lensReason = lens?.reason ? hostMessage(lens.reason) : tz('No matching lens profile is available for this photograph.', '此照片没有匹配的镜头配置文件。');
  const lensSource = chosenProfile?.source === 'lcp' ? tz('Imported LCP', '导入的 LCP')
    : chosenProfile?.source === 'embedded' ? tz('Embedded in photo', '照片内嵌配置')
    : chosenProfile ? tz('Photo profile', '照片专用配置') : 'Lensfun';
  const lensStatus = decode.lensCorrection
    ? lens?.applied && (!chosenProfile || lens.profile === chosenProfile.name) ? tz('Applied', '已应用') : tz('Not yet applied', '尚未应用')
    : tz('Off', '未启用');
  const lensParts = [
    (chosenProfile || lens?.distortion) && tz('distortion', '畸变'),
    !chosenProfile && lens?.tca && tz('colour fringing', '横向色差'),
    !chosenProfile && lens?.vignetting && tz('vignetting', '暗角'),
  ].filter(Boolean).join(' · ');
  const lensHelp = chosenProfile ? tz('This photo uses its saved radial distortion calibration.', '此照片使用已保存的径向畸变校准。')
    : tz('Lensfun matches the RAW camera and lens, then uses calibration for the focal length and aperture.', 'Lensfun 按 RAW 的相机和镜头型号匹配配置，再按拍摄焦距和光圈选用校准数据。');
  const lensConditions = chosenProfile ? [] : [
    metadata?.focal_mm && Number(metadata.focal_mm.toFixed(1)) + ' mm',
    metadata?.aperture && 'f/' + Number(metadata.aperture.toFixed(1)),
    lens?.vignetting && lens.focus_distance_m && (lens.focus_distance_assumed
      ? tz('Focus distance estimated at 1000 m', '对焦距离缺失，按 1000 m 估算')
      : tf('Focus distance {{distance}} m', '对焦距离 {{distance}} m', {distance: Number(lens.focus_distance_m.toFixed(2))})),
  ].filter(Boolean);
  const limited = state.limitedNeutral;
  const wb = useWhiteBalance();
  const options: { value: CameraMetering; label: string; disabled?: boolean }[] = [
    { value: 'as_shot', label: hole ? tz('Linear baseline', '线性基准') : t('cameraFilmExposureAsShot') },
    { value: 'linear', label: tz('Linear source', '线性原图') },
    { value: 'custom', label: t('meteringCustom'), disabled: baseline === null },
    { value: 'balanced', label: t('meteringBalanced') },
    { value: 'center', label: t('meteringCenter') },
    { value: 'protect_highlights', label: t('meteringProtectHighlights') },
    { value: 'protect_shadows', label: t('meteringProtectShadows') },
  ];
  if (ae === 'legacy') options.push({ value: 'legacy', label: t('meteringCenterWeightedLegacy') });
  const asShot = cameraExposureIsAsShot(state);
  const rawCamera = !hole && (state.frameKind ? state.frameKind === 'raw' : !!state.selection && isRawPath(state.selection));
  const [matchingExposure, setMatchingExposure] = useState(false);
  const applyAsShot = async (on: boolean) => {
    if (!on || matchingExposure) return;
    setMatchingExposure(true);
    try { await applyCameraExposureAsShot(); } finally { setMatchingExposure(false); }
  };
  return (
    <Section
      id="camera"
      title={t('sectionCamera')}
      onReset={resetCameraExposure}
      resetHelp={tz('Restore linear source exposure', '恢复线性原图曝光')}
      menu={[
        { label: tz('Linear source · zero compensation', '线性原图 · 零曝光补偿'), onSelect: resetCameraExposure },
        // The presets keep their English names, as on the Mac.
        ...WB_MODES.filter((m) => m !== 'Custom').map((m) => ({
          label: `${t('helpWhiteBalancePreset')}: ${m}`,
          checked: wb.mode === m,
          disabled: !!wb.reason,
          onSelect: () => setDecode((d) => withPreset(d, wb.asShot, m)),
        })),
      ]}
    >
      <PillMenu label={tz('Exposure preset', '曝光预设')} value={ae} options={options} fill onChange={(method) => { if (method === 'as_shot') void applyAsShot(true); else void setCameraMetering(method); }} testId="metering" />
      {hole && focus && state.pair?.kind !== 'doubleExposure' && <PillMenu label={tz('Exposure scope', '曝光范围')} value={hole.exposureScope}
        options={[{ value: 'frame', label: tz('Frame', '这一格') }, { value: 'film', label: tz('+ Film', '+ 胶片') }]}
        onChange={(v) => updatePair((p) => ({ ...p, [focus]: { ...p[focus]!, exposureScope: v } }))} />}
      <ScrubSlider
        label={t('cameraFilmExposure')}
        sublabel={
          <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }} title={!rawCamera
            ? tz('Use the linear source without exposure compensation.', '使用线性原图，不加曝光补偿。')
            : tz('Match the camera preview’s overall brightness before applying the film. The camera’s tone curve is not copied.', '先匹配相机预览的整体明暗，再应用胶片；不复制相机的色调曲线。')}>
            {matchingExposure ? tz('Matching…', '正在匹配…') : hole ? tz('Linear baseline', '线性基准') : t('cameraFilmExposureAsShot')}
            <Checkbox on={asShot} label={t('cameraFilmExposureAsShot')} disabled={!state.engineSession || matchingExposure || state.redecoding || state.batchExporting}
              onChange={(on) => { void applyAsShot(on); }} />
          </span>
        }
        value={total ?? p.exposureCompensationEV}
        range={[Math.max(-span, p.exposureCompensationEV - 64), Math.min(span, p.exposureCompensationEV + 64)]}
        disabled={total === null}
        reason={tz('Waiting for this photograph’s exposure reading.', '正在获取此照片的测光结果。')}
        snap={1 / 3}
        format={signed(1)}
        onReset={() => setCameraMetering(defaultMeter)}
        resetDisabled={ae === defaultMeter && p.exposureCompensationEV === 0 && p.exposureBaselineEV === 0}
        onChange={setCameraExposureTotal}
        testId="film-exposure"
      />
      {p.autoExposure && <div className="caption num" data-testid="automatic-exposure">
        {baseline === null ? tz('Metering…', '正在测光…') : tf("Auto {{n0}} EV · slider shows total", "自动补偿 {{n0}} EV · 滑条显示总曝光", { n0: signed(2)(baseline) })}
      </div>}
      <ScrubSlider
        label={t('cameraTemperature')}
        sublabel={<AsShotLine on={wb.boxes.temp} enabled={!!wb.asShot && !wb.reason} onChange={(v) => setDecode((d) => applyBoxes(d, wb.asShot, { temp: v }))} />}
        value={wb.shown.temperature}
        range={[TEMPERATURE_RANGE[0], Math.max(TEMPERATURE_RANGE[1], wb.shown.temperature)]}
        zero={wb.asShot?.temperature ?? 5500}
        onReset={wb.asShot ? () => setDecode(d => applyBoxes(d, wb.asShot, { temp: true })) : undefined}
        resetDisabled={wb.asShot ? wb.mode === 'As Shot' || (wb.boxes.temp && !wb.boxes.tint) : undefined}
        snap={100}
        format={(v) => v.toFixed(0)+' K'}
        onChange={(v) => setDecode((d) => withTemperature(d, wb.asShot, v))}
        disabled={!!wb.reason}
        reason={wb.reason ?? undefined}
        {...wbTrack('temperature')}
        testId="wb-temperature"
      />
      <ScrubSlider
        label={t('cameraTint')}
        sublabel={<AsShotLine on={wb.boxes.tint} enabled={!!wb.asShot && !wb.reason} onChange={(v) => setDecode((d) => applyBoxes(d, wb.asShot, { tint: v }))} />}
        value={wb.shown.tint}
        range={TINT_RANGE}
        zero={wb.asShot?.tint ?? 0}
        onReset={wb.asShot ? () => setDecode(d => applyBoxes(d, wb.asShot, { tint: true })) : undefined}
        resetDisabled={wb.asShot ? wb.mode === 'As Shot' || (wb.boxes.tint && !wb.boxes.temp) : undefined}
        snap={5}
        format={signed(1)}
        onChange={(v) => setDecode((d) => withTint(d, wb.asShot, v))}
        disabled={!!wb.reason}
        reason={wb.reason ?? undefined}
        {...wbTrack('tint')}
        testId="wb-tint"
      />
      <button className="pill" disabled={!pickerReady} onClick={startNeutralPick} aria-pressed={tool === 'neutral'} data-testid="pick-neutral">
        {tool === 'neutral' ? tz('Cancel neutral picker', '取消中性灰取样') : tz('Pick neutral white balance', '吸取输入白平衡')}
      </button>
      {limited && focus === limited.side && decode.whiteBalance === 'Custom' && decode.temperature === limited.temperature && decode.tint === limited.tint &&
        <p className="caption" role="status">{tz('The sample reached a white balance limit. Pick another neutral patch for a closer match.', '取样已达到白平衡调节边界。可另选一处中性灰以获得更准确的校正。')}</p>}
      <ScrubSlider label={t('cameraVignetting')} value={vignette} range={[-100, 100]} snap={5} format={signed(0)} onChange={(v) => setAdjustments((a) => ({ ...a, vignette: { ...a.vignette, amount: v } }))} />
      <ToggleRow label={t('cameraLensCorrection')} on={decode.lensCorrection} onChange={(v) => setDecode((d) => ({ ...d, lensCorrection: v }))} disabled={!lensReady} reason={!lensReady ? lensReason : undefined} testId="lens-correction" />
      <p className="caption" data-testid="lens-profile" title={lensAvailable ? [lensHelp, ...lensConditions].join(' · ') : undefined}>
        {lensAvailable ? [lensStatus, lensSource, chosenProfile?.name ?? lens?.profile, lensParts].filter(Boolean).join(' · ') : lensReason}
      </p>
    </Section>
  );
}

/** "As Shot ☐" — the second line under Temperature and Tint (`AsShotLine`). */
function AsShotLine({ on, enabled, onChange }: { on: boolean; enabled: boolean; onChange: (v: boolean) => void }) {
  return (
    <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
      {t('cameraFilmExposureAsShot')}
      <Checkbox on={on} label={t('cameraFilmExposureAsShot')} disabled={!enabled} onChange={onChange} />
    </span>
  );
}

/**
 * The decode white balance as the rows read it (`WhiteBalanceRows.swift`):
 * RAW only, and only on a host that can re-decode (R2's `redecode`).
 */
function useWhiteBalance() {
  const decode = useSession(selectedDecode);
  const shot = useSession((s) => { const side = pairFocus(s); return side ? s.pairInfo?.[side]?.metadata?.as_shot : s.metadata?.as_shot; });
  const selection = useSession((s) => s.selection);
  const kind = useSession((s) => { const side = pairFocus(s); return side ? s.pairInfo?.[side]?.kind : s.frameKind; });
  const methods = useSession((s) => s.hello?.methods);
  const asShot: AsShot | null = shot ? { temperature: shot.temperature_k, tint: shot.tint } : null;
  const isRaw = kind ? kind === 'raw' : !!selection && isRawPath(selection);
  let reason: string | null = null;
  if (selection && !isRaw) reason = t('reasonDecodeWBDisabled');
  else if (!hostRedecodes(methods))
    reason = tz('This engine host cannot change white balance at decode (it has no `redecode`).', '此引擎进程不能在解码时更改白平衡（没有 `redecode`）。');
  return { mode: modeOf(decode), shown: shownDecode(decode, asShot), boxes: boxesOf(decode, asShot), asShot, reason };
}

// --------------------------------------------------------------- Film Format

function FilmFormatSection() {
  const p = useSession((s) => s.sidecar.params);
  const gate = useSession((s) => s.gate);
  const monochrome = useSession((s) => s.catalog.isMonochrome(s.sidecar.params.filmStock));
  // CineStill 800T: no layer to put back, and the engine reads its own tag whatever the switch says.
  const noLayer = useSession((s) => s.catalog.hasNoAntihalationLayer(s.sidecar.params.filmStock));
  const unit = useSettings((s) => s.sideUnit);
  const decouple = useSettings((s) => s.decoupleEffects);
  const isCustom = p.filmFrame === FILM_FRAME_CUSTOM.id;
  const defaultSideMM = FILM_FRAME_CUSTOM[p.filmSide];
  const heldFrame = edgeEffective(p.filmEdge, gate) ? edgeFormat(p.filmEdge.format) : undefined;
  const heldReason = heldFrame ? tf("Set by Film Edge: {{n0}} ({{n1}} × {{n2}} mm). Switch Film Edge off to choose a frame here.", "由片边设定：{{n0}}（{{n1}} × {{n2}} mm）。关闭片边后可在此选择画幅。", { n0: heldFrame.label, n1: heldFrame.long, n2: heldFrame.short }) : undefined;
  const lengthDisabled = !!heldFrame || !isCustom;
  const e = p.effects;
  const setE = (patch: Partial<typeof e>) => setParams((q) => ({ ...q, effects: { ...q.effects, ...patch } }));
  const strength = (label: string, key: 'grain' | 'halation' | 'scatter' | 'couplers' | 'glare', enabled: boolean) => (
    <ScrubSlider label={label} value={e[key]} range={[...EFFECT_RANGES[key]] as [number, number]} zero={1} snap={0.25} format={(v) => v.toFixed(2)} disabled={!enabled} reason={t('reasonEffectOff')} onChange={(v) => setE({ [key]: v })} />
  );
  return (
    <Section
      id="filmFormat"
      title={t('filmFormat')}
      onReset={() => {
        // The gate overrides the physical frame without replacing its saved
        // controls. An effects reset must leave that held choice intact too.
        if (!heldFrame) {
          setFilmFrame('135');
          setFilmSide('short');
        }
        setParams((q) => ({ ...q, grainActive: true, halationActive: true, glareActive: true, effects: EFFECTS_DEFAULT }));
      }}
      resetHelp={t('helpResetFilmFormat')}
      menu={[
        { label: t('helpAllEffectsOn'), onSelect: () => setParams((q) => ({ ...q, grainActive: true, halationActive: true, glareActive: true })) },
        { label: t('helpAllEffectsOff'), onSelect: () => setParams((q) => ({ ...q, grainActive: false, halationActive: false, glareActive: false })) },
        { label: t('helpResetEffectStrengths'), onSelect: () => setParams((q) => ({ ...q, effects: EFFECTS_DEFAULT })) },
        { label: monochrome ? tz('Single-layer grain (black-and-white film)', '单层颗粒（黑白胶片）') : t('helpSubLayerGrain'),
          checked: monochrome || e.grainLayered, disabled: !p.grainActive || monochrome, onSelect: () => setE({ grainLayered: !e.grainLayered }) },
      ]}
    >
      <PillMenu
        label={t('filmFormatSize')}
        value={p.filmFrame}
        options={FILM_FRAMES.map((f) => ({ value: f.id, label: f.id, badge: f.isCine ? 'CINE' : undefined }))}
        onChange={(v) => setFilmFrame(v)}
        display={heldFrame?.label}
        disabled={!!heldFrame}
        reason={heldReason}
        testId="film-format-size"
      />
      <PillMenu
        label={t('filmFormatSide')}
        value={p.filmSide}
        options={[
          { value: 'short', label: t('filmFormatShort') },
          { value: 'long', label: t('filmFormatLong') },
        ]}
        onChange={(v) => setFilmSide(v)}
        disabled={!!heldFrame}
        reason={heldReason}
        testId="film-format-side"
      />
      <div className={'row' + (lengthDisabled ? ' disabled' : '')} title={heldReason ?? (isCustom ? undefined : t('reasonNonCustomSideLength'))}>
        <span className="parameter-label"><ParameterReset label={t('filmFormatSideLength')} disabled={lengthDisabled || p.sideLengthMM === defaultSideMM}
          onReset={()=>setSideLengthMM(defaultSideMM)}/><span className="row-label">{t('filmFormatSideLength')}</span></span>
        <NumberField
          value={p.sideLengthMM / SIDE_UNIT_PER_MM[unit]}
          decimals={SIDE_UNIT_DECIMALS[unit]}
          label={t('filmFormatSideLength')}
          onCommit={(v) => setSideLengthMM(v * SIDE_UNIT_PER_MM[unit])}
          disabled={lengthDisabled}
        />
        <PillMenu<SideUnit>
          value={unit}
          options={[
            { value: 'mm', label: 'mm' },
            { value: 'cm', label: 'cm' },
            { value: 'inch', label: 'inch' },
          ]}
          onChange={(v) => settingsStore.getState().set('sideUnit', v)}
          disabled={!!heldFrame}
          reason={heldReason}
          testId="film-format-unit"
        />
      </div>
      <ToggleRow label={t('filmGrain')} on={p.grainActive} onChange={(v) => setParams((q) => ({ ...q, grainActive: v }))} testId="grain-toggle" />
      {decouple && strength(t('filmGrainStrength'), 'grain', p.grainActive)}
      <ToggleRow label={t('filmHalation')} on={p.halationActive} onChange={(v) => setParams((q) => ({ ...q, halationActive: v }))} />
      {noLayer ? (
        <ToggleRow label={t('filmAntihalationLayer')} on={false} disabled reason={t('reasonNoAntihalationLayer')} onChange={() => {}} testId="antihalation-toggle" />
      ) : (
        <ToggleRow label={t('filmAntihalationLayer')} on={!e.antihalationRemoved} disabled={!p.halationActive} reason={t('reasonEffectOff')} onChange={(v) => setE({ antihalationRemoved: !v })} testId="antihalation-toggle" />
      )}
      {/* 1.3.4: offered on a film with no anti-halation layer only (the one film whose halo the
          engine draws from it), in both layouts, under the layer it belongs to. */}
      {noLayer && (
        <ScrubSlider label={t('filmHighlightHeadroom')} value={e.highlightHeadroom} range={[...EFFECT_RANGES.highlightHeadroom] as [number, number]} zero={4} snap={0.5} format={(v) => v.toFixed(1)} disabled={!p.halationActive} reason={t('reasonEffectOff')} onChange={(v) => setE({ highlightHeadroom: v })} testId="headroom-slider" />
      )}
      {decouple && (
        <>
          {strength(t('filmHalationStrength'), 'halation', p.halationActive)}
          {strength(t('filmScatterStrength'), 'scatter', p.halationActive)}
          <ScrubSlider label={t('filmHighlightBoost')} value={e.highlightBoost} range={[0, 8]} snap={0.5} format={(v) => v.toFixed(1)} disabled={!p.halationActive} onChange={(v) => setE({ highlightBoost: v })} />
          <ToggleRow label={t('filmCouplers')} on={e.couplersActive} onChange={(v) => setE({ couplersActive: v })} />
          {strength(t('filmCouplersStrength'), 'couplers', e.couplersActive)}
        </>
      )}
      <ToggleRow label={t('filmGlare')} on={p.glareActive} disabled={!p.printEffects} reason={t('reasonPrintEffectsOff')} onChange={(v) => setParams((q) => ({ ...q, glareActive: v }))} />
      {decouple && strength(t('filmGlareStrength'), 'glare', p.glareActive && p.printEffects)}
    </Section>
  );
}

// ----------------------------------------------------------- Scene Placement

function ScenePlacementSection() {
  const s = useSession((s) => s);
  const sl = s.sidecar.params.sceneLatitude, l = s.latitude;
  const unsupported = unsupportedReason('scene_latitude_mapping', s.gate.sceneLatitude);
  const ready = placementReady();
  const reason = unsupported ?? (s.sidecar.noFilm ? tz('Scene placement is unavailable while film simulation is bypassed.', '不应用胶片模拟时不使用场景置位。') : s.sidecar.params.digitalIntermediate && !s.sidecar.params.scanFilm
    ? tz('Scene placement is unavailable in Digital Intermediate mode.', '数字中间片模式不使用场景置位。')
    : ready ? null : l.failure ?? tz('Waiting for the scene latitude measurement…', '正在等待场景宽容度测量…'));
  const row = (side: PlacementSide) => {
    const window = currentPlacementWindow(side);
    const why = placementMessage(l.refusal ?? (window?.span === null ? window.below : null), side, l.reply, isChinese());
    return <div key={side}>
      <ScrubSlider label={side === 'highlight' ? t('placementHighlight') : t('placementShadow')}
        value={side === 'highlight' ? sl.highlightPullBack : sl.shadowPullBack} range={[0, 8]} snap={0.25}
        format={(v) => v.toFixed(2)} onChange={(v) => placeScene(side, v)} disabled={!ready}
        reason={reason ?? undefined} usable={window?.span ? [window.span] : []} testId={`placement-${side}`} />
      {why && <div className="caption" data-testid={`placement-${side}-reason`}>{why}</div>}
    </div>;
  };
  return (
    <Section id="scenePlacement" title={t('sectionScenePlacement')} unsupported={unsupported} onReset={resetScenePlacement} resetHelp={t('helpResetPlacement')} resetEnabled={s.gate.sceneLatitude && (sl.active || sl.highlightPullBack > 0 || sl.shadowPullBack > 0)}>
      {reason && !unsupported && <p className="caption">{reason}</p>}
      {row('highlight')}{row('shadow')}
    </Section>
  );
}

// ---------------------------------------------------------------- Post-Dev

function WhiteBalanceSection() {
  const a = useSession(shownAdjustments);
  return (
    <Section id="wb2" title={t('sectionWhiteBalance')} trailing={t('statusRightRailWBScope')} onReset={() => setAdjustments((q) => ({ ...q, temperature: 0, tint: 0 }))} resetHelp={t('helpReset')}>
      <button className="btn" disabled={!canPickPrintNeutral()} onClick={startPrintNeutralPick} data-testid="pick-print-neutral">{tz('Pick a neutral patch on the print', '吸取成片中性灰')}</button>
      <ScrubSlider label={tz('Temp.', '色温偏移')} value={a.temperature} range={[-100, 100]} snap={5} format={signed(0)} {...wbTrack('temperature')} onChange={(v) => setAdjustments((q) => ({ ...q, temperature: v }))} />
      <ScrubSlider label={tz('Tint', '色调偏移')} value={a.tint} range={[-100, 100]} snap={5} format={signed(0)} {...wbTrack('tint')} onChange={(v) => setAdjustments((q) => ({ ...q, tint: v }))} />
      {(['saturation','vibrance'] as const).map((key,i)=><ScrubSlider key={key} testId={'adj-'+key} label={i?tz('Vibrance','自然饱和度'):t('exposureSaturation')} value={a[key]} range={[-100,100]} snap={5} format={signed(0)} onChange={v=>setAdjustments(q=>({...q,[key]:v}))}/>)}
    </Section>
  );
}

function ExposureSection() {
  const a = useSession(shownAdjustments);
  const row = (label: string, key: 'exposure' | 'contrast' | 'brightness' | 'saturation' | 'vibrance' | 'highlights' | 'shadows' | 'blackPoint' | 'whitePoint', range: [number, number], digits: number, snap: number) => (
    <ScrubSlider key={key} label={label} value={a[key]} range={range} snap={snap} format={signed(digits)} onChange={(v) => setAdjustments((q) => ({ ...q, [key]: v }))} testId={'adj-' + key} />
  );
  return (
    <div className="tone-sliders" data-section="exposure2">
      {row(t('clipExposure'), 'exposure', [-3, 3], 2, 1 / 4)}
      {row(t('exposureContrast'), 'contrast', [-50, 50], 0, 5)}
      {row(t('exposureBrightness'), 'brightness', [-50, 50], 0, 5)}
      {row(t('exposureHighlights'), 'highlights', [-100, 100], 0, 5)}
      {row(t('exposureShadows'), 'shadows', [-100, 100], 0, 5)}
      {row(t('exposureBlackPoint'), 'blackPoint', [-100, 100], 0, 1)}
      {row(t('exposureWhitePoint'), 'whitePoint', [-100, 100], 0, 1)}
    </div>
  );
}

const CHANNEL_LABEL: Record<CurveChannel, () => string> = {
  rgb: () => 'RGB',
  luma: () => t('curveLuma'),
  red: () => t('curveRed'),
  green: () => t('curveGreen'),
  blue: () => t('curveBlue'),
};

function CurveSection() {
  const [ch, setCh] = useState<CurveChannel>('rgb');
  const [mode, setMode] = useState<'point' | 'parametric'>('point');
  const a = useSession(shownAdjustments);
  const p = a.curves.parametric?.[ch] ?? PARAMETRIC_DEFAULT;
  const setP = (next: typeof p) => setAdjustments(q => ({ ...q, curves: { ...q.curves, parametric: { ...(q.curves.parametric ?? PARAMETRIC_IDENTITY), [ch]: next } } }));
  return (
    <div className="curve-controls" data-section="curve">
      <div className="section-header curve-channels" role="group" aria-label={tz('Curve channel','曲线通道')}>
        {CURVE_CHANNELS.map((c) => (
          <button key={c} className={'btn' + (c === ch ? ' primary' : '')} style={{ height: 18, padding: '0 8px', fontSize: 'var(--fs-small)' }} onClick={() => setCh(c)}>
            {CHANNEL_LABEL[c]()}
          </button>
        ))}
        <ParameterReset label={tz('selected curve channel','当前曲线通道')} onReset={()=>setAdjustments(q=>({...q,curves:{...q.curves,[ch]:CURVES_IDENTITY[ch],parametric:{...(q.curves.parametric??PARAMETRIC_IDENTITY),[ch]:PARAMETRIC_DEFAULT}}}))}/>

      </div>
      <SegmentedSwitch value={mode} onChange={setMode} options={[
        { value: 'point', label: tz('Point', '点曲线') }, { value: 'parametric', label: tz('Parametric', '参数曲线') },
      ]} />
      <CurveEditor channel={ch} mode={mode} />
      {mode === 'parametric' && <>
        {PARAMETRIC_REGIONS.map((k, i) => <ScrubSlider key={k} label={[tz('Shadows', '阴影'), tz('Darks', '暗调'), tz('Lights', '亮调'), tz('Highlights', '高光')][i]!}
          value={p[k]} range={[-100, 100]} snap={5} format={signed(0)} testId={`parametric-${k}`} onChange={v => setP({ ...p, [k]: v })} />)}
        {PARAMETRIC_SPLITS.map((k, i) => <ScrubSlider key={k} label={[tz('Shadow split', '阴影分界'), tz('Midtone split', '中间调分界'), tz('Highlight split', '高光分界')][i]!}
          value={p[k] * 100} range={[5, 95]} zero={[25, 50, 75][i]} snap={1} format={v => v.toFixed(0) + '%'} testId={`parametric-${k}`}
          onChange={v => setP(setParametricSplit(p, k, v / 100))} />)}
        <p className="caption">{tz('Applied before the point curve. Both curves are saved.', '先应用参数曲线，再应用点曲线；两者都会保存。')}</p>
      </>}
    </div>
  );
}
