import type {PortableConfigPreview, PortableConfiguration} from './types.mjs';

export interface PortableConfigImportFile {
 readonly name:string;
 text():Promise<string>;
}

export interface PortableConfigImportSnapshot {
 fileName:string|null;
 preview:PortableConfigPreview|null;
 error:string|null;
 pending:boolean;
 canApply:boolean;
}

export interface PortableConfigPreviewReply {
 data:unknown;
 etag:string|null;
}

export interface PortableConfigApplyRequest {
 configuration:PortableConfiguration;
 etag:string;
 fileName:string;
}

type PreviewOutcome='ready'|'failed'|'stale'|'no-file';

function isRecord(value:unknown):value is Record<string,unknown> {
 return typeof value==='object'&&value!==null&&!Array.isArray(value);
}

export class PortableConfigImportSession {
 #generation=0;
 #file:PortableConfigImportFile|null=null;
 #preview:PortableConfigPreview|null=null;
 #configuration:PortableConfiguration|null=null;
 #etag:string|null=null;
 #previewGeneration:number|null=null;
 #pending=false;
 #error:string|null=null;

 get snapshot():PortableConfigImportSnapshot {
  const canApply=this.#previewGeneration===this.#generation&&!!this.#preview&&!!this.#configuration&&!!this.#etag;
  return {
   fileName:this.#file?.name||null,
   preview:canApply?this.#preview:null,
   error:this.#error,
   pending:this.#pending,
   canApply,
  };
 }

 selectFile(file:PortableConfigImportFile|null):void {
  this.#generation++;
  this.#file=file;
  this.#clearPreview();
  this.#error=null;
 }

 async preview(
  readCurrentEtag:()=>Promise<string|null>,
  requestPreview:(configuration:PortableConfiguration,etag:string)=>Promise<PortableConfigPreviewReply>,
  formatError:(error:unknown)=>string,
 ):Promise<PreviewOutcome> {
  const file=this.#file;
  if(!file){
   this.#error='Choose a configuration file to preview.';
   return 'no-file';
  }

  const generation=++this.#generation;
  this.#clearPreview();
  this.#pending=true;
  this.#error=null;
  const isCurrent=()=>this.#generation===generation&&this.#file===file;

  try{
   const parsed:unknown=JSON.parse(await file.text());
   if(!isCurrent())return 'stale';
   if(!isRecord(parsed)||parsed.format!=='somaris-config'||parsed.version!==1){
    throw new Error('Choose a supported Somaris configuration file.');
   }

   const currentEtag=await readCurrentEtag();
   if(!isCurrent())return 'stale';
   if(!currentEtag)throw new Error('The service did not provide a configuration version. Refresh and try again.');

   const response=await requestPreview(parsed as unknown as PortableConfiguration,currentEtag);
   if(!isCurrent())return 'stale';
   if(!isRecord(response.data))throw new Error('The service returned an invalid import preview.');

   this.#configuration=parsed as unknown as PortableConfiguration;
   this.#preview=response.data as unknown as PortableConfigPreview;
   this.#etag=response.etag||currentEtag;
   this.#previewGeneration=generation;
   return 'ready';
  }catch(error){
   if(!isCurrent())return 'stale';
   this.#error=`Configuration preview failed: ${formatError(error)}`;
   return 'failed';
  }finally{
   if(isCurrent())this.#pending=false;
  }
 }

 currentApply():PortableConfigApplyRequest|null {
  if(!this.snapshot.canApply||!this.#configuration||!this.#etag||!this.#file)return null;
  return {configuration:this.#configuration,etag:this.#etag,fileName:this.#file.name};
 }

 setError(message:string):void {
  this.#error=message;
 }

 invalidatePreview(message?:string):void {
  this.#generation++;
  this.#clearPreview();
  if(message!==undefined)this.#error=message;
 }

 clear():void {
  this.#generation++;
  this.#file=null;
  this.#clearPreview();
  this.#error=null;
 }

 #clearPreview():void {
  this.#preview=null;
  this.#configuration=null;
  this.#etag=null;
  this.#previewGeneration=null;
  this.#pending=false;
 }
}
