import type {ConfigSyncPreview, ConfigSyncSettingKey, ConfigSyncStatus, ConfigSyncWriteScope} from './types.mjs';

const settingKeys:readonly ConfigSyncSettingKey[]=[
 'simulator_enabled','log_level','history_api_enabled','history_retention','queue_max_outstanding',
 'queue_max_queued_per_device','adapter_concurrency','adapter_scan_window_ms','queue_wait_timeout_seconds',
];

export interface ConfigSyncManagementTransport {
 readStatus():Promise<{data:ConfigSyncStatus;etag:string|null}>;
 preview(request:{source_url:string;scope:ConfigSyncWriteScope}):Promise<{data:ConfigSyncPreview}>;
 updatePolicy(request:ConfigSyncPolicyUpdateRequest,etag:string):Promise<{data:ConfigSyncStatus;etag:string|null}>;
 checkNow(etag:string):Promise<{data:ConfigSyncStatus;etag:string|null}>;
}

export interface ConfigSyncPolicyUpdateRequest {
 enabled:boolean;
 source_url?:string;
 scope?:ConfigSyncWriteScope;
 source_sha256?:string;
 service_sha256?:string;
 settings_revision?:number;
 configuration_sha256?:string;
}

export interface ConfigSyncManagementSnapshot {
 sourceUrl:string;
 scope:ConfigSyncWriteScope;
 status:ConfigSyncStatus|null;
 preview:ConfigSyncPreview|null;
 previewReady:boolean;
 canEnable:boolean;
 pendingAction:'preview'|'enabling'|'pausing'|'checking'|null;
 error:string|null;
}

type PreviewOutcome='ready'|'failed'|'stale';
type ApiError=Error&{status?:number};

function isSettingKey(value:string):value is ConfigSyncSettingKey {
 return settingKeys.includes(value as ConfigSyncSettingKey);
}

export function normalizeRawSyncSource(input:string):string {
 const value=input.trim();
 if(!value||value.length>2048)throw new Error('Enter a raw GitHub configuration file URL under 2,048 characters.');
 const match=/^https:\/\/([^/?#]+)\/([^?#]*)$/i.exec(value);
 if(!match)throw new Error('Use an HTTPS raw.githubusercontent.com URL without a query or fragment.');
 const authority=match[1]||'';
 const path=match[2]||'';
 let url:URL;
 try{url=new URL(value);}catch{throw new Error('Enter a valid raw GitHub configuration file URL.');}
 if(url.protocol!=='https:'||url.hostname!=='raw.githubusercontent.com'||url.port||url.username||url.password
  ||url.search||url.hash||authority.includes(':')||authority.includes('@')){
  throw new Error('Use a public HTTPS raw.githubusercontent.com file URL without credentials or a port.');
 }
 const segments=path.split('/');
 if(segments.length<4||segments.some(segment=>!segment||segment==='.'||segment==='..'||! /^[A-Za-z0-9._-]+$/.test(segment))){
  throw new Error('Use a raw GitHub URL with owner, repository, ref, and file path.');
 }
 return url.href;
}

function cloneScope(scope:ConfigSyncWriteScope):ConfigSyncWriteScope {
 const settings=[...new Set(scope.settings.filter(isSettingKey))].sort((left,right)=>settingKeys.indexOf(left)-settingKeys.indexOf(right));
 return {settings,room_configuration:scope.room_configuration===true};
}

function sameScope(left:ConfigSyncWriteScope,right:ConfigSyncWriteScope):boolean {
 return left.room_configuration===right.room_configuration&&left.settings.length===right.settings.length
  &&left.settings.every((value,index)=>value===right.settings[index]);
}

function errorText(error:unknown):string {
 return error instanceof Error?error.message:String(error);
}

export class ConfigSyncManagementSession {
 #generation=0;
 #statusGeneration=0;
 #sourceUrl='';
 #scope:ConfigSyncWriteScope={settings:[],room_configuration:false};
 #status:ConfigSyncStatus|null=null;
 #etag:string|null=null;
 #preview:ConfigSyncPreview|null=null;
 #previewGeneration:number|null=null;
 #pendingAction:ConfigSyncManagementSnapshot['pendingAction']=null;
 #error:string|null=null;

 get snapshot():ConfigSyncManagementSnapshot {
  const previewReady=this.#previewGeneration===this.#generation&&this.#preview!==null;
  const canEnable=previewReady&&this.#etag!==null&&this.#preview!.conflicts.length===0
   &&this.#preview!.management_revision===this.#status?.management_revision;
  return {
   sourceUrl:this.#sourceUrl,
   scope:cloneScope(this.#scope),
   status:this.#status?{...this.#status,scope:cloneScope(this.#status.scope)}:null,
   preview:previewReady?this.#preview:null,
   previewReady,
   canEnable,
   pendingAction:this.#pendingAction,
   error:this.#error,
  };
 }

 setDraft(sourceUrl:string,scope:ConfigSyncWriteScope):void {
  const nextScope=cloneScope(scope);
  if(sourceUrl===this.#sourceUrl&&sameScope(nextScope,this.#scope))return;
  this.#sourceUrl=sourceUrl;
  this.#scope=nextScope;
  this.#generation++;
  this.#preview=null;
  this.#previewGeneration=null;
  this.#error=null;
 }

 async refreshStatus(transport:ConfigSyncManagementTransport):Promise<boolean> {
  const generation=++this.#statusGeneration;
  try{
   const response=await transport.readStatus();
   if(generation!==this.#statusGeneration)return false;
   this.#status=response.data;
   this.#etag=response.etag;
   if(this.#generation===0&&!this.#sourceUrl&&response.data.source_url){
    this.#sourceUrl=response.data.source_url;
    this.#scope=cloneScope(response.data.scope);
   }
   if(this.#preview&&this.#preview.management_revision!==response.data.management_revision){
    this.#preview=null;
    this.#previewGeneration=null;
    this.#error='Sync settings changed. Preview this source again before enabling.';
   }
   return true;
  }catch(error){
   if(generation===this.#statusGeneration)this.#error=`Sync status could not be loaded: ${errorText(error)}`;
   return false;
  }
 }

 async preview(transport:ConfigSyncManagementTransport):Promise<PreviewOutcome> {
  const generation=++this.#generation;
  this.#preview=null;
  this.#previewGeneration=null;
  this.#pendingAction='preview';
  this.#error=null;
  let sourceUrl:string;
  try{sourceUrl=normalizeRawSyncSource(this.#sourceUrl);}
  catch(error){this.#error=errorText(error);this.#pendingAction=null;return 'failed';}
  if(this.#scope.settings.length===0&&!this.#scope.room_configuration){
   this.#error='Choose at least one setting or room configuration before previewing.';
   this.#pendingAction=null;
   return 'failed';
  }
  try{
   const response=await transport.preview({source_url:sourceUrl,scope:cloneScope(this.#scope)});
   if(generation!==this.#generation)return 'stale';
   this.#preview=response.data;
   this.#previewGeneration=generation;
   const reconciliation=await this.#reconcilePreviewStatus(response.data,transport,generation);
   if(reconciliation)return reconciliation;
   return 'ready';
  }catch(error){
   if(generation!==this.#generation)return 'stale';
   this.#error=`Configuration sync preview failed: ${errorText(error)}`;
   return 'failed';
  }finally{if(generation===this.#generation)this.#pendingAction=null;}
 }

 async #reconcilePreviewStatus(
  preview:ConfigSyncPreview,
  transport:ConfigSyncManagementTransport,
  generation:number,
 ):Promise<PreviewOutcome|null> {
  if(!this.#status||preview.management_revision===this.#status.management_revision)return null;
  const statusRefreshed=await this.refreshStatus(transport);
  if(generation!==this.#generation){
   this.#preview=null;
   this.#previewGeneration=null;
   return 'stale';
  }
  if(statusRefreshed&&preview.management_revision===this.#status?.management_revision)return null;
  this.#preview=null;
  this.#previewGeneration=null;
  if(!this.#error)this.#error='Sync status could not be verified. Preview this source again.';
  return 'failed';
 }

 async enable(transport:ConfigSyncManagementTransport):Promise<boolean> {
  const snapshot=this.snapshot;
  const preview=snapshot.preview;
  if(!snapshot.canEnable||!preview||!this.#etag){
   this.#error='Review a current conflict-free preview before enabling sync.';
   return false;
  }
  this.#pendingAction='enabling';
  this.#error=null;
  try{
   const response=await transport.updatePolicy({
    enabled:true,source_url:preview.source_url,scope:cloneScope(preview.scope),source_sha256:preview.source_sha256,
    service_sha256:preview.service_sha256,settings_revision:preview.settings_revision,configuration_sha256:preview.configuration_sha256,
   },this.#etag);
   this.#status=response.data;
   this.#etag=response.etag;
   this.#preview=null;
   this.#previewGeneration=null;
   return true;
  }catch(error){
   if((error as ApiError)?.status===412){
    this.#preview=null;
    this.#previewGeneration=null;
    this.#error='This preview is stale. Preview again using the current source and settings before enabling.';
   }else this.#error=`Configuration sync could not be enabled: ${errorText(error)}`;
   return false;
  }finally{this.#pendingAction=null;}
 }

 async pause(transport:ConfigSyncManagementTransport):Promise<boolean> {
  if(!this.#etag){this.#error='Refresh sync status before changing the policy.';return false;}
  this.#pendingAction='pausing';
  this.#error=null;
  try{
   const response=await transport.updatePolicy({enabled:false},this.#etag);
   this.#status=response.data;
   this.#etag=response.etag;
   this.#preview=null;
   this.#previewGeneration=null;
   return true;
  }catch(error){this.#error=`Configuration sync could not be paused: ${errorText(error)}`;return false;}
  finally{this.#pendingAction=null;}
 }

 async checkNow(transport:ConfigSyncManagementTransport):Promise<boolean> {
  if(!this.#etag){this.#error='Refresh sync status before requesting a check.';return false;}
  this.#pendingAction='checking';
  this.#error=null;
  try{
   const response=await transport.checkNow(this.#etag);
   this.#status=response.data;
   this.#etag=response.etag;
   return true;
  }catch(error){this.#error=`Configuration sync check could not be queued: ${errorText(error)}`;return false;}
  finally{this.#pendingAction=null;}
 }
}
