// Optional operator backend. No imports start Docker, connect or read secrets.
// No host mounts, registry pulls, installed binaries, database server or ports.
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {existsSync,statSync} from 'node:fs';
import {isAbsolute,basename} from 'node:path';
import {CAPTURE_SCHEMAS,requireCapture as ensure,validateCaptureTarget} from './consistent-capture-contract.mjs';
import {LOCAL_PG17_IMAGE_TAG} from './local-social-docker.mjs';

const LABEL='momo.consistent-capture.run-id',SOURCE_LABEL='momo.local-validation.run-id';
const ID=/^[a-f0-9]{64}$/u,IMAGE=/^sha256:[a-f0-9]{64}$/u;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const MAX_BYTES=512*1024*1024;
const OUT=new Set(['capture.dump','schema.sql','public_data.sql','auth_schema.sql','auth_data.sql','history_schema.sql','history_data.sql']);
const PG_KEYS=['PGHOST','PGPORT','PGDATABASE','PGUSER','PGPASSWORD','PGCONNECT_TIMEOUT','PGAPPNAME','PGOPTIONS','PGSSLMODE','PGSSLROOTCERT'];
function localDockerEnv(){
  return Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(?:SystemRoot|windir|PATH|PATHEXT|TEMP|TMP|LOCALAPPDATA|APPDATA|USERPROFILE|HOMEDRIVE|HOMEPATH)$/iu.test(key)));
}

export async function createDockerCaptureTools(options={},{runner=spawnSync}={}){
  ensure(options.enabled===true,'explicit_docker_opt_in_required');
  const target=validateCaptureTarget(options,options.source);
  const production=target.profile!=='local-synthetic';
  const source=options.source,bin=options.dockerBin;
  ensure(typeof bin==='string'&&isAbsolute(bin)&&existsSync(bin)&&statSync(bin).isFile(),'absolute_local_docker_required');
  const host=options.dockerHost??'npipe:////./pipe/dockerDesktopLinuxEngine';
  ensure(host==='npipe:////./pipe/dockerDesktopLinuxEngine'||/^unix:\/\/\/[^\u0000\r\n]+$/u.test(host),'local_docker_engine_required');
  ensure(typeof runner==='function','invalid_docker_runner');
  const runId=randomUUID(),name='momo-capture-tools-'+runId.slice(0,12),baseEnv=localDockerEnv();
  let imageId,containerId,stopped=false,archiveHostPath,dumpInvocations=0,extractions=0;
  const metadata={kind:'cached_docker_pg17',imageTag:LOCAL_PG17_IMAGE_TAG,registryPulls:0,hostMounts:0,publishedPorts:0,
    databaseServerStarted:false,sourceCredentialsInContainerConfig:false};
  const command=(args,{env=baseEnv,input,binary=false,optional=false,timeoutMs=30000}={})=>{
    let result;
    try{result=runner(bin,['--host',host,...args],{env,input,windowsHide:true,timeout:timeoutMs,maxBuffer:binary?MAX_BYTES:1024*1024});}
    catch{if(optional)return null;ensure(false,'docker_command_failed');}
    if(result?.error||result?.status!==0){if(optional)return null;ensure(false,'docker_command_failed');}
    return binary?Buffer.from(result.stdout??''):String(result.stdout??'').trim();
  };
  const identity=id=>command(['container','inspect','--format',
    '{{.Id}}|{{.Image}}|{{index .Config.Labels "'+LABEL+'"}}',id],{optional:true});
  function assertOwned(){
    ensure(!stopped&&ID.test(containerId??'')&&identity(containerId)===containerId+'|'+imageId+'|'+runId,'owned_capture_container_required');
  }
  async function stop(){
    if(stopped)return;
    const inspected=identity(containerId??name);
    if(inspected!==null){
      const [actualId,actualImage,owner]=inspected.split('|');
      ensure(ID.test(actualId)&&actualImage===imageId&&owner===runId&&(!containerId||actualId===containerId),'capture_cleanup_ownership_mismatch');
      command(['container','rm','--force','--volumes',actualId]);
    }else if(containerId){
      ensure(command(['container','ls','--all','--quiet','--no-trunc','--filter','id='+containerId])==='','capture_cleanup_unverified');
    }
    stopped=true;
  }
  const exec=(args,{input,env,binary=false,timeoutMs}={})=>{
    assertOwned();
    // Passing names only keeps secret values out of command arguments.
    const keys=env?PG_KEYS.filter(key=>Object.hasOwn(env,key)):[];
    return command(['exec',...(input?['--interactive']:[]),...keys.flatMap(key=>['--env',key]),containerId,...args],
      {input,env:env?{...baseEnv,...Object.fromEntries(keys.map(key=>[key,env[key]]))}:baseEnv,binary,timeoutMs});
  };
  try{
    imageId=command(['image','inspect','--format','{{.Id}}',LOCAL_PG17_IMAGE_TAG]);ensure(IMAGE.test(imageId),'cached_pg17_image_required');
    let network=options.preflight===true?'none':'bridge';
    if(production)ensure(!options.syntheticSource,'synthetic_network_forbidden_for_production');
    else{
      const local=options.syntheticSource;
      ensure(local&&ID.test(local.containerId??'')&&UUID.test(local.ownerId??''),'owned_synthetic_source_required');
      const binding=command(['container','inspect','--format','{{.Id}}|{{.Image}}|{{index .Config.Labels "'+SOURCE_LABEL+'"}}|'+
        '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostIp}}:{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}',local.containerId]);
      ensure(binding===local.containerId+'|'+imageId+'|'+local.ownerId+'|127.0.0.1:'+source.port,'synthetic_source_binding_mismatch');
      if(options.preflight!==true)network='container:'+local.containerId;
    }
    containerId=command(['run','--detach','--rm','--pull=never','--name',name,'--label',LABEL+'='+runId,
      '--network',network,'--user','postgres','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges=true',
      '--tmpfs','/tmp:rw,nosuid,nodev,mode=1777','--entrypoint','/bin/sh',imageId,'-c','exec sleep 1800']);
    ensure(ID.test(containerId),'capture_tool_container_invalid');assertOwned();
    Object.assign(metadata,{imageId,containerId,network:options.preflight===true?'none':production?'bridge':'owned_synthetic_source'});
    let caReady=false;
    const runTool=({tool,args,env,timeoutMs=120000})=>{
      ensure(['pg_dump','pg_restore'].includes(tool)&&Array.isArray(args)&&args.every(arg=>typeof arg==='string'&&!/[\u0000\r\n]/u.test(arg)),
        'unsupported_capture_tool_invocation');
      ensure(Number.isInteger(timeoutMs)&&timeoutMs>=1000&&timeoutMs<=600000,'invalid_timeout');
      if(args.length===1&&args[0]==='--version')return exec([tool,'--version'],{timeoutMs});
      ensure(options.preflight!==true,'preflight_capture_forbidden');
      const output=args.find(arg=>arg.startsWith('--file='))?.slice(7);
      if(tool==='pg_dump'){
        // A temporary password may expire while inventory counts are running.
        // Revalidate its exact protected proof immediately before the live dump;
        // offline archive extraction remains possible after credential expiry.
        if(target.dumpRole)validateCaptureTarget(options,source);
        const roleArguments=target.dumpRole?['--role='+target.dumpRole]:[];
        ensure(dumpInvocations===0&&args.length===CAPTURE_SCHEMAS.length+7+roleArguments.length&&
          ['--format=custom','--quote-all-identifiers','--strict-names','--no-password','--lock-wait-timeout=5000'].every(flag=>args.includes(flag))&&
          roleArguments.every(flag=>args.includes(flag))&&
          CAPTURE_SCHEMAS.every(schema=>args.includes('--schema='+schema))&&
          args.filter(arg=>/^--snapshot=[0-9A-Fa-f]{8}-[0-9A-Fa-f]{8}-[0-9]+$/u.test(arg)).length===1&&
          output&&isAbsolute(output)&&basename(output)==='capture.dump','unsupported_pg_dump_arguments');
        ensure(env?.PGHOST===source.host&&env.PGPORT===String(source.port)&&env.PGDATABASE==='postgres'&&env.PGUSER===source.user&&
          env.PGPASSWORD===source.password&&env.PGOPTIONS==='-c default_transaction_read_only=on -c row_security=off'&&
          env.PGSSLMODE===(production?'verify-full':'disable'),'docker_source_environment_mismatch');
        const pgEnv=Object.fromEntries(PG_KEYS.filter(key=>Object.hasOwn(env,key)).map(key=>[key,env[key]]));
        if(production){
          ensure(env.PGSSLROOTCERT===source.sslRootCert&&Buffer.isBuffer(options.caCertificate)&&options.caCertificate.length>0&&options.caCertificate.length<=1024*1024,
            'verified_tls_certificate_required');
          if(!caReady){exec(['/bin/sh','-c','umask 077; cat > /tmp/momo-capture-ca.crt'],{input:options.caCertificate});caReady=true;}
          pgEnv.PGSSLROOTCERT='/tmp/momo-capture-ca.crt';
        }else{
          // Only a validated owned source namespace maps loopback's published
          // host port to that exact same PG server's container-local port.
          pgEnv.PGPORT='5432';
        }
        archiveHostPath=output;dumpInvocations++;
        exec([tool,...args.map(arg=>arg.startsWith('--file=')?'--file=/tmp/capture.dump':arg)],{env:pgEnv,timeoutMs});
        return exec(['/bin/cat','/tmp/capture.dump'],{binary:true,timeoutMs});
      }
      ensure(Object.keys(env??{}).every(key=>!key.toUpperCase().startsWith('PG')),'offline_restore_credentials_forbidden');
      ensure(dumpInvocations===1&&archiveHostPath&&args.at(-1)===archiveHostPath,'canonical_docker_archive_required');
      if(args.length===2&&args[0]==='--list')return exec([tool,'--list','/tmp/capture.dump'],{timeoutMs});
      const schemas=args.filter(arg=>arg.startsWith('--schema=')).map(arg=>arg.slice(9));
      ensure(extractions<6&&output&&isAbsolute(output)&&OUT.has(basename(output))&&basename(output)!=='capture.dump'&&
        args.length===schemas.length+4&&args.includes('--no-owner')&&
        ['--schema-only','--data-only'].filter(flag=>args.includes(flag)).length===1&&
        schemas.length>0&&new Set(schemas).size===schemas.length&&schemas.every(schema=>CAPTURE_SCHEMAS.includes(schema)),
        'offline_restore_only');
      const internal='/tmp/derived-'+(++extractions)+'.sql';
      exec([tool,...args.map(arg=>arg.startsWith('--file=')?'--file='+internal:arg===archiveHostPath?'/tmp/capture.dump':arg)],{timeoutMs});
      return exec(['/bin/cat',internal],{binary:true,timeoutMs});
    };
    return {runTool,stop,metadata,counts:()=>({pgDump:dumpInvocations,sqlExtractions:extractions})};
  }catch(error){await stop();throw error;}
}
