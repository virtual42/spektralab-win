import { tz } from '../i18n';
export function wbTrack(axis:'temperature'|'tint') {
  return axis==='temperature'
    ? {gradient:'linear-gradient(90deg,#4f86f7,#a6a5a0,#ffcb46)',directionHint:tz('Cooler blue to warmer yellow','向左偏冷蓝，向右偏暖黄')}
    : {gradient:'linear-gradient(90deg,#26bc74,#a6a5a0,#e660b8)',directionHint:tz('Green to magenta','向左偏绿，向右偏洋红')};
}
