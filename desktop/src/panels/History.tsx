import { tl } from '../i18n';
import { Section } from '../controls/controls';
import { useSession, jumpHistory } from '../state/session';
import { historyLabel, snapshot } from '@shared/history';

export function HistorySection() {
  const s = useSession(s => s), current = snapshot(s.sidecar, s.pair);
  const steps = [...s.undo, current, ...[...s.redo].reverse()];
  return <Section id="edit-history" title={tl("编辑历史")} trailing={<span>{s.undo.length + s.redo.length}</span>}>
    <div className="history-list" role="list" aria-label={tl("编辑历史")}>
      {steps.map((step, i) => <button key={i} className={`history-step ${i === s.undo.length ? 'active' : ''}`}
        disabled={!s.selection || s.batchExporting || i === s.undo.length} onClick={() => jumpHistory(i)}>
        {i === s.undo.length ? '● ' : ''}{i === 0 ? tl("本段起点") : `${i} · ${historyLabel(steps[i - 1]!, step)}`}
      </button>)}
    </div>
    <div className="field-hint">{tl("随照片保存，最多 256 步；复杂蒙版历史按 32 MB 限额保留最近步骤。")}</div>
  </Section>;
}
