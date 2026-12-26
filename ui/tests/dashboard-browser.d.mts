import type {Browser,Page,Route} from 'playwright';
import type {ManagedDevice} from '../types.mjs';

export declare function batchPreviewForDevices(action:'open'|'close',devices:ManagedDevice[],roomId?:string):unknown;

export declare function openDashboard(
  browser:Browser,
  device:string,
  width:number,
  height:number,
  apiHandler?:(route:Route)=>Promise<boolean>,
):Promise<Page>;
