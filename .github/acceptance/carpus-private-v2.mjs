import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
if(process.platform!=='win32'||process.env.GITHUB_ACTIONS!=='true'||process.env.GITHUB_REPOSITORY!=='xhslam/Carpus')throw Error('disposable Windows runner only')
const pkg='apps/electron/package.json', up='apps/electron/src/main/lib/updater/windows-updater.ts', dir=path.join(process.env.RUNNER_TEMP,'carpus-independent-win-v2-feed'), out='apps/electron/out'
const repo='new GithubSource(`https://github.com/${owner}/${repo}`)'
function rep(s,a,b){if(s.split(a).length!==2)throw Error('expected one occurrence: '+a);return s.replace(a,b)}
if(process.argv[2]==='successor'){
  fs.mkdirSync(dir);fs.writeFileSync(pkg,rep(fs.readFileSync(pkg,'utf8'),'"version": "0.19.345"','"version": "0.19.346"'))
}else if(process.argv[2]==='consumer'){
  const feed=JSON.parse(fs.readFileSync(out+'/releases.win-v2.json','utf8'));if(feed.Assets.length!==1||feed.Assets[0].FileName!=='com.carpus.app-0.19.346-win-v2-full.nupkg')throw Error('invalid successor feed')
  const h=createHash('sha256');for await(const b of fs.createReadStream(out+'/win-unpacked/resources/app.asar'))h.update(b);fs.writeFileSync(path.join(dir,'expected-asar.sha256'),h.digest('hex'))
  for(const name of ['releases.win-v2.json',feed.Assets[0].FileName])fs.renameSync(path.join(out,name),path.join(dir,name))
  fs.unlinkSync(path.join(out,'Carpus-0.19.346-win-x64.exe'))
  fs.writeFileSync(pkg,rep(fs.readFileSync(pkg,'utf8'),'"version": "0.19.346"','"version": "0.19.345"'))
  const src=fs.readFileSync(up,'utf8');fs.writeFileSync(up,rep(rep(src,'const { GithubSource, UpdateManager }','const { FileSource, UpdateManager }'),repo,'new FileSource('+JSON.stringify(dir)+')'))
}else throw Error('unknown stage')
