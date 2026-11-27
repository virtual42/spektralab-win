import { useEffect } from 'react';
import { create } from 'zustand';
import { useSettings, settingsStore } from '../state/settings';
import { platform } from '../platform';
import { checkWindowsUpdate, type UpdateStatus } from './updateCheck';
export const useUpdateStatus=create<{status:UpdateStatus|null}>(()=>({status:null}));
export function AutomaticUpdateCheck(){
  const enabled=useSettings(s=>s.autoCheckUpdates);
  useEffect(()=>{let cancelled=false;
    if(!enabled||Date.now()-settingsStore.getState().lastAutoUpdateAt<86400000)return;
    const timer=setTimeout(()=>{void(async()=>{const paths=await platform().appPaths();if(cancelled||!settingsStore.getState().autoCheckUpdates||!/windows/i.test(paths.os))return;
      settingsStore.getState().set('lastAutoUpdateAt',Date.now());const status=await checkWindowsUpdate(paths.version);if(!cancelled)useUpdateStatus.setState({status});})().catch(()=>{});},10000);
    return()=>{cancelled=true;clearTimeout(timer);};
  },[enabled]);return null;
}
