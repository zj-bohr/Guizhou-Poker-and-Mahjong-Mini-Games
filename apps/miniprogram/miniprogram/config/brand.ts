export const BRAND = {
  appName: '偏刀水家庭娱乐',
  edition: '体验版',
  shareTitle: '偏刀水家庭娱乐 · 熟人房间娱乐',
  complianceText: '偏刀水家庭娱乐（体验版）· 仅供熟人娱乐 · 禁止赌博',
} as const;

export type ShareMode = 'play' | 'spectate';

export function roomEntryPath(mode: ShareMode, code: string): string {
  const safeCode = encodeURIComponent(code);
  if (mode === 'spectate') {
    return `/pages/spectate/spectate?code=${safeCode}&mode=spectate`;
  }
  return `/pages/room/room?code=${safeCode}&mode=play`;
}
