/**
 * Electron 메인 프로세스: 창 생성, 서비스 IPC 연결, 폴더/파일 선택 대화상자.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, safeStorage, shell, Tray } from 'electron';
import { join } from 'node:path';
import { createServices, type Services } from '../core/services';
import { initLog, log } from '../core/log';
import { startApi, type ApiHandle } from '../core/api-server';
import { createTools } from '../core/tools';
import { checkNow, getUpdateState, initUpdater, installUpdate, recheckIfStale } from './updater';

// 앱 데이터는 %APPDATA%\php-manager 에 둔다 (설정·내 PC 기록·로그)
// PM_DATA_DIR은 자동 검증(테스트)에서 실제 사용자 데이터를 건드리지 않기 위한 재지정용
app.setPath('userData', process.env.PM_DATA_DIR ?? join(app.getPath('appData'), 'php-manager'));

if (!app.requestSingleInstanceLock()) app.quit();
// 이미 트레이에 떠 있을 때 다시 실행하면 새 창 대신 기존 창을 보여준다
app.on('second-instance', () => showWindow());

let win: BrowserWindow | null = null;
let services: Services | null = null;
let api: ApiHandle | null = null;
let tray: Tray | null = null;
/** 트레이 메뉴의 '종료'나 시스템 종료일 때만 true. 그 외 창 닫기는 트레이로 숨기기만 한다 */
let quitting = false;

// shortcut: 임시 단색 아이콘(32x32 PNG). 정식 아이콘이 생기면 교체
const TRAY_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAT0lEQVR4nO3XIQ4AIBADwf6Wb/IzEAhCAsFAWrGiekfeSaXqsPZ4+87n6B1jiK8IU3wiABjjYwAAAAAAAAAAAAASAPajFEDEaxbxnFre8w5wF2Cxq69kYQAAAABJRU5ErkJggg==';

/** 숨겨진 창을 다시 보여준다 (트레이 클릭·두 번째 실행 시 공용) */
function showWindow(): void {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  recheckIfStale();
}

/** 작업 표시줄 트레이 아이콘: 클릭하면 열고, 우클릭 메뉴로 완전히 종료한다 */
function createTray(): void {
  tray = new Tray(nativeImage.createFromDataURL(TRAY_ICON));
  tray.setToolTip('tkb-lite-php manager');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '열기', click: showWindow },
    { type: 'separator' },
    { label: '종료', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', showWindow);
}

/** 렌더러가 호출할 수 있는 서비스 함수 이름 (services 객체의 함수만 허용) */
function register(services: Services): void {
  ipcMain.handle('svc', async (_e, name: string, args: unknown[]) => {
    const fn = (services as unknown as Record<string, unknown>)[name];
    if (typeof fn !== 'function') return { ok: false, error: { name: 'Error', message: `알 수 없는 요청: ${name}` } };
    try {
      return { ok: true, data: await fn(...(args ?? [])) };
    } catch (e) {
      const err = e as Error;
      log.error('서비스 호출 실패', { name, error: err.message });
      return { ok: false, error: { name: err.name, message: err.message } };
    }
  });

  ipcMain.handle('pickFolder', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  // 로컬 서버 주소(http://localhost:포트 와 그 아래 경로, 예: /install.php)만 기본 브라우저로 연다
  ipcMain.handle('openUrl', (_e, url: string) => {
    // PM_NO_OPEN은 자동 검증에서 실제 브라우저가 뜨지 않게 하는 용도
    if (!process.env.PM_NO_OPEN && /^http:\/\/localhost:\d{1,5}(\/[\w\-./]*)?$/.test(url)) void shell.openExternal(url);
  });
  // 버전 표시와 자동 업데이트
  ipcMain.handle('appInfo', () => ({ version: app.getVersion(), update: getUpdateState() }));
  ipcMain.handle('updateCheck', () => checkNow());
  ipcMain.handle('updateInstall', () => { quitting = true; installUpdate(); });
  ipcMain.handle('pickFile', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: '실행 파일', extensions: ['exe'] }] });
    return r.canceled ? null : r.filePaths[0];
  });
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#f3f3f3',
    title: 'tkb-lite-php manager',
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // 외부 창/이동은 모두 막는다 (이 앱은 로컬 화면만 연다)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // 창을 닫아도 앱(로컬 PHP 서버·Claude 연결)은 계속 돌아야 하므로 숨기기만 한다
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win?.hide(); } });
  win.on('closed', () => { win = null; });

  const dev = process.env.PM_DEV_URL;
  if (dev) void win.loadURL(dev);
  else void win.loadFile(join(__dirname, '../../dist/index.html'));
}

app.whenReady().then(() => {
  initLog(join(app.getPath('userData'), 'logs'));
  if (!safeStorage.isEncryptionAvailable()) {
    dialog.showErrorBox('tkb-lite-php manager', '이 PC에서 비밀번호 암호화(Windows 자격 증명)를 사용할 수 없습니다.');
    app.quit();
    return;
  }
  // 비밀번호는 Windows DPAPI(safeStorage)로 암호화해서 내 PC에만 저장한다
  const vault = {
    enc: (s: string) => safeStorage.encryptString(s).toString('base64'),
    dec: (s: string) => safeStorage.decryptString(Buffer.from(s, 'base64')),
  };
  services = createServices(app.getPath('userData'), vault);
  register(services);
  // Claude(MCP) 연결용 로컬 API. 시작에 실패해도 앱 자체는 계속 쓸 수 있게 한다
  startApi(app.getPath('userData'), createTools(services)).then((h) => { api = h; }, (e: Error) => log.error('API 서버 시작 실패', { error: e.message }));
  initUpdater((s) => win?.webContents.send('update', s));
  Menu.setApplicationMenu(null);
  createTray();
  createWindow();
  log.info('앱 시작');
});

// 앱을 닫으면 띄워 둔 로컬 PHP 서버도 모두 종료한다 (남으면 포트가 계속 점유된다)
app.on('before-quit', () => { quitting = true; services?.shutdown(); void api?.stop(); });
// 창이 모두 닫혀도 트레이에 남으므로 window-all-closed에서 종료하지 않는다
