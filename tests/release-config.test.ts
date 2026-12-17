/**
 * 릴리즈 파이프라인 설정이 서로 맞는지 확인한다. (업데이트 저장소, 설치 파일 이름, 워크플로의 파일 패턴, 공개 전 검사)
 * 작성일: 2026-12-17
 * 작성자: Claude
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const workflow = readFileSync(join(root, '.github', 'workflows', 'release.yml'), 'utf8');
const { scanText, parseDenyList, GENERIC } = createRequire(__filename)('../scripts/check-secrets.js') as {
  scanText: (t: string, r: unknown[]) => { line: number; rule: string }[];
  parseDenyList: (t: string) => unknown[];
  GENERIC: unknown[];
};

describe('릴리즈 설정', () => {
  it('업데이트 저장소가 tkb-lite-php-manager 를 가리킨다', () => {
    expect(pkg.build.publish).toEqual([{ provider: 'github', owner: 'gana-paroso', repo: 'tkb-lite-php-manager' }]);
  });

  it('electron-updater 가 실행 의존성이다 (devDependencies 면 설치본이 시작할 때 멈춘다)', () => {
    expect(pkg.dependencies['electron-updater']).toBeTruthy();
  });

  it('설치 파일 이름이 워크플로의 업로드 패턴과 맞다 (이름에 공백이 없어야 GitHub 에서 이름이 바뀌지 않는다)', () => {
    const name: string = pkg.build.win.artifactName;
    expect(name).not.toMatch(/\s/);
    const prefix = `${pkg.build.directories.output}/${name.split('${version}')[0]}`;
    expect(workflow).toContain(`${prefix}*.exe`);
    expect(workflow).toContain(`${prefix}*.exe.blockmap`);
    expect(workflow).toContain(`${pkg.build.directories.output}/latest.yml`);
  });

  it('릴리즈 빌드 전에 공개 전 검사를 실행하고 금지 목록은 Secret 에서 받는다', () => {
    expect(workflow).toContain('node scripts/check-secrets.js');
    expect(workflow).toContain('TKBPM_DENY_LIST: ${{ secrets.DENY_LIST }}');
    expect(workflow.indexOf('check-secrets')).toBeLessThan(workflow.indexOf('npx electron-builder'));
  });

  it('버전 태그(v + 숫자 3개)에만 반응한다', () => {
    expect(workflow).toContain("tags: ['v[0-9]+.[0-9]+.[0-9]+']");
    expect(workflow).not.toContain("tags: ['v*']");
  });

  it('빌드 전에 태그 이름에서 버전을 정하고, 테스트와 타입 검사도 빌드 전에 한다', () => {
    const build = workflow.indexOf('npx electron-builder');
    expect(workflow).toContain('npm version "${GITHUB_REF_NAME#v}" --no-git-tag-version');
    for (const step of ['npm version', 'npm run typecheck', 'npm test']) expect(workflow.indexOf(step)).toBeLessThan(build);
  });

  it('설치 경로와 Claude 연결(MCP) 등록 명령이 바뀌지 않게 앱 이름·ID를 고정한다', () => {
    expect(pkg.build.appId).toBe('kr.co.phpmanager.app');
    expect(pkg.build.productName).toBe('tkb-lite-php manager');
    expect(pkg.build.executableName).toBe('tkb-lite-php manager');
  });
});

describe('공개 전 검사 규칙', () => {
  it('사설 IP는 걸리고 샘플 대역(192.168.0.x)은 통과하며, 걸린 내용은 결과에 담지 않는다', () => {
    const ip = ['172', '16', '20', '5'].join('.'); // 이 파일 자체가 검사에 걸리지 않게 실행 중에 만든다
    const hit = scanText(`a\nhost ${ip} end\nok 192.168.0.30`, GENERIC);
    expect(hit).toEqual([{ line: 2, rule: expect.stringContaining('사설 IP') }]);
    expect(JSON.stringify(hit)).not.toContain(ip);
  });

  it('금지 목록은 대소문자 구분 없이 검사하고, 잘못된 정규식은 몇 번째 줄인지 알려준다', () => {
    expect(scanText('Secret-Corp', parseDenyList('# 주석\n\nsecret-corp'))).toHaveLength(1);
    expect(() => parseDenyList('ok\n(')).toThrow('2번째 줄');
  });
});
