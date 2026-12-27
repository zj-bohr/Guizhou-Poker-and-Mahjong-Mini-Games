export const BRAND = {
  appName: '偏刀水家庭娱乐',
  edition: '体验版',
  shareTitle: '偏刀水家庭娱乐 · 熟人房间娱乐',
  complianceText: '偏刀水家庭娱乐（体验版）· 仅供熟人娱乐 · 禁止赌博',
} as const;

export function brandFor(appName: string) {
  return {
    appName,
    edition: BRAND.edition,
    shareTitle: BRAND.shareTitle,
    complianceText: BRAND.complianceText,
  };
}
