import {createRequire} from 'node:module'
import {join,resolve} from 'node:path'
import {strict as assert} from 'node:assert'
if(process.platform!=='win32'||process.env.GITHUB_ACTIONS!=='true')throw Error('disposable Windows runner only')
const [installed,fixture]=process.argv.slice(2)
const {UpdateManager,FileSource}=createRequire(resolve('apps/electron/package.json'))('velopack')
const locator={RootAppDir:installed,UpdateExePath:join(installed,'Update.exe'),PackagesDir:join(installed,'packages'),ManifestPath:join(installed,'current','sq.version'),CurrentBinaryDir:join(installed,'current'),IsPortable:false}
const legacyManager=new UpdateManager(new FileSource(fixture),undefined,locator)
assert.equal(legacyManager.getCurrentVersion(),'0.19.344');assert.equal(legacyManager.getAppId(),'com.carpus.app')
assert.equal(await legacyManager.checkForUpdatesAsync(),null,'Legacy version incorrectly saw private v2 release')
console.log('LEGACY_IGNORED_V2')
