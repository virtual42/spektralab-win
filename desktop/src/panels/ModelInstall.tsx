import { useEffect } from 'react';
import { create } from 'zustand';
import { Channel, invoke } from '@tauri-apps/api/core';
import { inTauri } from '../host/transport';
import { platform } from '../platform';
import { tz } from '../i18n';

const names = {
  subject: ['Subject and people', '主体与整个人物'],
  object: ['Point, box or brush selection', '物体点选、框选与涂画'],
  person: ['Face and body parts', '人物部位'],
  landscape: ['Landscape', '风景'],
  depth: ['Estimated depth', '估算深度'],
} as const;
const phases = {
  checking: ['Checking model files…', '正在检查模型文件…'],
  waiting: ['Waiting for a shared model file…', '正在等待另一项任务使用的共用模型文件…'],
  connecting: ['Connecting to the model source…', '正在连接模型源…'],
  downloading: ['Downloading', '正在下载'],
  importing: ['Importing from disk', '正在离线导入'],
  verifying: ['Verifying SHA-256…', '正在校验 SHA-256…'],
  installing: ['Finishing installation…', '正在完成安装…'],
} as const;
type Group = keyof typeof names;
type Inventory = Record<Group, {ready: boolean; missingBytes: number; totalBytes: number; modelScope?: boolean}>;
const sources = {modelScope:['ModelScope','魔搭'], gitHub:['GitHub','GitHub'], huggingFace:['Hugging Face','Hugging Face']} as const;
type Progress = {phase: keyof typeof phases; completed: number; total: number; source?: keyof typeof sources | 'offline' | null};
type Job = {id: string; progress: Progress; picking: boolean; acknowledged: boolean; cancelling: boolean};
type Notice = {error: string} | 'cancelled';

const useModels = create<{
  inventory?: Inventory; loading: boolean; loadError: string;
  jobs: Partial<Record<Group,Job>>; notices: Partial<Record<Group,Notice>>;
}>(() => ({loading:false, loadError:'', jobs:{}, notices:{}}));
const managed = () => inTauri() && /Windows/i.test(navigator.userAgent);
const size = (n: number) => (n / 1e6).toFixed(1) + ' MB';

// Successful installations only add verified files. A slower inventory scan from a
// simultaneous installation must not undo a newer result for a shared weight.
function mergeInstalled(current: Inventory | undefined, incoming: Inventory): Inventory {
  if (!current) return incoming;
  const next = {...incoming};
  for (const group of Object.keys(incoming) as Group[]) {
    if (current[group] && current[group].missingBytes < incoming[group].missingBytes) next[group] = current[group];
  }
  return next;
}
let installations = 0;
async function refresh() {
  if (useModels.getState().loading) return;
  const started = installations;
  useModels.setState({loading:true, loadError:''});
  try {
    const inventory = await invoke<Inventory>('model_status');
    useModels.setState(s => ({inventory: started === installations ? inventory : mergeInstalled(s.inventory, inventory)}));
  } catch (e) { useModels.setState({loadError:String(e)}); }
  finally { useModels.setState({loading:false}); }
}
function patchJob(group: Group, id: string, patch: Partial<Job>) {
  useModels.setState(s => {
    const job = s.jobs[group];
    return job?.id === id ? {jobs:{...s.jobs, [group]:{...job, ...patch}}} : s;
  });
}
async function sendCancel(group: Group, id: string) {
  try {
    await invoke<boolean>('model_cancel', {group, jobId:id});
  } catch (e) {
    if (useModels.getState().jobs[group]?.id !== id) return;
    patchJob(group, id, {cancelling:false});
    useModels.setState(s => ({notices:{...s.notices, [group]:{error:String(e)}}}));
  }
}
function cancel(group: Group) {
  const job = useModels.getState().jobs[group];
  if (!job || job.cancelling) return;
  patchJob(group, job.id, {cancelling:true});
  if (job.acknowledged) void sendCancel(group, job.id);
}
async function install(group: Group, offline: boolean) {
  const state = useModels.getState();
  if (state.jobs[group] || state.inventory?.[group]?.ready) return;
  const id = crypto.randomUUID();
  const job: Job = {id, progress:{phase:'checking', completed:0, total:0}, picking:offline, acknowledged:false, cancelling:false};
  useModels.setState(s => ({jobs:{...s.jobs, [group]:job}, notices:{...s.notices, [group]:undefined}}));
  let notice: Notice | undefined;
  try {
    const folder = offline ? await platform().pickFolder(tz('Select the extracted offline package or model folder', '选择已解压的离线包或模型文件夹')) : null;
    if (offline && !folder) return;
    patchJob(group, id, {picking:false});
    const onProgress = new Channel<Progress>(progress => {
      const current = useModels.getState().jobs[group];
      if (current?.id !== id) return;
      patchJob(group, id, {progress, acknowledged:true});
      // A click before native registration is delivered after its first acknowledgement.
      if (current.cancelling && !current.acknowledged) void sendCancel(group, id);
    });
    const inventory = await invoke<Inventory>('model_install', {group, folder, jobId:id, onProgress});
    installations++;
    useModels.setState(s => ({inventory:mergeInstalled(s.inventory, inventory)}));
  } catch (e) { notice = String(e) === 'model_install_cancelled' ? 'cancelled' : {error:String(e)}; }
  finally {
    useModels.setState(s => {
      const jobs = {...s.jobs};
      delete jobs[group];
      return {jobs, notices:{...s.notices, [group]:notice}};
    });
  }
}
export function useModelReady(group: Group) {
  const ready = useModels(s => s.inventory?.[group]?.ready);
  return !managed() || !!ready;
}
export function ModelInstall({group}: {group: Group}) {
  const feature = useModels(s => s.inventory?.[group]);
  const job = useModels(s => s.jobs[group]);
  const notice = useModels(s => s.notices[group]);
  const loadError = useModels(s => s.loadError);
  const windows = managed();
  useEffect(() => {
    if (windows && !useModels.getState().inventory && !useModels.getState().loadError) void refresh();
  }, [windows]);
  if (!windows) return null;
  const label = tz(names[group][0], names[group][1]);
  const p = job?.progress;
  const phase = p && tz(phases[p.phase][0], phases[p.phase][1]);
  const provider = p?.source && p.source !== 'offline' ? sources[p.source] : undefined;
  const bytesKnown = p && p.total > 0;
  const finishing = p?.phase === 'installing';
  return <div className="model-install">
    <span className="caption">{label} · {feature ? (feature.ready ? tz('Installed', '已安装') : tz('Required download', '待安装')) + ' ' + size(feature.ready ? feature.totalBytes : feature.missingBytes) : tz('Checking models…', '正在检查模型…')}</span>
    {feature && !feature.ready && !job && feature.modelScope !== undefined && <span className="caption"> · {feature.modelScope ? tz('ModelScope first','魔搭优先') : tz('Upstream or offline import','原始源或离线导入')}</span>}
    {job && !job.picking && p && <div className="model-transfer">
      <span role="status">{job.cancelling && !finishing ? tz('Cancelling…','正在取消…') : phase}{provider && ' · ' + tz(provider[0],provider[1])}</span>
      <progress aria-label={label} value={bytesKnown ? p.completed : undefined} max={bytesKnown ? p.total : 1}/>
      {bytesKnown && <span>{size(p.completed)} / {size(p.total)} · {Math.floor(100 * p.completed / p.total)}%</span>}
      {!finishing && <button type="button" className="btn" disabled={job.cancelling} onClick={() => cancel(group)}>{tz('Cancel','取消')}</button>}
    </div>}
    {feature && !feature.ready && (!job || job.picking) && <div className="row">
      <button type="button" className="btn" disabled={!!job} onClick={() => void install(group,false)}>{tz('Download model','下载模型')}</button>
      <button type="button" className="btn" disabled={!!job} onClick={() => void install(group,true)}>{tz('Import offline','离线导入')}</button>
    </div>}
    {notice === 'cancelled' && <span role="status">{tz('Cancelled','已取消')}</span>}
    {notice && notice !== 'cancelled' && <p role="alert">{notice.error}</p>}
    {loadError && !feature && <p role="alert">{loadError} <button type="button" onClick={() => void refresh()}>{tz('Recheck','重新检查')}</button></p>}
  </div>;
}
export function ModelSettings() {
  if (!managed()) return null;
  return <div className="settings-group"><h3>{tz('Offline mask models','离线蒙版模型')}</h3>
    <p>{tz('All models run locally on the CPU. Download only the tools you use. Saved masks can be edited and exported without the models.', '所有模型均在本机使用 CPU 推理。可以只下载需要的工具。已保存的蒙版可直接编辑和导出。')}</p>
    <p>{tz('Object selection and depth try ModelScope first. For all five tools without internet, use the full offline edition or import the features you need from its extracted folder.', '物体选区和深度优先从魔搭下载。无法访问在线源时，可使用完整离线版，也可以从其解压目录按项导入所需模型。')}</p>
    {(Object.keys(names) as Group[]).map(group => <ModelInstall key={group} group={group}/>)}
    <button className="btn" onClick={() => void refresh()}>{tz('Check installed files','重新检查已安装文件')}</button>
  </div>;
}
