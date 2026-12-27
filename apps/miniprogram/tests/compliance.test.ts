import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRAND, roomEntryPath } from '../miniprogram/config/brand';

const ROOT = resolve(__dirname, '..');
const SRC = join(ROOT, 'miniprogram');

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function walk(dir: string, extensions: string[]): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      files.push(...walk(full, extensions));
    } else if (extensions.some((ext) => name.endsWith(ext))) {
      files.push(full);
    }
  }
  return files;
}

describe('brand and compliance', () => {
  it('keeps the required brand copy exact', () => {
    expect(BRAND.appName).toBe('偏刀水家庭娱乐');
    expect(BRAND.edition).toBe('体验版');
    expect(BRAND.shareTitle).toBe('偏刀水家庭娱乐 · 熟人房间娱乐');
    expect(BRAND.complianceText).toBe('偏刀水家庭娱乐（体验版）· 仅供熟人娱乐 · 禁止赌博');
  });

  it('builds play and spectate share paths carrying the room code and mode', () => {
    expect(roomEntryPath('play', '123456')).toBe('/pages/room/room?code=123456&mode=play');
    expect(roomEntryPath('spectate', '123456')).toBe(
      '/pages/spectate/spectate?code=123456&mode=spectate',
    );
  });

  it('uses the brand title in app.json and every page config', () => {
    const app = readJson(join(SRC, 'app.json'));
    expect(app.window.navigationBarTitleText).toBe(BRAND.appName);
    expect(Array.isArray(app.pages)).toBe(true);
    expect(app.pages.length).toBeGreaterThanOrEqual(5);

    for (const page of app.pages as string[]) {
      const pageJsonPath = join(SRC, `${page}.json`);
      const pageJson = readJson(pageJsonPath);
      expect(pageJson.navigationBarTitleText, page).toBe(BRAND.appName);
      expect(Object.keys(pageJson.usingComponents ?? {}), page).toContain('compliance-footer');

      const wxml = readFileSync(join(SRC, `${page}.wxml`), 'utf8');
      expect(wxml, page).toContain('<compliance-footer');
    }
  });

  it('does not contain commercial or gambling-promotion wording in UI files', () => {
    const banned = /真钱|下注|筹码兑换|提现|抽水|充值|支付|返现|赔付|上分|下分/;
    const files = walk(SRC, ['.ts', '.wxml', '.json', '.wxss']);
    const offenders: string[] = [];
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      if (banned.test(content)) {
        offenders.push(relative(ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('uses the cloud container private protocol by default in all environments', async () => {
    const { getEnvConfig } = await import('../miniprogram/config/env');
    const develop = getEnvConfig('develop');
    const trial = getEnvConfig('trial');
    const release = getEnvConfig('release');
    for (const config of [develop, trial, release]) {
      expect(config.devLogin).toBe(false);
      expect(config.useCloudContainer).toBe(true);
      expect(config.cloudEnvId).toBe('prod-d7gm6t0mx89e9edf4');
      expect(config.cloudServiceName).toBe('express-0yfe');
    }
    expect(trial.apiBaseUrl.startsWith('https://')).toBe(true);
    expect(trial.wsBaseUrl.startsWith('wss://')).toBe(true);
  });
});
