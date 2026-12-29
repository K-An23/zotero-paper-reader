#!/usr/bin/env node
'use strict';
// Standalone, local Agent CLI. Node.js 22.13+.
const fs = require('node:fs');
const path = require('node:path');
const read = file => JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));

const usage = "Zotero Paper Reader\nnode agent-cli.cjs status | list | read KEY\n查询本地译文缓存。用 ZIAN_READER_DIR 指定包含 deepseek-pdf-translations 的配置目录，或在 Zotero 数据目录中自动查找唯一的日常配置。read 明确请求译文内容，支持重定向保存。状态不代表 Zotero 正在运行。";
function invalid() {
  process.exitCode = 2;
  throw Error(usage);
}
async function main(argv) {
  const [cmd, arg] = argv;
  if (!cmd || cmd === '--help' || cmd === 'help') return console.log(usage);
  if (!['status','list','read'].includes(cmd) || argv.length !== (cmd==='read'?2:1)) invalid();
  let root = process.env.ZIAN_READER_DIR;
  if (!root) {
    const parent = path.join(process.env.ZOTERO_DATA_DIR || 'D:/zotero_data','deepseek-pdf-reader');
    const profiles = fs.readdirSync(parent,{withFileTypes:true})
      .filter(d=>d.isDirectory() && /\.default(?:-release)?$/.test(d.name));
    if (profiles.length !== 1) throw Error('请设置 ZIAN_READER_DIR，选择日常配置');
    root = path.join(parent, profiles[0].name);
  }
  const folder = path.join(root,'deepseek-pdf-translations');
  const keys = fs.readdirSync(folder).filter(n=>/^v[\w.-]+\.json$/.test(n)).map(n=>n.slice(0,-5));
  if (cmd==='status') return {source:'cache',translations:keys.length};
  if (cmd==='list') return keys.map(key=>({key,modified:fs.statSync(path.join(folder,key+'.json')).mtime}));
  if (!keys.includes(arg)) throw Error('缓存不存在');
  const doc = read(path.join(folder,arg+'.json'));
  if (!Array.isArray(doc.parts)) throw Error('不支持的缓存格式');
  return {key:arg,total:doc.total,parts:doc.parts};
}
main(process.argv.slice(2)).then(data=>{
  if (data !== undefined) console.log(JSON.stringify(data));
}).catch(error=>{
  process.exitCode ||= 1;
  console.error(JSON.stringify({error:error.cause?.code || error.message}));
});
