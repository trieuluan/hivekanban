// Networkless container. Only Responses requests cross the stdio boundary.
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const input = createInterface({input: process.stdin})[Symbol.asyncIterator]();
const receive = async () => JSON.parse((await input.next()).value);
const send = value => process.stdout.write(JSON.stringify(value)+'\n');
const read = file => new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(fs.readFileSync(file));

async function run() {
  const {files,test,model,prompt} = await receive();
  for(const [path,text] of Object.entries(files)){
    fs.mkdirSync(require('node:path').dirname(path),{recursive:true});
    fs.writeFileSync(path,text,{flag:'wx'});
  }
  let edits=0, previous='{}';
  function snapshot(){
    const changes=collect();
    const next=JSON.stringify(changes);
    if(next!==previous) edits++;
    previous=next;
    return changes;
  }
  let busy = false;
  const server = http.createServer(async (req,res)=>{
    if(req.method !== 'POST'||req.url !== '/v1/responses'||busy) return res.writeHead(403).end();
    busy=true;
    let heartbeat;
    try {
      let body='';
      req.setEncoding('utf8');
      for await(const part of req){
        body+=part;
        if(body.length>4000000) throw Error();
      }
      snapshot();
      const request=JSON.parse(body);
      // Keep the local CLI SSE connection alive while the upstream stream is buffered.
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.flushHeaders();
      heartbeat=setInterval(()=>res.write(': waiting\n\n'),10000);
      send({request});
      const {stream}=await receive();
      res.end(stream);
    } catch {if(res.headersSent) res.destroy(); else res.writeHead(502).end();}
    finally {clearInterval(heartbeat);busy=false;}
  });
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  const base='http://127.0.0.1:'+server.address().port+'/v1';
  const child=spawn('codex',['exec','--ephemeral','--skip-git-repo-check','--no-subagents',
    '--sandbox','danger-full-access','--json','-m',model,
    '-c','model_provider="hive"','-c','model_providers.hive={name="HiveRouter",base_url="'+base+'",wire_api="responses",request_max_retries=0,stream_max_retries=0}',
    '-c','model_reasoning_effort="medium"','-'],{stdio:['pipe','pipe','inherit']});
  child.stdin.end(prompt);
  let complete=false, commands=0;
  const exited=new Promise(resolve=>child.on('exit',resolve));
  for await(const line of createInterface({input:child.stdout})){
    const e=JSON.parse(line);
    if(e.type==='turn.completed') complete=true;
    if(e.type==='item.completed' && e.item?.type==='command_execution') commands++;
    if(e.type==='error'||e.type==='turn.failed') console.error(e.type);
  }
  if(await exited!==0||!complete) throw Error('CLI did not complete');
  server.close();
  function collect(){
    const changes=Object.create(null);
    let count=0, bytes=0;
    function visit(dir,depth){
      if(depth>32) throw Error();
      for(const name of fs.readdirSync(dir||'.').sort()){
        const path=dir?dir+'/'+name:name;
        if(++count>256) throw Error();
        const st=fs.lstatSync(path);
        if(st.isDirectory()){visit(path,depth+1);continue;}
        if(!st.isFile()||st.nlink!==1||(bytes+=st.size)>3000000) throw Error();
        const data=read(path);
        if(data!==files[path]) changes[path]=data;
      }
    }
    visit('',0);
    return changes;
  }
  const changes=snapshot();
  if(Object.hasOwn(changes,test)||Object.keys(files).some(p=>!fs.existsSync(p))) throw Error();
  send({changes,commands,edits});
  process.stdin.destroy();
}
run().catch(()=>process.exit(1));
