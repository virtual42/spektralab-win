// i18n — English, 简体中文, 繁體中文 and 日本語.
//
// `en.json` / `zh-Hans.json` are generated from `Localization/Strings.swift`
// by `npm run gen:strings`. `t(key)` is the table; `tz(en, zh)` is the Mac
// app's `L(_:zh:)` — a string kept at its point of use, both languages side
// by side. Names (films, papers, cameras, formats, units, CINE/RAW/EV…) stay
// English, as the Mac's localisation spec says.

import i18next from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';
import en from './en.json';
import zh from './zh-Hans.json';
import ja from './ja.json';
import traditional from './zh-Hant.json';
import macPhrases from './mac-phrases.json';
import windowsPhrases from './windows-phrases.json';

export type StringKey = keyof typeof en;
export type LanguageSetting = 'system' | 'english' | 'simplifiedChinese' | 'traditionalChinese' | 'japanese';
export type Locale = 'en' | 'zh-Hans' | 'zh-Hant' | 'ja';

export function resolveLanguage(setting: LanguageSetting, navigatorLanguages: readonly string[]): Locale {
  if (setting === 'english') return 'en';
  if (setting === 'simplifiedChinese') return 'zh-Hans';
  if (setting === 'traditionalChinese') return 'zh-Hant';
  if (setting === 'japanese') return 'ja';
  for (const language of navigatorLanguages) {
    if (/^zh(?:[-_]|$)/i.test(language)) return /(?:hant|tw|hk|mo)/i.test(language) ? 'zh-Hant' : 'zh-Hans';
    if (/^ja(?:[-_]|$)/i.test(language)) return 'ja';
    if (/^en(?:[-_]|$)/i.test(language)) return 'en';
  }
  return 'en';
}

void i18next.use(initReactI18next).init({
  resources: { en: { translation: en }, 'zh-Hans': { translation: zh }, 'zh-Hant': { translation: traditional }, ja: { translation: ja } },
  lng: 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
  returnEmptyString: false,
  keySeparator: false,
  nsSeparator: false,
});

export function setLanguage(setting: LanguageSetting) {
  const lng = resolveLanguage(setting, typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : []);
  if (i18next.language !== lng) void i18next.changeLanguage(lng);
  if (typeof document !== 'undefined') document.documentElement.lang = lng;
}

export const t = (key: StringKey): string => i18next.t(key);
type Phrase = Partial<Record<Locale, string>>;
const mac = macPhrases as Record<string, Phrase>;
const windows = windowsPhrases as Record<string, Phrase>;
export function tz(english: string, chinese: string): string {
  const locale = i18next.language as Locale;
  if (locale === 'zh-Hans') return chinese || english;
  if (locale === 'en') return english;
  return Object.hasOwn(mac, english) && mac[english]?.[locale]
    || Object.hasOwn(windows, chinese) && windows[chinese]?.[locale] || english;
}
/** Windows-specific text, resolved at render time so a language change stays live. */
export function tl(chinese: string, values: Record<string, unknown> = {}): string {
  const locale = i18next.language as Locale;
  const text = locale === 'zh-Hans' ? chinese : Object.hasOwn(windows, chinese) && windows[chinese]?.[locale] || chinese;
  return text.replace(/\{\{(\w+)\}\}/g, (token, key: string) => Object.hasOwn(values, key) ? String(values[key]) : token);
}
export function tf(english: string, chinese: string, values: Record<string, unknown>): string {
  return tz(english, chinese).replace(/\{\{(\w+)\}\}/g, (token, key: string) => Object.hasOwn(values, key) ? String(values[key]) : token);
}
export const isChinese = () => i18next.language === 'zh-Hans' || i18next.language === 'zh-Hant';

/** Re-render on a language change; returns the two lookups. */
export function useI18n() {
  const { i18n } = useTranslation();
  return { t, tz, tl, lang: i18n.language };
}

export default i18next;
