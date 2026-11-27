import { Activity, type KeyboardEvent, type ReactNode } from 'react';
import * as Icons from './icons';

const icons = {
  materials:Icons.Materials, process:Icons.Adjust, presets:Icons.Presets, history:Icons.History,
  adjust:Icons.Adjust, crop:Icons.Crop, masks:Icons.Masks, info:Icons.Info,
};
type RailTab = keyof typeof icons;
type Option<T extends RailTab> = {value:T; label:string};

export function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(':scope > button[role="tab"]'));
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  const last = buttons.length - 1;
  const keys: Partial<Record<string,number>> = {ArrowLeft:(index + last) % buttons.length, ArrowRight:(index + 1) % buttons.length, Home:0, End:last};
  const next = keys[event.key];
  if (next === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  buttons[next]!.focus();
  buttons[next]!.click();
}

export function RailTabs<T extends RailTab>({label, options, value, onChange}: {
  label:string; options:Option<T>[]; value:T; onChange:(tab:T) => void;
}) {
  return <div className="rail-tabs" role="tablist" aria-label={label} onKeyDown={navigateTabs}>
    {options.map(o => {
      const Icon: typeof Icons.Crop = icons[o.value];
      return <button key={o.value} type="button" role="tab" id={'rail-tab-'+o.value} aria-controls={'rail-panel-'+o.value}
        aria-selected={o.value === value} tabIndex={o.value === value ? 0 : -1}
        onClick={() => onChange(o.value)}>
        <Icon aria-hidden="true"/><span>{o.label}</span>
      </button>;
    })}
  </div>;
}

/** Keep each module's scroll container and control state when another tab is visible. */
export function RailPanel({name, active, children}: {name:RailTab; active:boolean; children:ReactNode}) {
  return <Activity mode={active ? 'visible' : 'hidden'}>
    <div className="rail-panel" role="tabpanel" id={'rail-panel-'+name} aria-labelledby={'rail-tab-'+name}>
      {children}
    </div>
  </Activity>;
}
