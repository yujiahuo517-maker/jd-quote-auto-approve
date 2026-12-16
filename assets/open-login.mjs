import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const root = execFileSync(npmCommand, ['root', '-g'], {encoding:'utf8', windowsHide:true, shell:process.platform === 'win32'}).trim();
const { Page } = await import(pathToFileURL(path.join(root, '@jd', 'webcli', 'dist', 'src', 'browser', 'page.js')).href);
const page = new Page('quote-adopt');
await page.goto('https://jx-zy-selectioncms-pro.local-pf.jd.com/approval/v2');
console.log(JSON.stringify({url:await page.evaluate('location.href'),message:'请在浏览器中完成本人京东内网登录；不要共享 Cookie 或凭据。'}));